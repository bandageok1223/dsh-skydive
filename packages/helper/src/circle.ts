/**
 * Circle-to-Ask overlay controller (helper main process).
 *
 * One lazily created, fullscreen, transparent BrowserWindow covers the display
 * under the mouse while the host reports `circle-gesture armed:true` (global Alt
 * held) or while the floating bar's camera button asks for `skydive:circle-open`.
 * The page is fully self-contained: it draws the dim curtain, melts holes along
 * the ice-blue stroke, auto-closes and snaps the loop (free / ellipse / rect),
 * lets the user refine the shape (adjust), runs the short settle animation and
 * reports the integer DIP rectangle, the overlay-local DIP outline polygon, the
 * shape id and phase transitions. 0.9.2: Alt-gesture rounds enter `adjust` after
 * pointerup; releasing Alt then commits the current shape immediately.
 *
 * This module owns the window lifecycle and the ordering guarantees:
 *   - Alt release while drawing cancels the stroke and hides the overlay;
 *   - Alt release while adjusting asks the page to commit the current shape
 *     immediately (the page stays visible until its complete arrives);
 *   - Alt release that arrives late (during confirming or after the capture
 *     request was written) never cancels or duplicates that capture;
 *   - the overlay is hidden BEFORE `lasso-action` is written, so the host's
 *     capture cannot include the dim curtain or the stroke.
 */

import { BrowserWindow, ipcMain, screen } from 'electron'
import { fileURLToPath } from 'node:url'
import type { NativeHandleWindow } from './chrome-windows.ts'
import { denyWindowPermissions } from './overlays.ts'
import {
  buildLassoActionMessage,
  CircleGestureSession,
  readCircleGesture,
  resolveCircleCompletion,
  type CircleDisplay,
  type CircleRendererPhase,
  type DipToScreenRect,
} from './circle-geometry.ts'

export interface CircleDeps {
  /** Same socket writer the helper uses for every other host message. */
  write(message: unknown): void
  locale(): 'zh' | 'en'
}

export interface CircleController {
  /**
   * Show the overlay on the display under the mouse cursor and focus it.
   * `source: 'alt'` (host circle-gesture) enables the adjust step after pointerup
   * and confirms instantly when Alt is released; `'camera'` (default, camera
   * button) confirms directly on pointerup.
   */
  arm(source?: 'alt' | 'camera'): void
  /** Host `circle-gesture armed:false`: cancel an unfinished stroke, commit an adjusted shape, keep a confirmed capture. */
  disarm(): void
  /** The overlay window (if it has been created), for chrome-window exclusion and cloaking. */
  window(): BrowserWindow | undefined
  setLocale(locale: 'zh' | 'en'): void
  /** Handle `circle-gesture`; returns true when the message was consumed. */
  deliver(message: unknown): boolean
  close(): void
}

/** If a confirming overlay never reports completion (renderer crash), hide it after this. */
export const CIRCLE_CONFIRM_WATCHDOG_MS = 2000

const PRELOAD = fileURLToPath(new URL('../circle-preload.cjs', import.meta.url))
const PAGE = fileURLToPath(new URL('../assets/circle.html', import.meta.url))

