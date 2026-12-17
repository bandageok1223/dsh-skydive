import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  BALL_SIZE,
  INDICATOR_PIXELS,
  TOP_INSET,
  FloatingPlacement,
  initialWindowBounds,
  type Rect,
} from '../src/geometry.ts'

/**
 * Drag contract for the Skydive bar. The main process reads the OS cursor and
 * places the top bar under it; the renderer sends four signals and no positions.
 * The real FloatingPlacement is driven with a window whose bounds only change
 * through setBounds, the way the OS window does.
 */
const here = fileURLToPath(new URL('.', import.meta.url))
const read = (relative: string) => readFileSync(join(here, relative), 'utf8')
const shell = read('../assets/shell.js')
/** Comments may discuss legacy paths; only executable code is asserted on. */
const code = shell.replaceAll(/\/\*[\s\S]*?\*\//g, '').replaceAll(/^\s*\/\/.*$/gm, '')
const preload = read('../preload.cjs')
const main = read('../src/main.ts')
const floating = read('../assets/floating.html')
const css = read('../assets/floating.css')
const barCss = read('../assets/skydive-bar.css')
const geometry = read('../src/geometry.ts')
const whale = read('../assets/deepseek-whale.svg')

const display = { bounds: { x: 0, y: 0, width: 1440, height: 900 }, workArea: { x: 0, y: 0, width: 1440, height: 900 } }

function windowAt() {
  let bounds: Rect = initialWindowBounds(display.workArea)
  const placed = new FloatingPlacement({
    getBounds: () => ({ ...bounds }),
    setBounds(next) { bounds = { ...next } },
  }, () => display)
  return {
    placed,
    bounds: () => ({ ...bounds }),
    /** The OS may quantize/move the window independently between two drag ticks. */
    nudge(next: Rect) { bounds = { ...next } },
  }
}

function markCenter(placed: FloatingPlacement) {
  const layout = placed.current()
  return {
    x: layout.bounds.x + layout.indicatorLeft + layout.indicatorSize / 2,
    y: layout.bounds.y + TOP_INSET + layout.indicatorSize / 2,
  }
}

describe('top indicator drag input', () => {
  it('keeps the mark under the cursor horizontally on every tick, whatever the window did in between', () => {
    const { placed, bounds, nudge } = windowAt()
    const start = markCenter(placed)
    const grabOffset = start.x - (bounds().x + placed.current().indicatorLeft)
    placed.press(start)
    placed.beginDrag()
    const path = [
      { x: 700, y: 74 },
      { x: 655, y: 90 },
      { x: 120, y: 40 },
      { x: 360, y: 500 },
      { x: 1300, y: 20 },
    ]
    for (const cursor of path) {
      const layout = placed.dragTo(cursor, true)
      // The OS cursor stays authoritative: mark origin = cursor − recorded grab offset.
      assert.equal(layout.anchorCenterX, cursor.x)
      assert.equal(bounds().x + layout.indicatorLeft, cursor.x - grabOffset)
      assert.equal(bounds().y, 0, 'the top edge stays pinned vertically')
      assert.equal(layout.bounds.width, 620)
      assert.equal(layout.bounds.height, 210)
      assert.ok(layout.indicatorLeft >= 0 && layout.indicatorLeft + layout.indicatorSize <= layout.bounds.width)
      // The dock only changes on release, even while the mark is near an edge.
      assert.equal(layout.dock, 'center')
      // A window nudged by the OS must not feed back into the next target.
      nudge({ ...bounds(), x: bounds().x + 17, y: bounds().y - 9 })
    }
  })

  it('ignores ticks until the gesture has passed the drag threshold; a press without drag never moves the window', async () => {
    const { placed, bounds } = windowAt()
    const before = bounds()
    placed.press(markCenter(placed))
    const untouched = placed.dragTo({ x: 0, y: 74 })
    assert.deepEqual(untouched.bounds, before)
    assert.deepEqual(bounds(), before)
    const state = await placed.endDrag({ x: 0, y: 74 })
    assert.deepEqual(bounds(), before)
    assert.equal(state.dock, 'center')
    assert.equal(state.bounds.x, 410)
    assert.equal(state.anchorCenterX, 720)
    // beginDrag without a press is inert too.
    const second = windowAt()
    second.placed.beginDrag()
    assert.deepEqual(second.placed.dragTo({ x: 100, y: 74 }).bounds, second.bounds())
  })

  it('keeps an expanded bar and its measured dropdown height while dragging, then docks left/right', async () => {
    const { placed, bounds } = windowAt()
    const base = placed.setExpanded(true, 150)
    assert.deepEqual(base.bounds, { x: 410, y: 0, width: 620, height: 334 })
    assert.equal(base.mode, 'expanded')
    placed.press(markCenter(placed))
    placed.beginDrag()
    const moving = placed.dragTo({ x: 120, y: 74 }, false)
    assert.equal(moving.mode, 'expanded')
    assert.equal(moving.bounds.width, 620)
    assert.equal(moving.bounds.height, 334)
    assert.equal(moving.panelHeight, 150)
    assert.equal(moving.anchorCenterX, 120)
    assert.equal(bounds().x, 0)
    const left = await placed.endDrag({ x: 120, y: 74 })
    assert.equal(left.dock, 'left')
    assert.equal(left.mode, 'expanded')
    assert.equal(left.panelHeight, 150)
    assert.deepEqual(left.bounds, { x: 0, y: 0, width: 620, height: 334 })
    assert.equal(left.indicatorLeft, 99)
    assert.equal(left.anchorCenterX, 142)

    placed.press(markCenter(placed))
    placed.beginDrag()
    placed.dragTo({ x: 1300, y: 74 })
    const right = await placed.endDrag({ x: 1300, y: 74 })
    assert.equal(right.dock, 'right')
    assert.equal(right.mode, 'expanded')
    assert.equal(right.panelHeight, 150)
    assert.deepEqual(right.bounds, { x: 820, y: 0, width: 620, height: 334 })
    assert.equal(right.indicatorLeft, 435)
    assert.equal(right.anchorCenterX, 1298)
  })

  it('snaps to the nearest anchor on release; the full 620×210 stage stays in the work area', async () => {
    const { placed, bounds } = windowAt()
    placed.press(markCenter(placed))
    placed.beginDrag()
    placed.dragTo({ x: 1439, y: 74 })
    const right = await placed.endDrag({ x: 1439, y: 74 })
    assert.equal(right.dock, 'right')
    assert.equal(bounds().x + bounds().width, 1440, 'window stays clamped in the work area')
    assert.equal(right.bounds.width, 620)
    assert.equal(right.bounds.height, 210)
    assert.equal(right.anchorCenterX, 1298)
    assert.equal('docked' in right, false)

    placed.press(markCenter(placed))
    placed.beginDrag()
    placed.dragTo({ x: 360, y: 74 })
    assert.equal((await placed.endDrag({ x: 360, y: 74 })).dock, 'left')
    assert.equal(bounds().x, 0)

    placed.press(markCenter(placed))
    placed.beginDrag()
    placed.dragTo({ x: 720, y: 74 })
    const center = await placed.endDrag({ x: 720, y: 74 })
    assert.equal(center.dock, 'center')
    assert.deepEqual(bounds(), { x: 410, y: 0, width: 620, height: 210 })
    assert.equal(center.anchorCenterX, 720)
  })
})

describe('top indicator wiring', () => {
  it('never reads a renderer-side window position while dragging; only four signal calls exist', () => {
    assert.doesNotMatch(code, /\bscreen[XY]\b/)
    assert.doesNotMatch(code, /api\.(move|clamp|origin)\(/)
    assert.doesNotMatch(code, /clientX - grab/)
    assert.match(code, /api\.dragPress\(\)/)
    assert.match(code, /api\.dragBegin\(\)/)
    assert.match(code, /api\.dragMove\(/)
    assert.match(code, /api\.dragEnd\(/)
  })

  it('exposes drag signals through the preload bridge and nothing that carries a position', () => {
    assert.match(preload, /dragPress\(\) \{\s*ipcRenderer\.send\('skydive:drag-press'\)/)
    assert.match(preload, /dragBegin\(\) \{\s*ipcRenderer\.send\('skydive:drag-begin'\)/)
    assert.match(preload, /dragMove\(canDock\) \{\s*ipcRenderer\.send\('skydive:drag-move', canDock !== false\)/)
    assert.match(preload, /dragEnd\(canDock\) \{\s*return ipcRenderer\.invoke\('skydive:drag-end', canDock !== false\)/)
    assert.doesNotMatch(preload, /skydive:(move|clamp|origin)\b/)
  })

  it('reads the drag cursor in the main process, in the same DIP space as the window, and persists dock changes', () => {
    assert.match(main, /screen\.getCursorScreenPoint\(\)/)
    assert.match(main, /ipcMain\.on\('skydive:drag-press'/)
    assert.match(main, /ipcMain\.handle\('skydive:drag-end'/)
    assert.doesNotMatch(main, /skydive:(move|clamp|origin)\b/)
    assert.match(main, /new FloatingPlacement\(/)
    assert.match(main, /writeStoredDock\(dockFile, dock\)/)
    assert.match(main, /readStoredDock\(dockFile\)/)
    assert.match(main, /restoreDock\(readStoredDock\(dockFile\)\)/)
  })

  it('expands with an optional measured dropdown height, and reads layout through onExpandState', () => {
    assert.match(preload, /setExpanded\(expanded, height\) \{\s*return ipcRenderer\.invoke\('skydive:expand', Boolean\(expanded\), typeof height === 'number' && Number\.isFinite\(height\) \? height : undefined\)/)
    assert.match(main, /ipcMain\.handle\('skydive:expand', \(event, expanded, height\) =>[\s\S]{0,500}?placement\.setExpanded\(expanded, typeof height === 'number' && Number\.isFinite\(height\) \? height : undefined\)/)
    assert.match(code, /function applyLayout\(state\) \{[\s\S]*?--indicator-left[\s\S]*?--anchor-x[\s\S]*?--panel-max-height[\s\S]*?document\.body\.dataset\.dock[\s\S]*?document\.body\.dataset\.mode/)
    assert.match(code, /api\.onExpandState\?\.\(\(state\) => \{\n\s+if \(state !== null && typeof state === 'object'\) applyLayout\(state\)/)
    assert.equal(floating.includes('dock-tab'), false)
    assert.equal(barCss.includes('dock-tab'), false)
    assert.equal(code.includes("classList.toggle('expand-left'"), false)
  })

  it('measures the drag threshold from the press point and activates only when no drag happened', () => {
    assert.match(code, /Math\.hypot\(event\.clientX - pressAt\.x, event\.clientY - pressAt\.y\) <= 4/)
    assert.match(code, /const dragged = await finishGesture\(\)\s*\n\s*if \(dragged \|\| skipClick\) \{\s*\n\s*skipClick = false\s*\n\s*return\s*\n\s*\}\s*\n\s*void activate\(\)/)
    assert.match(code, /function startBallDrag\(\) \{\s+dragging = true\s+document\.body\.classList\.add\('dragging'\)[\s\S]{0,160}?api\.dragBegin\(\)/)
    assert.match(code, /bindDragHandle\(ball, \(\) => openInput\(\{ focus: true \}\)\)/)
    assert.match(code, /bindDragHandle\(capsuleMain, \(\) => activateCapsule\(\)\)/)
  })

  it('ends the gesture on every release path, including cancel, a lost capture and a window blur', () => {
    assert.match(code, /function beginPointer\(element, event\) \{[\s\S]{0,420}?element\.setPointerCapture\(event\.pointerId\)/)
    assert.match(code, /window\.addEventListener\('blur', \(\) => \{\s*\n\s*if \(pointerHeld\) void finishGesture\(\)/)
    assert.match(code, /element\.addEventListener\('pointercancel', \(\) => \{ void finishGesture\(\) \}\)/)
    assert.match(code, /element\.addEventListener\('lostpointercapture', \(\) => \{ void finishGesture\(\) \}\)/)
    assert.match(code, /async function finishGesture\(\) \{[\s\S]{0,700}?dragging = false[\s\S]{0,240}?document\.body\.classList\.remove\('dragging'\)[\s\S]{0,500}?applyLayout\(await api\.dragEnd\(!\(running \|\| asking\(\)\)\)\)/)
    // A fresh pointerenter with no buttons held recovers a dropped pointerup.
    assert.match(code, /if \(pointerHeld && typeof event\.buttons === 'number' && event\.buttons === 0\) void finishGesture\(\)/)
  })

  it('has hover only as feedback: no hover expand/retract timers, no legacy hover shape or drag pause', () => {
    assert.equal(code.includes('scheduleHoverCollapse'), false)
    assert.equal(code.includes('setPill('), false)
    assert.equal(code.includes('api.setHover'), false)
    assert.match(code, /document\.body\.classList\.add\('hovering'\)/)
    assert.match(code, /document\.body\.classList\.remove\('hovering'\)/)
    // 1.0.2: the transparent window is click-through outside visible chrome, so the
    // hover X is tied to the mark itself rather than the whole transparent window.
    assert.match(barCss, /#indicator:hover #minimize/)
    assert.equal(barCss.includes('body.hovering #minimize'), false)
    assert.doesNotMatch(code, /pointerInside/)
  })
})

describe('hover capsule controls, minimize and Stop', () => {
  it('minimize X calls minimizeWidget only; Stop and panel Stop call requestStop', () => {
    const minStart = code.indexOf("minimizeButton.addEventListener('pointerdown'")
    assert.ok(minStart >= 0)
    const minBlock = code.slice(code.indexOf("minimizeButton.addEventListener('pointerdown'"), code.indexOf("conversationToggle.addEventListener('click'"))
    assert.match(minBlock, /minimizeButton\.addEventListener\('click'[\s\S]{0,220}?api\.minimizeWidget\?\.\(\)/)
    assert.equal(minBlock.includes('api.stop'), false)
    assert.equal(minBlock.includes('setExpanded'), false)
    assert.match(preload, /minimizeWidget\(\) \{\s*ipcRenderer\.send\('skydive:minimize-widget'\)/)
    assert.match(code, /stop\.addEventListener\('click', \(\) => \{ requestStop\(\) \}\)/)
    assert.match(code, /panelStop\.addEventListener\('click', \(\) => \{ requestStop\(\) \}\)/)
    assert.match(preload, /stop\(\) \{\s*ipcRenderer\.send\('skydive:stop'\)/)
    assert.match(main, /ipcMain\.on\('skydive:stop'[\s\S]{0,500}?write\(\{ type: 'stop' \}\)/)
  })

  it('capsule activation routes waveform clicks to toggleVoice and working/waiting clicks to the input', () => {
    assert.match(code, /function activateCapsule\(\) \{[\s\S]*?if \(kind === 'listening' \|\| kind === 'speaking'\) \{\s*\n\s+toggleVoice\(\)\s*\n\s+return\s*\n\s+\}[\s\S]*?void openInput\(\{ focus: true \}\)/)
    assert.match(code, /function toggleVoice\(\) \{\s*\n\s+if \(typeof api\.toggleVoice === 'function'\) \{\s*\n\s+api\.toggleVoice\(\)\s*\n\s+return true/)
    assert.match(preload, /toggleVoice\(\) \{\s*ipcRenderer\.send\('skydive:toggle-voice'\)/)
    assert.match(code, /voiceToggle\.addEventListener\('click'[\s\S]{0,260}?toggleVoice\(\)[\s\S]{0,120}?prompt\.focus/)
  })

  it('Esc dismisses menu/history first and then collapses; there is no double-Esc stop', () => {
    assert.equal(code.includes('lastEscAt'), false)
    assert.equal(code.includes('ESC_STOP_WINDOW_MS'), false)
    const esc = code.slice(code.indexOf("window.addEventListener('keydown', (event) => {\n    if (event.key !== 'Escape'"), code.indexOf("const selectionChip = document.querySelector"))
    assert.ok(esc.length > 0)
    assert.match(esc, /if \(permissionOpen\) \{\s*\n\s+event\.preventDefault\(\)\s*\n\s+setPermissionOpen\(false\)\s*\n\s+return/)
    assert.match(esc, /if \(historyOpen\) \{\s*\n\s+event\.preventDefault\(\)\s*\n\s+setHistoryOpen\(false\)\s*\n\s+return/)
    assert.match(esc, /if \(expanded && !asking\(\) && !tccGateVisible\) \{\s*\n\s+event\.preventDefault\(\)\s*\n\s+void closeInput\(true\)/)
    assert.equal(esc.includes('requestStop'), false)
  })

  it('suppresses the native right-click menu at the page and main process; no skydive:menu popup is reachable', () => {
    assert.match(code, /window\.addEventListener\('contextmenu', \(event\) => \{ event\.preventDefault\(\) \}\)/)
    const handlerStart = main.indexOf("created.webContents.on('context-menu'")
    assert.ok(handlerStart >= 0)
    const handlerEnd = main.indexOf('\n  })', handlerStart)
    const handler = main.slice(handlerStart, handlerEnd)
    assert.match(handler, /event\.preventDefault\(\)/)
    assert.equal(/showMenu|skydive:menu/.test(handler), false)
    assert.equal(/showMenu\(created\.webContents\)/.test(main), false)
  })

  it('a user-requested stop settles to idle instead of the red error ring', () => {
    assert.match(code, /let userStopRequested = false/)
    assert.match(code, /function requestStop\(\) \{\n\s+if \(running\) userStopRequested = true\n\s+api\.stop\(\)/)
    assert.match(code, /else if \(userStopRequested \|\| userStopSuppressed\) \{\n\s+userStopRequested = false\n\s+userStopSuppressed = true\n\s+indicatorError = false/)
    assert.match(code, /if \(userStopSuppressed\) return 'idle'/)
    assert.match(code, /if \(state === 'error' && !userStopSuppressed\) indicatorError = true/)
  })

  it('opening history never turns a replayed tool failure into the live red error ring', () => {
    // History still renders its failed tool card. Only the transient error indicator is
    // suppressed: a connection/history snapshot settles the widget to idle, and a normal
    // turn end clears an error from that turn instead of latching it forever.
    assert.match(code, /function setRunning\(next, interrupted = false, snapshot = false\) \{/)
    assert.match(code, /if \(snapshot\) \{\n\s+indicatorError = false\n\s+userStopRequested = false\n\s+userStopSuppressed = false\n\s+\}/)
    assert.match(code, /else if \(interrupted && !snapshot\) \{\n\s+indicatorError = true\n\s+\} else \{\n\s+indicatorError = false\n\s+\}/)
    assert.match(code, /else if \(item\.type === 'turn'\) setRunning\(item\.running === true, item\.interrupted === true, item\.snapshot === true\)/)
  })

  it('a physical-input take-over leaves the indicator idle and shows the hint over the bar', () => {
    assert.match(code, /else if \(item\.type === 'takeover'\) \{\n\s+userStopSuppressed = true\n\s+indicatorError = false\n\s+showHint\(messages\.takeover\)\n\s+syncIndicator\(\)\n\s+\}/)
    assert.match(shell, /takeover: '已由你接管，任务已停止'/)
    assert.match(shell, /takeover: 'You took over — task stopped'/)
    assert.match(main, /if \(record\.type === 'takeover'\) \{[\s\S]{0,220}?win\.webContents\.send\('skydive:takeover'\)\n\s+return/)
    assert.match(preload, /onTakeover\(callback\) \{\s+ipcRenderer\.on\('skydive:takeover', \(\) => callback\(\)\)\s+\}/)
    assert.match(code, /api\.onTakeover\?\.\(\(\) => \{ stage\(\{ type: 'takeover' \}\) \}\)/)
    assert.match(barCss, /body #widget #hint \{[\s\S]{0,220}?z-index: 60/)
  })
})

describe('Skydive mark states and motion', () => {
  it('maps the size setting to physical pixels and boots on the smaller default mark (86px = two thirds of 128)', () => {
    assert.match(geometry, /export const INDICATOR_PIXELS: Record<IndicatorSize, number> = \{ 40: 70, 48: 86, 56: 102 \}/)
    assert.equal(BALL_SIZE, 86)
    assert.equal(INDICATOR_PIXELS[48], 86)
    assert.match(floating, /id="indicator" data-state="idle"/)
    assert.match(floating, /id="mark-shell"/)
    assert.match(floating, /id="ball"[\s\S]{0,900}?id="ball-gif" src="deepseek-whale\.svg"/)
    assert.doesNotMatch(floating, /deepseek-avatar-square|\.gif"|id="ball-orbit"/)
  })

  it('derives the five indicator states and uses the new Skydive motion language', () => {
    assert.match(code, /function indicatorState\(\) \{\n\s+if \(asking\(\)\) return 'waiting'\n\s+if \(running\) return toolActive\(\) \? 'acting' : 'thinking'\n\s+if \(userStopSuppressed\) return 'idle'\n\s+if \(indicatorError\) return 'error'\n\s+return 'idle'/)
    assert.match(code, /document\.body\.dataset\.state = state/)
    assert.match(code, /function capsuleView\(\) \{[\s\S]*?if \(state === 'waiting'\) return \{ kind: 'waiting', text: messages\.stateWaiting, showStop: false \}/)
    assert.match(code, /if \(state === 'thinking' \|\| state === 'acting'\) \{[\s\S]{0,320}?kind: 'working',[\s\S]{0,260}?showStop: true/)
    for (const selector of ['body[data-state="thinking"] #widget #ball-ring {', 'body[data-state="acting"] #widget #ball-ring {', 'body[data-state="waiting"] #widget #ball-ring {', 'body[data-state="error"] #widget #ball-ring {']) {
      assert.ok(barCss.includes(selector), selector)
    }
    for (const [needle, motion] of [
      ['sk-mark-breathe 4.8s', 'idle breathing'],
      ['sk-mark-sway 7.2s', 'idle sway'],
      ['sk-holo-rotate 12s', 'holo sheen'],
      ['sk-shine-sweep 8.2s', 'diagonal sweep'],
      ['sk-ring-spin 1.25s', 'thinking core light'],
      ['sk-ring-spin 0.82s', 'acting core light'],
      ['sk-ripple 1.5s', 'acting ripple'],
      ['sk-mark-breathe 0.78s', 'speaking tremble breathing'],
      ['sk-mark-tremble 0.46s', 'speaking tremor'],
      ['sk-ripple 0.96s', 'speaking ripple'],
      ['sk-speak-pulse 0.78s', 'speaking halo'],
      ['sk-listen-glow 2.4s', 'listening halo'],
      ['sk-wave-bar 0.94s', 'waveform bar'],
      ['sk-capsule-morph 300ms', 'capsule morph'],
    ] as const) {
      assert.ok(barCss.includes(needle), `${motion}: ${needle}`)
    }
    assert.match(barCss, /@media \(prefers-reduced-motion: reduce\)/)
    for (const [key, label] of [['stateIdle', '待命中'], ['stateThinking', '思考中…'], ['stateActing', '正在操作…'], ['stateWaiting', '等待你的回答…'], ['stateError', '出了点问题'], ['stateSpeaking', '正在播报…'], ['voiceListening', '正在聆听…']] as const) {
      assert.ok(shell.includes(`${key}: '${label}'`), `${key}: ${label}`)
    }
  })

  it('draws the glass-whale mark as one all-vector SVG: traced silhouette, iridescent washes, specular highlights, navy fin, unchanged animation hooks', () => {
    assert.match(whale, /width="128" height="128" viewBox="0 0 128 128"/)
    assert.match(whale, /id="sk-whale"/)
    assert.match(whale, /id="sk-whale-clip"/)
    // Iridescent body tokens (violet crown -> periwinkle -> royal -> azure -> cyan).
    assert.match(whale, /#9488F6/)
    assert.match(whale, /#255BDD/)
    assert.match(whale, /#1587EF/)
    assert.match(whale, /#19AFF8/)
    assert.match(whale, /#42D2FF/)
    assert.match(whale, /id="sk-azurite"/)
    assert.match(whale, /id="sk-violet"/)
    // The original navy fin family and its class survive: nested in the central eye, same hidden path shape.
    assert.match(whale, /class="sk-mark-fin"/)
    assert.match(whale, /#0A2A6B/)
    assert.match(whale, /#0C449E/)
    assert.match(whale, /#1A6A9E/)
    assert.match(whale, /M45\.8 40\.6 C51\.3 38\.4 57\.2 42\.0 62\.4 45\.0 L77\.8 53\.7/)
    // Pure vector: no embedded raster/data URI/external image, and both embedded animation hooks remain.
    assert.equal(/<image\b|data:image|href="https?:/.test(whale), false)
    assert.match(whale, /sk-mark-glow/)
    assert.match(whale, /sk-sheen/)
    assert.match(whale, /@keyframes sk-mark-glow/)
    assert.match(whale, /@keyframes sk-mark-sheen/)
    assert.match(whale, /prefers-reduced-motion: reduce/)
    assert.equal(/whale-tail|whale-eye|whale-spout|whale-blink|whale-swim/.test(whale), false)
    assert.equal(/ball-orbit|orbit-spark|stardust/.test(floating + barCss), false)
    assert.equal(floating.includes('id="voice-wave"'), false)
    assert.equal(floating.includes('id="ball-badge"'), false)
    // The CSS mask keeps the fin deep navy while the holo sheen moves over the cloud body.
    assert.match(read('../assets/cloud-mask.svg'), /fill-rule="evenodd"/)
    assert.ok(barCss.includes('mask: url("cloud-mask.svg") center / 100% 100% no-repeat'))
    assert.match(barCss, /#ball-holo,\s*\n#ball-shine \{/)
  })

  it('gives hover, press and drag distinct lifting feedback and cleans the drag class up', () => {
    assert.match(barCss, /body #widget #ball:hover \{[\s\S]{0,260}?transform: scale\(1\.04\)/)
    assert.match(barCss, /body #widget #ball:active \{[\s\S]{0,240}?scale\(0\.975\)/)
    assert.match(barCss, /body\.dragging #widget #ball \{[\s\S]{0,220}?scale\(1\.045\)/)
    assert.match(code, /function startBallDrag\(\) \{\s+dragging = true\s+document\.body\.classList\.add\('dragging'\)/)
    assert.match(code, /async function finishGesture\(\) \{[\s\S]{0,700}?dragging = false[\s\S]{0,240}?document\.body\.classList\.remove\('dragging'\)/)
  })

  it('opens from the mark with a plip, a glass bead clip-path bloom and a synced panel unfold', () => {
    // Dock glide uses one timing vocabulary: native window (JS easeOutCubic) and
    // stage-relative mark/capsule movement (same 340ms curve) add into one glide.
    assert.match(barCss, /--sk-snap-ms: 340ms;/)
    assert.match(barCss, /--sk-drop-ms: 680ms;/)
    assert.match(barCss, /#widget #indicator \{[\s\S]{0,900}?transition: left var\(--sk-snap-ms\) var\(--sk-motion-fluid\)/)
    assert.match(barCss, /transition: left var\(--sk-snap-ms\) var\(--sk-motion-fluid\), opacity 220ms ease/)
    assert.match(barCss, /body\.dragging #widget #capsule \{\s+transition: none;/)
    assert.match(main, /snapBounds\(bounds:[\s\S]{0,1800}?easeOutCubic\(progress\)[\s\S]{0,400}?setInterval\(step, 16\)/)
    assert.match(main, /const layout = placement\.dragTo\(cursorPoint\(\)\)[\s\S]{0,420}?win\.webContents\.send\('skydive:expand-state', layout\)/)

    // The hidden composer is a small bead directly below the mark's real anchor;
    // expanded, the same clipped surface stretches to the full 580px glass pill.
    assert.match(barCss, /clip-path: inset\(0 calc\(100% - var\(--anchor-x, 310px\) - 4px\) 0 calc\(var\(--anchor-x, 310px\) - 44px\) round 26px\);/)
    assert.match(barCss, /body\.expanded #widget #composer \{[\s\S]{0,900}?clip-path: inset\(0 0 0 0 round 26px\);[\s\S]{0,240}?clip-path var\(--sk-drop-ms\) var\(--sk-motion-drop\)/)
    assert.match(code, /px\('--drop-origin-x', state\.anchorX - 20\)/)
    for (const motion of ['sk-mark-plip', 'sk-drop-ripple', 'sk-panel-bloom']) {
      assert.match(barCss, new RegExp(`@keyframes ${motion} \\{`))
    }
    assert.match(barCss, /body\.mark-plip #widget #ball \{\s+animation: sk-mark-plip 620ms var\(--sk-motion-fluid\) both;/)
    assert.match(barCss, /body\.mark-plip #widget #ball-ripple i[\s\S]{0,240}?animation: sk-drop-ripple 600ms var\(--sk-motion-fluid\) both;/)
    assert.match(barCss, /body #widget #panel:not\(\[hidden\]\) \{[\s\S]{0,360}?animation: sk-panel-bloom 560ms var\(--sk-motion-drop\) both;/)
    assert.match(code, /function playMarkPlip\(\) \{[\s\S]{0,520}?document\.body\.classList\.add\('mark-plip'\)/)
    assert.match(code, /if \(!wasExpanded\) \{\s+resizeToken\+\+\s+lastRequestedPanelHeight = -1\s+playMarkPlip\(\)\s+\}/)
  })
})
