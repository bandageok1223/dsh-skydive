/**
 * Selection toolbar, observation frame, and the Skydive guide annotation layer.
 * Agent chrome rests captureable; the refcounted cloak below lifts it out of
 * captures while a Computer Use capture or HID interval is active.
 */

import { BrowserWindow, ipcMain, screen } from 'electron'
import { fileURLToPath } from 'node:url'
import type { NativeHandleWindow } from './chrome-windows.ts'
import { createAgentCloak, scheduleCloakAck } from './cloak.ts'
import { attachCircle } from './circle.ts'
import { attachLasso, type LassoDisplay } from './lasso.ts'
import type { Point } from './lasso-geometry.ts'
import {
  observationFrameCssScript,
  observationFramePlacement,
  observationFrameStateScript,
  pointInRect,
  SELECTION_TOOLBAR_SIZE,
  selectionToolbarBounds,
  selectionToolbarMenuLayout,
  type OverlayRect,
} from './overlay-geometry.ts'

interface OverlayDeps {
  ball: () => BrowserWindow | undefined
  write: (message: unknown) => void
  /** Lets the main helper coordinate agent-input click-through with hover hit-testing. */
  setBallClickThrough?: (clickThrough: boolean) => void
}

/** Resolved appearance state mirrored onto the overlay pages. */
export interface OverlayAppearance {
  dark: boolean
  locale: 'zh' | 'en'
  satellite: { skin: 'classic' | 'glass' | 'theme' | 'avatar'; length: number; avatarSrc: string }
}

/** Skydive display settings published by the host's chrome message. */
export interface OverlayDisplay {
  annotationDurationMs: number
  observationFrameEnabled: boolean
}

export function denyWindowPermissions(created: BrowserWindow): void {
  created.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => {
    callback(false)
  })
}

