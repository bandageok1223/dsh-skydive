/**
 * Floating ball window. The official dsh process owns the session; this process only draws and forwards one socket.
 */

import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, screen, shell } from 'electron'
import { request as httpRequest } from 'node:http'
import { createConnection, type Socket } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MAX_AVATAR_RESPONSE_BYTES, readAvatarChoice, type AvatarChoice } from './avatar.ts'
import { collectChromeWindowIds, type NativeHandleWindow } from './chrome-windows.ts'
import { DOCK_STORE_NAME, readStoredDock, writeStoredDock } from './dock-store.ts'
import {
  collapsedLayout,
  easeOutCubic,
  FloatingPlacement,
  initialWindowBounds,
  normalizeAnnotationDurationMs,
  normalizeIndicatorSize,
  SNAP_DURATION_MS,
  type IndicatorLayout,
  type IndicatorSize,
} from './geometry.ts'
import { contextMenuTemplate } from './menu.ts'
import { attachOverlays, denyWindowPermissions } from './overlays.ts'
import { type MenuCatalog, type MenuSelection } from './model-menu.ts'

const socketAddress = process.env.DSH_SKYDIVE_SOCKET ?? ''
const token = process.env.DSH_SKYDIVE_TOKEN ?? ''
const webPort = process.env.DSH_SKYDIVE_WEB_PORT ?? ''

/** Theme preference as stored by the official ui-theme settings section. */
type ThemeSource = 'light' | 'dark' | 'system'

type LassoSkin = 'classic' | 'glass' | 'theme' | 'avatar'
type LassoPosition =
  | 'top-left'
  | 'top'
  | 'top-right'
  | 'left'
  | 'right'
  | 'bottom-left'
  | 'bottom'
  | 'bottom-right'

interface LassoBallState {
  readonly skin: LassoSkin
  readonly position: LassoPosition
  readonly length: number
  readonly balance: boolean
}

const LASSO_SKINS: readonly LassoSkin[] = ['classic', 'glass', 'theme', 'avatar']
const LASSO_POSITIONS: readonly LassoPosition[] = [
  'top-left',
  'top',
  'top-right',
  'left',
  'right',
  'bottom-left',
  'bottom',
  'bottom-right',
]
const LASSO_MIN_LENGTH = 26
const LASSO_MAX_LENGTH = 56
const DEFAULT_LASSO_BALL: LassoBallState = {
  skin: 'classic',
  position: 'bottom',
  length: LASSO_MIN_LENGTH,
  balance: true,
}
const DEFAULT_AVATAR = 'deepseek-whale.svg'

interface Appearance {
  theme?: ThemeSource
  locale?: string
}

interface ChromeState {
  overlay: MenuSelection
  background: MenuSelection
  selectionEnabled: boolean
  lassoEnabled: boolean
  lassoBall: LassoBallState
  /** Recharge balance for the satellite; null until the account widget has read one. */
  lassoBalance: { readonly text: string | null; readonly state: string }
  millifractionEnabled: boolean
  openMain: boolean
  catalog: MenuCatalog
  /** Newer published version the host found, or null when there is nothing to install. */
  update: string | null
  /** Skydive settings published by the host's chrome message. */
  indicatorSize: IndicatorSize
  annotationDurationMs: number
  observationFrameEnabled: boolean
}

/**
 * Until the host publishes chrome the menu must not tick a model the profile never
 * chose: the host resolves both tracks, including following the main window.
 */
const noSelection: MenuSelection = { provider: '', model: '' }

let chrome: ChromeState = {
  overlay: noSelection,
  background: noSelection,
  // The toolbar ships on; the host's first publish corrects this either way.
  selectionEnabled: true,
  lassoEnabled: true,
  lassoBall: DEFAULT_LASSO_BALL,
  lassoBalance: { text: null, state: 'unavailable' },
  millifractionEnabled: false,
  openMain: false,
  catalog: { groups: [] },
  update: null,
  indicatorSize: 48,
  annotationDurationMs: 5000,
  observationFrameEnabled: true,
}
let avatarToken = 0
/** The avatar src the page is showing, reused by the lasso follower's avatar skin. */
let lastAvatarSrc = ''
// Raw preferences as stored; `theme` resolves through nativeTheme, an absent
// locale falls back to the system languages.
let appearance: Appearance = readAppearanceEnv()

process.title = 'dsh-skydive-helper'

if (!socketAddress || !token) {
  console.error('dsh-skydive helper: socket environment is missing')
  process.exit(1)
}

if (process.platform === 'darwin') app.setActivationPolicy?.('accessory')

let win: BrowserWindow | undefined
/** The interconnect window. Unlike the ball it is an ordinary framed, resizable window. */
let meshWin: BrowserWindow | undefined
/** Session to select once the interconnect page can take it (bookmark click). */
/**
 * A pending instruction for the Mesh window: either a bookmark target (open
 * that session) or a view request (`audit` from the settings card). Kept until
 * the page can receive it.
 */
type MeshOpenRequest =
  | { readonly nodeId: string; readonly sessionId: string }
  | { readonly view: 'audit' }

let meshOpenTarget: MeshOpenRequest | undefined
let tccWait: ((status: unknown) => void) | undefined
let overlays: {
  appearance(payload: {
    dark: boolean
    locale: 'zh' | 'en'
    satellite: { skin: LassoSkin; length: number; avatarSrc: string }
  }): void
  deliver(message: unknown): boolean
  chromeWindows(): readonly (NativeHandleWindow | undefined)[]
  lassoStart(point: { x: number; y: number }, display: { x: number; y: number; width: number; height: number; scale: number }): void
  lassoPoint(point: { x: number; y: number }): void
  lassoEnd(): void
  lassoCancel(): void
  /** Circle-to-Ask: show and focus the circle overlay on the display under the cursor. */
  circleArm(): void
  /** Skydive settings mirrored from chrome: annotation default duration and frame toggle. */
  setDisplay(display: { annotationDurationMs: number; observationFrameEnabled: boolean }): void
  /** Clear the guide annotation layer immediately; true when something was visible. */
  clearAnnotation(): boolean
  /** Turn the observation frame's status dot red after a stop request. */
  markStoppedFrame(): void
} | undefined
let placement: FloatingPlacement | undefined
/** Cancel the native-window glide when a new drag or layout command takes ownership. */
let cancelPlacementSnap: (() => void) | undefined
/** Latest renderer hit regions (window-relative CSS/DIP rectangles) and pointer-capture hold. */
let ballHitRegions: { x: number, y: number, width: number, height: number }[] = []
let ballHitHold = false
/** Is the OS cursor currently inside one of the renderer's visible interactive regions? */
let ballHoverInteractive = false
/** True while official CUA input is being injected and the ball must ignore the mouse. */
let ballAgentInputCloak = false
let live: Socket | undefined
let quitting = false
let buffer = ''
/** Last bookmark payload, re-sent when the page reloads without a socket reconnect. */
let lastAgentItems: unknown[] = []
/**
 * The page reports its pin as it loads, which can happen before this process has the host
 * socket. Keep the last value and send it on connect so the host never keeps a stale pin.
 */
let lastPinned: boolean | undefined

app.on('before-quit', () => {
  quitting = true
  cancelPlacementSnap?.()
  live?.destroy()
})

