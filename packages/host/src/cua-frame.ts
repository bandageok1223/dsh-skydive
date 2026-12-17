/**
 * Observation frame bridge for DSH's official Computer Use runtime (`ui-cua`).
 *
 * Official CUA emits `cua/operation-submit` for each operation it sends to its native
 * helper. On Windows the event names the target window by its decimal HWND; this module
 * reads that window's visible frame bounds with `DwmGetWindowAttribute(DWMWA_EXTENDED_FRAME_BOUNDS)` and falls back to
 * user32 `GetWindowRect` (physical pixels), then sends
 * the page the existing `observation-frame` message, so the Skydive helper draws its own
 * border. Official `dsh-cua-animations` is disabled on win32 in the bundle patch; macOS
 * keeps the official animator and this bridge registers nothing there.
 *
 * The listener never throws into CUA: every native call, timer callback and broadcast is
 * guarded, and the event handler only starts async work through a guarded promise chain.
 */

import { requireKoffi } from './native-images.ts'

/** Physical-pixel screen rectangle of the operated window. */
export interface CuaFrameBounds {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** host → helper observation-frame message (see packages/helper/src/overlays.ts). */
export type CuaFrameMessage =
  | { readonly type: 'observation-frame'; readonly id: number; readonly bounds: CuaFrameBounds }
  | { readonly type: 'observation-frame'; readonly id: number; readonly bounds: null }

/** Structural subset of the official `cua/operation-submit` payload (packages/cua types.ts). */
export interface CuaOperationSubmitEvent {
  readonly sessionId?: string
  readonly method?: string
  readonly target?: {
    readonly appId?: string
    readonly appName?: string
    readonly windowId?: string
  }
  readonly finished?: Promise<{ readonly windowId?: string }>
}

/** The one event method the bridge needs; a Cordis host context satisfies it. */
export interface CuaOperationEventSource {
  on(
    name: 'cua/operation-submit',
    listener: (event: CuaOperationSubmitEvent) => void,
  ): (() => void) | void
}

/** Timer handle: Node's Timeout in production, any token in tests. */
export type CuaTimerHandle = { unref?: () => void } | number

export interface CuaFrameOptions {
  /** Host context that receives `cua/operation-submit`. */
  readonly ctx: CuaOperationEventSource
  /** Only `win32` (the default) activates the bridge. */
  readonly platform?: NodeJS.Platform
  /** Whether a helper socket is connected right now. */
  readonly connected: () => boolean
  /** Whether the observation border is enabled in Skydive settings (default true). */
  readonly enabled?: () => boolean
  /** Sends one message to every connected helper. */
  readonly broadcast: (message: CuaFrameMessage) => void
  /** Injected window rectangle reader for tests; production loads user32 lazily. */
  readonly queryRect?: (hwnd: number) => CuaFrameBounds | undefined
  readonly now?: () => number
  readonly setTimer?: (callback: () => void, ms: number) => CuaTimerHandle
  readonly clearTimer?: (handle: CuaTimerHandle) => void
  readonly log?: (message: string) => void
  readonly followMs?: number
  readonly followIntervalMs?: number
  readonly hideAfterMs?: number
}

export interface CuaFrameBridge {
  /** Clear timers, forget the followed window and hide a frame that is still visible. */
  stop(): void
}

/** How long a recent operation keeps re-reading the rectangle (window move / resize). */
export const CUA_FRAME_FOLLOW_MS = 1200
/** How often the rectangle is re-read inside that window. */
export const CUA_FRAME_FOLLOW_INTERVAL_MS = 200
/** No operation for this long hides the border. */
export const CUA_FRAME_HIDE_AFTER_MS = 4000

/** Official Windows provider window ids: decimal HWND string, no leading zero, at most 10 digits. */
const WINDOW_ID = /^[1-9][0-9]{0,9}$/

/**
 * Parse a provider window id into a numeric HWND. Anything else (empty, non-string,
 * leading zero, too long) is rejected so a malformed id never reaches user32.
 */
export function parseCuaWindowId(value: unknown): number | undefined {
  if (typeof value !== 'string' || !WINDOW_ID.test(value)) return undefined
  const id = Number(value)
  return Number.isSafeInteger(id) && id > 0 ? id : undefined
}

/** Accept only finite rectangles with a positive size, matching the helper's readRect. */
export function normalizeCuaFrameRect(value: unknown): CuaFrameBounds | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as { x?: unknown; y?: unknown; width?: unknown; height?: unknown }
  const { x, y, width, height } = record
  if (typeof x !== 'number' || typeof y !== 'number'
    || typeof width !== 'number' || typeof height !== 'number') return undefined
  if (![x, y, width, height].every(Number.isFinite)) return undefined
  if (width < 1 || height < 1) return undefined
  return { x, y, width, height }
}