export function attachCircle(deps: CircleDeps): CircleController {
  const session = new CircleGestureSession()
  let overlay: BrowserWindow | undefined
  let loaded = false
  let loading: Promise<void> | undefined
  let locale: 'zh' | 'en' = deps.locale()
  let display: CircleDisplay = { x: 0, y: 0, width: 1, height: 1, scale: 1 }
  /** The user or host currently wants the overlay visible (survives the page load). */
  let wanted = false
  /** Incremented by every arm/disarm/hide so a stale load callback cannot show the overlay. */
  let armToken = 0
  let pendingDisplay: CircleDisplay = display
  let pendingCursor = { x: 0, y: 0 }
  /** True while this round was opened by the global Alt gesture. */
  let altHeld = false
  let watchdog: ReturnType<typeof setTimeout> | undefined

  function clearWatchdog(): void {
    if (watchdog !== undefined) {
      clearTimeout(watchdog)
      watchdog = undefined
    }
  }

  function startWatchdog(): void {
    clearWatchdog()
    watchdog = setTimeout(() => {
      watchdog = undefined
      if (session.state !== 'confirming' && session.state !== 'adjust') return
      // The page went away mid-settle / after an Alt-release commit: drop the layer.
      hideNow(true)
    }, CIRCLE_CONFIRM_WATCHDOG_MS)
    watchdog.unref?.()
  }

  function fromOverlay(event: unknown): boolean {
    return overlay !== undefined && !overlay.isDestroyed()
      && (event as { sender?: unknown }).sender === overlay.webContents
  }

  function dipConverter(): DipToScreenRect | undefined {
    const convert = screen.dipToScreenRect
    if (typeof convert !== 'function') return undefined
    return (window, rect) => convert.call(screen, window, rect)
  }

  function sendToOverlay(channel: string, payload?: unknown): void {
    if (overlay === undefined || overlay.isDestroyed()) return
    overlay.webContents.send(channel, payload)
  }

  function hideWindow(): void {
    if (overlay !== undefined && !overlay.isDestroyed() && overlay.isVisible()) overlay.hide()
  }

  /** Cancel/hide from the helper side; optionally reset the page's stroke state. */
  function hideNow(resetPage: boolean): void {
    clearWatchdog()
    wanted = false
    armToken += 1
    altHeld = false
    session.forceHide()
    if (resetPage) sendToOverlay('skydive:circle-disarm')
    hideWindow()
  }

  function createOverlay(): BrowserWindow {
    const created = new BrowserWindow({
      title: 'Skydive Circle',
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
      focusable: true,
      show: false,
      hasShadow: false,
      backgroundColor: '#00000000',
      roundedCorners: false,
      ...process.platform === 'win32' ? { thickFrame: false } : {},
      ...process.platform === 'darwin' ? { type: 'panel' as const } : {},
      webPreferences: {
        preload: PRELOAD,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    })
    denyWindowPermissions(created)
    created.setAlwaysOnTop(true, 'screen-saver')
    if (process.platform === 'darwin') {
      created.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    }
    created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    created.webContents.on('will-navigate', (event) => { event.preventDefault() })
    created.webContents.on('context-menu', (event) => { event.preventDefault() })
    created.on('closed', () => {
      if (overlay !== created) return
      overlay = undefined
      loaded = false
      loading = undefined
      clearWatchdog()
      wanted = false
      altHeld = false
      session.forceHide()
    })
    overlay = created
    loaded = false
    loading = created.loadFile(PAGE).then(() => {
      if (overlay === created) loaded = true
    }).catch((error: unknown) => {
      console.error(`dsh-skydive helper: circle overlay did not load: ${error instanceof Error ? error.message : String(error)}`)
      if (overlay === created) {
        loading = undefined
        wanted = false
        session.forceHide()
      }
    })
    return created
  }

  function arm(source: 'alt' | 'camera' = 'camera'): void {
    // A second arm while a stroke is in flight, being refined or settling is
    // already answered: never reset an existing stroke or adjustment box.
    if (session.state === 'drawing' || session.state === 'adjust' || session.state === 'confirming') return
    if (session.state === 'armed' && overlay !== undefined && !overlay.isDestroyed() && overlay.isVisible()) {
      overlay.focus()
      return
    }
    altHeld = source === 'alt'
    const cursor = screen.getCursorScreenPoint()
    const target = screen.getDisplayNearestPoint({ x: Math.round(cursor.x), y: Math.round(cursor.y) })
    const bounds = target.bounds
    const nextDisplay: CircleDisplay = {
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      scale: target.scaleFactor,
    }
    wanted = true
    armToken += 1
    const token = armToken
    pendingDisplay = nextDisplay
    pendingCursor = { x: cursor.x - bounds.x, y: cursor.y - bounds.y }
    let created = overlay
    if (created === undefined || created.isDestroyed()) created = createOverlay()
    const reveal = (): void => {
      if (!wanted || token !== armToken) return
      const active = overlay
      if (active === undefined || active.isDestroyed()) return
      session.arm()
      display = pendingDisplay
      active.setBounds({ x: display.x, y: display.y, width: display.width, height: display.height })
      active.setAlwaysOnTop(true, 'screen-saver')
      if (process.platform === 'darwin') {
        active.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
      }
      // The page receives display/cursor with the arm signal so the very first frame
      // already shows the crosshair at the OS pointer.
      active.webContents.send('skydive:circle-arm', {
        display,
        cursor: { x: pendingCursor.x, y: pendingCursor.y },
        locale,
        alt: altHeld,
      })
      active.show()
      active.focus()
    }
    if (loaded) reveal()
    else if (loading !== undefined) void loading.then(reveal)
  }

  function disarm(): void {
    altHeld = false
    const result = session.disarm()
    if (result.commit) {
      // Alt released while refining: stay visible and ask the page to confirm the
      // current shape immediately (fast "circle then speak" path).
      startWatchdog()
      sendToOverlay('skydive:circle-commit', { reason: 'alt-up' })
      return
    }
    wanted = false
    if (result.state === 'confirming' || result.state === 'sent') {
      // Late Alt release: the pointer was already lifted on a valid stroke, or the
      // capture request is already with the host. Keep hidden and leave it alone.
      return
    }
    armToken += 1
    clearWatchdog()
    if (!result.hide) return
    if (result.reset) sendToOverlay('skydive:circle-disarm')
    hideWindow()
  }

  const onComplete = (event: unknown, payload: unknown): void => {
    if (!fromOverlay(event)) return
    if (session.state === 'sent') return
    const resolved = resolveCircleCompletion(payload, display)
    if (resolved === undefined) {
      hideNow(true)
      return
    }
    clearWatchdog()
    if (!session.complete()) return
    wanted = false
    armToken += 1
    // Hide first: the host captures as soon as lasso-action reaches it, and the dim
    // curtain, holes and stroke must not appear in that screenshot.
    hideWindow()
    deps.write(buildLassoActionMessage(resolved.rect, display, dipConverter(), process.platform, resolved.polygon, resolved.shape))
  }

  const onPhase = (event: unknown, phase: unknown): void => {
    if (!fromOverlay(event)) return
    if (phase !== 'idle' && phase !== 'drawing' && phase !== 'adjust' && phase !== 'confirming') return
    const active = overlay
    if (active === undefined || active.isDestroyed() || !active.isVisible()) return
    const before = session.state
    if (before === 'sent' || before === 'hidden') return
    const next = session.reportPhase(phase as CircleRendererPhase)
    if (next === 'confirming') {
      if (before !== 'confirming') startWatchdog()
    } else {
      clearWatchdog()
    }
  }

  const onCancel = (event: unknown): void => {
    if (!fromOverlay(event)) return
    if (!session.cancelRequest()) return
    hideNow(false)
  }

  const onHide = (event: unknown): void => {
    if (!fromOverlay(event)) return
    if (session.state === 'sent') {
      hideWindow()
      return
    }
    if (session.hideRequest()) hideNow(false)
  }

  ipcMain.on('skydive:circle-complete', onComplete)
  ipcMain.on('skydive:circle-phase', onPhase)
  ipcMain.on('skydive:circle-cancel', onCancel)
  ipcMain.on('skydive:circle-hide', onHide)

  return {
    arm,
    disarm,
    window(): BrowserWindow | undefined {
      return overlay !== undefined && !overlay.isDestroyed() ? overlay : undefined
    },
    setLocale(next: 'zh' | 'en'): void {
      locale = next
      sendToOverlay('skydive:circle-appearance', { locale })
    },
    deliver(message: unknown): boolean {
      const armed = readCircleGesture(message)
      if (armed === undefined) return false
      if (armed) arm('alt')
      else disarm()
      return true
    },
    close(): void {
      clearWatchdog()
      ipcMain.removeListener('skydive:circle-complete', onComplete)
      ipcMain.removeListener('skydive:circle-phase', onPhase)
      ipcMain.removeListener('skydive:circle-cancel', onCancel)
      ipcMain.removeListener('skydive:circle-hide', onHide)
      if (overlay !== undefined && !overlay.isDestroyed()) overlay.destroy()
      overlay = undefined
    },
  }
}

/** Re-exported for overlays.ts' chrome-window list typing; the overlay is a normal native window. */
export type CircleChromeWindow = NativeHandleWindow