/**
 * Native-window adapter for FloatingPlacement. Ordinary layout updates commit at
 * once; a released drag uses snapBounds to glide x/y/size with easeOutCubic. The
 * renderer transitions the mark's stage-relative left over the same duration and
 * curve, so the two motions add up to a single screen-space glide without a jump.
 */
function animatedPlacementWindow(target: BrowserWindow) {
  let timer: ReturnType<typeof setInterval> | undefined
  const cancel = (): void => {
    if (timer !== undefined) clearInterval(timer)
    timer = undefined
  }
  cancelPlacementSnap = cancel
  return {
    getBounds: () => target.getBounds(),
    setBounds(bounds: { x: number; y: number; width: number; height: number }): void {
      cancel()
      target.setBounds(bounds)
    },
    snapBounds(bounds: { x: number; y: number; width: number; height: number }): void {
      cancel()
      if (target.isDestroyed()) return
      const from = target.getBounds()
      if (from.x === bounds.x && from.y === bounds.y && from.width === bounds.width && from.height === bounds.height) {
        target.setBounds(bounds)
        return
      }
      const started = Date.now()
      const step = (): void => {
        if (target.isDestroyed()) {
          cancel()
          return
        }
        const progress = Math.min(1, (Date.now() - started) / SNAP_DURATION_MS)
        if (progress >= 1) {
          cancel()
          target.setBounds(bounds)
          return
        }
        const eased = easeOutCubic(progress)
        target.setBounds({
          x: Math.round(from.x + (bounds.x - from.x) * eased),
          y: Math.round(from.y + (bounds.y - from.y) * eased),
          width: Math.round(from.width + (bounds.width - from.width) * eased),
          height: Math.round(from.height + (bounds.height - from.height) * eased),
        })
      }
      step()
      timer = setInterval(step, 16)
      timer.unref?.()
    },
  }
}
app.on('window-all-closed', () => {
  app.quit()
})

void app.whenReady().then(async () => {
  if (process.platform === 'darwin') app.dock?.hide()
  win = openWindow()
  startBallHoverPolling()
  try {
    overlays = await attachOverlays({
      ball: () => win,
      write,
      setBallClickThrough: (clickThrough) => {
        ballAgentInputCloak = clickThrough
        // Never re-enable from stale hover while input is injected. After the cloak ends,
        // the poll immediately re-tests the real cursor against the latest regions.
        ballHoverInteractive = false
        syncBallMouse()
        if (!clickThrough) refreshBallHover()
      },
    })
    overlays.setDisplay({
      annotationDurationMs: chrome.annotationDurationMs,
      observationFrameEnabled: chrome.observationFrameEnabled,
    })
  } catch (error) {
    console.error(`dsh-skydive helper: overlays did not open: ${error instanceof Error ? error.message : String(error)}`)
  }
  const dockFile = (() => {
    const dir = app.getPath?.('userData')
    return dir ? join(dir, DOCK_STORE_NAME) : undefined
  })()
  placement = new FloatingPlacement(animatedPlacementWindow(win), (point) => {
    const display = screen.getDisplayNearestPoint({ x: Math.round(point.x), y: Math.round(point.y) })
    return { bounds: display.bounds, workArea: display.workArea }
  }, (dock) => {
    if (dockFile) writeStoredDock(dockFile, dock)
  })
  if (dockFile) placement.restoreDock(readStoredDock(dockFile))
  if (chrome.indicatorSize !== 48) placement.setIndicatorSize(chrome.indicatorSize)
  win.webContents.on('did-finish-load', () => {
    if (win && !win.isVisible()) win.showInactive()
    // The page may have loaded after the last appearance or bookmark change.
    pushAppearance()
    if (win && !win.isDestroyed()) {
      win.webContents.send('skydive:lasso-enabled', chrome.lassoEnabled)
      sendLassoSatellite()
      // A fresh page starts from collapsed CSS defaults while the window keeps whatever
      // geometry the main process last applied: push the real layout once.
      win.webContents.send('skydive:expand-state', currentLayout())
      if (lastAgentItems.length > 0) win.webContents.send('skydive:agents', lastAgentItems)
    }
  })
  // OS scheme flips ride through while the theme preference is `system`.
  nativeTheme.on('updated', () => { pushAppearance() })
  applyAppearance()
  await win.loadFile(fileURLToPath(new URL('../assets/floating.html', import.meta.url)))
  connect(0)
})

ipcMain.handle('skydive:expand', (event, expanded, height) => {
  if (!fromBall(event) || !placement || typeof expanded !== 'boolean') {
    return currentLayout()
  }
  const next = placement.setExpanded(expanded, typeof height === 'number' && Number.isFinite(height) ? height : undefined)
  if (win && !win.isDestroyed()) {
    win.setFocusable(next.expanded)
    if (next.expanded && win.isVisible()) win.focus()
  }
  return next
})

/** Hover capsule on the top-center indicator. Ignored while the panel is open. */
ipcMain.handle('skydive:hover', (event, pill) => {
  if (!fromBall(event) || !placement) return currentLayout()
  return placement.setPill(pill === true)
})

/** The page's own geometry sync: returns the layout the main process actually applied. */
ipcMain.handle('skydive:layout', (event) => {
  if (!fromBall(event)) return currentLayout()
  return currentLayout()
})

/** Kept for older page bundles that still ask for the bookmark-strip geometry. */
ipcMain.handle('skydive:sync-strip', (event) => {
  if (!fromBall(event)) return currentLayout()
  return currentLayout()
})

// Drag: the renderer only signals. Every position comes from the OS cursor, which
// shares the DIP space the window bounds use, so no renderer-side coordinate can go stale.
ipcMain.on('skydive:drag-press', (event) => {
  if (!fromBall(event) || !placement) return
  cancelPlacementSnap?.()
  placement.press(cursorPoint())
})

ipcMain.on('skydive:drag-begin', (event) => {
  if (!fromBall(event) || !placement) return
  placement.beginDrag()
})

ipcMain.on('skydive:drag-move', (event, _canDock) => {
  if (!fromBall(event) || !placement) return
  const layout = placement.dragTo(cursorPoint())
  // While dragging, the renderer's CSS transition is off. Streaming the changed
  // stage-relative left/anchor keeps the mark under the cursor even after the stage
  // clamps against a display edge, and lets the expanded bar travel with it.
  if (win && !win.isDestroyed()) win.webContents.send('skydive:expand-state', layout)
})

// Lasso drawing. The renderer reports movement only; every point comes from the
// OS cursor, the same DIP space the overlay windows and their bounds use.
ipcMain.on('skydive:lasso-start', (event) => {
  if (!fromBall(event) || !overlays) return
  const point = cursorPoint()
  const display = screen.getDisplayNearestPoint({ x: Math.round(point.x), y: Math.round(point.y) })
  overlays.lassoStart(point, {
    x: display.bounds.x,
    y: display.bounds.y,
    width: display.bounds.width,
    height: display.bounds.height,
    scale: display.scaleFactor,
  })
})

ipcMain.on('skydive:lasso-point', (event) => {
  if (!fromBall(event) || !overlays) return
  overlays.lassoPoint(cursorPoint())
})

ipcMain.on('skydive:lasso-end', (event) => {
  if (!fromBall(event) || !overlays) return
  overlays.lassoEnd()
})

ipcMain.on('skydive:lasso-cancel', (event) => {
  if (!fromBall(event) || !overlays) return
  overlays.lassoCancel()
})