export async function attachOverlays(deps: OverlayDeps): Promise<{
  appearance(payload: OverlayAppearance): void
  deliver(message: unknown): boolean
  /** Toolbar, observation frame, guide layer, and lasso chrome, for the host's capture exclusion list. */
  chromeWindows(): readonly (NativeHandleWindow | undefined)[]
  lassoStart(point: Point, display: LassoDisplay): void
  lassoPoint(point: Point): void
  lassoEnd(): void
  lassoCancel(): void
  /** Circle-to-Ask: arm the full-screen circle overlay without an Alt chord (camera button). */
  circleArm(): void
  setDisplay(display: OverlayDisplay): void
  clearAnnotation(): boolean
  markStoppedFrame(): void
}> {
  // Declared before anything that reads it: attachCircle() snapshots deps.locale() during
  // construction, so a later `let language` would sit in its temporal dead zone and make the
  // whole overlay bundle fail to attach (0.9.0 regression: Alt circle layer never appeared).
  let language: 'zh' | 'en' = 'zh'
  const preload = fileURLToPath(new URL('../selection-preload.cjs', import.meta.url))
  const toolbar = openToolbar(preload)
  const frame = openFrame()
  const guide = openGuide()
  const lasso = await attachLasso({
    write: deps.write,
    sendToBall: (channel, payload) => {
      const ball = deps.ball()
      if (ball && !ball.isDestroyed()) {
        ball.webContents.send(channel, payload)
        if (channel === 'skydive:lasso-attach') {
          // A chip is about to appear in the floating bar: make sure it is visible
          // and focused so the user can immediately type an instruction with it.
          if (!ball.isVisible()) ball.show()
          ball.focus()
        }
      }
    },
  })
  // Circle-to-Ask overlay (lazily created on first arm). It shares the host
  // socket writer and the mirrored UI language.
  const circle = attachCircle({ write: deps.write, locale: () => language })
  let barOrigin = { x: 0, y: 0 }
  /** Whether the bar was placed under the selection (as opposed to flipped above it). */
  let barBelowSelection = true
  let display: OverlayDisplay = { annotationDurationMs: 5000, observationFrameEnabled: true }
  let annotationVisible = false
  let guideHideTimer: ReturnType<typeof setTimeout> | undefined
  /** Last annotation payload, resent if the guide page finishes loading late. */
  let pendingAnnotation: { items: unknown[]; durationMs: number } | undefined

  toolbar.webContents.on('did-finish-load', () => {
    toolbar.webContents.send('skydive:selection-state', { language })
  })
  guide.webContents.on('did-finish-load', () => {
    if (pendingAnnotation !== undefined && !guide.isDestroyed()) {
      guide.webContents.send('guide:annotation', pendingAnnotation)
    }
  })

  ipcMain.handle('skydive:selection-size', (event, size) => {
    if (!fromWindow(event, toolbar) || !isSize(size) || toolbar.isDestroyed()) return {}
    const work = workAreaOf(barOrigin)
    // The helper owns this geometry: it is the only side that knows where the screen edges are
    // and which side of the selection the bar was placed on. It hands back the window plus
    // where each box sits inside it, so the page never has to guess with CSS.
    const layout = selectionToolbarMenuLayout(barOrigin, size, work, barBelowSelection)
    toolbar.setBounds(layout.window)
    return layout
  })

  ipcMain.on('skydive:selection-action', (event, payload) => {
    if (!fromWindow(event, toolbar)) return
    if (typeof payload !== 'object' || payload === null) return
    const record = payload as { action?: unknown; language?: unknown }
    if (record.action !== 'search' && record.action !== 'translate'
      && record.action !== 'send' && record.action !== 'language') {
      return
    }
    deps.write({
      type: 'selection-action',
      action: record.action,
      ...record.language === 'zh' || record.language === 'en' ? { language: record.language } : {},
    })
  })

  await Promise.all([
    toolbar.loadFile(fileURLToPath(new URL('../assets/selection-toolbar.html', import.meta.url))),
    frame.loadFile(fileURLToPath(new URL('../assets/observation-frame.html', import.meta.url))),
    guide.loadFile(fileURLToPath(new URL('../assets/guide.html', import.meta.url))),
  ])

  function ack(id: unknown): void {
    if (typeof id === 'string') deps.write({ type: 'overlay-ack', id })
  }

  function hideToolbar(): void {
    if (!toolbar.isDestroyed() && toolbar.isVisible()) toolbar.hide()
  }

  function cancelGuideHide(): void {
    if (guideHideTimer !== undefined) {
      clearTimeout(guideHideTimer)
      guideHideTimer = undefined
    }
  }

  /** Hide the guide layer and forget its payload; the page fades out through its own timer. */
  function clearAnnotation(): boolean {
    cancelGuideHide()
    const wasVisible = annotationVisible
    annotationVisible = false
    pendingAnnotation = undefined
    if (!guide.isDestroyed()) {
      guide.webContents.send('guide:clear')
      if (guide.isVisible()) guide.hide()
    }
    return wasVisible
  }

  /**
   * Show one annotation payload on the full-screen click-through guide layer.
   * Duration defaults to the host's annotationDurationMs and is clamped to the
   * helper's own 500–60000 ms sanity range (the host already clamps to 500–60000).
   */
  function showAnnotation(record: { items?: unknown; durationMs?: unknown }): void {
    const items = Array.isArray(record.items) ? record.items.slice(0, 64) : []
    if (items.length === 0) {
      clearAnnotation()
      return
    }
    const requested = typeof record.durationMs === 'number' && Number.isFinite(record.durationMs)
      ? Math.min(60000, Math.max(500, Math.round(record.durationMs)))
      : display.annotationDurationMs
    const payload = { items, durationMs: requested }
    pendingAnnotation = payload
    annotationVisible = true
    cancelGuideHide()
    if (guide.isDestroyed()) return
    const work = primaryWorkArea()
    guide.setBounds({ x: work.x, y: work.y, width: work.width, height: work.height })
    if (!guide.isVisible()) guide.showInactive()
    guide.webContents.send('guide:annotation', payload)
    // The page fades itself out at durationMs; hide the transparent window shortly after.
    guideHideTimer = setTimeout(() => {
      guideHideTimer = undefined
      pendingAnnotation = undefined
      annotationVisible = false
      if (!guide.isDestroyed() && guide.isVisible()) guide.hide()
    }, requested + 450)
    guideHideTimer.unref?.()
  }

  function markStoppedFrame(): void {
    if (frame.isDestroyed() || !frame.isVisible()) return
    void frame.webContents.executeJavaScript(observationFrameStateScript({ stopped: true })).catch(() => {
      // The next observation-frame message replaces the state.
    })
  }

  /**
   * The refcounted cloak from ./cloak.ts. Chrome windows rest captureable; each
   * `overlay-capture`/`overlay-input` interval lifts them out of screen captures,
   * and the observation frame keeps its Windows resting protection (it stays
   * visible around the observed region between captures).
   */
  const cloak = createAgentCloak(
    [
      { window: () => deps.ball(), resting: false },
      { window: () => toolbar, resting: false },
      { window: () => frame, resting: process.platform === 'win32' },
      { window: () => guide, resting: process.platform === 'win32' },
      { window: () => circle.window(), resting: false },
      ...lasso.cloakWindows().map((entry) => ({ window: entry.window, resting: false })),
    ],
    () => deps.ball(),
    (ball, clickThrough) => {
      if (deps.setBallClickThrough) {
        deps.setBallClickThrough(clickThrough)
        return
      }
      if (clickThrough) ball.setIgnoreMouseEvents(true, { forward: false })
      else ball.setIgnoreMouseEvents(false)
    },
  )

  function raiseChrome(): void {
    if (!frame.isDestroyed()) frame.setAlwaysOnTop(true, 'floating')
    if (!guide.isDestroyed()) guide.setAlwaysOnTop(true, 'screen-saver')
    if (!toolbar.isDestroyed()) toolbar.setAlwaysOnTop(true, 'screen-saver')
    const ball = deps.ball()
    if (ball && !ball.isDestroyed()) ball.setAlwaysOnTop(true, 'screen-saver')
  }

  function applyDisplay(): void {
    if (!display.observationFrameEnabled && !frame.isDestroyed() && frame.isVisible()) frame.hide()
  }

  return {
    /** Mirror the ball's theme and UI language onto the selection toolbar and lasso chrome. */
    appearance(payload: OverlayAppearance): void {
      if (!toolbar.isDestroyed()) toolbar.webContents.send('skydive:appearance', payload)
      lasso.appearance(payload)
      circle.setLocale(payload.locale)
    },
    chromeWindows(): readonly (NativeHandleWindow | undefined)[] {
      return [toolbar, frame, guide, circle.window(), ...lasso.chromeWindows()]
    },
    lassoStart(point, target) {
      lasso.start(point, target)
    },
    lassoPoint(point) {
      lasso.addPoint(point)
    },
    lassoEnd() {
      lasso.end()
    },
    lassoCancel() {
      lasso.cancel()
    },
    circleArm(): void {
      circle.arm()
    },
    setDisplay(next: OverlayDisplay): void {
      display = {
        annotationDurationMs: Number.isFinite(next.annotationDurationMs) && next.annotationDurationMs > 0
          ? Math.min(30000, Math.max(1000, Math.round(next.annotationDurationMs)))
          : 5000,
        observationFrameEnabled: next.observationFrameEnabled !== false,
      }
      applyDisplay()
    },
    clearAnnotation,
    markStoppedFrame,
    deliver(message: unknown): boolean {
      if (typeof message !== 'object' || message === null) return false
      // Circle-to-Ask: host global-Alt gesture and the camera-button flow share one overlay.
      if (circle.deliver(message)) return true
      if (lasso.deliver(message)) return true
      const record = message as {
        type?: unknown
        id?: unknown
        text?: unknown
        x?: unknown
        y?: unknown
        language?: unknown
        active?: unknown
        bounds?: unknown
        label?: unknown
        title?: unknown
        items?: unknown
        durationMs?: unknown
      }
      if (record.type === 'annotation') {
        showAnnotation(record)
        return true
      }
      if (record.type === 'annotation-clear') {
        clearAnnotation()
        return true
      }
      if (record.type === 'selection') {
        if (typeof record.x !== 'number' || typeof record.y !== 'number') return true
        language = record.language === 'en' ? 'en' : 'zh'
        // A rectangle anchors the bar clear of the selected text; without one the pointer
        // point stands in, which is what a platform with no range geometry can offer.
        const rect = readRect(record.bounds)
        const anchor = rect === undefined
          ? { x: record.x, y: record.y }
          : { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
        const work = workAreaOf({ x: record.x, y: record.y })
        const bounds = selectionToolbarBounds(anchor, SELECTION_TOOLBAR_SIZE, work)
        barOrigin = { x: bounds.x, y: bounds.y }
        // The bar hangs below the rectangle's bottom edge, or above its top edge when the
        // screen runs out. Remembering which keeps the language menu out of the selection.
        // Without a rectangle the anchor point stands in for both edges, so compare against
        // it directly — `rect.y + rect.height` would compare against a made-up bottom.
        barBelowSelection = rect === undefined
          ? bounds.y >= record.y
          : bounds.y >= rect.y + rect.height
        if (!toolbar.isDestroyed()) {
          toolbar.setBounds(bounds)
          toolbar.showInactive()
          toolbar.webContents.send('skydive:selection-state', { language })
          raiseChrome()
        }
        return true
      }
      if (record.type === 'selection-hide') {
        hideToolbar()
        return true
      }
      if (record.type === 'selection-pointer') {
        if (typeof record.x !== 'number' || typeof record.y !== 'number') return true
        if (toolbar.isDestroyed() || !toolbar.isVisible() || !pointInRect({ x: record.x, y: record.y }, toolbar.getBounds())) {
          hideToolbar()
        }
        return true
      }
      if (record.type === 'selection-language') {
        language = record.language === 'en' ? 'en' : 'zh'
        if (!toolbar.isDestroyed()) toolbar.webContents.send('skydive:selection-state', { language })
        return true
      }
      if (record.type === 'selection-attach') {
        const ball = deps.ball()
        if (ball && !ball.isDestroyed() && typeof record.text === 'string') {
          ball.webContents.send('skydive:attach', record.text)
          ball.showInactive()
        }
        hideToolbar()
        return true
      }
      if (record.type === 'overlay-capture') {
        if (record.active === false) cloak.end('capture')
        else cloak.begin('capture')
        ack(record.id)
        return true
      }
      if (record.type === 'overlay-input') {
        const begin = record.active === true
        if (begin) hideToolbar()
        if (begin) cloak.begin('input')
        else cloak.end('input')
        // The input-begin ack doubles as the host's green light for posted HID
        // events; hold it until WindowServer has committed the click-through.
        scheduleCloakAck(() => ack(record.id), 'input', begin ? 'begin' : 'end')
        return true
      }
      if (record.type === 'observation-frame') {
        showFrame(frame, record.bounds, record.title)
        raiseChrome()
        ack(record.id)
        return true
      }
      return false
    },
  }

  function showFrame(target: BrowserWindow, bounds: unknown, title?: unknown): void {
    if (target.isDestroyed()) return
    const region = readRect(bounds)
    if (region === undefined || !display.observationFrameEnabled) {
      target.hide()
      return
    }
    const dip = toDip(region)
    const work = workAreaOf({ x: dip.x + dip.width / 2, y: dip.y + dip.height / 2 })
    const placement = observationFramePlacement(dip, work)
    target.setBounds(placement.bounds)
    const script = `${observationFrameCssScript(placement.glow, placement.stroke)};${observationFrameStateScript({ title, stopped: false })}`
    void target.webContents.executeJavaScript(script).catch(() => {
      // The next show replaces the padding.
    })
    target.showInactive()
  }
}

function toDip(region: OverlayRect): OverlayRect {
  if (process.platform !== 'win32') return region
  const dip = screen.screenToDipRect(null, {
    x: Math.round(region.x),
    y: Math.round(region.y),
    width: Math.round(region.width),
    height: Math.round(region.height),
  })
  return { x: dip.x, y: dip.y, width: dip.width, height: dip.height }
}

function workAreaOf(point: { readonly x: number; readonly y: number }): OverlayRect {
  const area = screen.getDisplayNearestPoint({ x: Math.round(point.x), y: Math.round(point.y) }).workArea
  return { x: area.x, y: area.y, width: area.width, height: area.height }
}

function primaryWorkArea(): OverlayRect {
  const area = screen.getPrimaryDisplay().workArea
  return { x: area.x, y: area.y, width: area.width, height: area.height }
}

function readRect(value: unknown): OverlayRect | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as { x?: unknown; y?: unknown; width?: unknown; height?: unknown }
  if (typeof record.x !== 'number' || typeof record.y !== 'number'
    || typeof record.width !== 'number' || typeof record.height !== 'number') {
    return undefined
  }
  if (![record.x, record.y, record.width, record.height].every(Number.isFinite)) return undefined
  if (record.width < 1 || record.height < 1) return undefined
  return { x: record.x, y: record.y, width: record.width, height: record.height }
}