function sameRect(a: CuaFrameBounds, b: CuaFrameBounds): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Attach the official-CUA → helper observation-border bridge. Inert on non-Windows.
 * @param options - wiring, native reader, timers and limits.
 * @returns a bridge whose `stop()` clears timers; the event listener disposes with the context.
 */
export function attachCuaFrame(options: CuaFrameOptions): CuaFrameBridge {
  const platform = options.platform ?? process.platform
  if (platform !== 'win32') return { stop() {} }

  const now = options.now ?? (() => Date.now())
  const setTimer = options.setTimer ?? ((callback: () => void, ms: number): CuaTimerHandle => {
    const handle = setTimeout(callback, ms)
    handle.unref()
    return handle
  })
  const clearTimer = options.clearTimer ?? ((handle: CuaTimerHandle): void => {
    clearTimeout(handle as ReturnType<typeof setTimeout>)
  })
  const log = options.log ?? ((message: string): void => { console.error(`dsh-skydive: ${message}`) })
  const followMs = options.followMs ?? CUA_FRAME_FOLLOW_MS
  const followIntervalMs = options.followIntervalMs ?? CUA_FRAME_FOLLOW_INTERVAL_MS
  const hideAfterMs = options.hideAfterMs ?? CUA_FRAME_HIDE_AFTER_MS
  const enabled = options.enabled ?? (() => true)

  let reader: ((hwnd: number) => CuaFrameBounds | undefined) | undefined = options.queryRect
  let readerFailed = false
  let sequence = 0
  /** Bumped whenever an operation names a window; a stale `finished` from an older call is ignored. */
  let windowEpoch = 0
  let active: number | undefined
  let lastOperationAt = 0
  let visible = false
  let lastShown: { readonly hwnd: number; readonly rect: CuaFrameBounds } | undefined
  let followTimer: CuaTimerHandle | undefined
  let hideTimer: CuaTimerHandle | undefined

  /** Read the window rectangle; a native load or call failure only logs once and skips drawing. */
  function rectFor(hwnd: number): CuaFrameBounds | undefined {
    if (reader === undefined) {
      if (readerFailed) return undefined
      try {
        reader = loadWindowsWindowRect()
      } catch (error) {
        readerFailed = true
        log(`cua-frame unavailable: ${describe(error)}`)
        return undefined
      }
    }
    try {
      return normalizeCuaFrameRect(reader(hwnd))
    } catch (error) {
      log(`cua-frame rectangle read failed for window ${hwnd}: ${describe(error)}`)
      return undefined
    }
  }

  function send(message: CuaFrameMessage): boolean {
    try {
      options.broadcast(message)
      return true
    } catch (error) {
      log(`cua-frame broadcast failed: ${describe(error)}`)
      return false
    }
  }

  function hideFrame(): void {
    if (!visible) return
    visible = false
    lastShown = undefined
    send({ type: 'observation-frame', id: ++sequence, bounds: null })
  }

  function showFrame(hwnd: number): void {
    const rect = rectFor(hwnd)
    if (rect === undefined) {
      hideFrame()
      return
    }
    if (visible && lastShown !== undefined && lastShown.hwnd === hwnd && sameRect(lastShown.rect, rect)) return
    if (!send({ type: 'observation-frame', id: ++sequence, bounds: rect })) return
    visible = true
    lastShown = { hwnd, rect }
  }

  function clearTimers(): void {
    if (followTimer !== undefined) {
      clearTimer(followTimer)
      followTimer = undefined
    }
    if (hideTimer !== undefined) {
      clearTimer(hideTimer)
      hideTimer = undefined
    }
  }

  function reset(hide: boolean): void {
    clearTimers()
    active = undefined
    if (hide) hideFrame()
  }

  /** A helper is connected and the user still wants an observation border. */
  function allowed(): boolean {
    try {
      if (!options.connected()) return false
      if (!enabled()) return false
      return true
    } catch (error) {
      log(`cua-frame state check failed: ${describe(error)}`)
      return false
    }
  }

  function followTick(): void {
    followTimer = undefined
    try {
      if (active === undefined) return
      if (!allowed()) {
        reset(true)
        return
      }
      showFrame(active)
      if (now() - lastOperationAt < followMs) followTimer = setTimer(followTick, followIntervalMs)
    } catch (error) {
      log(`cua-frame follow failed: ${describe(error)}`)
      reset(true)
    }
  }

  function hideTick(): void {
    hideTimer = undefined
    try {
      reset(true)
    } catch (error) {
      log(`cua-frame hide failed: ${describe(error)}`)
      active = undefined
      clearTimers()
    }
  }

  /** Begin (or re-arm) following one window after a CUA operation. */
  function activate(hwnd: number): void {
    if (!allowed()) {
      reset(true)
      return
    }
    windowEpoch += 1
    active = hwnd
    lastOperationAt = now()
    if (followTimer !== undefined) {
      clearTimer(followTimer)
      followTimer = undefined
    }
    if (hideTimer !== undefined) {
      clearTimer(hideTimer)
      hideTimer = undefined
    }
    showFrame(hwnd)
    followTimer = setTimer(followTick, followIntervalMs)
    hideTimer = setTimer(hideTick, hideAfterMs)
  }

  /** `activate`/`show` name no window in their arguments; the settled request reports one. */
  function followSettled(finished: CuaOperationSubmitEvent['finished']): void {
    if (finished === undefined || typeof finished.then !== 'function') return
    const epoch = windowEpoch
    finished.then((settled) => {
      try {
        const raw = settled?.windowId
        // Most methods name no window and settle with `{}`; only show a border for a resolved one.
        if (raw === undefined) return
        const hwnd = parseCuaWindowId(raw)
        if (hwnd === undefined) {
          log(`cua-frame: ignoring unrecognized windowId ${JSON.stringify(raw)}`)
          return
        }
        // A newer operation already named its own window: do not flash back to this older one.
        if (epoch !== windowEpoch) return
        activate(hwnd)
      } catch (error) {
        log(`cua-frame settle handler failed: ${describe(error)}`)
      }
    }, (error: unknown) => {
      log(`cua-frame operation did not settle: ${describe(error)}`)
    }).catch((error: unknown) => {
      log(`cua-frame settle handler failed: ${describe(error)}`)
    })
  }

  function onSubmit(event: CuaOperationSubmitEvent): void {
    try {
      if (event === null || typeof event !== 'object') return
      const target = event.target
      if (target !== undefined && target !== null && target.windowId !== undefined) {
        const hwnd = parseCuaWindowId(target.windowId)
        if (hwnd === undefined) {
          log(`cua-frame: ignoring unrecognized target windowId ${JSON.stringify(target.windowId)}`)
          return
        }
        activate(hwnd)
        return
      }
      followSettled(event.finished)
    } catch (error) {
      log(`cua-frame submit handler failed: ${describe(error)}`)
    }
  }

  try {
    options.ctx.on('cua/operation-submit', onSubmit)
  } catch (error) {
    log(`cua-frame listener unavailable: ${describe(error)}`)
  }

  return {
    stop(): void {
      reset(true)
    },
  }
}