// Circle-to-Ask camera button (preload openCircle): arm the fullscreen circle
// overlay immediately, with no Alt chord. The same overlay is also reached from
// the host's global-Alt `circle-gesture` message (handled in overlays.deliver).
// The floating bar stays expanded underneath; the overlay takes focus to draw.
ipcMain.on('skydive:circle-open', (event) => {
  if (!fromBall(event) || !overlays) return
  overlays.circleArm()
})

ipcMain.on('skydive:lasso-dismiss', (event, id) => {
  if (!fromBall(event)) return
  if (typeof id === 'string' && id !== '') write({ type: 'lasso-dismiss', id })
})

ipcMain.handle('skydive:load-image', async (event, ref, thumb) => {
  if (!fromBall(event)) return undefined
  if (!isImageRef(ref)) return undefined
  const image = await fetchAttachment(ref, thumb === true)
  if (image === undefined) return undefined
  return `data:${image.mime};base64,${image.body.toString('base64')}`
})

ipcMain.handle('skydive:preview-image', async (event, ref) => {
  if (!fromBall(event) || !isImageRef(ref)) return false
  const image = await fetchAttachment(ref, false)
  if (image === undefined) return false
  return overlays?.deliver({
    type: 'lasso-preview',
    src: `data:${image.mime};base64,${image.body.toString('base64')}`,
    locale: uiLanguage(),
  }) === true
})

ipcMain.handle('skydive:drag-end', async (event, _canDock) => {
  if (!fromBall(event) || !placement) return currentLayout()
  const cursor = cursorPoint()
  const result = await placement.endDrag(cursor)
  logMoveDiagnostics(cursor, result)
  return result
})

function cursorPoint(): { x: number; y: number } {
  const point = screen.getCursorScreenPoint()
  return { x: point.x, y: point.y }
}

ipcMain.handle('skydive:unsnap', async (event) => {
  if (!fromBall(event)) return currentLayout()
  return currentLayout()
})

ipcMain.on('skydive:prompt', (event, text, lassoId) => {
  if (!fromBall(event)) return
  write({
    type: 'prompt',
    text,
    ...typeof lassoId === 'string' && lassoId !== '' ? { lassoId } : {},
  })
})

ipcMain.on('skydive:question-answer', (event, payload) => {
  if (!fromBall(event)) return
  if (typeof payload !== 'object' || payload === null) return
  const record = payload as { id?: unknown; answers?: unknown }
  write({ type: 'question-answer', id: record.id, answers: record.answers })
})

ipcMain.on('skydive:question-cancel', (event, id) => {
  if (!fromBall(event)) return
  write({ type: 'question-cancel', id })
})

ipcMain.on('skydive:approval-answer', (event, payload) => {
  if (!fromBall(event)) return
  if (typeof payload !== 'object' || payload === null) return
  const record = payload as { id?: unknown; outcome?: unknown }
  if (record.outcome !== 'allowed-once' && record.outcome !== 'rejected') return
  write({ type: 'approval-answer', id: record.id, outcome: record.outcome })
})

ipcMain.on('skydive:approval-cancel', (event, id) => {
  if (!fromBall(event)) return
  write({ type: 'approval-cancel', id })
})

ipcMain.on('skydive:history', (event) => {
  if (!fromBall(event)) return
  write({ type: 'history' })
})

ipcMain.on('skydive:open', (event, sessionId) => {
  if (!fromBall(event)) return
  if (typeof sessionId === 'string') write({ type: 'open', sessionId })
})

ipcMain.on('skydive:agent-open', (event, sessionId) => {
  if (!fromBall(event)) return
  if (typeof sessionId === 'string') write({ type: 'agent-open', sessionId })
})

ipcMain.on('skydive:agent-dismiss', (event, sessionId) => {
  if (!fromBall(event)) return
  if (typeof sessionId === 'string') write({ type: 'agent-dismiss', sessionId })
})

ipcMain.on('skydive:new', (event) => {
  if (!fromBall(event)) return
  write({ type: 'new' })
})

ipcMain.on('skydive:permission', (event, preset) => {
  if (!fromBall(event)) return
  if (typeof preset === 'string') write({ type: 'permission', preset })
})

ipcMain.on('skydive:stop', (event) => {
  if (!fromBall(event)) return
  // Stopping the task also clears any guide annotations and flags the observation
  // frame's status dot red until the host hides the frame.
  const cleared = overlays?.clearAnnotation() === true
  overlays?.markStoppedFrame()
  write({ type: 'stop' })
  if (cleared) write({ type: 'annotation-clear' })
})

// The hover X (preload minimizeWidget): hide the ball window only. The process, the
// host socket and continuous listening in the host's voice child keep running; no stop,
// no app.quit, no voice state change.
ipcMain.on('skydive:minimize-widget', (event) => {
  if (!fromBall(event)) return
  hideWidget()
})

// Microphone / waveform toggle (preload toggleVoice): the host owns paused and answers
// with a voice-mode broadcast, so the page only ever follows voice-mode.
ipcMain.on('skydive:toggle-voice', (event) => {
  if (!fromBall(event)) return
  write({ type: 'voice-toggle' })
})

ipcMain.on('skydive:annotation-clear', (event) => {
  if (!fromBall(event)) return
  if (overlays?.clearAnnotation() === true) write({ type: 'annotation-clear' })
})

ipcMain.on('skydive:pinned', (event, pinned) => {
  if (!fromBall(event)) return
  lastPinned = pinned === true
  write({ type: 'pinned', pinned: lastPinned })
})

ipcMain.on('skydive:activity', (event) => {
  if (!fromBall(event)) return
  write({ type: 'activity' })
})

// Renderer clipboard APIs need a focused document; the ball rests unfocused,
// so writes go through the main process, which has no such gate.
ipcMain.on('skydive:copy', (event, text) => {
  if (!fromBall(event) && !fromMesh(event)) return
  if (typeof text !== 'string' || text.length > 1_000_000) return
  clipboard.writeText(text)
})

ipcMain.handle('skydive:menu', async (event) => {
  if (!fromBall(event) || !win) return
  write({ type: 'menu' })
  await showMenu(win)
})

ipcMain.on('skydive:open-external', (event, url) => {
  if (!fromBall(event) && !fromMesh(event)) return
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url) || url.length > 4000) return
  void shell.openExternal(url)
})

/**
 * Mesh window -> host bridge. The page never sees the socket token or the web port: it
 * asks for one of the allowlisted `/.dsh-skydive/mesh/*` paths and this process adds the
 * `x-dsh-skydive-helper` header. The allowlist is the same shape the host exposes, so the
 * UI cannot reach settings mutations through this channel.
 */
ipcMain.handle('skydive:mesh-request', async (event, payload) => {
  if (!fromMesh(event)) return { ok: false, status: 403, body: { error: 'forbidden' } }
  const request = readMeshRequest(payload)
  if (request === undefined) return { ok: false, status: 400, body: { error: 'invalid-request' } }
  return meshRequest(request)
})

ipcMain.on('skydive:mesh-open-settings', (event) => {
  if (!fromMesh(event)) return
  write({ type: 'open-settings', section: 'skydive-mesh' })
})

ipcMain.handle('skydive:tcc-status', (event) => {
  if (!fromBall(event)) return tccUnavailable()
  return askTcc({ type: 'tcc' })
})

ipcMain.handle('skydive:tcc-open', (event, right) => {
  if (!fromBall(event)) return tccUnavailable()
  if (right !== 'screen' && right !== 'accessibility') return tccUnavailable()
  return askTcc({ type: 'tcc-open', right })
})