function fromWindow(event: unknown, target: BrowserWindow): boolean {
  if (target.isDestroyed()) return false
  const sender = (event as { sender?: BrowserWindow['webContents'] }).sender
  return sender === target.webContents
}

function isSize(value: unknown): value is { width: number; height: number } {
  if (typeof value !== 'object' || value === null) return false
  const size = value as { width?: unknown; height?: unknown }
  return typeof size.width === 'number' && typeof size.height === 'number'
    && Number.isFinite(size.width) && Number.isFinite(size.height)
    && size.width > 0 && size.height > 0 && size.width < 2000 && size.height < 2000
}

function openToolbar(preload: string): BrowserWindow {
  const created = new BrowserWindow({
    width: SELECTION_TOOLBAR_SIZE.width,
    height: SELECTION_TOOLBAR_SIZE.height,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: false,
    show: false,
    hasShadow: true,
    backgroundColor: '#00000000',
    roundedCorners: false,
    ...process.platform === 'darwin' ? { type: 'panel' as const } : {},
    webPreferences: {
      preload,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  protect(created, 'screen-saver')
  denyWindowPermissions(created)
  return created
}

function openFrame(): BrowserWindow {
  const created = new BrowserWindow({
    width: 32,
    height: 32,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: false,
    show: false,
    hasShadow: false,
    backgroundColor: '#00000000',
    roundedCorners: false,
    ...process.platform === 'darwin' ? { type: 'panel' as const } : {},
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  protect(created, 'floating')
  // The frame stays visible around the observed region between captures; on Windows it
  // rests out of captures (WDA_EXCLUDEFROMCAPTURE), matching the original observation frame.
  if (process.platform === 'win32') created.setContentProtection(true)
  denyWindowPermissions(created)
  created.setIgnoreMouseEvents(true, { forward: true })
  return created
}

/**
 * Full-screen transparent, click-through guide annotation layer. It covers the
 * primary display's work area; coordinates arrive as 0–1000 ratios of that area.
 */
function openGuide(): BrowserWindow {
  const created = new BrowserWindow({
    width: 32,
    height: 32,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: false,
    show: false,
    hasShadow: false,
    backgroundColor: '#00000000',
    roundedCorners: false,
    ...process.platform === 'darwin' ? { type: 'panel' as const } : {},
    webPreferences: {
      preload: fileURLToPath(new URL('../assets/guide-preload.cjs', import.meta.url)),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  protect(created, 'screen-saver')
  // Annotations guide the user; they must not leak into the agent's own screenshots.
  if (process.platform === 'win32') created.setContentProtection(true)
  denyWindowPermissions(created)
  created.setIgnoreMouseEvents(true, { forward: true })
  return created
}

function protect(created: BrowserWindow, level: 'screen-saver' | 'floating'): void {
  // 内容保护由 cloak.ts 按 capture/input 区间动态开关；平时保持可截图/可录屏。
  created.setAlwaysOnTop(true, level)
  if (process.platform === 'darwin') {
    created.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
  }
  created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  created.webContents.on('will-navigate', (event) => {
    event.preventDefault()
  })
}