interface KoffiFunction {
  (...args: unknown[]): unknown
}

interface KoffiLibrary {
  func(signature: string): KoffiFunction
}

interface KoffiModule {
  load(path: string): KoffiLibrary
  struct(name: string, fields: Record<string, string>): unknown
}

/** `DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2` and its fallback, as in packages/computer-use. */
const DPI_PER_MONITOR_V2 = -4
const DPI_PER_MONITOR = -3

function dpiContext(value: unknown): number | bigint | undefined {
  if (typeof value === 'bigint') return value === 0n ? undefined : value
  if (typeof value === 'number' && value !== 0) return value
  return undefined
}

/**
 * Build the physical-pixel rectangle reader from user32 `GetWindowRect`.
 * Loaded lazily on first use through {@link requireKoffi}, so the addon comes from
 * `DSH_SKYDIVE_KOFFI_DIR` when the host staged a copy outside the package.
 * @returns HWND → screen rectangle, or undefined for hidden, minimized, closed or off-screen windows.
 */
export function loadWindowsWindowRect(): (hwnd: number) => CuaFrameBounds | undefined {
  const koffi = requireKoffi<KoffiModule>(import.meta.url)
  // The host can be reloaded in-process; a second registration of the same struct name is harmless.
  try {
    koffi.struct('DSH_SKYDIVE_CUA_RECT', { left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' })
  } catch {
    // Already registered by an earlier load in this process.
  }
  const user32 = koffi.load('user32.dll')
  const getWindowRect = user32.func('int __stdcall GetWindowRect(void *hWnd, _Out_ DSH_SKYDIVE_CUA_RECT *lpRect)')
  const isWindowVisible = user32.func('int __stdcall IsWindowVisible(void *hWnd)')
  const isIconic = user32.func('int __stdcall IsIconic(void *hWnd)')
  // The visible frame bounds (excluding the invisible resize border and the DWM shadow), so the
  // Skydive border hugs what the user actually sees. Falls back to GetWindowRect when unavailable.
  let dwmExtendedFrame: KoffiFunction | undefined
  try {
    const dwmapi = koffi.load('dwmapi.dll')
    dwmExtendedFrame = dwmapi.func('int __stdcall DwmGetWindowAttribute(void *hWnd, uint32 dwAttribute, _Out_ DSH_SKYDIVE_CUA_RECT *pvAttribute, uint32 cbAttribute)')
  } catch {
    dwmExtendedFrame = undefined
  }
  const DWMWA_EXTENDED_FRAME_BOUNDS = 9
  let setThreadDpi: KoffiFunction | undefined
  try {
    setThreadDpi = user32.func('intptr __stdcall SetThreadDpiAwarenessContext(intptr dpiContext)')
  } catch {
    // Windows 10 before 1607 has no per-thread DPI context; process awareness applies.
    setThreadDpi = undefined
  }

  /** Read the rectangle in physical pixels so the helper's screenToDipRect gets real screen units. */
  function perMonitor<T>(run: () => T): T {
    if (setThreadDpi === undefined) return run()
    const first = dpiContext(setThreadDpi(DPI_PER_MONITOR_V2))
    const restore = first ?? dpiContext(setThreadDpi(DPI_PER_MONITOR))
    if (restore === undefined) return run()
    try {
      return run()
    } finally {
      setThreadDpi(restore)
    }
  }

  return (hwnd: number): CuaFrameBounds | undefined => perMonitor(() => {
    if (isWindowVisible(hwnd) === 0) return undefined
    if (isIconic(hwnd) !== 0) return undefined
    const rect = { left: 0, top: 0, right: 0, bottom: 0 }
    let ok = false
    if (dwmExtendedFrame !== undefined) {
      try {
        ok = dwmExtendedFrame(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, rect, 16) === 0
      } catch {
        ok = false
      }
    }
    if (!ok) {
      if (getWindowRect(hwnd, rect) === 0) return undefined
    }
    let width = rect.right - rect.left
    let height = rect.bottom - rect.top
    if ((width < 1 || height < 1) && dwmExtendedFrame !== undefined) {
      // DWM can return an empty rectangle for windows mid-transition; retry with the classic rect.
      if (getWindowRect(hwnd, rect) === 0) return undefined
      width = rect.right - rect.left
      height = rect.bottom - rect.top
    }
    if (width < 1 || height < 1) return undefined
    // Minimized windows report a large negative origin; never draw a stray border there.
    if (rect.left <= -30000 || rect.top <= -30000) return undefined
    return { x: rect.left, y: rect.top, width, height }
  })
}