function openWindow(): BrowserWindow {
  const bounds = initialWindowBounds(screen.getPrimaryDisplay().workArea, chrome.indicatorSize)
  const created = new BrowserWindow({
    title: 'dsh-skydive',
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    // Collapsed chrome is a click-through floating mark: non-focusable lets the very
    // first real click reach the button without a swallowed activation click. The
    // expand handler restores focusability for the composer.
    focusable: false,
    show: false,
    backgroundColor: '#00000000',
    roundedCorners: false,
    // The default thick frame is a resize border. On a scaled display its DIP
    // inset does not match the bounds we set, so the ball stops short of the edge.
    ...process.platform === 'win32' ? { thickFrame: false } : {},
    ...process.platform === 'darwin' ? { type: 'panel' } : {},
    webPreferences: {
      preload: fileURLToPath(new URL('../preload.cjs', import.meta.url)),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  // The ball rests captureable; overlays.ts syncCloak lifts it out of captures
  // for the duration of each Computer Use capture or HID interval.
  denyWindowPermissions(created)
  created.setAlwaysOnTop(true, 'screen-saver')
  if (process.platform === 'darwin') {
    created.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
  }
  created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  // The window is a large transparent rectangle. Let every click through by default and
  // keep only receiving forwarded mousemove; the renderer opts in over visible chrome.
  created.setIgnoreMouseEvents(true, { forward: true })
  created.on('show', () => {
    if (win !== created) return
    ballHoverInteractive = false
    syncBallMouse()
  })
  created.on('hide', () => {
    if (win === created) ballHoverInteractive = false
  })
  created.webContents.on('context-menu', (event) => {
    // Skydive has no right-click menu anywhere on the floating bar.
    event.preventDefault()
  })
  created.webContents.on('will-navigate', (event) => {
    event.preventDefault()
  })
  created.on('closed', () => {
    if (!quitting) app.quit()
  })
  created.once('ready-to-show', () => {
    created.showInactive()
    const shown = created.getBounds()
    console.error(`dsh-skydive helper: ball ${shown.x},${shown.y} ${shown.width}x${shown.height}`)
  })
  return created
}

/** Send a waiting bookmark target once the Mesh page can receive it. */
function sendMeshOpenTarget(window: BrowserWindow): void {
  const target = meshOpenTarget
  if (target === undefined || window.isDestroyed()) return
  meshOpenTarget = undefined
  window.webContents.send('mesh:open-session', target)
}

/**
 * The interconnect window: a normal framed window with a taskbar entry, unlike the
 * always-on-top transparent ball. One instance is kept; a second menu click focuses it.
 */
function openMeshWindow(target?: MeshOpenRequest): void {
  if (target !== undefined) meshOpenTarget = target
  if (meshWin && !meshWin.isDestroyed()) {
    if (!meshWin.isVisible()) meshWin.show()
    meshWin.focus()
    // A page still loading will receive the target from did-finish-load below.
    if (!meshWin.webContents.isLoading()) sendMeshOpenTarget(meshWin)
    return
  }
  const created = new BrowserWindow({
    title: uiLanguage() === 'zh' ? '互联' : 'Interconnect',
    width: 960,
    height: 640,
    minWidth: 760,
    minHeight: 520,
    frame: true,
    transparent: false,
    resizable: true,
    movable: true,
    minimizable: true,
    maximizable: true,
    fullscreenable: true,
    skipTaskbar: false,
    hasShadow: true,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1b1b1f' : '#ffffff',
    webPreferences: {
      preload: fileURLToPath(new URL('../mesh-preload.cjs', import.meta.url)),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  meshWin = created
  denyWindowPermissions(created)
  created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  created.webContents.on('will-navigate', (event) => {
    event.preventDefault()
  })
  const syncAppearance = (): void => {
    if (created.isDestroyed()) return
    created.setTitle(uiLanguage() === 'zh' ? '互联' : 'Interconnect')
    created.webContents.send('mesh:appearance', {
      dark: nativeTheme.shouldUseDarkColors,
      locale: uiLanguage(),
    })
  }
  created.webContents.on('did-finish-load', () => {
    syncAppearance()
    if (!created.isVisible()) created.show()
    sendMeshOpenTarget(created)
  })
  created.once('ready-to-show', () => { created.show() })
  created.on('closed', () => {
    if (meshWin === created) meshWin = undefined
  })
  void created.loadFile(fileURLToPath(new URL('../assets/mesh.html', import.meta.url)))
}

function connect(attempt: number): void {
  if (quitting) return
  const colon = socketAddress.lastIndexOf(':')
  const host = socketAddress.slice(0, colon)
  const port = Number(socketAddress.slice(colon + 1))
  const socket = createConnection({ host, port })
  socket.setEncoding('utf8')
  let opened = false
  socket.on('connect', () => {
    opened = true
    live = socket
    buffer = ''
    socket.write(`${JSON.stringify({ type: 'hello', token, pid: process.pid })}\n`)
    // The page may have reported its pin before this socket existed.
    if (lastPinned !== undefined) write({ type: 'pinned', pinned: lastPinned })
    // The host's observation walk must skip the ball itself, or a click on the ball makes
    // it the window the agent believes the user is working in.
    const ids = chromeWindowIds()
    if (ids.length > 0) write({ type: 'chrome-windows', ids })
  })
  socket.on('data', (chunk: string) => {
    buffer += chunk
    const parts = buffer.split('\n')
    buffer = parts.pop() ?? ''
    for (const part of parts) {
      if (!part.trim()) continue
      let message: unknown
      try {
        message = JSON.parse(part)
      } catch {
        continue
      }
      deliver(message)
    }
  })
  socket.on('error', () => {
    // close follows and decides whether to retry.
  })
  socket.on('close', () => {
    if (live === socket) live = undefined
    if (quitting) return
    if (opened) {
      app.quit()
      return
    }
    if (attempt >= 30) {
      console.error('dsh-skydive helper: host socket did not open')
      app.exit(1)
      return
    }
    setTimeout(() => connect(attempt + 1), 300)
  })
}

function readMeshOpenTarget(record: Record<string, unknown>): MeshOpenRequest | undefined {
  if (record.view === 'audit') return { view: 'audit' }
  if (typeof record.nodeId !== 'string' || typeof record.sessionId !== 'string') return undefined
  if (record.nodeId === '' || record.sessionId === '' || record.nodeId.length > 80 || record.sessionId.length > 80) return undefined
  return { nodeId: record.nodeId, sessionId: record.sessionId }
}

function deliver(message: unknown): void {
  if (overlays?.deliver(message)) return
  if (typeof message !== 'object' || message === null || !win) return
  const record = message as { type?: unknown }
  if (record.type === 'open-mesh') {
    openMeshWindow(readMeshOpenTarget(record as Record<string, unknown>))
    return
  }
  if (record.type === 'session') {
    win.webContents.send('skydive:session', (record as { sessionId?: unknown }).sessionId)
    return
  }
  if (record.type === 'block') {
    win.webContents.send('skydive:block', message)
    return
  }
  if (record.type === 'block-drop') {
    win.webContents.send('skydive:block-drop', (record as { key?: unknown }).key)
    return
  }
  if (record.type === 'turn') {
    // A turn starting while the lasso frame is still open would let the agent capture
    // this chrome; close it first. Sending is already past the frame at this point.
    if ((record as { running?: unknown }).running === true) overlays?.lassoCancel()
    win.webContents.send('skydive:turn', message)
    return
  }
  if (record.type === 'takeover') {
    // The user used the keyboard/mouse while the agent worked; the host is stopping the turn.
    win.webContents.send('skydive:takeover')
    return
  }
  if (record.type === 'status') {
    win.webContents.send('skydive:status', (record as { text?: unknown }).text)
    return
  }
  if (record.type === 'update') {
    const text = updateStatusText(record as { state?: unknown; version?: unknown; reason?: unknown }, menuZh())
    if (text !== '') win.webContents.send('skydive:status', text)
    return
  }
  if (record.type === 'question') {
    win.webContents.send('skydive:question', message)
    return
  }
  if (record.type === 'question-clear') {
    win.webContents.send('skydive:question-clear', (record as { id?: unknown }).id)
    return
  }
  if (record.type === 'question-error') {
    win.webContents.send('skydive:question-error', message)
    return
  }
  if (record.type === 'approval') {
    win.webContents.send('skydive:approval', message)
    return
  }
  if (record.type === 'approval-clear') {
    win.webContents.send('skydive:approval-clear', (record as { id?: unknown }).id)
    return
  }
  if (record.type === 'approval-error') {
    win.webContents.send('skydive:approval-error', message)
    return
  }
  if (record.type === 'permission') {
    win.webContents.send('skydive:permission', (record as { preset?: unknown }).preset)
    return
  }
  if (record.type === 'history') {
    win.webContents.send('skydive:history', (record as { items?: unknown }).items)
    return
  }
  if (record.type === 'agents') {
    const items = (record as { items?: unknown }).items
    lastAgentItems = Array.isArray(items) ? items : []
    win.webContents.send('skydive:agents', lastAgentItems)
    return
  }
  if (record.type === 'reset') {
    win.webContents.send('skydive:reset')
    return
  }
  if (record.type === 'widget-visibility') {
    // Ctrl+Space: show ⇄ minimize. Hiding is not stopping: the voice child belongs to
    // the host and this helper keeps its socket, preload and page alive while hidden.
    if ((record as { action?: unknown }).action === 'toggle') toggleWidgetVisibility()
    return
  }
  if (record.type === 'typing-toggle') {
    // Ctrl+D (Voice ⇄ Typing): restore a minimized widget without stealing focus before
    // the page expands and focuses its input, so the switch is visible from the hidden state.
    if (!win.isDestroyed() && !win.isVisible()) win.showInactive()
    win.webContents.send('skydive:typing-toggle')
    return
  }
  if (record.type === 'pin') {
    win.webContents.send('skydive:pin')
    return
  }
  if (record.type === 'unpin') {
    win.webContents.send('skydive:unpin')
    return
  }
  if (record.type === 'voice-hold') {
    win.webContents.send('skydive:voice-hold', (record as { hold?: unknown }).hold === true)
    return
  }
  if (record.type === 'voice-mode') {
    const mode = (record as { mode?: unknown }).mode
    if (mode === 'off' || mode === 'wake' || mode === 'command' || mode === 'interject') {
      win.webContents.send('skydive:voice-mode', mode)
    }
    return
  }
  if (record.type === 'voice-level' && typeof (record as { value?: unknown }).value === 'number') {
    win.webContents.send('skydive:voice-level', (record as { value: number }).value)
    return
  }
  if (record.type === 'voice-speech') {
    win.webContents.send('skydive:voice-speech', (record as { open?: unknown }).open === true)
    return
  }
  if (record.type === 'voice-speaking') {
    // TTS is audibly playing (agent reply, question prompt, or local reply). Drives the talking animation.
    win.webContents.send('skydive:voice-speaking', (record as { speaking?: unknown }).speaking === true)
    return
  }
  if (record.type === 'voice-prompt' && typeof (record as { text?: unknown }).text === 'string') {
    win.webContents.send('skydive:voice-prompt', (record as { text: string }).text)
    return
  }
  if (record.type === 'chrome') {
    chrome = readChrome(record)
    if (win && !win.isDestroyed()) win.webContents.send('skydive:lasso-enabled', chrome.lassoEnabled)
    sendLassoSatellite()
    if (placement) {
      const layout = placement.setIndicatorSize(chrome.indicatorSize)
      if (win && !win.isDestroyed()) win.webContents.send('skydive:expand-state', layout)
    }
    overlays?.setDisplay({
      annotationDurationMs: chrome.annotationDurationMs,
      observationFrameEnabled: chrome.observationFrameEnabled,
    })
    // The follower ball carries the same skin and length; refresh its cached config now.
    pushAppearance()
    return
  }
  if (record.type === 'annotation-clear') {
    // Host-initiated clear (host currently treats our own annotation-clear as a no-op).
    overlays?.clearAnnotation()
    return
  }
  if (record.type === 'lasso-balance') {
    const text = (record as { text?: unknown }).text
    const state = (record as { state?: unknown }).state
    chrome.lassoBalance = {
      text: typeof text === 'string' && text !== '' ? text : null,
      state: typeof state === 'string' ? state : 'unavailable',
    }
    sendLassoSatellite()
    return
  }
  if (record.type === 'appearance') {
    const next = readAppearanceMessage(message)
    if (next.theme !== undefined) appearance.theme = next.theme
    if (next.locale !== undefined) appearance.locale = next.locale
    applyAppearance()
    return
  }
  if (record.type === 'avatar') {
    void loadAvatar(readAvatarChoice(record as Record<string, unknown>))
    return
  }
  if (record.type === 'tcc') {
    const wait = tccWait
    tccWait = undefined
    wait?.((record as { status?: unknown }).status)
  }
}

/** Ball plus overlays: the windows the host must skip when it picks an observation window. */
function chromeWindowIds(): number[] {
  return collectChromeWindowIds([win, ...(overlays?.chromeWindows() ?? [])], process.platform)
}

/** The layout the window currently has (or a collapsed default before placement exists). */
function currentLayout(): IndicatorLayout {
  if (placement) return placement.current()
  const display = screen.getPrimaryDisplay()
  return collapsedLayout(display.workArea, chrome.indicatorSize)
}

function fromBall(event: unknown): boolean {
  if (!win || win.isDestroyed()) return false
  return (event as { sender?: BrowserWindow['webContents'] }).sender === win.webContents
}

function fromMesh(event: unknown): boolean {
  if (!meshWin || meshWin.isDestroyed()) return false
  return (event as { sender?: BrowserWindow['webContents'] }).sender === meshWin.webContents
}

function tccUnavailable(): { applicable: false; appName: string; screen: 'granted'; accessibility: 'granted' } {
  return { applicable: false, appName: '', screen: 'granted', accessibility: 'granted' }
}

function askTcc(message: unknown): Promise<unknown> {
  const previous = tccWait
  tccWait = undefined
  previous?.(tccUnavailable())
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (tccWait !== finish) return
      tccWait = undefined
      resolve(tccUnavailable())
    }, 3000)
    const finish = (status: unknown) => {
      clearTimeout(timer)
      resolve(status ?? tccUnavailable())
    }
    tccWait = finish
    write(message)
  })
}

function write(message: unknown): void {
  if (!live) return
  live.write(`${JSON.stringify(message)}\n`)
}

/** Minimize the widget: hide the window, keeping the process, socket, and voice alive. */
function hideWidget(): void {
  if (!win || win.isDestroyed()) return
  ballHoverInteractive = false
  if (win.isVisible()) win.hide()
}

/** Ctrl+Space visibility toggle: visible → hide(), hidden → showInactive(). */
function toggleWidgetVisibility(): void {
  if (!win || win.isDestroyed()) return
  if (win.isVisible()) win.hide()
  else {
    ballHoverInteractive = false
    syncBallMouse()
    win.showInactive()
  }
}

/**
 * Windows/macOS click-through owner for the transparent ball window. Normally the
 * window ignores the mouse, so transparent pixels never block desktop files/apps.
 * The renderer publishes only its visible mark/capsule/composer/panel regions; the
 * cursor poll enables real mouse input only inside them. During injected agent input
 * the ball is always ignored, regardless of hover.
 */
function syncBallMouse(): void {
  if (!win || win.isDestroyed()) return
  if (ballAgentInputCloak || !ballHoverInteractive) {
    win.setIgnoreMouseEvents(true, { forward: true })
    return
  }
  win.setIgnoreMouseEvents(false)
}

ipcMain.on('skydive:hit-regions', (event, regions, hold) => {
  if (!fromBall(event)) return
  if (!Array.isArray(regions)) return
  const clean = []
  for (const item of regions.slice(0, 16)) {
    if (typeof item !== 'object' || item === null) continue
    const rect = item as Record<string, unknown>
    if (![rect.x, rect.y, rect.width, rect.height].every((value) => typeof value === 'number' && Number.isFinite(value))) continue
    if ((rect.width as number) <= 0 || (rect.height as number) <= 0) continue
    clean.push({ x: rect.x as number, y: rect.y as number, width: rect.width as number, height: rect.height as number })
  }
  ballHitRegions = clean
  ballHitHold = hold === true
  refreshBallHover()
})

/**
 * Poll the real OS cursor against renderer-published visible regions. Polling is
 * independent of Chromium mouse forwarding (which is unreliable for a mouse-ignoring
 * layered window) and uses the same DIP coordinate space as window.getBounds().
 */
function refreshBallHover(): void {
  if (!win || win.isDestroyed()) return
  let hit = false
  if (!ballAgentInputCloak && win.isVisible()) {
    if (ballHitHold) hit = true
    else if (ballHitRegions.length > 0) {
      const bounds = win.getBounds()
      const cursor = screen.getCursorScreenPoint()
      const x = cursor.x - bounds.x
      const y = cursor.y - bounds.y
      hit = ballHitRegions.some((rect) => x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height)
    }
  }
  if (hit === ballHoverInteractive) return
  ballHoverInteractive = hit
  syncBallMouse()
  if (hit && win.isVisible()) {
    // Clearing WS_EX_TRANSPARENT takes effect for the next mouse move; Chromium also
    // needs that move to establish hover before a stationary click. Seed it internally
    // so a flick-and-click with no extra physical movement still hits the mark.
    const bounds = win.getBounds()
    const cursor = screen.getCursorScreenPoint()
    win.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(cursor.x - bounds.x), y: Math.round(cursor.y - bounds.y) })
  }
}

