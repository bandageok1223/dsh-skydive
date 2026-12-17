import { createRequire, Module } from 'node:module'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

const here = fileURLToPath(new URL('.', import.meta.url))

function source(relative: string): string {
  return readFileSync(join(here, relative), 'utf8').replaceAll('\r\n', '\n')
}

/** Strip block and line comments for source-level pins of live code. */
function live(text: string): string {
  return text.replaceAll(/\/\*[\s\S]*?\*\//g, '').replaceAll(/^\s*\/\/.*$/gm, '')
}

interface Bridge {
  [key: string]: unknown
}

/** Load a sandboxed CJS preload with a fake electron module. */
function loadPreload(relative: string, globalName: string): {
  api: Bridge
  sent: unknown[][]
  listeners: Map<string, (event: unknown, ...args: unknown[]) => void>
} {
  const listeners = new Map<string, (event: unknown, ...args: unknown[]) => void>()
  const sent: unknown[][] = []
  const exposed: Record<string, Bridge> = {}
  const electron = {
    contextBridge: {
      exposeInMainWorld(name: string, value: Bridge) { exposed[name] = value },
    },
    ipcRenderer: {
      send(...args: unknown[]) { sent.push(args) },
      invoke() { return Promise.resolve() },
      on(channel: string, listener: (event: unknown, ...args: unknown[]) => void) {
        listeners.set(channel, listener)
      },
    },
  }
  const loader = Module as unknown as {
    _resolveFilename: (request: string, parent: unknown, isMain: boolean, options: unknown) => string
    _cache: Record<string, { id: string, filename: string, loaded: boolean, exports: unknown }>
  }
  const original = loader._resolveFilename
  const mockId = `electron-mock-dsh-skydive-${relative}`
  loader._resolveFilename = function (request, parent, isMain, options) {
    if (request === 'electron') return mockId
    return original.call(this, request, parent, isMain, options)
  }
  loader._cache[mockId] = { id: mockId, filename: mockId, loaded: true, exports: electron }
  const filename = join(here, '..', relative)
  delete loader._cache[filename]
  try {
    createRequire(import.meta.url)(filename)
  } finally {
    loader._resolveFilename = original
    delete loader._cache[mockId]
    delete loader._cache[filename]
  }
  return { api: exposed[globalName] ?? {}, sent, listeners }
}

describe('floating preload camera button bridge', () => {
  it('exposes openCircle() under window.dshSkydive and sends skydive:circle-open', () => {
    const { api, sent } = loadPreload('preload.cjs', 'dshSkydive')
    assert.equal(typeof api.openCircle, 'function')
    ;(api.openCircle as () => void)()
    assert.deepEqual(sent, [['skydive:circle-open']])
  })
})

describe('circle overlay preload bridge (window.dshSkydiveCircle)', () => {
  it('reports completion, cancel, hide and phase on skydive: channels', () => {
    const { api, sent } = loadPreload('circle-preload.cjs', 'dshSkydiveCircle')
    assert.equal(typeof api.complete, 'function')
    ;(api.complete as (payload: unknown) => void)({
      rect: { x: 10, y: 20, width: 300, height: 180 },
      points: [{ x: 1, y: 2, extra: 1 }],
      polygon: [{ x: 1, y: 2, extra: 1 }, { x: 5, y: 2 }, { x: 5, y: 8 }, { x: 1, y: 8 }],
      shape: 'ellipse',
      junk: true,
    })
    assert.deepEqual(sent[0], ['skydive:circle-complete', {
      rect: { x: 10, y: 20, width: 300, height: 180 },
      points: [{ x: 1, y: 2, extra: 1 }],
      polygon: [{ x: 1, y: 2 }, { x: 5, y: 2 }, { x: 5, y: 8 }, { x: 1, y: 8 }],
      shape: 'ellipse',
    }])
    ;(api.complete as (payload: unknown) => void)(null)
    assert.deepEqual(sent[1], ['skydive:circle-complete', {}])
    // Unknown shape ids are dropped; polygon is capped to 4096 vertices.
    const tooMany = Array.from({ length: 4100 }, (_, index) => ({ x: index, y: index }))
    ;(api.complete as (payload: unknown) => void)({ rect: { x: 0, y: 0, width: 10, height: 10 }, polygon: tooMany, shape: 'triangle' })
    const capped = sent[2]?.[1] as { polygon?: unknown[], shape?: unknown }
    assert.equal(capped.polygon?.length, 4096)
    assert.equal('shape' in capped, false)
    ;(api.cancel as () => void)()
    ;(api.hide as () => void)()
    ;(api.phase as (value: unknown) => void)('drawing')
    ;(api.phase as (value: unknown) => void)('adjust')
    ;(api.phase as (value: unknown) => void)('confirming')
    ;(api.phase as (value: unknown) => void)('idle')
    ;(api.phase as (value: unknown) => void)('bogus')
    assert.deepEqual(sent.slice(3), [
      ['skydive:circle-cancel'],
      ['skydive:circle-hide'],
      ['skydive:circle-phase', 'drawing'],
      ['skydive:circle-phase', 'adjust'],
      ['skydive:circle-phase', 'confirming'],
      ['skydive:circle-phase', 'idle'],
    ])
  })

  it('subscribes to arm, disarm and appearance messages from main', () => {
    const { api, listeners } = loadPreload('circle-preload.cjs', 'dshSkydiveCircle')
    const seen: unknown[] = []
    let disarmed = 0
    const commits: unknown[] = []
    ;(api.onArm as (callback: (payload: unknown) => void) => void)((payload) => seen.push(payload))
    ;(api.onDisarm as (callback: () => void) => void)(() => { disarmed += 1 })
    ;(api.onCommit as (callback: (payload: unknown) => void) => void)((payload) => commits.push(payload))
    ;(api.onAppearance as (callback: (payload: unknown) => void) => void)((payload) => seen.push(payload))
    const payload = { display: { x: 0, y: 0, width: 1440, height: 900, scale: 2 }, cursor: { x: 10, y: 20 }, locale: 'zh', alt: true }
    listeners.get('skydive:circle-arm')?.({}, payload)
    listeners.get('skydive:circle-disarm')?.({})
    listeners.get('skydive:circle-commit')?.({}, { reason: 'alt-up' })
    listeners.get('skydive:circle-appearance')?.({}, { locale: 'en' })
    assert.deepEqual(seen, [payload, { locale: 'en' }])
    assert.deepEqual(commits, [{ reason: 'alt-up' }])
    assert.equal(disarmed, 1)
  })

  it('does not expose the overlay bridge to the floating page', () => {
    const { api } = loadPreload('preload.cjs', 'dshSkydiveCircle')
    assert.deepEqual(api, {})
  })
})

describe('circle overlay main wiring', () => {
  const main = source('../src/main.ts')
  const overlays = source('../src/overlays.ts')
  const circle = source('../src/circle.ts')
  const packageJson = JSON.parse(source('../package.json')) as { exports?: Record<string, string>; files?: string[] }
  const tsdown = source('../tsdown.config.ts')

  it('registers skydive:circle-open on the floating page only and arms through overlays', () => {
    assert.match(main, /ipcMain\.on\('skydive:circle-open', \(event\) => \{\s*\n\s+if \(!fromBall\(event\) \|\| !overlays\) return\s*\n\s+overlays\.circleArm\(\)\s*\n+\s*\}\)/)
    assert.match(main, /circleArm\(\): void/)
    assert.match(main, /if \(overlays\?\.deliver\(message\)\) return/)
  })

  it('wires the circle controller into overlays: appearance, chrome list, cloak and host messages', () => {
    assert.match(overlays, /import \{ attachCircle \} from '\.\/circle\.ts'/)
    assert.match(overlays, /const circle = attachCircle\(\{ write: deps\.write, locale: \(\) => language \}\)/)
    assert.match(overlays, /if \(circle\.deliver\(message\)\) return true\s*\n\s+if \(lasso\.deliver\(message\)\) return true/)
    assert.match(overlays, /lasso\.appearance\(payload\)\s*\n\s+circle\.setLocale\(payload\.locale\)/)
    assert.match(overlays, /circle\.window\(\), \.\.\.lasso\.chromeWindows\(\)/)
    assert.match(overlays, /\{ window: \(\) => circle\.window\(\), resting: false \}/)
    assert.match(overlays, /circleArm\(\): void \{\s*\n\s+circle\.arm\(\)\s*\n+\s*\},/)
    // The floating bar is shown and focused when a circled screenshot attaches so typing works.
    assert.match(overlays, /if \(channel === 'skydive:lasso-attach'\) \{[\s\S]{0,260}?if \(!ball\.isVisible\(\)\) ball\.show\(\)\s*\n\s+ball\.focus\(\)/)
  })

  it('creates the transparent, focusable fullscreen overlay with its own preload', () => {
    assert.match(circle, /const PRELOAD = fileURLToPath\(new URL\('\.\.\/circle-preload\.cjs', import\.meta\.url\)\)/)
    assert.match(circle, /const PAGE = fileURLToPath\(new URL\('\.\.\/assets\/circle\.html', import\.meta\.url\)\)/)
    const options = circle.slice(circle.indexOf('new BrowserWindow({'), circle.indexOf('denyWindowPermissions(created)'))
    for (const expected of [/frame: false/, /transparent: true/, /alwaysOnTop: true/, /skipTaskbar: true/, /focusable: true/, /show: false/, /backgroundColor: '#00000000'/, /preload: PRELOAD/, /contextIsolation: true/, /nodeIntegration: false/, /sandbox: true/]) {
      assert.match(options, expected)
    }
    assert.match(circle, /created\.webContents\.on\('will-navigate', \(event\) => \{ event\.preventDefault\(\) \}\)/)
    assert.match(circle, /created\.webContents\.on\('context-menu', \(event\) => \{ event\.preventDefault\(\) \}\)/)
    assert.match(circle, /created\.setAlwaysOnTop\(true, 'screen-saver'\)/)
    assert.match(circle, /const target = screen\.getDisplayNearestPoint\(\{ x: Math\.round\(cursor\.x\), y: Math\.round\(cursor\.y\) \}\)/)
    assert.match(circle, /scale: target\.scaleFactor/)
    assert.match(circle, /pendingCursor = \{ x: cursor\.x - bounds\.x, y: cursor\.y - bounds\.y \}/)
    assert.match(circle, /active\.setBounds\(\{ x: display\.x, y: display\.y, width: display\.width, height: display\.height \}\)/)
    assert.match(circle, /active\.webContents\.send\('skydive:circle-arm', \{\s*\n\s+display,\s*\n\s+cursor: \{ x: pendingCursor\.x, y: pendingCursor\.y \},\s*\n\s+locale,\s*\n\s+alt: altHeld,\s*\n\s+\}\)\s*\n\s+active\.show\(\)\s*\n\s+active\.focus\(\)/)
  })

  it('consumes circle-gesture armed true/false and only lazily creates the window on arm', () => {
    assert.match(circle, /deliver\(message: unknown\): boolean \{\s*\n\s+const armed = readCircleGesture\(message\)\s*\n\s+if \(armed === undefined\) return false\s*\n\s+if \(armed\) arm\('alt'\)\s*\n\s+else disarm\(\)\s*\n\s+return true\s*\n+\s*\}/)
    const attach = circle.slice(circle.indexOf('export function attachCircle'), circle.indexOf('function arm(source:'))
    const beforeFactory = attach.slice(0, attach.indexOf('function createOverlay(): BrowserWindow'))
    assert.equal(/new BrowserWindow|createOverlay\(\)/.test(beforeFactory), false, 'no overlay window is created when the controller is attached')
    const arm = circle.slice(circle.indexOf('function arm(source:'), circle.indexOf('function disarm(): void'))
    assert.match(arm, /let created = overlay\s*\n\s+if \(created === undefined \|\| created\.isDestroyed\(\)\) created = createOverlay\(\)/)
    // Repeated arm / held Alt never resets an in-flight stroke or adjustment box.
    assert.match(arm, /if \(session\.state === 'drawing' \|\| session\.state === 'adjust' \|\| session\.state === 'confirming'\) return/)
    assert.match(arm, /altHeld = source === 'alt'/)
  })

  it('accepts completion only from the overlay, hides first, then writes the converted lasso-action', () => {
    assert.match(circle, /ipcMain\.on\('skydive:circle-complete', onComplete\)/)
    assert.match(circle, /ipcMain\.on\('skydive:circle-phase', onPhase\)/)
    assert.match(circle, /ipcMain\.on\('skydive:circle-cancel', onCancel\)/)
    assert.match(circle, /ipcMain\.on\('skydive:circle-hide', onHide\)/)
    const onComplete = circle.slice(circle.indexOf('const onComplete ='), circle.indexOf('const onPhase ='))
    assert.match(onComplete, /if \(!fromOverlay\(event\)\) return/)
    assert.match(onComplete, /if \(session\.state === 'sent'\) return/)
    assert.match(onComplete, /const resolved = resolveCircleCompletion\(payload, display\)/)
    assert.match(onComplete, /if \(resolved === undefined\) \{\s*\n\s+hideNow\(true\)\s*\n\s+return\s*\n+\s*\}/)
    assert.match(onComplete, /if \(!session\.complete\(\)\) return/)
    const hideAt = onComplete.indexOf('hideWindow()')
    const writeAt = onComplete.indexOf('deps.write(buildLassoActionMessage(resolved.rect, display, dipConverter(), process.platform, resolved.polygon, resolved.shape))')
    assert.ok(hideAt > 0 && writeAt > hideAt, 'the overlay is hidden before lasso-action reaches the host')
    assert.match(onComplete, /type: 'lasso-action'|buildLassoActionMessage/)
    assert.match(circle, /const convert = screen\.dipToScreenRect/)
    assert.match(circle, /return \(window, rect\) => convert\.call\(screen, window, rect\)/)
  })

  it('handles late Alt release: confirming and sent survive, drawing/idle cancel and reset the page', () => {
    const disarm = circle.slice(circle.indexOf('function disarm(): void'), circle.indexOf('const onComplete ='))
    assert.match(disarm, /const result = session\.disarm\(\)/)
    // 0.9.2: Alt released while adjusting asks the page to commit the current shape immediately.
    assert.match(disarm, /if \(result\.commit\) \{[\s\S]{0,320}?startWatchdog\(\)\s*\n\s+sendToOverlay\('skydive:circle-commit', \{ reason: 'alt-up' \}\)\s*\n\s+return\s*\n+\s*\}/)
    assert.match(disarm, /if \(result\.state === 'confirming' \|\| result\.state === 'sent'\) \{[\s\S]{0,260}?return\s*\n\s+\}/)
    assert.match(disarm, /if \(result\.reset\) sendToOverlay\('skydive:circle-disarm'\)\s*\n\s+hideWindow\(\)/)
    const onCancel = circle.slice(circle.indexOf('const onCancel ='), circle.indexOf('const onHide ='))
    assert.match(onCancel, /if \(!session\.cancelRequest\(\)\) return\s*\n\s+hideNow\(false\)/)
    assert.match(circle, /if \(next === 'confirming'\) \{\s*\n\s+if \(before !== 'confirming'\) startWatchdog\(\)/)
    assert.match(circle, /export const CIRCLE_CONFIRM_WATCHDOG_MS = 2000/)
    // Phase relay accepts the new adjust phase; watchdog covers a commit that never completes.
    assert.match(circle, /if \(phase !== 'idle' && phase !== 'drawing' && phase !== 'adjust' && phase !== 'confirming'\) return/)
    assert.match(circle, /if \(session\.state !== 'confirming' && session\.state !== 'adjust'\) return/)
  })

  it('ships the preload + geometry bundle entries and update-circle arm locale messages', () => {
    assert.equal(packageJson.exports?.['./circle-preload.cjs'], './circle-preload.cjs')
    assert.ok(packageJson.files?.includes('circle-preload.cjs'))
    assert.ok(packageJson.files?.includes('lib'))
    assert.ok(packageJson.files?.includes('assets'))
    assert.match(tsdown, /entry: \{ main: 'src\/main\.ts', 'circle-geometry': 'src\/circle-geometry\.ts' \}/)
    assert.match(circle, /sendToOverlay\('skydive:circle-appearance', \{ locale \}\)/)
    assert.match(circle, /disable|denyWindowPermissions\(created\)/)
  })
})

describe('circle overlay page and styling', () => {
  const html = source('../assets/circle.html')
  const css = source('../assets/circle.css')
  const js = live(source('../assets/circle.js'))

  it('ships the overlay markup with a strict CSP, canvas, reticle, badge, hint and toast', () => {
    assert.match(html, /Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'"/)
    assert.match(html, /<canvas id="stage" aria-hidden="true">/)
    assert.match(html, /<div id="crosshair" aria-hidden="true">/)
    for (const arm of ['ch-arm-n', 'ch-arm-e', 'ch-arm-s', 'ch-arm-w']) assert.match(html, new RegExp(`class="ch-arm ${arm}"`))
    assert.match(html, /<div id="size-badge" hidden aria-hidden="true"><span id="size-badge-text"><\/span><\/div>/)
    assert.match(html, /<div id="hint" aria-hidden="true">/)
    assert.match(html, /<div id="toast" role="status" aria-live="polite" hidden><\/div>/)
    assert.match(html, /<script type="module" src="circle\.js"><\/script>/)
    assert.equal(js.includes('innerHTML'), false, 'the overlay never injects HTML, only textContent')
  })

  it('paints 35% dim, melts holes with destination-out, 2.5px ice-blue gradient stroke with comet tail and a ≤200ms settle', () => {
    assert.match(js, /const CONFIRM_MS = 190/)
    assert.match(js, /const ENTER_MS = 140/)
    assert.match(js, /const DIM_ALPHA = 0\.35/)
    assert.match(js, /const STROKE_WIDTH = 2\.5/)
    assert.match(js, /const COMET_TAIL_PX = 132/)
    assert.match(js, /const MELT_WIDE = 46/)
    assert.match(js, /const MELT_MID = 24/)
    assert.match(js, /const MELT_CORE = 10/)
    assert.match(js, /ctx\.fillStyle = `rgba\(4, 9, 20, \$\{curtain\.toFixed\(4\)\}\)`/)
    assert.match(js, /ctx\.globalCompositeOperation = 'destination-out'[\s\S]{0,420}?ctx\.strokeStyle = 'rgba\(0, 0, 0, 0\.38\)'/)
    assert.match(js, /ctx\.lineWidth = STROKE_WIDTH\s*\n\s*traceOpen\(pts\)\s*\n\s*ctx\.stroke\(\)/)
    assert.match(js, /ctx\.shadowColor = 'rgba\(70, 184, 255, 0\.85\)'/)
    assert.ok(js.includes("'#a4f0ff'") && js.includes("'#6bd8ff'") && js.includes("'#45a8ff'") && js.includes("'#3f82ff'"))
    assert.match(js, /ctx\.createLinearGradient\(box\.x, box\.y, box\.x \+ box\.width, box\.y \+ box\.height\)/)
    // Comet tail fades in from the far end and ends in a bright bead under the pen tip.
    assert.match(js, /const alpha = Math\.pow\(t, 1\.8\) \* 0\.9/)
    assert.match(js, /ctx\.arc\(head\.x, head\.y, 2\.1, 0, Math\.PI \* 2\)/)
    // Snapping, outline sampling and adjust resize come from the shared built geometry bundle.
    assert.match(js, /\} from '\.\.\/lib\/circle-geometry\.js'/)
    for (const name of ['CIRCLE_LIMITS', 'CIRCLE_SHAPE_LIMITS', 'classifyCircleShape', 'freehandPolygon', 'normalizePolygon', 'resizeRectFromCorner', 'shapePolygon', 'shouldAutoCloseByProximity', 'shouldAutoCloseOnDwell']) {
      assert.match(js, new RegExp(`\\b${name}\\b`), `circle.js imports/uses ${name}`)
    }
    assert.match(js, /function tracePolygon\(polygon\) \{[\s\S]{0,220}?ctx\.closePath\(\)/)
    assert.match(js, /ctx\.fillStyle = 'rgba\(0, 0, 0, 1\)'\s*\n\s*ctx\.fill\(\)/, 'closed shapes melt their interior completely')
    // Confirm interior melts as the settle progresses; halo expands and fades.
    assert.match(js, /ctx\.fillStyle = `rgba\(0, 0, 0, \$\{ease\.toFixed\(4\)\}\)`\s*\n\s*ctx\.fill\(\)/)
    assert.match(js, /ctx\.lineWidth = STROKE_WIDTH \+ 9 \* progress/)
    assert.match(js, /ctx\.lineWidth = STROKE_WIDTH \+ 1\.5 \* pulse/)
    assert.match(css, /--circle-stroke-width: 2\.5px;/)
    assert.match(css, /--circle-dim: rgba\(4, 9, 20, 0\.35\);/)
  })

  it('batches paint into requestAnimationFrame, adapts to devicePixelRatio and uses pointer capture', () => {
    assert.match(js, /function invalidate\(\) \{\s*\n\s+if \(frame !== 0\) return\s*\n\s+frame = requestAnimationFrame\(tick\)\s*\n+\s*\}/)
    assert.match(js, /const again = paint\(now\)\s*\n\s+if \(again\) invalidate\(\)/)
    assert.match(js, /canvas\.width = Math\.max\(1, Math\.round\(viewport\.width \* dpr\)\)/)
    assert.match(js, /canvas\.height = Math\.max\(1, Math\.round\(viewport\.height \* dpr\)\)/)
    assert.match(js, /const ratio = Math\.max\(window\.devicePixelRatio \|\| 1, display\.scale \|\| 1\)/)
    assert.match(js, /ctx\.setTransform\(dpr, 0, 0, dpr, 0, 0\)/)
    assert.match(js, /root\.setPointerCapture\(pointerId\)/)
    assert.match(js, /window\.addEventListener\('pointerdown'/)
    assert.match(js, /window\.addEventListener\('pointermove'/)
    assert.match(js, /window\.addEventListener\('pointerup'/)
    assert.match(js, /window\.addEventListener\('resize', resizeCanvas\)/)
  })

  it('auto-closes by proximity or dwell into a closed preview, snaps on release, rejects softly and cancels on Esc/right-click', () => {
    assert.match(js, /if \(shouldAutoCloseByProximity\(points\)\) \{\s*\n\s+autoCloseStroke\(\)\s*\n\s+return\s*\n+\s*\}/)
    assert.match(js, /if \(shouldAutoCloseOnDwell\(points, idle\)\) \{\s*\n\s+autoCloseStroke\(\)\s*\n\s+return\s*\n+\s*\}/)
    assert.match(js, /function autoCloseStroke\(\) \{[\s\S]{0,420}?const closed = prepareClosed\(points\)[\s\S]{0,220}?autoClosed = closed/)
    assert.match(js, /if \(autoClosed !== null\) \{\s*\n\s+const closed = autoClosed\s*\n\s+autoClosed = null\s*\n\s+releaseClosed\(closed\)\s*\n\s+return\s*\n+\s*\}/)
    assert.match(js, /function releaseClosed\(closed\) \{\s*\n\s+if \(roundAlt\) \{\s*\n\s+enterAdjust\(closed\)\s*\n\s+return\s*\n\s+\}\s*\n\s+beginConfirm\(closed\)/)
    assert.match(js, /function rejectStroke\(\) \{[\s\S]{0,520}?api\?\.phase\?\.\('idle'\)\s*\n\s+showToast\(copy\(\)\.tooSmall\)/)
    assert.ok(js.includes("tooSmall: '再画大一点'"))
    assert.ok(js.includes("confirm: '已圈住 · 直接说或输入指令发送'"))
    assert.ok(js.includes("drawing: '按住左键拖一圈 · 回到起点或稍作停顿自动闭合'"))
    assert.ok(js.includes("adjust: '拖动角点/切换形状微调 · Enter 或松开 Alt 立即确认 · Esc 取消'"))
    assert.match(js, /tooSmall: 'Draw a bigger loop'/)
    assert.match(js, /if \(event\.key !== 'Escape' && event\.key !== 'Esc'\) return\s*\n\s+event\.preventDefault\(\)\s*\n\s+cancelRound\(\)/)
    assert.match(js, /window\.addEventListener\('contextmenu', \(event\) => \{\s*\n\s+event\.preventDefault\(\)\s*\n\s+cancelRound\(\)/)
    assert.match(js, /if \(event\.button === 2\) \{\s*\n\s+event\.preventDefault\(\)\s*\n\s+cancelRound\(\)\s*\n\s+return\s*\n+\s*\}/)
    // Cancelling asks main to hide; completing sends rect + local outline + shape after the settle.
    assert.match(js, /function cancelRound\(\) \{[\s\S]{0,260}?resetAll\(\)\s*\n\s+api\?\.cancel\?\.\(\)/)
    assert.match(js, /function finishConfirm\(\) \{[\s\S]{0,300}?api\?\.complete\?\.\(\{ rect: confirm\.screenRect, polygon: confirm\.polygon, shape: confirm\.shape \}\)/)
    assert.match(js, /const screenRect = \{\s*\n\s+x: localRect\.x \+ display\.x,\s*\n\s+y: localRect\.y \+ display\.y,/)
  })

  it('follows armed/disarmed/appearance from main and honours prefers-reduced-motion', () => {
    assert.match(js, /api\?\.onArm\?\.\(\(payload\) => \{/)
    assert.match(js, /api\?\.onDisarm\?\.\(\(\) => \{ resetAll\(\) \}\)/)
    assert.match(js, /api\?\.onAppearance\?\.\(\(payload\) => \{/)
    assert.match(js, /const reducedMotionQuery = window\.matchMedia\('\(prefers-reduced-motion: reduce\)'\)/)
    assert.match(js, /const progress = reduced \? 1 : Math\.min\(1, Math\.max\(0, \(now - confirm\.start\) \/ CONFIRM_MS\)\)/)
    assert.match(js, /const progress = reduced \? 1 : Math\.min\(1, Math\.max\(0, \(now - enterStart\) \/ ENTER_MS\)\)/)
    assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{[\s\S]{0,420}?animation: none !important;\s*\n\s*transition-duration: 1ms !important;/)
  })

  it('ships the 0.9.2 adjust markup: four corner handles, three shape pills and a ✓ confirm button', () => {
    assert.match(html, /<div id="adjust-layer" hidden>/)
    for (const corner of ['nw', 'ne', 'se', 'sw']) {
      assert.match(html, new RegExp(`class="corner-handle" type="button" data-corner="${corner}"`))
    }
    assert.match(html, /<div id="adjust-bar" role="toolbar" aria-label="调整圈选形状">/)
    for (const shape of ['free', 'ellipse', 'rect']) {
      assert.match(html, new RegExp(`class="shape-pill" type="button" data-shape="${shape}" aria-pressed="false"`))
    }
    assert.match(html, /data-shape-label>手绘<\/span>/)
    assert.match(html, /data-shape-label>椭圆<\/span>/)
    assert.match(html, /data-shape-label>矩形<\/span>/)
    assert.match(html, /<button id="adjust-confirm" type="button" aria-label="确认圈选形状" data-adjust-control>\s*\n\s*<span class="confirm-check" aria-hidden="true">✓<\/span>\s*\n\s*<span id="adjust-confirm-label">确认<\/span>/)
  })

  it('auto-snaps, enters adjust, resizes via corner handles, switches shape by click / 1-2-3 / Tab and confirms by Enter / dblclick / ✓', () => {
    assert.match(js, /function prepareClosed\(source\) \{[\s\S]{0,600}?const shape = classifyCircleShape\(result\.points\)[\s\S]{0,360}?const freePolygon = freehandPolygon\(result\.points, \{ maxStep: CIRCLE_SHAPE_LIMITS\.polygonStep \}\)[\s\S]{0,420}?shapePolygon\(closed\.shape, closed\.rect, \{ freeNormalized: closed\.freeNorm \}\)/)
    assert.match(js, /function enterAdjust\(closed\) \{[\s\S]{0,1100}?api\?\.phase\?\.\('adjust'\)/)
    assert.match(js, /function setAdjustShape\(next\) \{[\s\S]{0,360}?adjust\.shape = next\s*\n\s+syncAdjustPolygon\(\)\s*\n\s+refreshAdjustUi\(\)/)
    assert.match(js, /function cycleAdjustShape\(\) \{[\s\S]{0,260}?const index = SHAPES\.indexOf\(adjust\.shape\)\s*\n\s+setAdjustShape\(SHAPES\[\(index \+ 1\) % SHAPES\.length\]\)/)
    assert.match(js, /if \(event\.key === 'Enter'\) \{\s*\n\s+event\.preventDefault\(\)\s*\n\s+if \(event\.repeat !== true\) confirmFromAdjust\(\)/)
    assert.match(js, /if \(event\.key === '1'\) \{[\s\S]{0,90}?setAdjustShape\('free'\)/)
    assert.match(js, /if \(event\.key === '2'\) \{[\s\S]{0,90}?setAdjustShape\('ellipse'\)/)
    assert.match(js, /if \(event\.key === '3'\) \{[\s\S]{0,90}?setAdjustShape\('rect'\)/)
    assert.match(js, /if \(event\.key === 'Tab'\) \{\s*\n\s+event\.preventDefault\(\)\s*\n\s+cycleAdjustShape\(\)/)
    assert.match(js, /adjustConfirm\?\.addEventListener\('click', \(event\) => \{[\s\S]{0,180}?confirmFromAdjust\(\)/)
    assert.match(js, /window\.addEventListener\('dblclick', \(event\) => \{[\s\S]{0,340}?confirmFromAdjust\(\)/)
    assert.match(js, /pill\.addEventListener\('click', \(event\) => \{[\s\S]{0,200}?setAdjustShape\(pill\.dataset\.shape\)/)
    // Corner drag maps pointer → integer box via the pure helper, keeping the opposite corner fixed.
    assert.match(js, /handle\.addEventListener\('pointerdown', \(event\) => \{[\s\S]{0,480}?resizing = \{ corner, pointerId: event\.pointerId \}/)
    assert.match(js, /if \(resizing !== null && event\.pointerId === resizing\.pointerId\) \{[\s\S]{0,520}?const next = resizeRectFromCorner\(adjust\.rect, resizing\.corner, localPoint\(event\), \{\s*\n\s+minSize: CIRCLE_SHAPE_LIMITS\.adjustMinSide,\s*\n\s+bounds: viewportRect\(\),\s*\n+\s*\}\)/)
    assert.match(js, /adjust\.rect = next\s*\n\s+syncAdjustPolygon\(\)\s*\n\s+refreshAdjustUi\(\)/)
    // Enter / dblclick / ✓ run the settle pulse; Alt release commits instantly (no settle delay).
    assert.match(js, /function confirmFromAdjust\(\) \{[\s\S]{0,600}?beginConfirm\(closed\)/)
    assert.match(js, /function commitAdjustNow\(\) \{[\s\S]{0,1400}?api\?\.complete\?\.\(\{ rect: screenRect, polygon, shape \}\)/)
    assert.match(js, /api\?\.onCommit\?\.\(\(\) => \{\s*\n\s+if \(state === 'adjust'\) commitAdjustNow\(\)\s*\n\s*\}\)/)
    assert.match(js, /api\?\.complete\?\.\(\{ rect: confirm\.screenRect, polygon: confirm\.polygon, shape: confirm\.shape \}\)/)
    // Alt-gesture rounds use the payload flag; the camera flow (alt:false) confirms directly.
    assert.match(js, /roundAlt = payload\.alt === true/)
    assert.match(js, /if \(state === 'drawing' \|\| state === 'adjust' \|\| state === 'confirming'\) return/)
    assert.match(js, /if \(state === 'idle' \|\| state === 'drawing' \|\| state === 'adjust'\) cancelRound\(\)/)
    assert.match(js, /updateRectBadge\(adjust\.rect\)/)
    assert.match(js, /updateRectBadge\(localRect\)/)
  })

  it('styles the adjust layer with glass handles, highlightable shape pills, a ✓ pill, and reduced-motion overrides', () => {
    assert.match(css, /body\[data-state="adjust"\] \{\s*\n\s+cursor: default;\s*\n\}/)
    assert.match(css, /\.corner-handle \{[\s\S]{0,900}?pointer-events: auto;[\s\S]{0,120}?cursor: grab;/)
    assert.match(css, /\.corner-handle::before \{[\s\S]{0,520}?radial-gradient\(circle at 35% 30%, #ffffff 0%, #dff7ff 38%, #8ce3ff 70%, #4aa8ff 100%\)/)
    assert.match(css, /#adjust-bar \{[\s\S]{0,900}?backdrop-filter: blur\(20px\) saturate\(1\.35\);/)
    assert.match(css, /\.shape-pill\[aria-pressed="true"\] \{[\s\S]{0,520}?linear-gradient\(145deg, #6fdcff 0%, #3b8dff 58%, #2f75ff 100%\)/)
    assert.match(css, /#adjust-confirm \{[\s\S]{0,560}?linear-gradient\(145deg, #8ee8ff 0%, #4aa6ff 52%, #3278ff 100%\)/)
    const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'))
    assert.match(reduced, /#adjust-bar,\s*\n\s*#adjust-bar \*,\s*\n\s*\.corner-handle,\s*\n\s*\.corner-handle::before/)
  })

  it('styles the ice-blue reticle, glass W×H badge, hint pill and soft toast', () => {
    assert.match(css, /#crosshair \.ch-ring \{\s*\n\s+position: absolute;\s*\n\s+left: -11px;\s*\n\s+top: -11px;[\s\S]{0,260}?border: 1\.4px solid rgba\(174, 236, 255, 0\.95\);/)
    assert.match(css, /#crosshair \.ch-arm-n \{ left: -0\.75px; top: -19px; width: 1\.5px; height: 5px; \}/)
    assert.match(css, /#crosshair \.ch-dot \{[\s\S]{0,180}?background: #f4fbff;/)
    assert.match(css, /#size-badge \{[\s\S]{0,700}?font-variant-numeric: tabular-nums;/)
    assert.match(css, /#size-badge \{[\s\S]{0,900}?-webkit-backdrop-filter: blur\(14px\) saturate\(1\.3\);/)
    assert.match(css, /body\[data-state="confirming"\] #size-badge,\s*\nbody\[data-state="sent"\] #size-badge \{\s*\n\s+opacity: 0;/)
    assert.match(css, /#hint \{[\s\S]{0,600}?border-radius: 999px;/)
    assert.match(css, /#toast \{[\s\S]{0,300}?border: 1px solid rgba\(150, 226, 255, 0\.46\);/)
    assert.match(css, /@keyframes ch-ring-confirm \{\s*\n\s+0% \{ transform: scale\(0\.72\); opacity: 1; \}\s*\n\s+38% \{ transform: scale\(1\.34\); opacity: 1; \}/)
    assert.match(css, /@keyframes ch-toast-in \{\s*\n\s+from \{ opacity: 0; transform: translate\(-50%, 8px\) scale\(0\.95\); \}/)
    assert.match(css, /#crosshair\.is-drawing \.ch-ring \{\s*\n\s+transform: scale\(0\.72\);/)
  })
})

describe('floating bar Circle-to-Ask entry and attachment flow', () => {
  const html = source('../assets/floating.html')
  const css = source('../assets/skydive-bar.css')
  const shell = source('../assets/shell.js')
  const code = live(shell)
  const preload = source('../preload.cjs')
  const main = source('../src/main.ts')

  it('adds a viewfinder camera button inside the expanded composer with the discoverable label', () => {
    const composer = html.slice(html.indexOf('<form id="composer"'), html.indexOf('</form>', html.indexOf('<form id="composer"')))
    assert.match(composer, /<button id="circle-toggle" type="button" aria-label="圈选屏幕区域 · 按住 Alt 拖一圈" title="圈选屏幕区域 · 按住 Alt 拖一圈">/)
    assert.match(composer, /id="prompt"[\s\S]{0,1200}?id="circle-toggle"[\s\S]{0,1400}?id="voice-toggle"/)
    assert.equal(html.includes('id="circle-toggle"') && (html.match(/id="circle-toggle"/g) ?? []).length === 1, true)
    assert.match(preload, /openCircle\(\) \{\s*\n\s+ipcRenderer\.send\('skydive:circle-open'\)\s*\n+\s*\},/)
    assert.match(main, /ipcMain\.on\('skydive:circle-open'/)
    assert.match(code, /const circleToggle = document\.querySelector\('#circle-toggle'\)/)
    assert.match(code, /circleToggle\.setAttribute\('aria-label', messages\.circleOpen\)\s*\n\s+circleToggle\.title = messages\.circleOpen/)
    assert.match(code, /circleToggle\?\.addEventListener\('click', \(event\) => \{\s*\n\s+event\.preventDefault\(\)\s*\n\s+event\.stopPropagation\(\)\s*\n\s+if \(typeof api\.openCircle === 'function'\) api\.openCircle\(\)\s*\n+\s*\}\)/)
    assert.ok(code.includes("circleOpen: '圈选屏幕区域 · 按住 Alt 拖一圈'"))
    assert.ok(code.includes("circleOpen: 'Select screen area · Hold Alt and draw a loop'"))
    // Clicking the camera button never touches voice or the panel.
    const clickStart = code.indexOf("circleToggle?.addEventListener('click'")
    const click = code.slice(clickStart, code.indexOf("window.addEventListener('contextmenu'", clickStart))
    assert.ok(click.length > 80 && click.length < 400)
    assert.equal(/toggleVoice|setExpanded|setDropdownOpen|voiceMode/.test(click), false)
  })

  it('styles the camera button as a quiet round control and springs the chip in (reduced motion off)', () => {
    assert.match(css, /#circle-toggle \{[\s\S]{0,260}?flex: none;[\s\S]{0,520}?border-radius: 50%;/)
    assert.match(css, /#circle-toggle svg \{\s*\n\s+width: 19px;\s*\n\s+height: 19px;/)
    assert.match(css, /#circle-toggle:hover \{[\s\S]{0,180}?transform: translateY\(-1px\);\s*\n\}/)
    assert.match(css, /#circle-toggle:focus-visible \{\s*\n\s+outline: 2px solid var\(--sk-bar-blue\);/)
    // The chip must not shrink below its thumbnail + title/size copy when the prompt wants room.
    assert.match(css, /body #widget #lasso-chip \{\s*\n\s+\/\*[^\n]*\*\/\s*\n\s+flex: 0 0 auto;/)
    assert.match(css, /body #widget #lasso-chip\.is-popping \{[\s\S]{0,160}?animation: sk-chip-pop 420ms cubic-bezier\(0\.22, 1\.35, 0\.36, 1\) both;/)
    assert.match(css, /@keyframes sk-chip-pop \{[\s\S]{0,300}?scale\(0\.68\)[\s\S]{0,160}?scale\(1\.055\)/)
    const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'))
    assert.match(reduced, /#composer > \*,\s*\n\s+#lasso-chip,/)
  })

  it('reveals only the input bar + chip on attach, focuses the prompt and never touches voice or the dropdown', () => {
    assert.match(code, /api\.onLassoAttach\?\.\(\(payload\) => \{\s*\n\s+setLassoing\(false\)\s*\n\s+void revealCircleAttachment\(payload\)\s*\n\s+\}\)/)
    const handler = code.slice(code.indexOf('async function revealCircleAttachment(payload)'), code.indexOf('function tccReady'))
    assert.match(handler, /async function revealCircleAttachment\(payload\) \{\s*\n\s+if \(pageClosed\(\)\) return\s*\n\s+await setExpanded\(true\)\s*\n\s+if \(!expanded\) return\s*\n\s+setLassoChip\(payload\)\s*\n\s+syncComposerHeight\(\)\s*\n\s+prompt\.focus\(\{ preventScroll: true \}\)\s*\n\s+placeCaretAtEnd\(\)\s*\n+\s*\}/)
    assert.equal(/showWorkPanel|dropdownOpen|toggleVoice|setVoiceMode|voiceMode|setDropdownOpen/.test(handler), false, 'attach opens the input state only and leaves listening alone')
    const attachListener = code.slice(code.indexOf('api.onLassoAttach?.('), code.indexOf('api.onLassoDone?.('))
    assert.equal(/showWorkPanel/.test(attachListener), false)
    // The old selection-text path still uses the conversation work panel.
    assert.match(code, /void showWorkPanel\(\)\.then\(\(\) => \{\s*\n\s+setAttachedSelection\(text\)\s*\n\s+prompt\.focus\(\)/)
  })

  it('keeps the chip (thumbnail, title, W×H, × remove), the light hint and typed send with lassoId', () => {
    assert.match(html, /<div id="lasso-chip" hidden>\s*\n\s+<img id="lasso-chip-image" alt="">\s*\n\s+<div id="lasso-chip-copy">\s*\n\s+<strong id="lasso-chip-title"><\/strong>\s*\n\s+<span id="lasso-chip-meta"><\/span>\s*\n\s+<\/div>\s*\n\s+<button id="lasso-chip-dismiss" type="button"><\/button>\s*\n\s+<\/div>/)
    assert.match(code, /function applyLassoChipText\(payload\) \{\s*\n\s+lassoChipTitle\.textContent = messages\.lassoTitle[\s\S]{0,420}?lassoChipMeta\.textContent = messages\.lassoMeta\.replace\('\{w\}', String\(width\)\)\.replace\('\{h\}', String\(height\)\)\s*\n\s+lassoChip\.title = messages\.circleHint/)
    assert.match(code, /lassoChip\.classList\.remove\('is-popping'\)\s*\n\s+void lassoChip\.offsetWidth\s*\n\s+lassoChip\.classList\.add\('is-popping'\)/)
    assert.match(code, /void api\.loadImage\?\.\(payload\.image, true\)\.then\(\(src\) => \{\s*\n\s+if \(attachedLasso\?\.selectionId === selectionId && typeof src === 'string' && src !== ''\) \{\s*\n\s+lassoChipImage\.src = src/)
    assert.match(code, /lassoChipDismiss\.addEventListener\('click', \(\) => \{ clearLassoChip\(true\) \}\)/)
    assert.match(code, /const lassoDismiss = document\.querySelector\('#lasso-chip-dismiss'\)\s*\n\s+if \(lassoDismiss !== null\) \{\s*\n\s+lassoDismiss\.setAttribute\('aria-label', messages\.chipDismiss\)\s*\n\s+lassoDismiss\.title = messages\.chipDismiss/)
    assert.match(code, /function clearLassoChip\(notifyHost = false\) \{[\s\S]{0,420}?attachedLasso = undefined\s*\n\s+lassoChip\.hidden = true[\s\S]{0,360}?updatePromptPlaceholder\(\)/)
    // Light hint lives in the input placeholder only while empty with a chip attached.
    assert.match(code, /const text = attachedLasso !== undefined && empty\s*\n\s+\? messages\.circleHint\s*\n\s+: listening \? messages\.listeningPlaceholder : messages\.placeholder/)
    assert.ok(code.includes("circleHint: '已圈住 · 直接说或输入发送'"))
    assert.ok(code.includes("circleHint: 'Circled · speak or type'"))
    assert.match(code, /updatePromptPlaceholder\(\)\s*\n\s+syncGif\(\)\s*\n\s+syncLassoBall\(\)\s*\n\s+\}/)
    // Typed submit still carries the pending selection id and clears the chip.
    assert.match(code, /const lassoId = attachedLasso\?\.selectionId\s*\n\s+clearPrompt\(\)\s*\n\s+setAttachedSelection\(''\)\s*\n\s+clearLassoChip\(\)[\s\S]{0,300}?api\.send\(payload, lassoId\)/)
    // Locale switches re-label an attached chip without reloading its thumbnail.
    assert.match(code, /if \(attachedLasso !== undefined\) applyLassoChipText\(attachedLasso\)/)
  })
})

describe('overlays attach order (temporal-dead-zone regression, 0.9.0 hotfix)', () => {
  it('declares language before attachCircle snapshots deps.locale() during construction', () => {
    const overlays = live(source('../src/overlays.ts'))
    const declared = overlays.indexOf("let language: 'zh' | 'en' = 'zh'")
    const attached = overlays.indexOf('const circle = attachCircle(')
    assert.ok(declared >= 0, 'language declaration not found')
    assert.ok(attached >= 0, 'attachCircle call not found')
    assert.ok(declared < attached, 'language must be initialised before attachCircle() runs deps.locale()')
    // attachCircle reads the locale synchronously; keep both halves pinned together.
    const circle = live(source('../src/circle.ts'))
    assert.match(circle, /let locale: 'zh' \| 'en' = deps\.locale\(\)/)
  })
})