let ballHoverTimer: NodeJS.Timeout | undefined
function startBallHoverPolling(): void {
  if (ballHoverTimer !== undefined) return
  ballHoverTimer = setInterval(refreshBallHover, 30)
  ballHoverTimer.unref?.()
}

/**
 * Drag diagnostics, off unless `DSH_SKYDIVE_DOCK_DEBUG` is set (the name is kept).
 * One stderr line per drag release: the cursor, the applied window bounds, every
 * display with its scaleFactor, and the resulting layout mode/origin.
 */
function logMoveDiagnostics(cursor: { x: number; y: number }, result: IndicatorLayout): void {
  if (process.env.DSH_SKYDIVE_DOCK_DEBUG !== '1') return
  if (!win || win.isDestroyed()) return
  const displays = screen.getAllDisplays().map((display) => ({
    bounds: display.bounds,
    workArea: display.workArea,
    scaleFactor: display.scaleFactor,
  }))
  console.error(`[skydive-move] ${JSON.stringify({
    electron: process.versions.electron,
    cursor,
    window: win.getBounds(),
    displays,
    mode: result.mode,
    indicatorLeft: result.indicatorLeft,
  })}`)
}

function zhLocale(): boolean {
  const locale = app.getLocale?.() ?? process.env.LANG ?? ''
  return locale.toLowerCase().startsWith('zh')
}

/** Appearance seed from the host: the preferences as of helper launch. */
function readAppearanceEnv(): Appearance {
  const raw = process.env.DSH_SKYDIVE_APPEARANCE
  if (typeof raw !== 'string' || raw.length > 200) return {}
  try {
    return readAppearanceMessage(JSON.parse(raw))
  } catch {
    return {}
  }
}

function themeSourceOr(value: unknown, fallback: ThemeSource | undefined): ThemeSource | undefined {
  return value === 'light' || value === 'dark' || value === 'system' ? value : fallback
}

/** Accept only well-formed preference fields; anything else keeps the current value. */
function readAppearanceMessage(value: unknown): Appearance {
  if (typeof value !== 'object' || value === null) return {}
  const record = value as { theme?: unknown; locale?: unknown }
  const theme = themeSourceOr(record.theme, undefined)
  return {
    ...(theme === undefined ? {} : { theme }),
    ...(typeof record.locale === 'string' && record.locale.length > 0 && record.locale.length <= 35
      ? { locale: record.locale }
      : {}),
  }
}

/**
 * The UI language the ball mirrors: an explicit Host locale that names one of
 * the shipped languages wins, otherwise follow the system like the web client
 * falls back to its browser detection.
 */
function uiLanguage(): 'zh' | 'en' {
  const preference = typeof appearance.locale === 'string' ? appearance.locale.toLowerCase() : ''
  if (preference.startsWith('zh')) return 'zh'
  if (preference.startsWith('en')) return 'en'
  return zhLocale() ? 'zh' : 'en'
}

/** Menu and dialog copy follow the mirrored language, not the raw system locale. */
function menuZh(): boolean {
  return uiLanguage() === 'zh'
}

/** Point the helper's theme at the stored preference and push the resolved state. */
function applyAppearance(): void {
  nativeTheme.themeSource = appearance.theme ?? 'system'
  pushAppearance()
}

/** Push the idle satellite's look and balance to the page. */
function sendLassoSatellite(): void {
  if (!win || win.isDestroyed()) return
  win.webContents.send('skydive:lasso-satellite', {
    ...chrome.lassoBall,
    balanceText: chrome.lassoBalance.text,
  })
}

function pushAppearance(): void {
  const payload = {
    dark: nativeTheme.shouldUseDarkColors,
    locale: uiLanguage(),
    satellite: {
      skin: chrome.lassoBall.skin,
      length: chrome.lassoBall.length,
      avatarSrc: lastAvatarSrc || DEFAULT_AVATAR,
    },
  }
  if (win && !win.isDestroyed()) win.webContents.send('skydive:appearance', payload)
  if (meshWin && !meshWin.isDestroyed()) {
    meshWin.setTitle(uiLanguage() === 'zh' ? '互联' : 'Interconnect')
    meshWin.webContents.send('mesh:appearance', { dark: payload.dark, locale: payload.locale })
  }
  overlays?.appearance(payload)
}

function readChrome(value: unknown): ChromeState {
  const record = value as {
    overlay?: MenuSelection
    background?: MenuSelection
    selectionEnabled?: unknown
    lassoEnabled?: unknown
    lassoSatellite?: unknown
    lassoBalance?: unknown
    millifractionEnabled?: unknown
    openMain?: unknown
    update?: unknown
    catalog?: MenuCatalog
    indicatorSize?: unknown
    annotationDurationMs?: unknown
    observationFrameEnabled?: unknown
  }
  return {
    overlay: selectionOr(record.overlay, chrome.overlay),
    background: selectionOr(record.background, chrome.background),
    selectionEnabled: record.selectionEnabled === true,
    lassoEnabled: record.lassoEnabled !== false,
    lassoBall: readLassoBall(record.lassoSatellite),
    lassoBalance: readLassoBalance(record.lassoBalance),
    millifractionEnabled: record.millifractionEnabled === true,
    openMain: record.openMain === true,
    update: typeof record.update === 'string' && record.update !== '' ? record.update : null,
    catalog: record.catalog ?? { groups: [] },
    indicatorSize: normalizeIndicatorSize(record.indicatorSize),
    annotationDurationMs: normalizeAnnotationDurationMs(record.annotationDurationMs),
    observationFrameEnabled: record.observationFrameEnabled !== false,
  }
}

function readLassoBall(value: unknown): LassoBallState {
  const record = value as { skin?: unknown; position?: unknown; length?: unknown; balance?: unknown } | undefined
  const length = record?.length
  return {
    skin: isLassoSkin(record?.skin) ? record.skin : DEFAULT_LASSO_BALL.skin,
    position: isLassoPosition(record?.position) ? record.position : DEFAULT_LASSO_BALL.position,
    length: typeof length === 'number' && Number.isFinite(length)
      ? Math.min(LASSO_MAX_LENGTH, Math.max(LASSO_MIN_LENGTH, Math.round(length)))
      : DEFAULT_LASSO_BALL.length,
    balance: typeof record?.balance === 'boolean' ? record.balance : DEFAULT_LASSO_BALL.balance,
  }
}

function readLassoBalance(value: unknown): { text: string | null; state: string } {
  const record = value as { text?: unknown; state?: unknown } | undefined
  return {
    text: typeof record?.text === 'string' && record.text !== '' ? record.text : null,
    state: typeof record?.state === 'string' ? record.state : 'unavailable',
  }
}

function isLassoSkin(value: unknown): value is LassoSkin {
  return typeof value === 'string' && (LASSO_SKINS as readonly string[]).includes(value)
}

function isLassoPosition(value: unknown): value is LassoPosition {
  return typeof value === 'string' && (LASSO_POSITIONS as readonly string[]).includes(value)
}

function selectionOr(value: MenuSelection | undefined, fallback: MenuSelection): MenuSelection {
  if (!value || typeof value.provider !== 'string' || typeof value.model !== 'string') return fallback
  return value
}

async function showMenu(window: BrowserWindow): Promise<void> {
  const template = contextMenuTemplate(chrome, menuZh(), {
    openMain: () => { write({ type: 'open-main' }) },
    openSettings: () => { write({ type: 'open-settings' }) },
    openMesh: () => { write({ type: 'mesh-open' }) },
    setOverlay: (selection) => { write({ type: 'set-overlay', selection }) },
    setBackground: (selection) => { write({ type: 'set-background', selection }) },
    setSelection: (enabled) => { write({ type: 'set-selection', enabled }) },
    setLasso: (enabled) => { write({ type: 'set-lasso', enabled }) },
    setMillifraction: (enabled) => { void confirmMillifraction(window, enabled) },
    update: () => { write({ type: 'update' }) },
    disable: () => { write({ type: 'disable' }) },
  })
  Menu.buildFromTemplate(template).popup({ window })
}

/** One line for the ball's status area: the update runs in the host, the ball only narrates it. */
function updateStatusText(message: { state?: unknown; version?: unknown; reason?: unknown }, zh: boolean): string {
  const version = typeof message.version === 'string' ? message.version : ''
  if (message.state === 'available') {
    return zh ? `发现新版本 ${version}，右键球可更新` : `Version ${version} is available — right-click the ball to update`
  }
  if (message.state === 'starting') {
    return zh ? `正在更新到 ${version}…` : `Updating to ${version}…`
  }
  if (message.state === 'done') {
    return zh ? `已更新到 ${version}，重启 DeepSeek Harness 后生效` : `Updated to ${version} — restart DeepSeek Harness to apply it`
  }
  if (message.state === 'deferred') {
    return zh ? `${version} 将在退出 DeepSeek Harness 后自动安装，请退出后再重新打开` : `${version} installs once DeepSeek Harness quits — quit it, then reopen it`
  }
  if (message.state === 'failed') {
    return zh ? `更新失败：${updateFailureText(message.reason, true)}` : `Update failed: ${updateFailureText(message.reason, false)}`
  }
  return ''
}

function updateFailureText(reason: unknown, zh: boolean): string {
  if (reason === 'build-blocked') {
    return zh ? '安装脚本未获授权，请在设置页允许后重试' : 'install scripts need approval — allow them in settings and retry'
  }
  if (reason === 'incompatible-version') {
    return zh ? '当前 Harness 版本与新版不兼容' : 'the new version is incompatible with this Harness build'
  }
  if (reason === 'already-installed') {
    return zh
      ? '当前 Harness 不允许覆盖已安装的插件，请在插件页移除后再安装新版本'
      : 'this Harness build refuses to install over a plugin that is already installed — remove it on the Plugins page, then install the new version'
  }
  if (typeof reason === 'string' && reason !== '') return reason
  return zh ? '未知错误' : 'unknown error'
}

async function confirmMillifraction(window: BrowserWindow, enabled: boolean): Promise<void> {
  if (enabled === chrome.millifractionEnabled) return
  const zh = menuZh()
  const { response } = await dialog.showMessageBox(window, {
    type: 'question',
    message: zh ? '新编码只在新对话中生效。' : 'The new encoding takes effect in a new conversation.',
    detail: zh
      ? '当前对话不变，仍可从历史记录打开。取消不写入、不新建。'
      : 'The current conversation stays unchanged and remains in History. Cancel leaves the default and this chat as they are.',
    buttons: zh ? ['取消', '新建对话'] : ['Cancel', 'Create new conversation'],
    defaultId: 1,
    cancelId: 0,
    noLink: true,
  })
  if (response !== 1) return
  write({ type: 'set-millifraction', enabled })
}

async function loadAvatar(choice: AvatarChoice): Promise<void> {
  const tokenId = ++avatarToken
  if (!win) return
  if (choice.kind === 'preset') {
    // A shipped avatar file: the page loads it itself, no socket payload involved.
    lastAvatarSrc = choice.src
    win.webContents.send('skydive:avatar', choice.src)
    pushAppearance()
    return
  }
  if (choice.kind === 'default') {
    lastAvatarSrc = ''
    win.webContents.send('skydive:avatar', '')
    pushAppearance()
    return
  }
  const image = await fetchAvatar(choice.version)
  if (tokenId !== avatarToken || !win || !image) return
  const src = `data:${image.mime};base64,${image.body.toString('base64')}`
  lastAvatarSrc = src
  win.webContents.send('skydive:avatar', src)
  pushAppearance()
}

function fetchAvatar(version: number): Promise<{ mime: string; body: Buffer } | undefined> {
  const port = Number(webPort)
  if (!Number.isInteger(port) || port <= 0 || !token) return Promise.resolve(undefined)
  return new Promise((resolve) => {
    const req = httpRequest({
      hostname: '127.0.0.1',
      port,
      path: `/.dsh-skydive/avatar?v=${Math.trunc(version)}`,
      method: 'GET',
      headers: { 'x-dsh-skydive-helper': token },
    }, (res) => {
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > MAX_AVATAR_RESPONSE_BYTES) {
          req.destroy()
          resolve(undefined)
          return
        }
        chunks.push(chunk)
      })
      res.on('end', () => {
        if (res.statusCode !== 200) {
          resolve(undefined)
          return
        }
        const mime = typeof res.headers['content-type'] === 'string' ? res.headers['content-type'].split(';')[0] : 'image/gif'
        resolve({ mime: mime ?? 'image/gif', body: Buffer.concat(chunks) })
      })
    })
    req.setTimeout(5000, () => {
      req.destroy()
      resolve(undefined)
    })
    req.on('error', () => resolve(undefined))
    req.end()
  })
}

const MAX_ATTACHMENT_RESPONSE_BYTES = 16 * 1024 * 1024

interface ImageRef {
  attachmentId: string
  mediaType: string
  bytes: number
  width: number
  height: number
  name?: string
}

function isImageRef(value: unknown): value is ImageRef {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  if (typeof record.attachmentId !== 'string' || record.attachmentId === '' || record.attachmentId.length > 120) return false
  if (typeof record.mediaType !== 'string' || record.mediaType === '') return false
  for (const field of ['bytes', 'width', 'height'] as const) {
    if (typeof record[field] !== 'number' || !Number.isFinite(record[field]) || record[field] <= 0) return false
  }
  return true
}

function fetchAttachment(ref: ImageRef, thumb: boolean): Promise<{ mime: string; body: Buffer } | undefined> {
  const port = Number(webPort)
  if (!Number.isInteger(port) || port <= 0 || !token) return Promise.resolve(undefined)
  const query = new URLSearchParams({
    id: ref.attachmentId,
    mediaType: ref.mediaType,
    bytes: String(Math.trunc(ref.bytes)),
    width: String(Math.trunc(ref.width)),
    height: String(Math.trunc(ref.height)),
    ...thumb ? { thumb: '1' } : {},
  })
  return new Promise((resolve) => {
    const req = httpRequest({
      hostname: '127.0.0.1',
      port,
      path: `/.dsh-skydive/attachment?${query.toString()}`,
      method: 'GET',
      headers: { 'x-dsh-skydive-helper': token },
    }, (res) => {
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > MAX_ATTACHMENT_RESPONSE_BYTES) {
          req.destroy()
          resolve(undefined)
          return
        }
        chunks.push(chunk)
      })
      res.on('end', () => {
        if (res.statusCode !== 200) {
          resolve(undefined)
          return
        }
        const mime = typeof res.headers['content-type'] === 'string' ? res.headers['content-type'].split(';')[0] : 'image/png'
        resolve({ mime: mime ?? 'image/png', body: Buffer.concat(chunks) })
      })
    })
    req.setTimeout(8000, () => {
      req.destroy()
      resolve(undefined)
    })
    req.on('error', () => resolve(undefined))
    req.end()
  })
}

/* ----- Mesh window bridge ----- */

interface MeshRequest {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE'
  path: string
  body?: unknown
}

interface MeshWireResponse {
  ok: boolean
  status: number
  body: unknown
}

/** Paths the Mesh page may reach. This mirrors the host's `/.dsh-skydive/mesh/*` surface. */
const MESH_PATH = /^\/(?:status|nodes|tree|events|interactions|tasks|prefs|pair|unpair|name|audit)$|^\/sessions\/[^/]{1,200}\/create$|^\/sessions\/[^/]{1,200}\/[^/]{1,200}\/(?:page|stream|prompt|cancel)$|^\/interactions\/[^/]{1,200}\/answer$/

/** `/audit` filters: direction, peerNodeId and limit. Everything else stays on the old `since` form. */
const AUDIT_QUERY = /^(?:direction=(?:all|outbound|inbound))(?:&peerNodeId=[A-Za-z0-9._:-]{1,120})?(?:&limit=\d{1,4})?$/

const MAX_MESH_RESPONSE_BYTES = 8 * 1024 * 1024

function readMeshRequest(value: unknown): MeshRequest | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as { method?: unknown; path?: unknown; body?: unknown }
  if (record.method !== 'GET' && record.method !== 'POST' && record.method !== 'PUT' && record.method !== 'DELETE') return undefined
  if (typeof record.path !== 'string' || record.path.length === 0 || record.path.length > 400) return undefined
  const parts = record.path.split('?')
  if (parts.length > 2) return undefined
  const path = parts[0] ?? ''
  const query = parts[1] ?? ''
  if (query !== '' && !/^since=\d{1,12}$/.test(query)
    && !(path === '/audit' && AUDIT_QUERY.test(query))) return undefined
  if (!MESH_PATH.test(path)) return undefined
  if (record.body === undefined) return { method: record.method, path: query === '' ? path : `${path}?${query}` }
  if (record.method === 'GET') return undefined
  if (typeof record.body !== 'object' || record.body === null || Array.isArray(record.body)) return undefined
  if (JSON.stringify(record.body).length > 64 * 1024) return undefined
  return { method: record.method, path: query === '' ? path : `${path}?${query}`, body: record.body }
}

/**
 * One request to `skydive-host`. The token stays in this process; the renderer receives the
 * parsed JSON or a transport error, never the credentials or a raw socket.
 */
function meshRequest(request: MeshRequest): Promise<MeshWireResponse> {
  const port = Number(webPort)
  if (!Number.isInteger(port) || port <= 0 || !token) {
    return Promise.resolve({ ok: false, status: 503, body: { error: 'bridge-unavailable', message: 'host bridge is not ready' } })
  }
  const payload = request.body === undefined ? undefined : JSON.stringify(request.body)
  return new Promise((resolve) => {
    const req = httpRequest({
      hostname: '127.0.0.1',
      port,
      path: `/.dsh-skydive/mesh${request.path}`,
      method: request.method,
      headers: {
        'x-dsh-skydive-helper': token,
        accept: 'application/json',
        ...(payload === undefined ? {} : {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
        }),
      },
    }, (res) => {
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > MAX_MESH_RESPONSE_BYTES) {
          req.destroy()
          resolve({ ok: false, status: 502, body: { error: 'too-large', message: 'mesh response is too large' } })
          return
        }
        chunks.push(chunk)
      })
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let body: unknown = null
        if (text !== '') {
          try {
            body = JSON.parse(text)
          } catch {
            body = { error: 'invalid-response', message: text.slice(0, 200) }
          }
        }
        const status = res.statusCode ?? 0
        resolve({ ok: status >= 200 && status < 300, status, body })
      })
    })
    req.setTimeout(30_000, () => {
      req.destroy()
      resolve({ ok: false, status: 0, body: { error: 'timeout', message: 'mesh request timed out' } })
    })
    req.on('error', () => {
      resolve({ ok: false, status: 0, body: { error: 'unreachable', message: 'host bridge is unreachable' } })
    })
    if (payload !== undefined) req.write(payload)
    req.end()
  })
}
