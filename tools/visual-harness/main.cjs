/* dsh-skydive visual harness.
 *
 * Real offscreen Chromium + the real helper assets/preload. The harness plays the
 * role of the helper main process over the actual IPC channels (layout, drag,
 * voice-toggle, minimize-widget, typing-toggle, host messages) and captures PNGs
 * plus a report.json. Usage from the repo root:
 *
 *   node tools/visual-harness/run.mjs tools/visual-harness/out/skydive-bar
 *
 * Env: VISUAL_OUT_DIR, VISUAL_SCALE (default 2), VISUAL_SKIP (floating,frame,guide,circle)
 */
'use strict'

const { app, BrowserWindow, ipcMain, nativeTheme } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

const here = __dirname
const repoRoot = path.resolve(here, '..', '..')
const assetsDir = path.join(repoRoot, 'packages', 'helper', 'assets')
const floatingPreload = path.join(repoRoot, 'packages', 'helper', 'preload.cjs')
const circlePreload = path.join(repoRoot, 'packages', 'helper', 'circle-preload.cjs')
const guidePreload = path.join(assetsDir, 'guide-preload.cjs')
const outDir = process.env.VISUAL_OUT_DIR ? path.resolve(process.env.VISUAL_OUT_DIR) : path.join(here, 'out')
const SCALE = Number(process.env.VISUAL_SCALE || 2)
const SKIP = new Set((process.env.VISUAL_SKIP || '').split(',').map((s) => s.trim()).filter(Boolean))

fs.mkdirSync(outDir, { recursive: true })
const logPath = path.join(outDir, 'run.log')
fs.writeFileSync(logPath, '')
function log(...parts) {
  const line = parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).join(' ')
  fs.appendFileSync(logPath, line + '\n')
  try { console.log(line) } catch {}
}

app.commandLine.appendSwitch('force-device-scale-factor', String(SCALE))
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')

// Geometry mirror of packages/helper/src/geometry.ts (unit tests assert the real module).
const WORK = { x: 0, y: 0, width: 1440, height: 900 }
const TOP = 10
const CLUSTER = 252
const MARGIN = 16
const BAR_H = 52
const COLLAPSED_W = 400
const COLLAPSED_H = 210
const EXPANDED_W = 620
const INDICATOR_PIXELS = { 40: 70, 48: 86, 56: 102 }
const round = (n) => Math.round(n)
const clamp = (n, min, max) => Math.min(Math.max(n, min), Math.max(min, max))

function layoutState({ mode = 'collapsed', dock = 'center', tier = 48, panelHeight = 0, workArea = WORK } = {}) {
  const size = INDICATOR_PIXELS[tier] || 86
  const barTop = TOP + size + 12
  const panelTop = barTop + BAR_H + 10
  const panelMax = Math.max(1, Math.min(560, Math.floor(workArea.height * 0.42), workArea.height - panelTop - 14 - 6))
  const expanded = mode === 'expanded'
  const heightPx = expanded ? panelHeightFor(workArea, size, panelHeight) : 0
  const width = expanded ? EXPANDED_W : COLLAPSED_W
  const height = expanded
    ? Math.max(barTop + BAR_H + 14, heightPx > 0 ? panelTop + heightPx + 14 : 0)
    : Math.max(COLLAPSED_H, barTop + BAR_H + 4)
  const slotLeft = dock === 'left' ? MARGIN : dock === 'right' ? width - MARGIN - CLUSTER : round((width - CLUSTER) / 2)
  const indicatorLeft = round(slotLeft + (CLUSTER - size) / 2)
  const x = dock === 'left' ? workArea.x : dock === 'right' ? round(workArea.x + workArea.width - width) : round(workArea.x + (workArea.width - width) / 2)
  return {
    mode, expanded, pill: false, dock,
    indicatorLeft, anchorX: indicatorLeft + size / 2, indicatorTop: TOP, indicatorSize: size,
    barTop, panelTop, panelHeight: heightPx, panelMaxHeight: panelMax,
    bounds: { x, y: workArea.y, width, height },
    snapCenterX: workArea.x + workArea.width / 2,
    anchorCenterX: x + indicatorLeft + size / 2,
  }
}
function panelHeightFor(workArea, size, requested) {
  const barTop = TOP + size + 12
  const panelTop = barTop + BAR_H + 10
  const max = Math.max(1, Math.min(560, Math.floor(workArea.height * 0.42), workArea.height - panelTop - 14 - 6))
  if (typeof requested !== 'number' || !Number.isFinite(requested) || requested <= 0) return 0
  return round(clamp(requested, 0, max))
}

// Keep the alignment constants used by the observation-frame phase.
const FRAME_LINE = 3
const FRAME_GAP = 1
const FRAME_STROKE = FRAME_LINE + FRAME_GAP
const FRAME_GLOW = 28
const FRAME_OUTSET = FRAME_STROKE + FRAME_GLOW

const report = { startedAt: new Date().toISOString(), scale: SCALE, shots: [], checks: [], messages: [], console: [], errors: [] }

function check(name, pass, detail) {
  report.checks.push({ name, pass: Boolean(pass), detail: detail === undefined ? null : detail })
  log(pass ? 'PASS' : 'FAIL', name, detail === undefined ? '' : detail)
  return Boolean(pass)
}
function wait(ms) { return new Promise((resolve) => setTimeout(resolve, ms)) }

// ── Harness-side "main process" for the floating bar ────────────────────────
const floating = {
  win: null,
  layout: layoutState(),
  dragTarget: 'center',
  minimized: false,
  voiceMode: 'off',
  tcc: null,
  lassoing: false,
}
const circle = {
  win: null,
  width: 1280,
  height: 720,
  phases: [],
  completes: [],
  cancels: 0,
  hides: 0,
}

// Mock circled screenshot thumbnail returned by the harness "main" for `skydive:load-image`.
const MOCK_THUMB_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180">'
  + '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0f2748"/><stop offset=".55" stop-color="#1c4f8a"/><stop offset="1" stop-color="#3d9be0"/></linearGradient></defs>'
  + '<rect width="320" height="180" fill="url(#g)"/>'
  + '<rect x="22" y="26" width="276" height="128" rx="12" fill="#f7fbff" opacity=".95"/>'
  + '<rect x="40" y="46" width="90" height="9" rx="4.5" fill="#21456f" opacity=".8"/>'
  + '<rect x="40" y="64" width="68" height="6" rx="3" fill="#7a97b8" opacity=".7"/>'
  + '<rect x="40" y="112" width="22" height="26" rx="4" fill="#5ab8ff"/>'
  + '<rect x="70" y="96" width="22" height="42" rx="4" fill="#3b8dff"/>'
  + '<rect x="100" y="84" width="22" height="54" rx="4" fill="#7bdcff"/>'
  + '<rect x="150" y="52" width="130" height="82" rx="9" fill="#e9f4ff"/>'
  + '<path d="M160 112 C 180 88, 196 122, 214 96 S 248 70, 272 84" fill="none" stroke="#2f6bff" stroke-width="4" stroke-linecap="round"/>'
  + '<circle cx="272" cy="84" r="5" fill="#8ee8ff" stroke="#2f6bff" stroke-width="2"/>'
  + '</svg>'
const MOCK_THUMB = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(MOCK_THUMB_SVG)
function currentLayout() { return floating.layout }
function setLayout(options) {
  const next = layoutState({
    mode: options.mode ?? floating.layout.mode,
    dock: options.dock ?? floating.layout.dock,
    tier: options.tier ?? 48,
    panelHeight: options.panelHeight ?? 0,
  })
  floating.layout = next
  if (floating.win && !floating.win.isDestroyed()) {
    floating.win.setContentSize(next.bounds.width, next.bounds.height)
  }
  return next
}
function pushLayout() {
  if (floating.win && !floating.win.isDestroyed()) floating.win.webContents.send('skydive:expand-state', currentLayout())
  return currentLayout()
}
function recordMessage(channel, args) {
  const entry = { channel, args }
  report.messages.push(entry)
  log('IPC', channel, JSON.stringify(args))
}
function messagesSince(index, channel) {
  const list = report.messages.slice(index)
  return channel ? list.filter((m) => m.channel === channel) : list
}
function hostVoiceMode(mode) {
  floating.voiceMode = mode
  if (floating.win && !floating.win.isDestroyed()) floating.win.webContents.send('skydive:voice-mode', mode)
  log('HOST voice-mode', mode)
}

function registerIpc() {
  ipcMain.handle('skydive:expand', (_event, expanded, height) => {
    const wasExpanded = floating.layout.expanded
    let panelHeight = floating.layout.panelHeight
    if (!expanded) panelHeight = 0
    else if (typeof height === 'number' && Number.isFinite(height)) panelHeight = height
    else if (!wasExpanded) panelHeight = 0
    const next = setLayout({ mode: expanded ? 'expanded' : 'collapsed', panelHeight })
    return next
  })
  ipcMain.handle('skydive:hover', () => currentLayout())
  ipcMain.handle('skydive:layout', () => currentLayout())
  ipcMain.handle('skydive:sync-strip', () => currentLayout())
  ipcMain.handle('skydive:drag-end', () => {
    recordMessage('skydive:drag-end', [floating.dragTarget])
    const next = setLayout({ dock: floating.dragTarget })
    return next
  })
  ipcMain.handle('skydive:unsnap', () => currentLayout())
  ipcMain.handle('skydive:load-image', () => MOCK_THUMB)
  ipcMain.handle('skydive:preview-image', () => {
    floating.lassoing = true
    return true
  })
  ipcMain.handle('skydive:menu', () => null)
  ipcMain.handle('skydive:tcc-status', () => floating.tcc)
  ipcMain.handle('skydive:tcc-open', () => floating.tcc)
  ipcMain.on('skydive:minimize-widget', (_event, ...args) => {
    recordMessage('skydive:minimize-widget', args)
    floating.minimized = true
  })
  ipcMain.on('skydive:toggle-voice', (_event, ...args) => {
    recordMessage('skydive:toggle-voice', args)
    const active = floating.voiceMode === 'command' || floating.voiceMode === 'interject'
    hostVoiceMode(active ? 'off' : 'command')
  })
  for (const channel of [
    'skydive:prompt', 'skydive:stop', 'skydive:annotation-clear', 'skydive:pinned', 'skydive:activity',
    'skydive:lasso-start', 'skydive:lasso-point', 'skydive:lasso-end', 'skydive:lasso-cancel',
    'skydive:lasso-dismiss', 'skydive:new', 'skydive:history', 'skydive:open', 'skydive:agent-open',
    'skydive:agent-dismiss', 'skydive:permission', 'skydive:copy', 'skydive:open-external',
    'skydive:question-answer', 'skydive:approval-answer', 'skydive:approval-cancel', 'skydive:question-cancel',
    'skydive:drag-press', 'skydive:drag-begin', 'skydive:drag-move', 'skydive:menu',
  ]) {
    ipcMain.on(channel, (_event, ...args) => recordMessage(channel, args))
  }
  // Circle-to-Ask overlay (circle-preload.cjs) and the floating camera button.
  ipcMain.on('skydive:circle-open', (_event, ...args) => recordMessage('skydive:circle-open', args))
  ipcMain.on('skydive:circle-complete', (_event, payload) => {
    circle.completes.push(payload)
    recordMessage('skydive:circle-complete', [payload])
  })
  ipcMain.on('skydive:circle-phase', (_event, phase) => {
    circle.phases.push(phase)
    recordMessage('skydive:circle-phase', [phase])
  })
  ipcMain.on('skydive:circle-cancel', (_event, ...args) => {
    circle.cancels += 1
    recordMessage('skydive:circle-cancel', args)
  })
  ipcMain.on('skydive:circle-hide', (_event, ...args) => {
    circle.hides += 1
    recordMessage('skydive:circle-hide', args)
  })
}

// ── Capture helpers ────────────────────────────────────────────────────────
function createWindow(width, height, preload, { transparent = true } = {}) {
  const win = new BrowserWindow({
    width, height, x: 0, y: 0, show: false, frame: false, transparent, resizable: false,
    movable: false, minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true,
    focusable: false, hasShadow: false, backgroundColor: transparent ? '#00000000' : '#1b2030', roundedCorners: false,
    webPreferences: {
      ...(preload ? { preload } : {}),
      contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false, offscreen: true,
    },
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('console-message', (...args) => {
    const [event, level, message, line, sourceId] = args
    let text
    if (typeof message === 'string') text = `[${level}] ${message} (${sourceId}:${line})`
    else if (event && typeof event.message === 'string') text = `[${event.level}] ${event.message} (${event.sourceId}:${event.lineNumber})`
    else text = JSON.stringify(args.slice(1))
    report.console.push({ page: win.getTitle(), text })
    log('CONSOLE', text)
  })
  win.webContents.on('render-process-gone', (_event, details) => {
    report.errors.push({ kind: 'render-process-gone', details })
    log('RENDER-GONE', details)
  })
  return win
}
async function frames(win, n = 2) {
  await win.webContents.executeJavaScript(
    `new Promise((resolve) => { let left = ${n}; const tick = () => { if (--left <= 0) resolve(true); else requestAnimationFrame(tick) }; requestAnimationFrame(tick) })`,
  )
}
async function settle(win, ms = 240) {
  await wait(ms)
  try { await frames(win, 2) } catch {}
  await wait(70)
}
async function capture(win, name, { compositeBg = null, pad = 32 } = {}) {
  await settle(win, 140)
  const image = await win.webContents.capturePage()
  const size = image.getSize()
  const file = `${name}.png`
  fs.writeFileSync(path.join(outDir, file), image.toPNG())
  report.shots.push({ name, file, width: size.width, height: size.height })
  log('SHOT', file, JSON.stringify(size))
  if (compositeBg) await composite(image, name, compositeBg, pad)
  return image
}
async function composite(image, name, bg, pad = 32) {
  const size = image.getSize()
  const cssW = Math.round(size.width / SCALE) + pad * 2
  const cssH = Math.round(size.height / SCALE) + pad * 2
  const comp = createWindow(cssW, cssH, null)
  try {
    await comp.loadURL('about:blank')
    const dataUrl = image.toDataURL()
    await comp.webContents.executeJavaScript(`(() => {
      document.documentElement.style.cssText = 'margin:0;height:100%;overflow:hidden;background:transparent'
      document.body.style.cssText = 'margin:0;height:100%;overflow:hidden;display:flex;align-items:flex-start;justify-content:center;background:' + ${JSON.stringify(bg)}
      const img = document.createElement('img')
      img.src = ${JSON.stringify(dataUrl)}
      img.style.cssText = 'display:block;width:${size.width / SCALE}px;height:${size.height / SCALE}px;flex:none'
      document.body.replaceChildren(img)
      return new Promise((resolve) => { if (img.complete) resolve(true); else img.onload = () => resolve(true) })
    })()`)
    await settle(comp, 120)
    const out = await comp.webContents.capturePage()
    const namePng = `preview-${name}.png`
    fs.writeFileSync(path.join(outDir, namePng), out.toPNG())
    report.shots.push({ name: `preview-${name}`, file: namePng, width: out.getSize().width, height: out.getSize().height })
  } finally {
    comp.destroy()
  }
}
const DARK_BG = 'radial-gradient(120% 120% at 20% 10%, #1b2b4a 0%, #0e1526 48%, #070b15 100%)'
const LIGHT_BG = 'linear-gradient(135deg, #e6edf8 0%, #f5f8ff 48%, #dce8f8 100%)'
const SKY_BG = 'linear-gradient(145deg, #3f9eff 0%, #57b7ff 46%, #83d9ff 100%)'
const NIGHT_BG = 'linear-gradient(150deg, #16223a 0%, #24385e 48%, #392f5a 100%)'

// ── Floating bar helpers ───────────────────────────────────────────────────
async function waitFloatingReady(win) {
  await win.webContents.executeJavaScript(`(async () => {
    const img = document.querySelector('#ball-gif')
    if (img && !img.complete) await new Promise((r) => { img.onload = r; img.onerror = r })
    try { await img?.decode?.() } catch {}
    return true
  })()`)
  await settle(win, 300)
}
async function openFloating() {
  if (floating.win && !floating.win.isDestroyed()) floating.win.destroy()
  if (nativeTheme.themeSource !== 'light') {
    nativeTheme.themeSource = 'light'
    await wait(140)
  }
  floating.layout = layoutState()
  floating.dragTarget = 'center'
  floating.minimized = false
  floating.voiceMode = 'off'
  floating.tcc = null
  floating.lassoing = false
  const win = createWindow(COLLAPSED_W, COLLAPSED_H, floatingPreload)
  floating.win = win
  await win.loadFile(path.join(assetsDir, 'floating.html'))
  await waitFloatingReady(win)
  win.webContents.send('skydive:appearance', { dark: false, locale: 'zh', satellite: { skin: 'classic', length: 26, avatarSrc: 'deepseek-whale.svg' } })
  win.webContents.send('skydive:lasso-enabled', true)
  win.webContents.send('skydive:lasso-satellite', { skin: 'classic', position: 'bottom-right', length: 26, balance: true, balanceText: null })
  win.webContents.send('skydive:expand-state', currentLayout())
  await settle(win, 320)
  return win
}
function js(win, code) { return win.webContents.executeJavaScript(code) }
async function pointerClick(win, selector) {
  await js(win, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)})
    const r = el.getBoundingClientRect()
    const init = (buttons) => ({ bubbles: true, cancelable: true, composed: true, pointerId: 7, pointerType: 'mouse', isPrimary: true, button: 0, buttons, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 })
    el.dispatchEvent(new PointerEvent('pointerdown', init(1)))
    el.dispatchEvent(new PointerEvent('pointerup', init(0)))
    return true
  })()`)
  await settle(win, 380)
}
async function dragVia(win, selector, targetDock, dx = 28) {
  floating.dragTarget = targetDock
  const before = report.messages.length
  await js(win, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)})
    const r = el.getBoundingClientRect()
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2
    const ev = (type, x, y, buttons) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerId: 9, pointerType: 'mouse', isPrimary: true, button: 0, buttons, clientX: x, clientY: y }))
    ev('pointerdown', cx, cy, 1)
    ev('pointermove', cx + ${dx}, cy, 1)
    return true
  })()`)
  await settle(win, 160)
  const during = await js(win, `({ dragging: document.body.classList.contains('dragging'), expanded: document.body.classList.contains('expanded') })`)
  await js(win, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)})
    const r = el.getBoundingClientRect()
    const ev = (type, x, y, buttons) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerId: 9, pointerType: 'mouse', isPrimary: true, button: 0, buttons, clientX: x, clientY: y }))
    ev('pointerup', r.left + r.width / 2 + ${dx}, r.top + r.height / 2, 0)
    return true
  })()`)
  await settle(win, 440)
  const channels = messagesSince(before).map((m) => m.channel)
  return { during, channels, after: await js(win, `({ dragging: document.body.classList.contains('dragging'), dock: document.body.dataset.dock, expanded: document.body.classList.contains('expanded'), indicator: document.querySelector('#indicator').getBoundingClientRect().toJSON(), capsule: document.querySelector('#capsule').getBoundingClientRect().toJSON(), mode: document.body.dataset.mode, width: innerWidth, height: innerHeight })`) }
}
function activeMode(mode) { return mode === 'command' || mode === 'interject' }

// ── Floating bar phase ─────────────────────────────────────────────────────
async function phaseFloating() {
  const floatingHtml = fs.readFileSync(path.join(assetsDir, 'floating.html'), 'utf8')
  const shellJs = fs.readFileSync(path.join(assetsDir, 'shell.js'), 'utf8')
  const barCss = fs.readFileSync(path.join(assetsDir, 'skydive-bar.css'), 'utf8')
  const whaleSvg = fs.readFileSync(path.join(assetsDir, 'deepseek-whale.svg'), 'utf8')
  const cloudMask = fs.readFileSync(path.join(assetsDir, 'cloud-mask.svg'), 'utf8')
  const avatarFiles = fs.readdirSync(path.join(assetsDir, 'avatars')).sort()
  const mainTs = fs.readFileSync(path.join(repoRoot, 'packages', 'helper', 'src', 'main.ts'), 'utf8').replace(/\r\n/g, '\n')
  const preloadCjs = fs.readFileSync(floatingPreload, 'utf8').replace(/\r\n/g, '\n')

  check('assets: three cloud-mark avatar presets plus the legacy default filename exist (no whale artwork)',
    JSON.stringify(avatarFiles) === JSON.stringify(['whale-deep.svg', 'whale-line.svg', 'whale-sky.svg'])
      && cloudMask.includes('fill-rule="evenodd"') && mainTs.includes("DEFAULT_AVATAR = 'deepseek-whale.svg'"), avatarFiles)
  check('mark SVG: all-vector glass whale silhouette (traced outline + eye opening), iridescent gradients, traced speculars, original navy fin nested in the eye, animation hooks intact, no raster or old orbit classes',
    whaleSvg.includes('width="128" height="128" viewBox="0 0 128 128"')
      && whaleSvg.includes('id="sk-whale"') && whaleSvg.includes('id="sk-whale-clip"')
      && whaleSvg.includes('#9488F6') && whaleSvg.includes('#255BDD') && whaleSvg.includes('#19AFF8') && whaleSvg.includes('#42D2FF')
      && whaleSvg.includes('#0A2A6B') && whaleSvg.includes('#0C449E') && whaleSvg.includes('class="sk-mark-fin"')
      && whaleSvg.includes('M45.8 40.6 C51.3 38.4 57.2 42.0 62.4 45.0 L77.8 53.7')
      && whaleSvg.includes('sk-mark-glow') && whaleSvg.includes('sk-sheen')
      && whaleSvg.includes('@keyframes sk-mark-glow') && whaleSvg.includes('@keyframes sk-mark-sheen')
      && !/<image\b|data:image|href="https?:/.test(whaleSvg)
      && !/whale-tail|whale-eye|whale-spout|鲸鱼/.test(whaleSvg + floatingHtml + barCss))
  check('floating page: no extra image/alt/icon reference; legacy default filename kept on the glass-whale mark only',
    floatingHtml.includes('id="ball-gif" src="deepseek-whale.svg"')
      && !/deepseek-avatar-square|\.gif"|鲸鱼|whale-tail|ball-orbit/.test(floatingHtml)
      && shellJs.includes("avatarSrc = 'deepseek-whale.svg'"), { html: (floatingHtml.match(/id="ball-gif"[^>]*/) || [])[0] })
  check('bridge: minimizeWidget/toggleVoice/onTypingToggle and optional setExpanded(expanded,height) exist',
    preloadCjs.includes('minimizeWidget() {') && preloadCjs.includes("ipcRenderer.send('skydive:minimize-widget')")
      && preloadCjs.includes('toggleVoice() {') && preloadCjs.includes("ipcRenderer.send('skydive:toggle-voice')")
      && /onTypingToggle\(callback\) \{\s+ipcRenderer\.on\('skydive:typing-toggle'/.test(preloadCjs)
      && preloadCjs.includes('setExpanded(expanded, height)') && preloadCjs.includes("ipcRenderer.invoke('skydive:expand', Boolean(expanded), typeof height"))
  check('main: native context menu is suppressed; no right-click menu is opened from the bar',
    /created\.webContents\.on\('context-menu', \(event\) => \{\s*\/\/[^\n]*\n\s*event\.preventDefault\(\)\s*\}\)/.test(mainTs)
      && !/showMenu\(created\)/.test(mainTs)
      && shellJs.includes("window.addEventListener('contextmenu', (event) => { event.preventDefault() })"))

  let win = await openFloating()
  const consoleStart = report.console.length
  const initial = await js(win, `(() => {
    const m = document.querySelector('#ball-gif')
    const ball = document.querySelector('#ball').getBoundingClientRect()
    const ind = document.querySelector('#indicator').getBoundingClientRect()
    const cap = document.querySelector('#capsule')
    const comp = document.querySelector('#composer')
    const panel = document.querySelector('#panel')
    const avatar = getComputedStyle(document.querySelector('#ball-avatar'))
    const holo = getComputedStyle(document.querySelector('#ball-holo'))
    const shine = getComputedStyle(document.querySelector('#ball-shine'))
    const compStyle = getComputedStyle(comp)
    return {
      state: document.body.dataset.state, voiceState: document.body.dataset.voiceState, mode: document.body.dataset.mode,
      expanded: document.body.classList.contains('expanded'), pill: document.body.classList.contains('pill'),
      capsuleHidden: cap.hidden, panelHidden: panel.hidden, width: innerWidth, height: innerHeight,
      ind: ind.toJSON(), ball: ball.toJSON(), anchorX: getComputedStyle(document.documentElement).getPropertyValue('--anchor-x').trim(),
      img: { src: m.getAttribute('src'), loaded: m.complete && m.naturalWidth > 0, natural: [m.naturalWidth, m.naturalHeight], fit: getComputedStyle(m).objectFit, radius: getComputedStyle(m).borderRadius },
      avatarAnim: avatar.animationName, avatarDur: avatar.animationDuration, holoAnim: holo.animationName, shineAnim: shine.animationName,
      compOpacity: compStyle.opacity, compPointer: compStyle.pointerEvents, compVisibility: compStyle.visibility,
      minimizeOpacity: getComputedStyle(document.querySelector('#minimize')).opacity,
      legacyOrbitVisual: !!document.querySelector('#ball-orbit, #voice-wave, #ball-badge'),
    }
  })()`)
  check('idle: boots collapsed 400×210, state idle, only the mark (capsule + input + panel hidden)',
    initial.state === 'idle' && initial.voiceState === 'off' && initial.mode === 'collapsed' && !initial.expanded && !initial.pill
      && initial.capsuleHidden && initial.panelHidden && initial.width === 400 && initial.height === 210
      && Number(initial.compOpacity) === 0 && initial.compPointer === 'none' && initial.compVisibility === 'hidden', initial)
  check('idle: mark is 86px (two thirds of 128), top 10px, horizontally centered with its cluster anchor at 200px',
    Math.round(initial.ind.left) === 157 && Math.round(initial.ind.top) === 10 && Math.round(initial.ind.width) === 86 && Math.round(initial.ind.height) === 86
      && initial.anchorX === '200px' && Math.round(initial.ball.left + initial.ball.width / 2) === 200, { ind: initial.ind, anchorX: initial.anchorX })
  check('mark image: Skydive glass-whale SVG loads 128×128 as contain, no circular disc / orbit layers',
    initial.img.src === 'deepseek-whale.svg' && initial.img.loaded && initial.img.natural[0] === 128 && initial.img.natural[1] === 128
      && initial.img.fit === 'contain' && (initial.img.radius === '0px' || initial.img.radius === '0%') && !initial.legacyOrbitVisual, initial.img)
  check('mark motion: 4.8s breathing + 7.2s sway, rotating holo sheen and 8.2s diagonal highlight sweep',
    initial.avatarAnim.includes('sk-mark-breathe') && initial.avatarDur.includes('4.8s') && initial.avatarAnim.includes('sk-mark-sway') && initial.avatarDur.includes('7.2s')
      && initial.holoAnim.includes('sk-holo-rotate') && initial.shineAnim.includes('sk-shine-sweep')
      && /sk-mark-breathe 4\.8s/.test(barCss) && /sk-mark-sway 7\.2s/.test(barCss), { avatar: initial.avatarAnim, dur: initial.avatarDur, holo: initial.holoAnim })
  check('mark hover: elastic 1.04 lift, press/grabbing states and glass minimize hidden at rest',
    /body #widget #ball:hover \{[^}]*transform: scale\(1\.04\)/.test(barCss)
      && /body #widget #ball:active \{[^}]*scale\(0\.975\)/.test(barCss)
      && /body\.dragging #widget #ball \{[^}]*scale\(1\.045\)/.test(barCss) && Number(initial.minimizeOpacity) === 0, { minimize: initial.minimizeOpacity })
  await capture(win, 'floating-idle', { compositeBg: SKY_BG })
  await composite(await win.webContents.capturePage(), 'floating-idle-on-dark', NIGHT_BG, 36)
  await composite(await win.webContents.capturePage(), 'floating-idle-on-light', LIGHT_BG, 36)

  // Hover X → minimize widget only. Since 1.0.2 the transparent window is click-through
  // outside the mark, so the X is gated by #indicator:hover / :focus-within rather than
  // the whole-window body.hovering class. Focus exercises the same visibility path here.
  await js(win, `document.querySelector('#ball').focus(); true`)
  await settle(win, 340)
  const hoverX = await js(win, `(() => { const b = document.querySelector('#minimize'); const r = b.getBoundingClientRect(); const cs = getComputedStyle(b); return { opacity: parseFloat(cs.opacity), visibility: cs.visibility, pointer: cs.pointerEvents, w: r.width, h: r.height, radius: cs.borderRadius, backdrop: cs.backdropFilter || cs.webkitBackdropFilter, right: r.right, top: r.top, hoverBody: document.body.classList.contains('hovering') } })()`)
  check('hover X: 24px frosted circle fades/scales in at the mark top-right when its indicator is hovered/focused',
    hoverX.opacity > 0.9 && hoverX.visibility === 'visible' && hoverX.pointer === 'auto' && Math.round(hoverX.w) === 24 && Math.round(hoverX.h) === 24
      && hoverX.radius === '50%' && hoverX.backdrop.includes('blur') && hoverX.right <= 400 && hoverX.top >= 0
      && barCss.includes('#indicator:hover #minimize'), hoverX)
  await capture(win, 'floating-hover-x', { compositeBg: SKY_BG })
  let beforeMin = report.messages.length
  await js(win, `document.querySelector('#minimize').click(); true`)
  await settle(win, 200)
  const afterMin = messagesSince(beforeMin)
  check('hover X click: minimizeWidget hides the widget only (no stop, no voice toggle, no expand)',
    floating.minimized && afterMin.some((m) => m.channel === 'skydive:minimize-widget') && !afterMin.some((m) => m.channel === 'skydive:stop' || m.channel === 'skydive:toggle-voice' || m.channel === 'skydive:prompt'), { minimized: floating.minimized, afterMin })
  floating.minimized = false
  await js(win, `document.querySelector('#ball').blur(); true`)
  await js(win, `document.body.dispatchEvent(new PointerEvent('pointerleave', { bubbles: true, pointerId: 3, pointerType: 'mouse', buttons: 0 })); true`)
  await settle(win, 140)

  // Listening waveform capsule + level-driven halo + toggleVoice.
  hostVoiceMode('command')
  await settle(win, 440)
  const listen0 = await js(win, `(() => { const cap = document.querySelector('#capsule'); const line = document.querySelector('#status-line'); const ring = document.querySelector('#voice-ring'); const wave = document.querySelector('#capsule-wave'); const btn = document.querySelector('#voice-toggle'); return { kind: cap.dataset.kind, hidden: cap.hidden, text: line.textContent, color: getComputedStyle(cap).color, bg: getComputedStyle(cap).backgroundImage, backdrop: getComputedStyle(cap).backdropFilter || getComputedStyle(cap).webkitBackdropFilter, waveDisplay: getComputedStyle(wave).display, barAnim: getComputedStyle(wave.querySelector('i')).animationName, ringVisibility: getComputedStyle(ring).visibility, ringAnim: getComputedStyle(ring).animationName, ringDur: getComputedStyle(ring).animationDuration, shadow: getComputedStyle(cap).boxShadow, capRect: cap.getBoundingClientRect().toJSON() } })()`)
  await js(win, `document.documentElement.style.setProperty('--voice-level', '0.8'); true`)
  await settle(win, 130)
  const ringLoud = await js(win, `getComputedStyle(document.querySelector('#voice-ring')).transform`)
  await js(win, `document.documentElement.style.setProperty('--voice-level', '0'); true`)
  await settle(win, 130)
  const ringQuiet = await js(win, `getComputedStyle(document.querySelector('#voice-ring')).transform`)
  check('listening: capsule shows 4-bar waveform + 正在聆听…, glass blur, voice button switches to waveform and flat (no shadow)',
    !listen0.hidden && listen0.kind === 'listening' && listen0.text === '正在聆听…' && (listen0.waveDisplay === 'inline-flex' || listen0.waveDisplay === 'flex')
      && listen0.barAnim.includes('sk-wave-bar') && listen0.backdrop.includes('blur') && listen0.shadow === 'none', listen0)
  check('listening: cyan voice ring breathes 2.4s and --voice-level scales its halo (base non-zero)',
    listen0.ringVisibility === 'visible' && listen0.ringAnim.includes('sk-listen-glow') && listen0.ringDur === '2.4s'
      && parseFloat(ringQuiet.split('(')[1]) < parseFloat(ringLoud.split('(')[1]) && barCss.includes('scale(calc(1 + var(--voice-level, 0) * 0.06))'), { ringQuiet, ringLoud })
  check('listening: capsule sits under the mark anchor (center aligned, glass height 52px)',
    Math.round(listen0.capRect.top) === 108 && Math.round(listen0.capRect.height) === 52 && Math.round(initial.ind.bottom) + 12 === Math.round(listen0.capRect.top) && Math.round(listen0.capRect.left + listen0.capRect.width / 2) === 200, listen0.capRect)
  await js(win, `document.documentElement.style.setProperty('--voice-level','0.55'); true`)
  await capture(win, 'floating-listening', { compositeBg: SKY_BG })
  await composite(await win.webContents.capturePage(), 'floating-listening-on-dark', NIGHT_BG, 36)
  await js(win, `document.documentElement.style.setProperty('--voice-level','0'); true`)
  let beforeToggle = report.messages.length
  await pointerClick(win, '#capsule-main')
  const afterToggle = messagesSince(beforeToggle)
  const paused = await js(win, `({ mode: document.body.dataset.voiceMode, voice: document.body.dataset.voiceState, hidden: document.querySelector('#capsule').hidden, waveBtn: document.querySelector('#voice-toggle').dataset.voice })`)
  check('listening capsule click: toggles continuous listening (ipc skydive:toggle-voice), then mode off hides capsule',
    afterToggle.some((m) => m.channel === 'skydive:toggle-voice') && !activeMode(floating.voiceMode) && paused.mode === 'off' && paused.voice === 'off' && paused.hidden, { paused, afterToggle })

  // Thinking / acting capsules + Stop.
  win.webContents.send('skydive:turn', { running: true, step: 1 })
  await settle(win, 240)
  win.webContents.send('skydive:status', 'Editing video')
  await settle(win, 500)
  const thinking = await js(win, `(() => { const cap = document.querySelector('#capsule'); const stop = document.querySelector('#stop'); const sq = stop.querySelector('.sk-stop-square'); const ball = document.querySelector('#ball'); const avatar = getComputedStyle(document.querySelector('#ball-avatar')); const holo = getComputedStyle(document.querySelector('#ball-holo')); const ring = getComputedStyle(document.querySelector('#ball-ring')); return { state: document.body.dataset.state, kind: cap.dataset.kind, hidden: cap.hidden, text: document.querySelector('#status-line').textContent, stopHidden: stop.hidden, stopRect: stop.getBoundingClientRect().toJSON(), stopRadius: getComputedStyle(stop).borderRadius, stopBg: getComputedStyle(stop).backgroundColor, sq: sq.getBoundingClientRect().toJSON(), sqRadius: getComputedStyle(sq).borderRadius, ringAnim: ring.animationName, ringDur: ring.animationDuration, ringMask: ring.maskImage || ring.webkitMaskImage, avatarAnim: avatar.animationName, avatarDur: avatar.animationDuration, holoDur: holo.animationDuration, ballAnim: getComputedStyle(ball).animationName, capRect: cap.getBoundingClientRect().toJSON(), expanded: document.body.classList.contains('expanded'), panelHidden: document.querySelector('#panel').hidden } })()`)
  check('thinking: glass capsule uses host status text + black 34px Stop with white 11px rounded square',
    thinking.state === 'thinking' && thinking.kind === 'working' && !thinking.hidden && thinking.text === 'Editing video'
      && !thinking.stopHidden && Math.round(thinking.stopRect.width) === 34 && Math.round(thinking.stopRect.height) === 34 && thinking.stopRadius === '50%'
      && Math.round(thinking.sq.width) === 11 && Math.round(thinking.sq.height) === 11 && thinking.sqRadius === '2.6px' && thinking.stopBg.includes('11, 15, 26'), thinking)
  check('thinking: fast conic core light (1.25s), faster sheen (1.75s) and 2.9s breathing; stays collapsed',
    thinking.ringAnim.includes('sk-ring-spin') && thinking.ringDur === '1.25s' && thinking.ringMask.includes('radial-gradient')
      && thinking.holoDur === '1.75s' && thinking.avatarDur === '2.9s, 4.4s' && thinking.ballAnim === 'none'
      && !thinking.expanded && thinking.panelHidden, thinking)
  check('thinking: capsule width hugs text + Stop (<= 320), centered under the mark in the 400x210 window',
    thinking.capRect.width <= 320 && Math.round(thinking.capRect.left + thinking.capRect.width / 2) === 200 && Math.round(thinking.capRect.top) === 108, thinking.capRect)
  await capture(win, 'floating-thinking', { compositeBg: SKY_BG })
  await composite(await win.webContents.capturePage(), 'floating-thinking-on-dark', NIGHT_BG, 36)
  let beforeStop = report.messages.length
  await js(win, `document.querySelector('#stop').click(); true`)
  await settle(win, 180)
  check('Stop click: sends existing skydive:stop only', messagesSince(beforeStop).some((m) => m.channel === 'skydive:stop') && !messagesSince(beforeStop).some((m) => m.channel === 'skydive:minimize-widget'))
  win.webContents.send('skydive:block', { type: 'block', key: 't1', kind: 'tool', text: 'computer_use', detail: { args: '{"action":"type","text":"Skydive"}', result: 'ok' }, running: false })
  win.webContents.send('skydive:turn', { running: false })
  await settle(win, 420)
  const afterStop = await js(win, `({ state: document.body.dataset.state, capsuleHidden: document.querySelector('#capsule').hidden })`)
  check('user-requested Stop settles to idle without the red error capsule', afterStop.state === 'idle' && afterStop.capsuleHidden, afterStop)

  // Acting: tool block running.
  win.webContents.send('skydive:status', 'Editing video')
  win.webContents.send('skydive:turn', { running: true, step: 2 })
  await settle(win, 180)
  win.webContents.send('skydive:block', { type: 'block', key: 't2', kind: 'tool', text: 'computer_use', detail: { args: '{"action":"type","text":"Skydive"}', result: '' }, running: true })
  await settle(win, 520)
  const acting = await js(win, `(() => { const cap = document.querySelector('#capsule'); const ring = getComputedStyle(document.querySelector('#ball-ring')); const ripple = getComputedStyle(document.querySelector('#ball-ripple i')); const holo = getComputedStyle(document.querySelector('#ball-holo')); return { state: document.body.dataset.state, kind: cap.dataset.kind, text: document.querySelector('#status-line').textContent, stopHidden: document.querySelector('#stop').hidden, ringAnim: ring.animationName, ringDur: ring.animationDuration, rippleAnim: ripple.animationName, rippleDur: ripple.animationDuration, holoDur: holo.animationDuration } })()`)
  check('acting: tool work shows working capsule + Stop, 0.82s outer ring, 1.5s expanding ripples and 1.05s sheen',
    acting.state === 'acting' && acting.kind === 'working' && acting.text === 'Editing video' && !acting.stopHidden
      && acting.ringAnim.includes('sk-ring-spin') && acting.ringDur === '0.82s' && acting.rippleAnim.includes('sk-ripple') && acting.rippleDur === '1.5s'
      && acting.holoDur === '1.05s', acting)
  await capture(win, 'floating-acting', { compositeBg: SKY_BG })
  await composite(await win.webContents.capturePage(), 'floating-acting-on-dark', NIGHT_BG, 36)
  hostVoiceMode('command')
  win.webContents.send('skydive:voice-speaking', true)
  await settle(win, 440)
  const doingSpeaking = await js(win, `(() => { const ring = getComputedStyle(document.querySelector('#ball-ring')); const ripple = getComputedStyle(document.querySelector('#ball-ripple i')); const avatar = getComputedStyle(document.querySelector('#ball-avatar')); const cap = document.querySelector('#capsule'); return { state: document.body.dataset.state, voiceState: document.body.dataset.voiceState, ringAnim: ring.animationName, ringDur: ring.animationDuration, rippleAnim: ripple.animationName, rippleDur: ripple.animationDuration, avatarAnim: avatar.animationName, avatarDur: avatar.animationDuration, kind: cap.dataset.kind, stopHidden: document.querySelector('#stop').hidden, waveDisplay: getComputedStyle(document.querySelector('#capsule-wave')).display } })()`)
  check('speaking over acting keeps 0.82s work ring + Stop, adds 0.96s ripples, 0.78s tremor and capsule waveform',
    doingSpeaking.voiceState === 'speaking' && doingSpeaking.ringDur === '0.82s' && doingSpeaking.ringAnim.includes('sk-ring-spin')
      && doingSpeaking.rippleDur === '0.96s' && doingSpeaking.avatarAnim.includes('sk-mark-tremble') && doingSpeaking.avatarDur.includes('0.78s')
      && doingSpeaking.kind === 'working' && !doingSpeaking.stopHidden && (doingSpeaking.waveDisplay === 'inline-flex' || doingSpeaking.waveDisplay === 'flex'), doingSpeaking)
  await capture(win, 'floating-acting-speaking', { compositeBg: SKY_BG })
  await capture(win, 'floating-acting-speaking-dark', { compositeBg: NIGHT_BG })
  win.webContents.send('skydive:voice-speaking', false)
  win.webContents.send('skydive:block', { type: 'block', key: 't2', kind: 'tool', text: 'computer_use', detail: { args: '{"action":"type","text":"Skydive"}', result: 'ok' }, running: false })
  win.webContents.send('skydive:turn', { running: false })
  await settle(win, 360)
  hostVoiceMode('off')
  await settle(win, 360)
  win.webContents.send('skydive:status', '')
  await settle(win, 220)

  // Idle speaking capsule + ripples + mark tremble.
  hostVoiceMode('command')
  win.webContents.send('skydive:voice-speaking', true)
  await settle(win, 520)
  const speaking = await js(win, `(() => { const cap = document.querySelector('#capsule'); const ripple = getComputedStyle(document.querySelector('#ball-ripple i')); const avatar = getComputedStyle(document.querySelector('#ball-avatar')); const ring = getComputedStyle(document.querySelector('#voice-ring')); return { state: document.body.dataset.state, voice: document.body.dataset.voiceState, kind: cap.dataset.kind, hidden: cap.hidden, text: document.querySelector('#status-line').textContent, waveDisplay: getComputedStyle(document.querySelector('#capsule-wave')).display, rippleDur: ripple.animationDuration, avatarAnim: avatar.animationName, ringAnim: ring.animationName, ringDur: ring.animationDuration } })()`)
  check('speaking (idle): capsule becomes a 4-bar waveform + 正在播报…, 3 staggered 0.96s ripples and gentle tremble',
    speaking.state === 'idle' && speaking.voice === 'speaking' && speaking.kind === 'speaking' && !speaking.hidden && speaking.text === '正在播报…'
      && (speaking.waveDisplay === 'inline-flex' || speaking.waveDisplay === 'flex') && speaking.rippleDur === '0.96s' && speaking.avatarAnim.includes('sk-mark-tremble')
      && speaking.ringAnim.includes('sk-speak-pulse') && speaking.ringDur === '0.78s', speaking)
  await capture(win, 'floating-speaking', { compositeBg: SKY_BG })
  await composite(await win.webContents.capturePage(), 'floating-speaking-on-dark', NIGHT_BG, 36)
  await capture(win, 'floating-speaking-on-light', { compositeBg: LIGHT_BG })
  win.webContents.send('skydive:voice-speaking', false)
  await settle(win, 260)
  const afterSpeaking = await js(win, `({ kind: document.querySelector('#capsule').dataset.kind, text: document.querySelector('#status-line').textContent, avatarAnim: getComputedStyle(document.querySelector('#ball-avatar')).animationName })`)
  check('ending playback returns to listening capsule and removes speaking tremor', afterSpeaking.kind === 'listening' && afterSpeaking.text === '正在聆听…' && !afterSpeaking.avatarAnim.includes('sk-mark-tremble'), afterSpeaking)
  hostVoiceMode('off')
  await settle(win, 300)

  // Error and waiting capsules, cards auto-open.
  win.webContents.send('skydive:turn', { running: false, interrupted: true })
  await settle(win, 500)
  const errorState = await js(win, `(() => { const cap = document.querySelector('#capsule'); const cs = getComputedStyle(cap); const ring = getComputedStyle(document.querySelector('#ball-ring')); return { state: document.body.dataset.state, kind: cap.dataset.kind, hidden: cap.hidden, text: document.querySelector('#status-line').textContent, color: cs.color, bg: cs.backgroundImage, ringColor: ring.borderColor, ringAnim: ring.animationName, auroraAnim: getComputedStyle(document.querySelector('#ball-aurora')).animationName } })()`)
  check('error: red glass capsule + red mark ring (not orange, no spin)',
    errorState.state === 'error' && errorState.kind === 'error' && !errorState.hidden && errorState.text === '出了点问题'
      && errorState.color.includes('139, 28, 36') && errorState.bg.includes('255, 208, 212') && errorState.ringColor.includes('255, 94, 101') && errorState.ringAnim === 'none' && errorState.auroraAnim === 'none', errorState)
  await capture(win, 'floating-error', { compositeBg: SKY_BG })
  await composite(await win.webContents.capturePage(), 'floating-error-on-light', LIGHT_BG, 36)
  win.webContents.send('skydive:reset')
  await settle(win, 420)
  const clearedError = await js(win, `({ state: document.body.dataset.state, capsuleHidden: document.querySelector('#capsule').hidden, expanded: document.body.classList.contains('expanded'), panelHidden: document.querySelector('#panel').hidden })`)
  check('reset clears error back to idle mark', clearedError.state === 'idle' && clearedError.capsuleHidden && !clearedError.expanded && clearedError.panelHidden, clearedError)

  win.webContents.send('skydive:question', {
    type: 'question', id: 'q-harness-1', header: '画面比例', question: '要导出成哪种画面比例？',
    detail: '选择后 Skydive 会按该比例渲染，并保留原始素材。',
    questions: [{ id: 'ratio', header: '画面比例', question: '要导出成哪种画面比例？', detail: '选择后 Skydive 会按该比例渲染，并保留原始素材。', multiSelect: false, options: [{ label: '16:9 横屏（推荐）', description: '适合视频平台与演示' }, { label: '9:16 竖屏', description: '适合短视频' }, { label: '1:1 方形', description: '适合社交动态' }] }],
  })
  await settle(win, 680)
  const waiting = await js(win, `(() => { const cap = document.querySelector('#capsule'); const cc = getComputedStyle(cap); const comp = getComputedStyle(document.querySelector('#composer')); const panel = document.querySelector('#panel'); const q = document.querySelector('#question'); return { state: document.body.dataset.state, expanded: document.body.classList.contains('expanded'), asking: document.body.classList.contains('asking'), panelHidden: panel.hidden, questionHidden: q.hidden, questionTitle: document.querySelector('#question-title').textContent, options: [...document.querySelectorAll('.question-option-label')].map((e) => e.textContent), kind: cap.dataset.kind, capHidden: cap.hidden, capOpacity: parseFloat(cc.opacity), capColor: cc.color, capBg: cc.backgroundImage, text: document.querySelector('#status-line').textContent, compOpacity: parseFloat(comp.opacity), compVisibility: comp.visibility, width: innerWidth, height: innerHeight, panelRect: panel.getBoundingClientRect().toJSON(), panelMax: getComputedStyle(document.documentElement).getPropertyValue('--panel-max-height').trim(), capsuleRect: cap.getBoundingClientRect().toJSON() } })()`)
  check('waiting: question card auto-opens compact dropdown; amber 等待你的回答… capsule replaces input above it',
    waiting.state === 'waiting' && waiting.expanded && waiting.asking && !waiting.panelHidden && !waiting.questionHidden
      && waiting.questionTitle === '要导出成哪种画面比例？' && waiting.options.length === 3
      && waiting.kind === 'waiting' && !waiting.capHidden && waiting.capOpacity > 0.9 && waiting.text === '等待你的回答…'
      && waiting.capColor.includes('101, 56, 8') && waiting.capBg.includes('255, 225, 160')
      && waiting.compOpacity === 0 && waiting.compVisibility === 'hidden', waiting)
  check('waiting: window grows from 400 to 620 wide; dropdown height is content-sized and clamped to 42% work area',
    waiting.width === 620 && Math.round(waiting.panelRect.width) === 580 && Math.round(waiting.panelRect.top) === 170 && Math.round(waiting.capsuleRect.bottom) + 10 === Math.round(waiting.panelRect.top)
      && waiting.panelRect.height > 190 && waiting.panelRect.height <= 378 && waiting.panelMax === '378px' && waiting.height === Math.round(waiting.panelRect.bottom + 14) && Math.round(waiting.capsuleRect.left + waiting.capsuleRect.width / 2) === 310, { w: waiting.width, h: waiting.height, panel: waiting.panelRect, max: waiting.panelMax })
  await capture(win, 'floating-waiting', { compositeBg: SKY_BG })
  await composite(await win.webContents.capturePage(), 'floating-waiting-on-light', LIGHT_BG, 36)
  let beforeAnswer = report.messages.length
  await js(win, `document.querySelector('.question-option').click(); document.querySelector('#question-continue').click(); true`)
  await settle(win, 280)
  const answerMsg = messagesSince(beforeAnswer, 'skydive:question-answer')[0]
  check('waiting: choosing option + Submit sends skydive:question-answer with the selected label',
    !!answerMsg && answerMsg.args[0]?.id === 'q-harness-1' && JSON.stringify(answerMsg.args[0]?.answers).includes('16:9 横屏'), answerMsg)
  win.webContents.send('skydive:question-clear', 'q-harness-1')
  await settle(win, 780)
  const afterQuestion = await js(win, `({ state: document.body.dataset.state, asking: document.body.classList.contains('asking'), expanded: document.body.classList.contains('expanded'), panelHidden: document.querySelector('#panel').hidden, compOpacity: parseFloat(getComputedStyle(document.querySelector('#composer')).opacity), capsuleOpacity: parseFloat(getComputedStyle(document.querySelector('#capsule')).opacity), width: innerWidth, height: innerHeight })`)
  check('question clear: returns to idle input state, restores glass input bar and shrinks away the empty dropdown',
    afterQuestion.state === 'idle' && !afterQuestion.asking && afterQuestion.expanded && afterQuestion.panelHidden
      && afterQuestion.compOpacity > 0.9 && afterQuestion.capsuleOpacity < 0.1 && afterQuestion.width === 620 && afterQuestion.height === 174, afterQuestion)
  await js(win, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true })); true`)
  await settle(win, 440)
  const afterEsc = await js(win, `({ expanded: document.body.classList.contains('expanded'), panelHidden: document.querySelector('#panel').hidden, width: innerWidth, height: innerHeight })`)
  check('Esc: collapses the input state back to the 400×210 mark-only window', !afterEsc.expanded && afterEsc.panelHidden && afterEsc.width === 400 && afterEsc.height === 210, afterEsc)

  win.webContents.send('skydive:approval', { type: 'approval', id: 'a-harness-1', title: '允许 Skydive 在远程设备上运行脚本？', purpose: '整理季度报告', device: 'Studio-PC', operation: '终端命令', target: 'workspace/reports', extra: '将写入 3 个文件' })
  await settle(win, 680)
  const approval = await js(win, `(() => { const panel = document.querySelector('#panel'); const card = document.querySelector('.approval-card'); const area = document.querySelector('#approval'); return { state: document.body.dataset.state, expanded: document.body.classList.contains('expanded'), panelHidden: panel.hidden, approvalHidden: area.hidden, title: document.querySelector('#approval-title').textContent, kind: document.querySelector('#capsule').dataset.kind, width: innerWidth, height: innerHeight, panel: panel.getBoundingClientRect().toJSON(), card: card.getBoundingClientRect().toJSON(), scrollable: area.scrollHeight > area.clientHeight + 1 } })()`)
  check('approval: auto-opens the approval card with amber waiting capsule, allow/reject controls and no overflow',
    approval.state === 'waiting' && approval.expanded && !approval.panelHidden && !approval.approvalHidden && approval.title.includes('远程设备')
      && approval.kind === 'waiting' && approval.width === 620 && approval.panel.bottom <= approval.height
      && approval.panel.height <= 378 && (approval.card.bottom <= approval.panel.bottom + 1 || approval.scrollable), approval)
  await capture(win, 'floating-approval', { compositeBg: SKY_BG })
  let beforeApprove = report.messages.length
  await js(win, `document.querySelector('#approval-allow').click(); true`)
  await settle(win, 180)
  check('approval: Allow once sends skydive:approval-answer allowed-once',
    messagesSince(beforeApprove, 'skydive:approval-answer').some((m) => m.args[0]?.id === 'a-harness-1' && m.args[0]?.outcome === 'allowed-once'), messagesSince(beforeApprove))
  win.webContents.send('skydive:approval-clear', 'a-harness-1')
  await settle(win, 520)
  await js(win, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true })); true`)
  await settle(win, 420)

  // Input state: click mark → 580×52 glass bar, mic/toggle, Enter submit, Esc.
  win = await openFloating()
  await pointerClick(win, '#ball')
  const opened = await js(win, `(() => { const comp = document.querySelector('#composer'); const r = comp.getBoundingClientRect(); const cs = getComputedStyle(comp); const prompt = document.querySelector('#prompt'); const cap = document.querySelector('#capsule'); return { expanded: document.body.classList.contains('expanded'), panelHidden: document.querySelector('#panel').hidden, width: innerWidth, height: innerHeight, comp: r.toJSON(), opacity: parseFloat(cs.opacity), visibility: cs.visibility, pointer: cs.pointerEvents, radius: cs.borderRadius, backdrop: cs.backdropFilter || cs.webkitBackdropFilter, shadow: cs.boxShadow, placeholder: prompt.dataset.placeholder, active: document.activeElement === prompt, capOpacity: parseFloat(getComputedStyle(cap).opacity), capPointer: getComputedStyle(cap).pointerEvents, voiceBtn: document.querySelector('#voice-toggle').dataset.voice, micDisplay: getComputedStyle(document.querySelector('#voice-toggle .sk-vicon-mic')).display } })()`)
  check('click mark: expands a 580×52 glass input bar at top 108px inside a 620×174 window (no big panel)',
    opened.expanded && opened.panelHidden && opened.width === 620 && opened.height === 174 && Math.round(opened.comp.left) === 20 && Math.round(opened.comp.top) === 108
      && Math.round(opened.comp.width) === 580 && Math.round(opened.comp.height) === 52 && parseFloat(opened.radius) === 26
      && opened.opacity > 0.9 && opened.visibility === 'visible' && opened.pointer === 'auto' && opened.backdrop.includes('blur') && opened.shadow === 'none'
      && opened.capOpacity < 0.1 && opened.capPointer === 'none', opened)
  check('input placeholder: 告诉 Skydive 你要做什么…, focused at end; paused voice shows mic-off icon',
    opened.placeholder === '告诉 Skydive 你要做什么…' && opened.active && opened.voiceBtn === 'off' && opened.micDisplay === 'block', opened)
  await capture(win, 'input-typing', { compositeBg: SKY_BG })
  await composite(await win.webContents.capturePage(), 'input-typing-on-light', LIGHT_BG, 36)
  await composite(await win.webContents.capturePage(), 'input-typing-on-dark', NIGHT_BG, 36)

  let beforePrompt = report.messages.length
  await js(win, `(() => { const p = document.querySelector('#prompt'); p.focus(); p.textContent = '帮我把视频剪成 16:9，并配上一段轻音乐'; p.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: '' })); p.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true })); return true })()`)
  await settle(win, 400)
  const promptMsg = messagesSince(beforePrompt, 'skydive:prompt')[0]
  const afterSubmit = await js(win, `({ text: document.querySelector('#prompt').textContent, placeholder: document.querySelector('#prompt').dataset.placeholder, empty: document.querySelector('#prompt').classList.contains('prompt-empty') })`)
  check('Enter: submits the typed prompt via skydive:prompt, clears the editor and restores placeholder',
    !!promptMsg && promptMsg.args[0] === '帮我把视频剪成 16:9，并配上一段轻音乐' && afterSubmit.text === '' && afterSubmit.empty && afterSubmit.placeholder === '告诉 Skydive 你要做什么…', { promptMsg, afterSubmit })

  hostVoiceMode('command')
  await settle(win, 380)
  const inputListen = await js(win, `(() => { const btn = document.querySelector('#voice-toggle'); return { voiceBtn: btn.dataset.voice, pressed: btn.getAttribute('aria-pressed'), label: btn.getAttribute('aria-label'), placeholder: document.querySelector('#prompt').dataset.placeholder, waveDisplay: getComputedStyle(btn.querySelector('.sk-vicon-wave')).display, micDisplay: getComputedStyle(btn.querySelector('.sk-vicon-mic')).display, bg: getComputedStyle(btn).backgroundImage, ringVisible: getComputedStyle(document.querySelector('#voice-ring')).visibility } })()`)
  check('input + listening: waveform mic button lights up, pressed=true, placeholder becomes 正在聆听…',
    inputListen.voiceBtn === 'listening' && inputListen.pressed === 'true' && inputListen.label === '停止聆听' && inputListen.placeholder === '正在聆听…'
      && (inputListen.waveDisplay === 'inline-flex' || inputListen.waveDisplay === 'flex') && inputListen.micDisplay === 'none' && inputListen.bg.includes('linear-gradient') && inputListen.ringVisible === 'visible', inputListen)
  await js(win, `document.documentElement.style.setProperty('--voice-level','0.5'); true`)
  await capture(win, 'input-listening', { compositeBg: SKY_BG })
  await js(win, `document.documentElement.style.setProperty('--voice-level','0'); true`)
  let beforeVoiceClick = report.messages.length
  await js(win, `document.querySelector('#voice-toggle').click(); true`)
  await settle(win, 420)
  const pausedInput = await js(win, `(() => { const btn = document.querySelector('#voice-toggle'); return { voice: document.body.dataset.voiceState, pressed: btn.getAttribute('aria-pressed'), data: btn.dataset.voice, placeholder: document.querySelector('#prompt').dataset.placeholder, micDisplay: getComputedStyle(btn.querySelector('.sk-vicon-mic')).display, expanded: document.body.classList.contains('expanded') } })()`)
  check('voice button click: pause sends skydive:toggle-voice, flips mic to mic-off and placeholder back while staying expanded',
    messagesSince(beforeVoiceClick, 'skydive:toggle-voice').length === 1 && pausedInput.voice === 'off' && pausedInput.pressed === 'false'
      && pausedInput.data === 'off' && pausedInput.placeholder === '告诉 Skydive 你要做什么…' && pausedInput.micDisplay === 'block' && pausedInput.expanded, pausedInput)
  let beforeResume = report.messages.length
  await js(win, `document.querySelector('#voice-toggle').click(); true`)
  await settle(win, 460)
  const resumedInput = await js(win, `({ voice: document.body.dataset.voiceState, data: document.querySelector('#voice-toggle').dataset.voice, placeholder: document.querySelector('#prompt').dataset.placeholder, expanded: document.body.classList.contains('expanded') })`)
  check('voice button click again: resumes continuous listening (skydive:toggle-voice + host command) with listening placeholder',
    messagesSince(beforeResume, 'skydive:toggle-voice').length === 1 && resumedInput.voice === 'listening' && resumedInput.data === 'listening' && resumedInput.placeholder === '正在聆听…' && resumedInput.expanded, resumedInput)
  hostVoiceMode('off')
  await settle(win, 360)

  // Ctrl+D (onTypingToggle) both directions.
  await js(win, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true })); true`)
  await settle(win, 400)
  hostVoiceMode('command')
  await settle(win, 380)
  let beforeTyping = report.messages.length
  win.webContents.send('skydive:typing-toggle')
  await settle(win, 560)
  const typingFromVoice = await js(win, `({ expanded: document.body.classList.contains('expanded'), focused: document.activeElement === document.querySelector('#prompt'), width: innerWidth, height: innerHeight, voice: document.body.dataset.voiceState, placeholder: document.querySelector('#prompt').dataset.placeholder, panelHidden: document.querySelector('#panel').hidden })`)
  check('Ctrl+D while listening: pauses voice (skydive:toggle-voice) and expands/focuses the typing input',
    messagesSince(beforeTyping, 'skydive:toggle-voice').length === 1 && typingFromVoice.expanded && typingFromVoice.focused && typingFromVoice.width === 620 && typingFromVoice.height === 174
      && typingFromVoice.voice === 'off' && typingFromVoice.placeholder === '告诉 Skydive 你要做什么…' && typingFromVoice.panelHidden, typingFromVoice)
  await capture(win, 'input-typing-from-voice', { compositeBg: SKY_BG })
  let beforeTypingBack = report.messages.length
  win.webContents.send('skydive:typing-toggle')
  await settle(win, 600)
  const typingToVoice = await js(win, `({ expanded: document.body.classList.contains('expanded'), focused: document.activeElement === document.querySelector('#prompt'), width: innerWidth, height: innerHeight, voice: document.body.dataset.voiceState, kind: document.querySelector('#capsule').dataset.kind, text: document.querySelector('#status-line').textContent, capsuleHidden: document.querySelector('#capsule').hidden })`)
  check('Ctrl+D from typing: resumes listening (skydive:toggle-voice + host command) and collapses input to listening capsule',
    messagesSince(beforeTypingBack, 'skydive:toggle-voice').length === 1 && !typingToVoice.expanded && !typingToVoice.focused && typingToVoice.width === 400 && typingToVoice.height === 210
      && typingToVoice.voice === 'listening' && typingToVoice.kind === 'listening' && typingToVoice.text === '正在聆听…' && !typingToVoice.capsuleHidden, typingToVoice)
  hostVoiceMode('off')
  await settle(win, 320)

  // Conversation dropdown: default closed, toolbar, history, overflow.
  await pointerClick(win, '#ball')
  const conv = await js(win, `({ expanded: document.body.classList.contains('expanded'), panelHidden: document.querySelector('#panel').hidden, width: innerWidth, height: innerHeight })`)
  check('input state keeps the conversation dropdown closed by default', conv.expanded && conv.panelHidden && conv.width === 620 && conv.height === 174, conv)
  win.webContents.send('skydive:block', { type: 'block', key: 'u1', kind: 'user', text: '帮我剪辑这段富士山视频，配上一段轻音乐，导出 16:9。' })
  win.webContents.send('skydive:block', { type: 'block', key: 'a1', kind: 'assistant', text: '好的，我先整理素材，再把视频剪成 16:9，并配上一段轻柔的音乐。' })
  await settle(win, 300)
  await js(win, `document.querySelector('#conversation-toggle').click(); true`)
  await settle(win, 820)
  const conversation = await js(win, `(() => { const p = document.querySelector('#panel'); const r = p.getBoundingClientRect(); const tr = document.querySelector('#transcript'); const cs = getComputedStyle(p); return { open: !p.hidden, toggle: document.querySelector('#conversation-toggle').getAttribute('aria-expanded'), width: innerWidth, height: innerHeight, panel: r.toJSON(), radius: cs.borderRadius, backdrop: cs.backdropFilter || cs.webkitBackdropFilter, shadow: cs.boxShadow, bg: cs.backgroundColor, title: document.querySelector('#panel-title').textContent, bubbles: [...document.querySelectorAll('#transcript .user-bubble')].map((e) => e.textContent), assistant: document.querySelector('#transcript').textContent.includes('16:9'), controls: ['#history', '#new-conversation', '#permission-button'].map((s) => ({ s, r: document.querySelector(s).getBoundingClientRect().toJSON() })) } })()`)
  check('conversation dropdown: opens under the input as a flat 580px glass card (box-shadow none) with toolbar (对话 / Access / history / new)',
    conversation.open && conversation.toggle === 'true' && conversation.width === 620 && Math.round(conversation.panel.width) === 580 && Math.round(conversation.panel.top) === 170
      && parseFloat(conversation.radius) === 26 && conversation.backdrop.includes('blur') && conversation.title === '对话'
      && conversation.controls.length === 3 && conversation.controls.every((c) => c.r.width > 20 && c.r.right <= conversation.panel.right && c.r.top >= conversation.panel.top && c.r.bottom <= conversation.panel.top + 46)
      && conversation.shadow === 'none', conversation)
  check('conversation content: user bubble + assistant reply render, card height fits content (short chat does not hit max)',
    conversation.bubbles.length === 1 && conversation.bubbles[0].includes('富士山') && conversation.assistant
      && conversation.panel.height >= 156 && conversation.panel.height < 378 && conversation.height === Math.round(conversation.panel.bottom + 14), { panel: conversation.panel, height: conversation.height })
  await capture(win, 'conversation', { compositeBg: SKY_BG })
  await composite(await win.webContents.capturePage(), 'conversation-on-light', LIGHT_BG, 36)
  await composite(await win.webContents.capturePage(), 'conversation-on-dark-bg', NIGHT_BG, 36)
  await js(win, `document.querySelector('#permission-button').click(); true`)
  await settle(win, 200)
  const permOpen = await js(win, `({ open: !document.querySelector('#permission-menu').hidden, options: [...document.querySelectorAll('#permission-menu button')].map((e) => e.textContent), label: document.querySelector('#permission-label').textContent })`)
  await capture(win, 'conversation-access-menu', { compositeBg: LIGHT_BG })
  let beforePerm = report.messages.length
  await js(win, `document.querySelectorAll('#permission-menu button')[1].click(); true`)
  await settle(win, 240)
  const permAfter = await js(win, `({ open: !document.querySelector('#permission-menu').hidden, label: document.querySelector('#permission-label').textContent })`)
  check('Access chip: glass menu lists three presets and selecting one sends skydive:permission + relabels chip',
    permOpen.open && permOpen.label === '完全权限' && permOpen.options.length === 3 && permAfter.label === '工作区内修改' && !permAfter.open
      && messagesSince(beforePerm, 'skydive:permission').some((m) => m.args[0] === 'workspace-write'), { permOpen, permAfter })
  let beforeHistory = report.messages.length
  await js(win, `document.querySelector('#history').click(); true`)
  await settle(win, 240)
  win.webContents.send('skydive:history', [{ sessionId: 's1', title: '富士山视频剪辑' }, { sessionId: 's2', title: '旅行照片整理' }])
  await settle(win, 540)
  const history = await js(win, `({ pressed: document.querySelector('#history').getAttribute('aria-pressed'), listHidden: document.querySelector('#history-list').hidden, rows: [...document.querySelectorAll('.history-row')].map((e) => e.textContent), transcriptHidden: document.querySelector('#transcript').hidden, width: innerWidth, height: innerHeight })`)
  check('history: asks host for history and renders rows inside the compact dropdown',
    messagesSince(beforeHistory, 'skydive:history').length === 1 && history.pressed === 'true' && !history.listHidden && history.rows.length === 2 && history.rows[0] === '富士山视频剪辑' && history.transcriptHidden, history)
  await js(win, `document.querySelector('#history').click(); true`)
  await settle(win, 460)
  let beforeNew = report.messages.length
  await js(win, `document.querySelector('#new-conversation').click(); true`)
  await settle(win, 300)
  check('new conversation: sends skydive:new and keeps the input ready',
    messagesSince(beforeNew, 'skydive:new').length === 1 && await js(win, `document.activeElement === document.querySelector('#prompt') && document.body.classList.contains('expanded')`))
  const longText = Array.from({ length: 14 }, (_, i) => `第 ${i + 1} 步：整理素材、检查画面比例、统一色调并保存工程文件。`).join('\n\n')
  for (let i = 0; i < 6; i++) win.webContents.send('skydive:block', { type: 'block', key: `long-${i}`, kind: 'assistant', text: longText })
  await settle(win, 980)
  const longPanel = await js(win, `(() => { const p = document.querySelector('#panel'); const tr = document.querySelector('#transcript'); const pr = p.getBoundingClientRect(); return { panel: pr.toJSON(), width: innerWidth, height: innerHeight, scrollable: tr.scrollHeight > tr.clientHeight + 40, scrollMax: getComputedStyle(document.documentElement).getPropertyValue('--panel-max-height').trim(), panelHeightCss: getComputedStyle(document.documentElement).getPropertyValue('--panel-height').trim(), jumpHidden: document.querySelector('#transcript-jump').hidden } })()`)
  check('long conversation: dropdown stops at 378px (42% of 900), window = 170+378+14 = 562, transcript scrolls',
    Math.round(longPanel.panel.height) === 378 && longPanel.height === 562 && longPanel.width === 620 && longPanel.scrollable
      && longPanel.scrollMax === '378px' && longPanel.panelHeightCss === '378px', longPanel)
  await capture(win, 'conversation-long', { compositeBg: LIGHT_BG })
  win.webContents.send('skydive:reset')
  await settle(win, 560)
  await capture(win, 'conversation-empty', { compositeBg: SKY_BG })
  await js(win, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true })); true`)
  await settle(win, 460)

  // Dark theme (nativeTheme prefers-color-scheme).
  nativeTheme.themeSource = 'dark'
  await settle(win, 460)
  await js(win, `document.documentElement.style.setProperty('--voice-level','0.45'); true`)
  hostVoiceMode('command')
  await settle(win, 460)
  const darkListening = await js(win, `(() => { const cap = document.querySelector('#capsule'); const cs = getComputedStyle(cap); return { dark: document.body.hasAttribute('data-ds-dark-theme'), kind: cap.dataset.kind, bg: cs.backgroundImage, color: cs.color, hidden: cap.hidden, ring: getComputedStyle(document.querySelector('#voice-ring')).borderColor } })()`)
  check('dark theme: listening capsule switches to deep blue glass with ice ink and cyan halo',
    darkListening.dark && darkListening.kind === 'listening' && darkListening.bg.includes('30, 68, 108') && darkListening.color.includes('232, 249, 255')
      && darkListening.ring.includes('111, 222, 255'), darkListening)
  await capture(win, 'floating-listening-dark', { compositeBg: NIGHT_BG })
  await composite(await win.webContents.capturePage(), 'floating-listening-dark-on-light', LIGHT_BG, 36)
  await js(win, `document.documentElement.style.setProperty('--voice-level','0'); true`)
  await pointerClick(win, '#ball')
  win.webContents.send('skydive:block', { type: 'block', key: 'du1', kind: 'user', text: '帮我剪一段富士山的旅行短片。' })
  win.webContents.send('skydive:block', { type: 'block', key: 'da1', kind: 'assistant', text: '没问题。我会保留富士山全景，把节奏剪得更轻快，并导出 16:9。' })
  await settle(win, 300)
  await js(win, `document.querySelector('#conversation-toggle').click(); true`)
  await settle(win, 820)
  const darkPanel = await js(win, `(() => { const p = document.querySelector('#panel'); const cs = getComputedStyle(p); return { dark: document.body.hasAttribute('data-ds-dark-theme'), bg: cs.backgroundColor, ink: cs.color, border: cs.borderColor, backdrop: cs.backdropFilter || cs.webkitBackdropFilter, shadow: cs.boxShadow, height: innerHeight, panelH: p.offsetHeight } })()`)
  check('dark theme: conversation dropdown uses deep navy glass, light ink and blur',
    darkPanel.dark && darkPanel.bg.includes('13, 23, 43') && darkPanel.ink.includes('242, 245, 255') && darkPanel.backdrop.includes('blur') && darkPanel.shadow === 'none', darkPanel)
  await js(win, `document.querySelector('#prompt').focus(); true`)
  await settle(win, 280)
  await capture(win, 'conversation-dark', { compositeBg: NIGHT_BG })
  await capture(win, 'input-typing-dark', { compositeBg: SKY_BG })
  win.webContents.send('skydive:question', {
    type: 'question', id: 'q-dark', header: '导出设置', question: '要保留原片的色彩风格吗？',
    questions: [{ id: 'color', header: '导出设置', question: '要保留原片的色彩风格吗？', multiSelect: false, options: [{ label: '保留原片色彩' }, { label: '统一为清透冷色调' }] }],
  })
  await settle(win, 740)
  await capture(win, 'floating-waiting-dark', { compositeBg: NIGHT_BG })
  win.webContents.send('skydive:question-clear', 'q-dark')
  await settle(win, 540)
  nativeTheme.themeSource = 'light'
  await settle(win, 420)

  // TCC gate auto-expands and keeps the draft.
  win = await openFloating()
  floating.tcc = { applicable: true, appName: 'DeepSeek Harness', screen: 'missing', accessibility: 'missing' }
  await pointerClick(win, '#ball')
  let beforeTcc = report.messages.length
  await js(win, `(() => { const p = document.querySelector('#prompt'); p.focus(); p.textContent = '打开设置'; p.dispatchEvent(new InputEvent('input', { bubbles: true })); p.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true })); return true })()`)
  await settle(win, 780)
  const tccShown = await js(win, `(() => { const p = document.querySelector('#panel'); const g = document.querySelector('#tcc-gate'); return { panelHidden: p.hidden, gateHidden: g.hidden, expanded: document.body.classList.contains('expanded'), width: innerWidth, height: innerHeight, panel: p.getBoundingClientRect().toJSON(), prompt: document.querySelector('#prompt').textContent, sent: ${JSON.stringify(messagesSince(beforeTcc, 'skydive:prompt').length)} } })()`)
  check('tcc-gate: submit needing permissions auto-opens the gate, keeps the draft and does not send the prompt',
    !tccShown.panelHidden && !tccShown.gateHidden && tccShown.expanded && tccShown.width === 620 && tccShown.prompt === '打开设置' && tccShown.sent === 0
      && tccShown.panel.height <= 378 && tccShown.panel.bottom <= tccShown.height, tccShown)
  await capture(win, 'tcc-gate', { compositeBg: LIGHT_BG })
  await js(win, `document.querySelector('#tcc-later').click(); true`)
  await settle(win, 540)
  floating.tcc = null
  const tccClosed = await js(win, `({ gateHidden: document.querySelector('#tcc-gate').hidden, panelHidden: document.querySelector('#panel').hidden, expanded: document.body.classList.contains('expanded') })`)
  check('tcc-gate: Later dismisses the gate and shrinks the dropdown back to the input bar',
    tccClosed.gateHidden && tccClosed.panelHidden && tccClosed.expanded, tccClosed)
  await js(win, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true })); true`)
  await settle(win, 400)

  // Drag & snap: left / center / right, 16px margins.
  win = await openFloating()
  hostVoiceMode('command')
  await settle(win, 420)
  const dragChecks = []
  for (const target of ['left', 'center', 'right']) {
    const result = await dragVia(win, '#ball', target, 36)
    const cap = result.after.capsule
    const ind = result.after.indicator
    const layout = currentLayout()
    let ok = false
    if (target === 'left') ok = Math.round(ind.left) === 99 && Math.round(cap.left) === 16 && Math.round(layout.bounds.x) === 0
    else if (target === 'right') ok = Math.round(ind.left) === 215 && Math.round(cap.right) === 384 && Math.round(layout.bounds.x) === 1040
    else ok = Math.round(ind.left) === 157 && Math.round(cap.left) === 74 && Math.round(cap.right) === 326 && Math.round(layout.bounds.x) === 520
    dragChecks.push({ target, ok, during: result.during, after: result.after, layout, channels: result.channels })
    await capture(win, `dock-${target}`, { compositeBg: target === 'center' ? SKY_BG : LIGHT_BG })
    await composite(await win.webContents.capturePage(), `dock-${target}-on-dark`, NIGHT_BG, 36)
  }
  check('drag mark: signals only (dragPress/Begin/Move/End), body.dragging feedback clears after release',
    dragChecks.every((d) => d.during.dragging && !d.after.dragging && d.channels.includes('skydive:drag-press') && d.channels.includes('skydive:drag-begin') && d.channels.includes('skydive:drag-move') && d.channels.includes('skydive:drag-end')), dragChecks.map((d) => ({ target: d.target, during: d.during, channels: d.channels })))
  check('snap left: mark at 78px / capsule left 16px (16px margin, window x=0)', dragChecks[0].ok, dragChecks[0].after)
  check('snap center: mark at 136px / capsule 74–326px (window x=520, work-area centered)', dragChecks[1].ok, dragChecks[1].after)
  check('snap right: mark at 194px / capsule right 384px (16px margin, window x=1040)', dragChecks[2].ok, dragChecks[2].after)
  const fromCapsule = await dragVia(win, '#capsule-main', 'center', 24)
  check('drag from capsule: horizontally drags/snaps without opening the input state',
    fromCapsule.during.dragging && !fromCapsule.after.dragging && !fromCapsule.after.expanded && fromCapsule.after.dock === 'center'
      && fromCapsule.channels.filter((c) => c === 'skydive:drag-end').length === 1, fromCapsule)
  floating.dragTarget = 'left'
  setLayout({ dock: 'left' })
  pushLayout()
  await settle(win, 300)
  await pointerClick(win, '#ball')
  const dockLeftExpanded = await js(win, `(() => ({ dock: document.body.dataset.dock, expanded: document.body.classList.contains('expanded'), ind: document.querySelector('#indicator').getBoundingClientRect().toJSON(), comp: document.querySelector('#composer').getBoundingClientRect().toJSON(), anchorX: getComputedStyle(document.documentElement).getPropertyValue('--anchor-x').trim() }))()`)
  check('docked-left input state: 620px window keeps mark at 78px and centers the 580px bar below the window',
    dockLeftExpanded.dock === 'left' && dockLeftExpanded.expanded && Math.round(dockLeftExpanded.ind.left) === 99 && Math.round(dockLeftExpanded.comp.left) === 20 && Math.round(dockLeftExpanded.comp.width) === 580 && dockLeftExpanded.anchorX === '142px', dockLeftExpanded)
  await capture(win, 'dock-left-input', { compositeBg: LIGHT_BG })
  let beforeCtx = report.messages.length
  const ctx = await js(win, `(() => { const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }); const ok = !document.querySelector('#ball').dispatchEvent(e); const e2 = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }); const ok2 = !document.querySelector('#composer').dispatchEvent(e2); return { preventedBall: ok, preventedInput: ok2 } })()`)
  await settle(win, 180)
  check('context menu: right-click on mark and input is prevented; no skydive:menu IPC / old popup',
    ctx.preventedBall && ctx.preventedInput && !messagesSince(beforeCtx).some((m) => m.channel === 'skydive:menu') && !floatingHtml.includes('id="menu"'), ctx)

  // Legacy lasso satellite (dsh-skydive circle-screenshot handle) is retired in 0.9: never shown.
  win = await openFloating()
  await js(win, `document.body.dispatchEvent(new PointerEvent('pointerenter', { bubbles: true, pointerId: 4, pointerType: 'mouse', buttons: 0 })); true`)
  await settle(win, 300)
  const lassoRest = await js(win, `(() => { const b = document.querySelector('#lasso-ball'); const r = b.getBoundingClientRect(); const cs = getComputedStyle(b); return { display: cs.display, visibility: cs.visibility, pointer: cs.pointerEvents, opacity: parseFloat(cs.opacity), width: r.width, height: r.height } })()`)
  check('legacy lasso-screenshot dot is retired: hidden and click-through on hover (not part of Skydive)', lassoRest.display === 'none' && lassoRest.visibility === 'hidden' && lassoRest.pointer === 'none' && lassoRest.width === 0 && lassoRest.height === 0, lassoRest)

  // ── Circle-to-Ask: camera button, attachment chip, voice stays hot, typed send carries lassoId ──
  win = await openFloating()
  const collapsedCamera = await js(win, `(() => { const b = document.querySelector('#circle-toggle'); const comp = document.querySelector('#composer'); return { exists: !!b, visibility: b ? getComputedStyle(b).visibility : '', compOpacity: parseFloat(getComputedStyle(comp).opacity), expanded: document.body.classList.contains('expanded') } })()`)
  check('circle entry: camera button ships in the composer but stays hidden while collapsed', collapsedCamera.exists && collapsedCamera.visibility === 'hidden' && collapsedCamera.compOpacity < 0.1 && !collapsedCamera.expanded, collapsedCamera)
  await pointerClick(win, '#ball')
  await settle(win, 260)
  hostVoiceMode('command')
  await settle(win, 340)
  const camera = await js(win, `(() => { const b = document.querySelector('#circle-toggle'); const r = b.getBoundingClientRect(); const cs = getComputedStyle(b); const comp = document.querySelector('#composer').getBoundingClientRect(); const voice = document.querySelector('#voice-toggle'); const vr = voice.getBoundingClientRect(); const prompt = document.querySelector('#prompt').getBoundingClientRect(); return { aria: b.getAttribute('aria-label'), title: b.title, width: r.width, height: r.height, left: r.left, right: r.right, top: r.top, bottom: r.bottom, comp: comp.toJSON(), prompt: prompt.toJSON(), voiceLeft: vr.left, beforeVoice: !!(b.compareDocumentPosition(voice) & Node.DOCUMENT_POSITION_FOLLOWING), radius: cs.borderTopLeftRadius, cursor: cs.cursor, expanded: document.body.classList.contains('expanded'), voice: voice.dataset.voice, pressed: voice.getAttribute('aria-pressed'), svgShapes: b.querySelectorAll('svg path, svg circle').length, overflow: prompt.right > r.left + 0.5 || r.right > comp.right || r.left < comp.left || r.top < comp.top || r.bottom > comp.bottom } })()`)
  check('circle entry: viewfinder camera button is a visible 36px round control beside the mic in the expanded input bar',
    camera.aria === '圈选屏幕区域 · 按住 Alt 拖一圈' && camera.title === '圈选屏幕区域 · 按住 Alt 拖一圈'
      && Math.round(camera.width) === 36 && Math.round(camera.height) === 36 && camera.beforeVoice && camera.right <= camera.voiceLeft
      && camera.top >= camera.comp.top && camera.bottom <= camera.comp.bottom && camera.left >= camera.comp.left && camera.right <= camera.comp.right
      && (camera.radius === '50%' || parseFloat(camera.radius) === 18) && camera.cursor === 'pointer' && camera.svgShapes >= 3 && !camera.overflow
      && camera.expanded && camera.voice === 'listening' && camera.pressed === 'true' && camera.prompt.width > 120, camera)
  let beforeCircleOpen = report.messages.length
  await js(win, `document.querySelector('#circle-toggle').click(); true`)
  await settle(win, 340)
  const afterCameraClick = await js(win, `({ expanded: document.body.classList.contains('expanded'), panelHidden: document.querySelector('#panel').hidden, voice: document.querySelector('#voice-toggle').dataset.voice, pressed: document.querySelector('#voice-toggle').getAttribute('aria-pressed'), placeholder: document.querySelector('#prompt').dataset.placeholder })`)
  check('circle entry click: sends skydive:circle-open, keeps the bar expanded and listening hot, opens no dropdown',
    messagesSince(beforeCircleOpen, 'skydive:circle-open').length === 1 && !messagesSince(beforeCircleOpen).some((m) => m.channel === 'skydive:toggle-voice')
      && afterCameraClick.expanded && afterCameraClick.panelHidden && afterCameraClick.voice === 'listening' && afterCameraClick.pressed === 'true'
      && afterCameraClick.placeholder === '正在聆听…', afterCameraClick)

  const attachPayload = {
    type: 'lasso-attach', selectionId: 'sel-circle-1',
    image: { attachmentId: 'att-circle-1', mediaType: 'image/png', bytes: 48210, width: 640, height: 360 },
    size: { width: 640, height: 360 },
  }
  let beforeAttach = report.messages.length
  win.webContents.send('skydive:lasso-attach', attachPayload)
  await settle(win, 560)
  const attached = await js(win, `(() => {
    const chip = document.querySelector('#lasso-chip'); const r = chip.getBoundingClientRect(); const cs = getComputedStyle(chip)
    const img = document.querySelector('#lasso-chip-image'); const prompt = document.querySelector('#prompt'); const comp = document.querySelector('#composer').getBoundingClientRect()
    return { chipHidden: chip.hidden, display: cs.display, box: r.toJSON(), comp: comp.toJSON(), title: document.querySelector('#lasso-chip-title').textContent, meta: document.querySelector('#lasso-chip-meta').textContent,
      imgSrc: img.getAttribute('src') || '', imgLoaded: img.complete && img.naturalWidth > 0, imgNatural: img.naturalWidth, imgBox: img.getBoundingClientRect().toJSON(),
      dismiss: document.querySelector('#lasso-chip-dismiss').textContent, dismissAria: document.querySelector('#lasso-chip-dismiss').getAttribute('aria-label'),
      expanded: document.body.classList.contains('expanded'), panelHidden: document.querySelector('#panel').hidden, width: innerWidth, height: innerHeight,
      focused: document.activeElement === prompt, placeholder: prompt.dataset.placeholder, empty: prompt.classList.contains('prompt-empty'), promptWidth: prompt.getBoundingClientRect().width,
      promptScrollTop: prompt.scrollTop, promptScrollHeight: prompt.scrollHeight, promptClientHeight: prompt.clientHeight,
      promptWhiteSpace: getComputedStyle(prompt).whiteSpace, promptOverflowY: getComputedStyle(prompt).overflowY, promptOverflowX: getComputedStyle(prompt).overflowX,
      voice: document.querySelector('#voice-toggle').dataset.voice, pressed: document.querySelector('#voice-toggle').getAttribute('aria-pressed'),
      hasChipClass: document.body.classList.contains('has-lasso-chip'), popAnimation: cs.animationName, chipTooltip: chip.title,
      titleWidth: document.querySelector('#lasso-chip-title').getBoundingClientRect().width, metaWidth: document.querySelector('#lasso-chip-meta').getBoundingClientRect().width,
      insideBar: r.left >= comp.left && r.right <= comp.right && r.top >= comp.top && r.bottom <= comp.bottom } })()`)
  check('attach: circled screenshot chip (thumb + 圈选截图 + 640 × 360 + ×) appears in the expanded input bar only; no dropdown, prompt focused',
    !attached.chipHidden && attached.display !== 'none' && attached.title === '圈选截图' && attached.meta === '640 × 360'
      && attached.imgLoaded && attached.imgNatural === 320 && attached.imgSrc.startsWith('data:image/') && attached.imgBox.width === 40 && attached.imgBox.height === 26
      && attached.titleWidth > 20 && attached.metaWidth > 20
      && attached.dismiss === '×' && attached.dismissAria === '移除' && attached.insideBar
      && attached.expanded && attached.panelHidden && attached.width === 620 && attached.height === 174 && attached.focused && attached.promptWidth > 100
      && attached.placeholder === '已圈住 · 直接说或输入发送' && attached.empty && attached.chipTooltip === '已圈住 · 直接说或输入发送'
      && attached.promptScrollTop === 0 && attached.promptScrollHeight <= attached.promptClientHeight + 1
      && attached.promptWhiteSpace === 'nowrap' && attached.promptOverflowX === 'hidden' && attached.promptOverflowY === 'hidden'
      && attached.hasChipClass && attached.popAnimation.includes('sk-chip-pop'), attached)
  check('attach keeps continuous listening hot: no voice toggle / voice pause / old lasso trail messages, voice button still listening',
    attached.voice === 'listening' && attached.pressed === 'true'
      && !messagesSince(beforeAttach).some((m) => ['skydive:toggle-voice', 'skydive:lasso-start', 'skydive:lasso-point', 'skydive:lasso-end', 'skydive:lasso-cancel', 'skydive:circle-open'].includes(m.channel)),
    { channels: messagesSince(beforeAttach).map((m) => m.channel), voice: attached.voice })
  await capture(win, 'input-circle-chip-listening', { compositeBg: SKY_BG })
  await composite(await win.webContents.capturePage(), 'input-circle-chip-listening-on-light', LIGHT_BG, 36)
  await composite(await win.webContents.capturePage(), 'input-circle-chip-listening-on-dark', NIGHT_BG, 36)

  // Regression: a long typed draft scrolls the 38px contenteditable down. Clearing
  // it must reset scrollTop so the circle hint is not stuck half-clipped at the bottom.
  await js(win, `(() => { const p = document.querySelector('#prompt'); p.focus(); p.textContent = Array.from({ length: 8 }, (_, i) => '第' + (i + 1) + '行很长的草稿内容，用来让输入框产生纵向滚动').join('\\n'); p.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: '' })); p.scrollTop = p.scrollHeight; return true })()`)
  await settle(win, 160)
  const scrolledDraft = await js(win, `(() => { const p = document.querySelector('#prompt'); return { scrollTop: p.scrollTop, scrollHeight: p.scrollHeight, clientHeight: p.clientHeight, empty: p.classList.contains('prompt-empty') } })()`)
  await js(win, `(() => { const p = document.querySelector('#prompt'); p.innerHTML = '<div><br></div>'; p.scrollTop = p.scrollHeight; p.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward', data: null })); return true })()`)
  await settle(win, 260)
  const restoredCircleHint = await js(win, `(() => { const p = document.querySelector('#prompt'); return { scrollTop: p.scrollTop, scrollLeft: p.scrollLeft, scrollHeight: p.scrollHeight, clientHeight: p.clientHeight, empty: p.classList.contains('prompt-empty'), placeholder: p.dataset.placeholder, whiteSpace: getComputedStyle(p).whiteSpace, promptChildren: p.childNodes.length, promptHtml: p.innerHTML } })()`)
  check('typed draft cleared: contenteditable <div><br></div> residue is normalized, scroll resets to the top and the single-line circle hint returns fully visible',
    scrolledDraft.scrollHeight > scrolledDraft.clientHeight && scrolledDraft.scrollTop > 0
      && restoredCircleHint.empty && restoredCircleHint.scrollTop === 0 && restoredCircleHint.scrollLeft === 0
      && restoredCircleHint.scrollHeight <= restoredCircleHint.clientHeight + 1
      && restoredCircleHint.promptChildren === 0 && restoredCircleHint.promptHtml === ''
      && restoredCircleHint.placeholder === '已圈住 · 直接说或输入发送' && restoredCircleHint.whiteSpace === 'nowrap',
    { scrolledDraft, restoredCircleHint })

  let beforeTypedLasso = report.messages.length
  await js(win, `(() => { const p = document.querySelector('#prompt'); p.focus(); p.textContent = '把这个图表的数据整理成表格'; p.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: '' })); p.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true })); return true })()`)
  await settle(win, 460)
  const lassoPrompt = messagesSince(beforeTypedLasso, 'skydive:prompt')[0]
  const afterLassoPrompt = await js(win, `({ chipHidden: document.querySelector('#lasso-chip').hidden, hasChipClass: document.body.classList.contains('has-lasso-chip'), placeholder: document.querySelector('#prompt').dataset.placeholder, voice: document.querySelector('#voice-toggle').dataset.voice, expanded: document.body.classList.contains('expanded'), panelHidden: document.querySelector('#panel').hidden })`)
  check('typed send: Enter submits the typed instruction with the pending lassoId and clears the chip + hint without touching voice',
    !!lassoPrompt && lassoPrompt.args[0] === '把这个图表的数据整理成表格' && lassoPrompt.args[1] === 'sel-circle-1'
      && afterLassoPrompt.chipHidden && !afterLassoPrompt.hasChipClass && afterLassoPrompt.placeholder === '正在聆听…'
      && afterLassoPrompt.voice === 'listening' && afterLassoPrompt.expanded && afterLassoPrompt.panelHidden
      && !messagesSince(beforeTypedLasso).some((m) => m.channel === 'skydive:toggle-voice'), { lassoPrompt, afterLassoPrompt })

  // Host-side screenshot consumption (voice prompts bypass the composer) clears the
  // matching chip; a stale clear for another id must not remove a newer circle.
  const clearPayload = {
    type: 'lasso-attach', selectionId: 'sel-circle-clear',
    image: { attachmentId: 'att-circle-clear', mediaType: 'image/png', bytes: 39110, width: 720, height: 420 },
    size: { width: 520, height: 300 },
  }
  win.webContents.send('skydive:lasso-attach', clearPayload)
  await settle(win, 520)
  // Simulate a stale contenteditable residue left by earlier editing, then dismiss
  // the chip: clearing the chip itself must also normalize the empty prompt view.
  await js(win, `(() => { const p = document.querySelector('#prompt'); p.innerHTML = '<div><br></div>'; p.scrollTop = p.scrollHeight; return true })()`)
  win.webContents.send('skydive:lasso-clear', 'sel-circle-unrelated')
  await settle(win, 180)
  const staleClear = await js(win, `({ hidden: document.querySelector('#lasso-chip').hidden, hasChipClass: document.body.classList.contains('has-lasso-chip') })`)
  win.webContents.send('skydive:lasso-clear', 'sel-circle-clear')
  await settle(win, 360)
  const afterHostClear = await js(win, `(() => { const p = document.querySelector('#prompt'); return { chipHidden: document.querySelector('#lasso-chip').hidden, hasChipClass: document.body.classList.contains('has-lasso-chip'), placeholder: p.dataset.placeholder, voice: document.querySelector('#voice-toggle').dataset.voice, expanded: document.body.classList.contains('expanded'), panelHidden: document.querySelector('#panel').hidden, promptChildren: p.childNodes.length, scrollTop: p.scrollTop, scrollHeight: p.scrollHeight, clientHeight: p.clientHeight } })()`)
  check('host lasso-clear removes only the matching chip (voice consumption) and restores the listening hint without closing the composer or voice',
    !staleClear.hidden && staleClear.hasChipClass
      && afterHostClear.chipHidden && !afterHostClear.hasChipClass && afterHostClear.placeholder === '正在聆听…'
      && afterHostClear.promptChildren === 0 && afterHostClear.scrollTop === 0 && afterHostClear.scrollHeight <= afterHostClear.clientHeight + 1
      && afterHostClear.voice === 'listening' && afterHostClear.expanded && afterHostClear.panelHidden,
    { staleClear, afterHostClear })

  const dismissPayload = {
    type: 'lasso-attach', selectionId: 'sel-circle-2',
    image: { attachmentId: 'att-circle-2', mediaType: 'image/png', bytes: 38110, width: 840, height: 560 },
    size: { width: 420, height: 280 },
  }
  win.webContents.send('skydive:lasso-attach', dismissPayload)
  await settle(win, 520)
  const secondChip = await js(win, `({ meta: document.querySelector('#lasso-chip-meta').textContent, hidden: document.querySelector('#lasso-chip').hidden, voice: document.querySelector('#voice-toggle').dataset.voice })`)
  let beforeDismiss = report.messages.length
  await js(win, `document.querySelector('#lasso-chip-dismiss').click(); true`)
  await settle(win, 360)
  const afterDismiss = await js(win, `({ chipHidden: document.querySelector('#lasso-chip').hidden, hasChipClass: document.body.classList.contains('has-lasso-chip'), placeholder: document.querySelector('#prompt').dataset.placeholder, voice: document.querySelector('#voice-toggle').dataset.voice, expanded: document.body.classList.contains('expanded'), panelHidden: document.querySelector('#panel').hidden })`)
  const dismissMessages = messagesSince(beforeDismiss, 'skydive:lasso-dismiss')
  check('chip remove: × sends skydive:lasso-dismiss with the selection id, hides the chip and restores the listening placeholder, leaving voice hot',
    secondChip.hidden === false && secondChip.meta === '420 × 280' && secondChip.voice === 'listening'
      && dismissMessages.length === 1 && dismissMessages[0].args[0] === 'sel-circle-2'
      && afterDismiss.chipHidden && !afterDismiss.hasChipClass && afterDismiss.placeholder === '正在聆听…' && afterDismiss.voice === 'listening'
      && afterDismiss.expanded && afterDismiss.panelHidden && !messagesSince(beforeDismiss).some((m) => m.channel === 'skydive:toggle-voice'),
    { secondChip, dismissMessages, afterDismiss })
  hostVoiceMode('off')
  await settle(win, 260)

  const errors = report.console.slice(consoleStart).map((c) => c.text).filter((t) => /Uncaught|TypeError|ReferenceError|SyntaxError/.test(t))
  check('floating page: no uncaught runtime errors during the full bar scenario', errors.length === 0, errors)
  if (floating.win && !floating.win.isDestroyed()) floating.win.destroy()
  floating.voiceMode = 'off'
}

// ── Observation frame ──────────────────────────────────────────────────────
async function phaseFrame() {
  nativeTheme.themeSource = 'light'
  const win = createWindow(520, 340, null)
  try {
    await win.loadFile(path.join(assetsDir, 'observation-frame.html'))
    await settle(win, 200)
    await win.webContents.executeJavaScript(`(() => {
      const root = document.documentElement.style
      for (const side of ['top', 'right', 'bottom', 'left']) {
        root.setProperty('--glow-' + side, '${FRAME_GLOW}px')
        root.setProperty('--stroke-' + side, '${FRAME_STROKE}px')
      }
      // Mock observed window behind the frame (preview only).
      // The page CSP forbids inline <style>/style attributes parsed from HTML, so
      // every style below is assigned through CSSOM.
      const mock = document.createElement('div')
      mock.id = 'mock'
      mock.style.cssText = 'position:absolute;inset:${FRAME_OUTSET}px;z-index:0;overflow:hidden;background:linear-gradient(180deg,#ffffff,#f2f5fc);display:flex;flex-direction:column;box-sizing:border-box'
      const bar = document.createElement('div')
      bar.style.cssText = 'height:40px;flex:none;background:#e3e9f6;display:flex;align-items:center;gap:8px;padding:0 12px;font:600 13px "Segoe UI", "Microsoft YaHei", sans-serif;color:#26304a;box-sizing:border-box'
      const title = document.createElement('span')
      title.textContent = '记事本 — 演示窗口'
      const buttons = document.createElement('span')
      buttons.style.cssText = 'margin-left:auto;display:flex;gap:8px'
      for (const glyph of ['–', '□', '×']) {
        const button = document.createElement('span')
        button.textContent = glyph
        button.style.cssText = 'width:26px;height:26px;border-radius:50%;background:#f7f9ff;display:inline-flex;align-items:center;justify-content:center'
        buttons.append(button)
      }
      bar.append(title, buttons)
      const copy = document.createElement('div')
      copy.style.cssText = 'padding:22px 26px;font:15px/1.8 "Segoe UI", "Microsoft YaHei", sans-serif;color:#1c2333'
      const heading = document.createElement('div')
      heading.style.cssText = 'font-weight:600;margin-bottom:8px'
      heading.textContent = 'DeepSeek Skydive'
      const line = document.createElement('div')
      line.textContent = '这是一个模拟的被操作窗口，用来检查观察边框、左上标签和状态点。'
      copy.append(heading, line)
      mock.append(bar, copy)
      document.body.insertBefore(mock, document.body.firstChild)
      const glow = document.querySelector('#glow'); if (glow) glow.style.zIndex = '1'
      return true
    })()`)
    await settle(win, 300)
    const frameInfo = await win.webContents.executeJavaScript(`(() => {
      const r = (sel) => {
        const el = document.querySelector(sel); if (!el) return null
        const b = el.getBoundingClientRect(); const cs = getComputedStyle(el)
        return {
          left: b.left, top: b.top, right: b.right, bottom: b.bottom, width: b.width, height: b.height,
          anim: cs.animationName, dur: cs.animationDuration, z: cs.zIndex, padding: cs.paddingTop, radius: cs.borderTopLeftRadius,
          filter: cs.filter, opacity: parseFloat(cs.opacity), touch: cs.pointerEvents, bg: cs.backgroundImage, bgColor: cs.backgroundColor, shadow: cs.boxShadow,
          backdrop: cs.backdropFilter || cs.webkitBackdropFilter || '', fontSize: cs.fontSize, fontWeight: cs.fontWeight, color: cs.color,
        }
      }
      const glints = [...document.querySelectorAll('.frame-glint')].map((el) => {
        const cs = getComputedStyle(el); const b = el.getBoundingClientRect()
        return { anim: cs.animationName, dur: cs.animationDuration, opacity: parseFloat(cs.opacity), width: b.width, height: b.height, left: b.left, top: b.top }
      })
      return { ring: r('#ring'), core: r('#ring-core'), label: r('#frame-label-wrap'), labelText: document.querySelector('#frame-label')?.textContent,
        dot: r('#frame-state'), labelDot: r('#frame-label-dot'), glow: r('#glow'), mock: r('#mock'), glints, stopped: document.documentElement.dataset.stopped }
    })()`)
    const bandFilled = frameInfo.ring && frameInfo.glow && Math.round(frameInfo.ring.left) === Math.round(frameInfo.glow.left)
      && Math.round(frameInfo.ring.top) === Math.round(frameInfo.glow.top)
      && Math.round(frameInfo.ring.width) === Math.round(frameInfo.glow.width)
      && Math.round(frameInfo.ring.height) === Math.round(frameInfo.glow.height)
    // Ring border box = region + STROKE (4px outside on every edge). CSS padding 3px
    // paints the outer 3px band: visible line inner edge is 1px outside the window, outer edge 4px.
    const ringOuter = frameInfo.mock.left - frameInfo.ring.left
    const ringInner = ringOuter - parseFloat(frameInfo.ring.padding)
    const rightOuter = frameInfo.ring.right - frameInfo.mock.right
    const bottomOuter = frameInfo.ring.bottom - frameInfo.mock.bottom
    check('frame: ring hugs the window 1–4px outside its edge (32px outset = 28px halo + 4px band, 3px visible line)',
      Math.round(frameInfo.glow.left) === FRAME_GLOW && Math.round(frameInfo.mock.left) === FRAME_OUTSET && bandFilled
        && frameInfo.mock.left - frameInfo.glow.left === FRAME_STROKE && frameInfo.mock.top - frameInfo.glow.top === FRAME_STROKE
        && frameInfo.glow.right - frameInfo.mock.right === FRAME_STROKE && frameInfo.glow.bottom - frameInfo.mock.bottom === FRAME_STROKE
        && ringOuter === FRAME_STROKE && rightOuter === FRAME_STROKE && bottomOuter === FRAME_STROKE
        && ringInner === FRAME_GAP && ringOuter <= 4 && ringInner >= 1 && frameInfo.ring.padding === '3px' && frameInfo.ring.radius === '14px',
      { glow: frameInfo.glow, mock: frameInfo.mock, ring: frameInfo.ring, ringOuter, ringInner, rightOuter, bottomOuter })
    check('frame: main line carries the icy DeepSeek gradient with a 2.6s flow and 2.9s four-layer bloom',
      frameInfo.ring.bg.includes('linear-gradient') && frameInfo.ring.bg.includes('rgb(77, 107, 254)') && frameInfo.ring.bg.includes('rgb(255, 255, 255)')
        && frameInfo.ring.bg.includes('rgb(166, 243, 255)') && frameInfo.ring.anim.includes('sk-frame-flow') && frameInfo.ring.dur === '2.6s'
        && frameInfo.ring.touch === 'none' && frameInfo.glow.touch === 'none'
        && frameInfo.glow.anim.includes('sk-frame-breathe') && frameInfo.glow.dur === '2.9s'
        && (frameInfo.glow.filter.match(/drop-shadow\(/g) || []).length === 4 && frameInfo.glow.filter.includes('rgba(77, 107, 254')
        && frameInfo.glow.filter.includes('65, 170, 255') && /rgba\(2\d\d, 2\d\d, 25\d, 0\.\d+\)/.test(frameInfo.glow.filter), frameInfo)
    check('frame: 1px ice-white core sits on the inner edge of the 3px line with its own 2.6s sheen',
      frameInfo.core && frameInfo.core.padding === '1px' && frameInfo.core.radius === '12px'
        && Math.round(frameInfo.core.left - frameInfo.ring.left) === 2 && Math.round(frameInfo.ring.right - frameInfo.core.right) === 2
        && frameInfo.core.bg.includes('linear-gradient') && frameInfo.core.bg.includes('rgba(255, 255, 255, 0.96)')
        && frameInfo.core.anim.includes('sk-frame-core-flow') && frameInfo.core.dur === '2.6s' && frameInfo.core.opacity > 0.7 && frameInfo.core.touch === 'none',
      frameInfo.core)
    check('frame: lighter frosted label sits above the ring, inset 8px from the window edge and clear of the title bar',
      frameInfo.label.top >= 0 && frameInfo.label.bottom <= frameInfo.ring.top - 3 && frameInfo.label.bottom <= frameInfo.mock.top
        && Math.round(frameInfo.label.left) === Math.round(frameInfo.mock.left) + 8 && Math.round(frameInfo.label.height) === 22
        && frameInfo.labelText === 'DeepSeek 正在操作' && frameInfo.label.fontSize === '11px' && frameInfo.label.fontWeight === '500'
        && frameInfo.label.color.includes('244, 248, 255') && frameInfo.label.bg.includes('linear-gradient')
        && frameInfo.label.backdrop.includes('blur(18px)') && frameInfo.label.touch === 'none', frameInfo.label)
    check('frame: four staggered corner glints sit on the ring corners',
      frameInfo.glints.length === 4 && frameInfo.glints.every((g) => g.anim.includes('sk-frame-glint') && g.dur === '2.9s' && g.opacity >= 0.4 && g.opacity <= 1)
        && frameInfo.glints.every((g) => g.left >= frameInfo.ring.left - 3 && g.left + g.width <= frameInfo.ring.right + 3), frameInfo.glints)
    check('frame: top-right status beacon is 8px with a breathing halo',
      frameInfo.dot !== null && Math.round(frameInfo.dot.width) === 8 && Math.round(frameInfo.dot.height) === 8
        && frameInfo.dot.anim.includes('sk-frame-dot') && frameInfo.dot.dur === '2.2s' && frameInfo.dot.bgColor.includes('77, 107, 254')
        && frameInfo.dot.shadow.includes('110, 204, 255'), frameInfo.dot)
    const activeFrame = await capture(win, 'observation-frame-light', { compositeBg: DARK_BG, pad: 20 })
    await composite(activeFrame, 'observation-frame-on-light', LIGHT_BG, 20)

    // Title + stopped variant.
    await win.webContents.executeJavaScript(`(() => { document.documentElement.dataset.stopped = 'true'; document.querySelector('#frame-label').textContent = 'DeepSeek · 正在操作'; return true })()`)
    await settle(win, 200)
    const stopped = await win.webContents.executeJavaScript(`(() => {
      const read = (sel) => { const cs = getComputedStyle(document.querySelector(sel)); return { anim: cs.animationName, opacity: parseFloat(cs.opacity), bg: cs.backgroundImage, bgColor: cs.backgroundColor, shadow: cs.boxShadow, filter: cs.filter } }
      const glints = [...document.querySelectorAll('.frame-glint')].map((el) => { const cs = getComputedStyle(el); return { anim: cs.animationName, opacity: parseFloat(cs.opacity) } })
      return { ring: read('#ring'), core: read('#ring-core'), glow: read('#glow'), dot: read('#frame-state'), labelDot: read('#frame-label-dot'), glints,
        labelText: document.querySelector('#frame-label').textContent }
    })()`)
    check('frame: stopped state freezes the line, core, glints and beacon, turns them red and lowers the glow',
      stopped.ring.anim === 'none' && stopped.core.anim === 'none' && stopped.glow.anim === 'none' && stopped.dot.anim === 'none'
        && stopped.labelDot.anim === 'none' && stopped.glints.every((g) => g.anim === 'none')
        && stopped.dot.bgColor.includes('255, 90, 95') && stopped.labelDot.bgColor.includes('255, 90, 95')
        && stopped.ring.bg.includes('rgb(255, 90, 95)') && stopped.ring.bg.includes('rgb(255, 125, 130)')
        && !stopped.ring.bg.includes('77, 107, 254') && stopped.glow.filter.includes('255, 90, 95')
        && stopped.glow.opacity <= 0.9 && stopped.ring.opacity <= 0.88 && stopped.core.opacity <= 0.6
        && stopped.glints.every((g) => g.opacity <= 0.5) && stopped.labelText === 'DeepSeek · 正在操作', stopped)
    const stoppedFrame = await capture(win, 'observation-frame-stopped', { compositeBg: DARK_BG, pad: 20 })
    await composite(stoppedFrame, 'observation-frame-stopped-on-light', LIGHT_BG, 20)
  } finally {
    win.destroy()
  }
}

// ── Guide annotation layer ─────────────────────────────────────────────────
async function phaseGuide() {
  nativeTheme.themeSource = 'light'
  const win = createWindow(1280, 720, guidePreload)
  try {
    await win.loadFile(path.join(assetsDir, 'guide.html'))
    await settle(win, 200)
    // Mock desktop behind the transparent layer (preview only).
    await win.webContents.executeJavaScript(`(() => {
      const bg = document.createElement('div')
      bg.id = 'mockbg'
      bg.style.cssText = 'position:fixed;inset:0;z-index:0;background:linear-gradient(135deg,#121826 0%,#1c2740 45%,#26344f 72%,#2c2140 100%)'
      const card = document.createElement('div')
      card.style.cssText = 'position:absolute;left:320px;top:120px;width:560px;height:300px;border-radius:16px;background:rgba(255,255,255,.94);box-shadow:0 24px 60px rgba(0,0,0,.4);font:14px/1.6 Segoe UI,Microsoft YaHei,sans-serif;color:#1b2338;padding:20px 24px;box-sizing:border-box'
      card.innerHTML = '<div style="font-weight:700;font-size:16px;margin-bottom:8px">设置</div><div style="height:1px;background:#e3e8f4;margin:10px 0"></div><div style="display:flex;justify-content:space-between;padding:8px 0"><span>外观</span><span style="color:#5b6275">跟随系统</span></div><div style="display:flex;justify-content:space-between;padding:8px 0"><span>DeepSeek Skydive</span><span style="color:#5b6275">已启用</span></div>'
      bg.append(card)
      document.body.insertBefore(bg, document.body.firstChild)
      const stage = document.querySelector('#stage'); if (stage) stage.style.zIndex = '1'
      return true
    })()`)
    await settle(win, 200)
    win.webContents.send('guide:annotation', {
      items: [
        { kind: 'circle', x: 500, y: 300, radius: 60, label: '点这里' },
        { kind: 'rect', x: 100, y: 600, w: 220, h: 90, label: '输入框' },
        { kind: 'arrow', fromX: 700, fromY: 700, toX: 560, toY: 420 },
        { kind: 'label', x: 640, y: 200, text: '先打开设置' },
      ],
      durationMs: 60000,
    })
    await settle(win, 500)
    const g = await win.webContents.executeJavaScript(`(() => {
      const stage = document.querySelector('#stage')
      const svg = [...document.querySelectorAll('#shape-layer > *')].map((n) => ({ tag: n.tagName, cls: n.getAttribute('class'), stroke: getComputedStyle(n).stroke, sw: getComputedStyle(n).strokeWidth, filter: getComputedStyle(n).filter, box: (() => { const b = n.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height } })() }))
      const labels = [...document.querySelectorAll('#labels .guide-label')].map((n) => { const b = n.getBoundingClientRect(); return { text: n.textContent, x: b.x, y: b.y, w: b.width, h: b.height, bg: getComputedStyle(n).backgroundColor, color: getComputedStyle(n).color } })
      return { visible: stage.classList.contains('visible'), opacity: getComputedStyle(stage).opacity, svg, labels, w: innerWidth, h: innerHeight }
    })()`)
    check('guide: annotation renders circle + rect + arrow + labels', g.visible && g.svg.length === 3 && g.svg.some((s) => s.tag === 'circle') && g.svg.some((s) => s.tag === 'rect') && g.svg.some((s) => s.tag === 'line') && g.labels.length === 3,
      { svg: g.svg.map((s) => s.tag), labels: g.labels.map((l) => l.text) })
    check('guide: shapes use 2.5px white stroke + DeepSeek blue glow', g.svg.every((s) => s.sw === '2.5px' && (s.filter.includes('77, 107, 254') || s.filter.includes('rgb(77, 107, 254)'))), g.svg.map((s) => ({ sw: s.sw, filter: s.filter })))
    check('guide: labels are dark glass pills with white text, inside the screen', g.labels.every((l) => l.bg.includes('11, 14, 23') && l.color.includes('242, 245, 255') && l.x >= 0 && l.y >= 0 && l.x + l.w <= g.w && l.y + l.h <= g.h), g.labels)
    await capture(win, 'guide-annotations', { pad: 16 })

    // Clear.
    win.webContents.send('guide:clear')
    await settle(win, 250)
    const cleared = await win.webContents.executeJavaScript(`({ visible: document.querySelector('#stage').classList.contains('visible'), shapes: document.querySelectorAll('#shape-layer > *').length, labels: document.querySelectorAll('#labels > *').length })`)
    check('guide: clear removes every shape and label', !cleared.visible && cleared.shapes === 0 && cleared.labels === 0, cleared)

    // Auto fade: short duration then wait past fade.
    win.webContents.send('guide:annotation', { items: [{ kind: 'label', x: 500, y: 500, text: '短时标注' }], durationMs: 500 })
    await settle(win, 250)
    const shownShort = await win.webContents.executeJavaScript(`({ visible: document.querySelector('#stage').classList.contains('visible'), labels: document.querySelectorAll('#labels > *').length })`)
    await wait(900)
    const faded = await win.webContents.executeJavaScript(`({ visible: document.querySelector('#stage').classList.contains('visible'), labels: document.querySelectorAll('#labels > *').length })`)
    check('guide: annotation is visible first and fades out after durationMs', shownShort.visible && shownShort.labels === 1 && !faded.visible && faded.labels === 0, { shownShort, faded })
  } finally {
    win.destroy()
  }
}

// ── Circle-to-Ask overlay (real circle.html + circle-preload.cjs + circle.js) ──
const CIRCLE_W = 1280
const CIRCLE_H = 720

/** Hand-drawn-ish ellipse loop in local DIP; sweep < 2π leaves the pen before the start. */
function loopPoints({ cx = 640, cy = 360, rx = 262, ry = 158, start = -2.2, sweep = Math.PI * 2, count = 96, wobble = 0.035 } = {}) {
  const points = []
  for (let index = 0; index <= count; index += 1) {
    const t = index / count
    const angle = start + sweep * t
    const radius = 1 + wobble * Math.sin(t * Math.PI * 7) + 0.018 * Math.sin(t * Math.PI * 13 + 1.1)
    points.push([Math.round(cx + Math.cos(angle) * rx * radius), Math.round(cy + Math.sin(angle) * ry * radius)])
  }
  return points
}

/** Five-lobed star / flower hand-drawn loop (irregular: auto-snap must stay 'free'). */
function starPoints({ cx = 640, cy = 360, rx = 230, ry = 164, count = 124, start = -Math.PI / 2 } = {}) {
  const points = []
  for (let index = 0; index <= count; index += 1) {
    const t = index / count
    const angle = start + Math.PI * 2 * t
    const radius = 0.74 + 0.26 * Math.cos(5 * (angle - start))
    points.push([Math.round(cx + Math.cos(angle) * rx * radius), Math.round(cy + Math.sin(angle) * ry * radius)])
  }
  return points
}

/** Slightly wobbly rounded rectangle stroke in local DIP (auto-snap must give 'rect'). */
function rectStrokePoints({ left = 395, top = 214, right = 885, bottom = 520, radius = 24, step = 6, jitter = 1.4 } = {}) {
  const points = []
  const add = (x, y) => {
    const index = points.length
    points.push([Math.round(x + Math.sin(index * 1.7) * jitter), Math.round(y + Math.cos(index * 2.3) * jitter)])
  }
  const segment = (x1, y1, x2, y2) => {
    const count = Math.max(1, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / step))
    for (let index = 0; index < count; index += 1) add(x1 + (x2 - x1) * index / count, y1 + (y2 - y1) * index / count)
  }
  const arc = (cx, cy, from, to) => {
    const count = Math.max(2, Math.ceil(Math.abs(to - from) * radius / step))
    for (let index = 0; index < count; index += 1) {
      const angle = from + (to - from) * index / count
      add(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius)
    }
  }
  segment(left + radius, top, right - radius, top)
  arc(right - radius, top + radius, -Math.PI / 2, 0)
  segment(right, top + radius, right, bottom - radius)
  arc(right - radius, bottom - radius, 0, Math.PI / 2)
  segment(right - radius, bottom, left + radius, bottom)
  arc(left + radius, bottom - radius, Math.PI / 2, Math.PI)
  segment(left, bottom - radius, left, top + radius)
  arc(left + radius, top + radius, Math.PI, Math.PI * 1.5)
  points.push([...points[0]])
  return points
}
function boundsOfPoints(points) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const [x, y] of points) {
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }
  return { x: Math.round(minX), y: Math.round(minY), width: Math.round(maxX) - Math.round(minX), height: Math.round(maxY) - Math.round(minY) }
}
function nearRect(actual, expected, tolerance = 2) {
  return actual && ['x', 'y', 'width', 'height'].every((key) => typeof actual[key] === 'number' && Math.abs(actual[key] - expected[key]) <= tolerance)
}

async function openCircleOverlay(width = CIRCLE_W, height = CIRCLE_H) {
  if (circle.win && !circle.win.isDestroyed()) circle.win.destroy()
  circle.width = width
  circle.height = height
  circle.phases = []
  circle.completes = []
  circle.cancels = 0
  circle.hides = 0
  const win = createWindow(width, height, circlePreload)
  circle.win = win
  await win.loadFile(path.join(assetsDir, 'circle.html'))
  let ready = false
  for (let attempt = 0; attempt < 60 && !ready; attempt += 1) {
    ready = await js(win, `typeof window.__skydiveCircleDebug?.snapshot === 'function'`)
    if (!ready) await wait(50)
  }
  await settle(win, 160)
  return win
}
function circleSnapshot(win) {
  return js(win, `window.__skydiveCircleDebug.snapshot()`)
}
async function armCircleAt(win, cursor = { x: 640, y: 360 }, locale = 'zh', { alt = false } = {}) {
  const display = { x: 0, y: 0, width: circle.width, height: circle.height, scale: SCALE }
  win.webContents.send('skydive:circle-arm', { display, cursor, locale, alt })
  await settle(win, 340)
  return display
}
async function pointerSeries(win, type, points, { button = 0, buttons } = {}) {
  const pressed = buttons === undefined ? (type === 'pointerup' ? 0 : 1) : buttons
  await js(win, `(() => {
    const points = ${JSON.stringify(points)}
    for (const [x, y] of points) {
      window.dispatchEvent(new PointerEvent(${JSON.stringify(type)}, { bubbles: true, cancelable: true, composed: true, pointerId: 31, pointerType: 'mouse', isPrimary: true, button: ${button}, buttons: ${pressed}, clientX: x, clientY: y }))
    }
    return true
  })()`)
}

/** DOM/geometry readback of the 0.9.2 adjust layer (handles, shape pills, ✓ button, badge, hint). */
function adjustUiInfo(win) {
  return js(win, `(() => {
    const layer = document.querySelector('#adjust-layer')
    const bar = document.querySelector('#adjust-bar')
    const br = bar.getBoundingClientRect()
    const bcs = getComputedStyle(bar)
    const handles = [...document.querySelectorAll('.corner-handle')].map((handle) => {
      const r = handle.getBoundingClientRect()
      const cs = getComputedStyle(handle)
      return {
        corner: handle.dataset.corner,
        cx: r.left + r.width / 2,
        cy: r.top + r.height / 2,
        hit: Math.round(r.width),
        cursor: cs.cursor,
        dragging: handle.classList.contains('is-dragging'),
        aria: handle.getAttribute('aria-label'),
        // Visible ice-blue dot painted by ::before.
        dotW: parseFloat(getComputedStyle(handle, '::before').width),
        dotBg: getComputedStyle(handle, '::before').backgroundImage,
      }
    })
    const pills = [...document.querySelectorAll('.shape-pill')].map((pill) => {
      const r = pill.getBoundingClientRect()
      const cs = getComputedStyle(pill)
      return {
        shape: pill.dataset.shape,
        label: pill.querySelector('[data-shape-label]')?.textContent || '',
        pressed: pill.getAttribute('aria-pressed'),
        bg: cs.backgroundImage,
        color: cs.color,
        box: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
      }
    })
    const confirmEl = document.querySelector('#adjust-confirm')
    const cr = confirmEl.getBoundingClientRect()
    const ccs = getComputedStyle(confirmEl)
    const badge = document.querySelector('#size-badge')
    const hint = document.querySelector('#hint')
    const hr = hint.getBoundingClientRect()
    return {
      state: document.body.dataset.state,
      layerHidden: layer.hidden,
      layerDisplay: getComputedStyle(layer).display,
      layerPointer: getComputedStyle(layer).pointerEvents,
      bar: { left: br.left, top: br.top, right: br.right, bottom: br.bottom, width: br.width, height: br.height },
      barBg: bcs.backgroundImage, barBackdrop: bcs.backdropFilter || bcs.webkitBackdropFilter, barPointer: bcs.pointerEvents,
      handles, pills,
      confirm: { text: confirmEl.textContent.replace(/\\s+/g, ' ').trim(), label: confirmEl.getAttribute('aria-label'), bg: ccs.backgroundImage, left: cr.left, top: cr.top, right: cr.right, bottom: cr.bottom, width: cr.width, height: cr.height },
      badgeHidden: badge.hidden, badgeText: document.querySelector('#size-badge-text').textContent,
      hint: document.querySelector('#hint-text').textContent, hintBottom: innerHeight - hr.bottom,
      crossOpacity: parseFloat(getComputedStyle(document.querySelector('#crosshair')).opacity),
      bodyCursor: getComputedStyle(document.body).cursor,
      bodyClass: document.body.className,
      viewport: { width: innerWidth, height: innerHeight },
    }
  })()`)
}

/** Dispatch a pointerdown on a corner handle or a move/up on window (synthetic mouse, pointerId 41). */
async function handlePointer(win, corner, type, point, pointerId = 41) {
  await js(win, `(() => {
    const target = ${JSON.stringify(type)} === 'pointerdown' ? document.querySelector('.corner-handle[data-corner="${corner}"]') : window
    target.dispatchEvent(new PointerEvent(${JSON.stringify(type)}, { bubbles: true, cancelable: true, composed: true, pointerId: ${pointerId}, pointerType: 'mouse', isPrimary: true, button: 0, buttons: ${JSON.stringify(type)} === 'pointerup' ? 0 : 1, clientX: ${point[0]}, clientY: ${point[1]} }))
    return true
  })()`)
}

/** Press Enter / Escape / Tab / 1 / 2 / 3 on the overlay window; returns whether preventDefault was called. */
function overlayKey(win, key) {
  return js(win, `(() => { const e = new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, code: ${JSON.stringify(key === ' ' ? 'Space' : /^[0-9]$/.test(key) ? 'Digit' + key : key)}, bubbles: true, cancelable: true }); window.dispatchEvent(e); return { prevented: e.defaultPrevented, snap: window.__skydiveCircleDebug.snapshot() } })()`)
}

/** Click an adjust control from inside the page (same path as a real mouse click). */
function clickAdjust(win, selector) {
  return js(win, `(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.click(); return window.__skydiveCircleDebug.snapshot() })()`)
}

/** Preview helper: every polygon vertex must sit inside the (integer) rect. */
function polygonInsideRect(polygon, rect, tolerance = 0.02) {
  return Array.isArray(polygon) && polygon.length >= 3 && polygon.every((p) => p.x >= rect.x - tolerance && p.x <= rect.x + rect.width + tolerance && p.y >= rect.y - tolerance && p.y <= rect.y + rect.height + tolerance)
}
function polygonMaxGap(polygon) {
  let max = 0
  for (let index = 0; index < polygon.length; index += 1) {
    const a = polygon[index]; const b = polygon[(index + 1) % polygon.length]
    const gap = Math.hypot(b.x - a.x, b.y - a.y)
    if (gap > max) max = gap
  }
  return max
}
function polygonSignedArea(polygon) {
  let sum = 0
  for (let index = 0; index < polygon.length; index += 1) {
    const a = polygon[index]; const b = polygon[(index + 1) % polygon.length]
    sum += a.x * b.y - b.x * a.y
  }
  return sum / 2
}
function pixelAt(win, x, y) {
  return js(win, `(() => {
    const canvas = document.querySelector('#stage')
    const dpr = window.__skydiveCircleDebug.snapshot().dpr
    const data = canvas.getContext('2d').getImageData(Math.max(0, Math.floor(${x} * dpr)), Math.max(0, Math.floor(${y} * dpr)), 1, 1).data
    return [data[0], data[1], data[2], data[3]]
  })()`)
}
/** Counts blue stroke pixels, fully melted pixels and curtain pixels inside a DIP region. */
function scanCircle(win, x0, y0, x1, y1) {
  return js(win, `(() => {
    const canvas = document.querySelector('#stage')
    const ctx = canvas.getContext('2d')
    const dpr = window.__skydiveCircleDebug.snapshot().dpr
    const sx = Math.max(0, Math.floor(${x0} * dpr)); const sy = Math.max(0, Math.floor(${y0} * dpr))
    const w = Math.min(canvas.width - sx, Math.ceil((${x1} - ${x0}) * dpr)); const h = Math.min(canvas.height - sy, Math.ceil((${y1} - ${y0}) * dpr))
    const data = ctx.getImageData(sx, sy, w, h).data
    let blue = 0, clear = 0, curtain = 0, total = 0, maxBlue = 0, brightest = null
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3]
      total += 1
      if (a < 16) clear += 1
      else if (a >= 78 && a <= 100 && r < 20 && b < 40) curtain += 1
      if (a > 140 && b > 185 && b - r > 45 && g - r > 12) {
        blue += 1
        if (b > maxBlue) { maxBlue = b; brightest = [r, g, b, a] }
      }
    }
    return { blue, clear, curtain, total, maxBlue, brightest, minAlpha: data.length ? Math.min(...Array.from({ length: Math.min(400, data.length / 4) }, (_, i) => data[i * 4 + 3])) : null }
  })()`)
}
/** Capture without the usual settle(), for mid-animation frames. */
async function rapidCapture(win, name) {
  await frames(win, 2)
  await wait(18)
  const image = await win.webContents.capturePage()
  const size = image.getSize()
  const file = `${name}.png`
  fs.writeFileSync(path.join(outDir, file), image.toPNG())
  report.shots.push({ name, file, width: size.width, height: size.height })
  log('SHOT', file, JSON.stringify(size))
  return image
}

/** Preview-only mock desktop drawn behind the real transparent overlay capture. */
function mockDesktopHtml(light) {
  const bars = [58, 86, 70, 112, 96, 134, 152].map((height, index) =>
    `<div style="flex:1;height:${height}px;border-radius:8px 8px 4px 4px;background:linear-gradient(180deg,${index === 6 ? '#8ee8ff,#3b7dff' : '#93d9ff,#4d9dff'});opacity:${(0.66 + index * 0.05).toFixed(2)}"></div>`).join('')
  const stat = (title, value, delta, color) => `<div style="flex:1;border-radius:12px;padding:12px 14px;background:${light ? '#f2f7ff' : 'rgba(120,180,255,.08)'};border:1px solid ${light ? '#e0ebfa' : 'rgba(130,200,255,.14)'}"><div style="font-size:11px;font-weight:600;letter-spacing:.05em;color:${light ? '#6a7f9f' : '#8fb0d6'}">${title}</div><div style="font-size:21px;font-weight:700;margin-top:4px;color:${light ? '#132441' : '#eef7ff'}">${value}</div><div style="font-size:11px;font-weight:600;color:${color};margin-top:3px">${delta}</div></div>`
  const taskbar = light
    ? `<div style="position:absolute;left:0;right:0;bottom:0;height:46px;background:rgba(247,251,255,.72);border-top:1px solid rgba(255,255,255,.8);backdrop-filter:blur(16px);display:flex;align-items:center;gap:12px;padding:0 22px;font-size:12px;font-weight:600;color:#33527e;z-index:5"><span style="width:24px;height:24px;border-radius:7px;background:linear-gradient(145deg,#7bdcff,#3b7dff);display:inline-block"></span><span style="display:inline-block;width:22px;height:22px;border-radius:6px;background:#cfe2fb"></span><span style="display:inline-block;width:22px;height:22px;border-radius:6px;background:#d9e7fb"></span><span style="margin-left:auto">14:26</span></div>`
    : `<div style="position:absolute;left:0;right:0;bottom:0;height:46px;background:rgba(7,15,30,.66);border-top:1px solid rgba(150,210,255,.12);backdrop-filter:blur(16px);display:flex;align-items:center;gap:12px;padding:0 22px;font-size:12px;font-weight:600;color:#b8d3f2;z-index:5"><span style="width:24px;height:24px;border-radius:7px;background:linear-gradient(145deg,#8ee8ff,#3b7dff);display:inline-block"></span><span style="display:inline-block;width:22px;height:22px;border-radius:6px;background:rgba(150,200,255,.2)"></span><span style="display:inline-block;width:22px;height:22px;border-radius:6px;background:rgba(150,200,255,.14)"></span><span style="margin-left:auto">14:26</span></div>`
  if (light) {
    return `<div style="position:absolute;inset:0;background:linear-gradient(135deg,#cfe3fb 0%,#eaf3fd 42%,#d7e6fb 70%,#c4dbf6 100%)"></div>
      <div style="position:absolute;left:-120px;top:-150px;width:560px;height:560px;border-radius:50%;background:radial-gradient(circle,rgba(120,205,255,.6),rgba(120,205,255,0) 70%)"></div>
      <div style="position:absolute;right:-120px;bottom:-140px;width:620px;height:620px;border-radius:50%;background:radial-gradient(circle,rgba(88,142,255,.34),rgba(88,142,255,0) 70%)"></div>
      <div style="position:absolute;left:300px;top:150px;width:680px;height:440px;border-radius:18px;overflow:hidden;background:#ffffff;box-shadow:0 30px 80px rgba(24,54,110,.24),0 0 0 1px rgba(24,54,110,.07)">
        <div style="height:46px;background:#f1f6fd;display:flex;align-items:center;gap:8px;padding:0 18px;border-bottom:1px solid #e3ecf8;box-sizing:border-box">
          <span style="width:11px;height:11px;border-radius:50%;background:#ff6b6b"></span><span style="width:11px;height:11px;border-radius:50%;background:#ffc24b"></span><span style="width:11px;height:11px;border-radius:50%;background:#41d17d"></span>
          <span style="margin-left:12px;font-size:14px;font-weight:600;color:#233452">季度数据看板 — 演示窗口</span>
        </div>
        <div style="display:flex;gap:22px;padding:22px 26px;box-sizing:border-box">
          <div style="flex:1.45;min-width:0">
            <div style="font-size:12px;font-weight:700;color:#5a7296;letter-spacing:.06em">REVENUE · 近 7 天</div>
            <div style="font-size:29px;font-weight:700;color:#12213c;margin-top:5px">¥ 184,260 <span style="font-size:13px;color:#1c9b68;font-weight:700">▲ 12.8%</span></div>
            <div style="display:flex;align-items:flex-end;gap:14px;height:158px;margin-top:20px;padding:0 4px">${bars}</div>
          </div>
          <div style="flex:1;display:flex;flex-direction:column;gap:11px;min-width:0">
            ${stat('新增用户', '1,284', '▲ 6.2% 较上周', '#1c9b68')}
            ${stat('转化率', '6.4%', '▲ 0.8 pt', '#1c66d6')}
            ${stat('客单价', '¥ 312', '▼ 1.1% 环比', '#c47b12')}
          </div>
        </div>
      </div>${taskbar}`
  }
  const codeLine = (indent, parts) => `<div style="white-space:pre;height:25px">${'  '.repeat(indent + 1)}${parts}</div>`
  return `<div style="position:absolute;inset:0;background:radial-gradient(120% 120% at 18% 8%,#1c3660 0%,#0e1a33 46%,#070c19 100%)"></div>
    <div style="position:absolute;left:-140px;top:-160px;width:620px;height:620px;border-radius:50%;background:radial-gradient(circle,rgba(60,150,255,.34),rgba(60,150,255,0) 70%)"></div>
    <div style="position:absolute;right:-100px;bottom:-180px;width:680px;height:680px;border-radius:50%;background:radial-gradient(circle,rgba(120,90,255,.26),rgba(120,90,255,0) 70%)"></div>
    <div style="position:absolute;left:300px;top:150px;width:680px;height:440px;border-radius:18px;overflow:hidden;background:#0c182c;border:1px solid rgba(140,205,255,.16);box-shadow:0 34px 90px rgba(0,0,0,.5)">
      <div style="height:46px;background:#12233d;display:flex;align-items:center;gap:8px;padding:0 18px;border-bottom:1px solid rgba(140,205,255,.12);box-sizing:border-box">
        <span style="width:11px;height:11px;border-radius:50%;background:#ff6b6b"></span><span style="width:11px;height:11px;border-radius:50%;background:#ffc24b"></span><span style="width:11px;height:11px;border-radius:50%;background:#41d17d"></span>
        <span style="margin-left:12px;font-size:14px;font-weight:600;color:#d5e9ff">analytics.ts — Skydive demo</span>
      </div>
      <div style="display:flex;gap:20px;padding:20px 24px;box-sizing:border-box">
        <div style="flex:1.25;min-width:0;font:13px/25px Consolas,'Cascadia Code',monospace;color:#dbe9ff">
          ${codeLine(0, `<span style="color:#c792ea">import</span> { revenue } <span style="color:#c792ea">from</span> <span style="color:#9ce3a8">'./metrics'</span>`)}
          ${codeLine(0, `<span style="color:#c792ea">const</span> trend = <span style="color:#ffcb6b">await</span> revenue.<span style="color:#82d8ff">weekly</span>(<span style="color:#f6a96b">7</span>)`)}
          ${codeLine(0, `<span style="color:#c792ea">export function</span> <span style="color:#82d8ff">summarize</span>(trend) {`)}
          ${codeLine(1, `<span style="color:#c792ea">const</span> total = trend.<span style="color:#82d8ff">reduce</span>((a, b) => a + b, <span style="color:#f6a96b">0</span>)`)}
          ${codeLine(1, `<span style="color:#c792ea">return</span> { total, growth: <span style="color:#f6a96b">0.128</span>, spark: trend }`)}
          ${codeLine(0, '}')}
          ${codeLine(0, `<span style="color:#5d7fa8">// Q4 · 184,260 · ▲ 12.8%</span>`)}
          ${codeLine(0, `<span style="color:#c792ea">await</span> <span style="color:#82d8ff">render</span>(summarize(trend))`)}
        </div>
        <div style="flex:0.9;border-radius:12px;padding:12px 14px;background:rgba(110,175,255,.08);border:1px solid rgba(130,200,255,.16);min-width:0">
          <div style="font-size:11px;font-weight:700;letter-spacing:.06em;color:#8fb6e4">SESSION · LIVE</div>
          <div style="font-size:24px;font-weight:700;color:#f1faff;margin-top:4px">184,260</div>
          <div style="margin-top:10px;height:92px;border-radius:10px;background:linear-gradient(180deg,rgba(80,180,255,.26),rgba(80,180,255,.02));position:relative;overflow:hidden">
            <div style="position:absolute;left:8px;right:8px;top:34px;height:42px;border-radius:42% 58% 50% 50%;border-top:3px solid #7fe4ff;border-right:3px solid #5ab8ff;transform:skewY(-8deg)"></div>
          </div>
          <div style="display:flex;gap:8px;margin-top:10px">
            <span style="flex:1;height:8px;border-radius:99px;background:#3b8dff"></span><span style="flex:1;height:8px;border-radius:99px;background:rgba(140,200,255,.24)"></span><span style="flex:1;height:8px;border-radius:99px;background:rgba(140,200,255,.18)"></span>
          </div>
        </div>
      </div>
    </div>${taskbar}`
}

/** Composite the real transparent overlay capture over a mock desktop (preview only). */
async function compositeOnMockDesktop(image, name, theme) {
  const light = theme === 'light'
  // 1280×696 is the largest 16:9-ish surface the offscreen desktop gives us; the
  // mock desktop and the captured overlay both fill the comp viewport (100vw×100vh).
  const comp = createWindow(CIRCLE_W, CIRCLE_H - 24, null, { transparent: false })
  try {
    await comp.loadURL('about:blank')
    const dataUrl = image.toDataURL()
    await comp.webContents.executeJavaScript(`(() => {
      document.documentElement.style.cssText = 'margin:0;width:100%;height:100%;overflow:hidden;background:transparent'
      document.body.style.cssText = 'margin:0;position:relative;width:100vw;height:100vh;overflow:hidden;font-family:"Segoe UI Variable Text","Segoe UI","Microsoft YaHei",sans-serif'
      document.body.innerHTML = ${JSON.stringify(mockDesktopHtml(light))}
      const img = document.createElement('img')
      img.src = ${JSON.stringify(dataUrl)}
      img.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;display:block;z-index:50;pointer-events:none'
      document.body.appendChild(img)
      return new Promise((resolve) => { if (img.complete) resolve(true); else img.onload = () => resolve(true) })
    })()`)
    await settle(comp, 150)
    const out = await comp.webContents.capturePage()
    const file = `preview-${name}.png`
    fs.writeFileSync(path.join(outDir, file), out.toPNG())
    report.shots.push({ name: `preview-${name}`, file, width: out.getSize().width, height: out.getSize().height })
    log('SHOT', file, JSON.stringify(out.getSize()))
  } finally {
    comp.destroy()
  }
}

async function phaseCircle() {
  const consoleStart = report.console.length
  const win = await openCircleOverlay()
  try {
    const boot = await circleSnapshot(win)
    const bootUi = await js(win, `({ modules: typeof window.__skydiveCircleDebug?.snapshot === 'function', cross: !!document.querySelector('#crosshair'), ctx: !!document.querySelector('#stage')?.getContext('2d'), hint: document.querySelector('#hint-text')?.textContent || '' })`)
    check('circle overlay: boots hidden from circle.html + circle-preload + shared geometry bundle, reticle/canvas/hint present',
      boot.state === 'hidden' && bootUi.modules && bootUi.cross && bootUi.ctx && bootUi.hint === '按住左键拖一圈 · 松手进入微调 · Esc 取消'
        && boot.strokeWidth === 2.5 && boot.dimAlpha === 0.35 && boot.confirmMs === 190 && boot.enterMs === 140 && boot.meltWide === 46 && boot.meltCore === 10 && boot.cometTailPx === 132,
      { boot, bootUi })

    // ── Idle armed state: dim curtain + ice-blue reticle at the given cursor ──
    const display = await armCircleAt(win, { x: 512, y: 322 })
    const idle = await circleSnapshot(win)
    const view = { width: idle.viewport.width, height: idle.viewport.height }
    const idleUi = await js(win, `(() => {
      const c = document.querySelector('#crosshair'); const cs = getComputedStyle(c)
      const ring = document.querySelector('.ch-ring').getBoundingClientRect(); const dot = document.querySelector('.ch-dot').getBoundingClientRect()
      const hint = document.querySelector('#hint'); const hs = getComputedStyle(hint); const hr = hint.getBoundingClientRect()
      const badge = document.querySelector('#size-badge'); const canvas = document.querySelector('#stage')
      return { opacity: parseFloat(cs.opacity), transform: c.style.transform, arms: document.querySelectorAll('.ch-arm').length, ringW: ring.width, ringH: ring.height, dotW: dot.width,
        hintText: document.querySelector('#hint-text').textContent, hintOpacity: parseFloat(hs.opacity), hintBottom: innerHeight - hr.bottom, hintLeft: hr.left, hintRight: hr.right,
        hintBg: hs.backgroundColor, hintBackdrop: hs.backdropFilter || hs.webkitBackdropFilter, hintRadius: hs.borderTopLeftRadius, badgeHidden: badge.hidden,
        state: document.body.dataset.state, canvasW: canvas.width, canvasH: canvas.height, cssW: canvas.style.width, cssH: canvas.style.height, dpr: devicePixelRatio } })()`)
    const idleCorner = await pixelAt(win, 40, 40)
    const idleCenter = await pixelAt(win, 640, 360)
    log('circle overlay viewport', JSON.stringify(view))
    check('circle arm: fullscreen layer prepares a DPR-scaled canvas (viewport × scale ' + SCALE + '), idle reticle at the cursor with 4 arms, glass hint pill at bottom',
      idle.state === 'idle' && idle.display.x === 0 && idle.display.width === view.width && idle.display.scale === SCALE && view.width === CIRCLE_W && view.height >= 600 && view.height <= CIRCLE_H
        && idle.dpr === SCALE && idleUi.canvasW === view.width * SCALE && idleUi.canvasH === view.height * SCALE && idleUi.cssW === `${view.width}px` && idleUi.cssH === `${view.height}px`
        && idleUi.opacity === 1 && idleUi.transform.includes('translate3d(512px, 322px, 0px)') && idleUi.arms === 4 && Math.round(idleUi.ringW) === 22 && Math.round(idleUi.ringH) === 22
        && idleUi.badgeHidden && idleUi.hintOpacity > 0.9 && idleUi.hintText === '按住左键拖一圈 · 松手进入微调 · Esc 取消'
        && idleUi.hintRadius.includes('999px') && idleUi.hintBackdrop.includes('blur') && Math.abs(idleUi.hintBottom - 34) <= 2 && idleUi.hintLeft >= 0 && idleUi.hintRight <= view.width,
      { idle, idleUi, view })
    check('circle idle: ~35% navy curtain covers the full display (alpha 89/255) with no hole before drawing',
      idleCorner[3] >= 86 && idleCorner[3] <= 92 && idleCorner[0] <= 12 && idleCorner[1] <= 16 && idleCenter[3] >= 86 && idleCenter[3] <= 92,
      { corner: idleCorner, center: idleCenter })
    const idleImage = await capture(win, 'circle-idle')
    await compositeOnMockDesktop(idleImage, 'circle-idle-on-light-desktop', 'light')
    await compositeOnMockDesktop(idleImage, 'circle-idle-on-dark-desktop', 'dark')

    // ── Drawing: ~67% of a hand-drawn loop ──
    const full = loopPoints({ sweep: Math.PI * 1.86, count: 96 })
    const midCount = 62
    const midPoints = full.slice(0, midCount)
    const expectedBadge = (() => {
      const bounds = boundsOfPoints(midPoints)
      return `${Math.round(bounds.width)} × ${Math.round(bounds.height)}`
    })()
    const phaseStart = circle.phases.length
    await pointerSeries(win, 'pointerdown', [full[0]])
    await pointerSeries(win, 'pointermove', full.slice(1, midCount))
    await frames(win, 2)
    const drawing = await circleSnapshot(win)
    const drawingUi = await js(win, `(() => {
      const b = document.querySelector('#size-badge'); const cs = getComputedStyle(b); const br = b.getBoundingClientRect()
      const c = document.querySelector('#crosshair'); const ring = document.querySelector('.ch-ring'); const rs = getComputedStyle(ring)
      return { state: document.body.dataset.state, crossClass: c.className, ringTransform: rs.transform, badgeHidden: b.hidden, badgeText: document.querySelector('#size-badge-text').textContent,
        badgeBox: br.toJSON(), badgeTransform: b.style.transform, badgeBg: cs.backgroundImage, badgeBackdrop: cs.backdropFilter || cs.webkitBackdropFilter,
        hint: document.querySelector('#hint-text').textContent, toastHidden: document.querySelector('#toast').hidden, crossTransform: c.style.transform } })()`)
    const badgeOnPath = midPoints[25]
    const alongStroke = await scanCircle(win, badgeOnPath[0] - 26, badgeOnPath[1] - 26, badgeOnPath[0] + 26, badgeOnPath[1] + 26)
    const midCenter = await pixelAt(win, 640, 360)
    const midCorner = await pixelAt(win, 40, 40)
    check('circle drawing: state drawing, shrinking reticle at the pen tip, live W × H badge beside it',
      drawing.state === 'drawing' && drawingUi.state === 'drawing' && drawingUi.crossClass.includes('is-drawing') && drawingUi.ringTransform !== 'none'
        && drawing.points === midCount && drawingUi.badgeHidden === false && drawingUi.badgeText === expectedBadge && drawingUi.badgeText === drawing.badge
        && /^\d+ × \d+$/.test(drawingUi.badgeText) && drawingUi.badgeTransform.includes('translate3d(') && drawingUi.badgeBackdrop.includes('blur')
        && drawingUi.badgeBox.left >= 0 && drawingUi.badgeBox.top >= 0 && drawingUi.badgeBox.right <= view.width && drawingUi.badgeBox.bottom <= view.height
        && drawingUi.hint === '按住左键拖一圈 · 回到起点或稍作停顿自动闭合' && drawingUi.toastHidden
        && drawingUi.crossTransform.includes(`translate3d(${midPoints[midPoints.length - 1][0]}px, ${midPoints[midPoints.length - 1][1]}px, 0px)`)
        && circle.phases.slice(phaseStart).join(',') === 'drawing', { drawing, drawingUi, expectedBadge })
    check('circle drawing: dark curtain melts to clear along the stroke (destination-out hole), far/inside screen stays dim, ice-blue stroke pixels present',
      alongStroke.blue > 4 && alongStroke.clear > 40 && alongStroke.total > 2000
        && midCenter[3] >= 86 && midCenter[3] <= 92 && midCorner[3] >= 86 && midCorner[3] <= 92,
      { alongStroke, midCenter, midCorner })
    // Touch the pen one sample further so the dwell timer restarts right before the slow capturePage.
    await pointerSeries(win, 'pointermove', [full[midCount]])
    const drawingImage = await rapidCapture(win, 'circle-drawing')
    const afterDrawingCapture = await circleSnapshot(win)
    log('circle drawing capture state', afterDrawingCapture.state)
    check('circle drawing preview captured while still drawing (before auto-close/settle)', afterDrawingCapture.state === 'drawing', { state: afterDrawingCapture.state })

    // ── Release on a valid open loop: pointerup confirms, ≤190ms settle, then complete ──
    // Continue immediately: compositing previews (slow) happens only after the round ends,
    // otherwise the 400ms dwell auto-close would fire while the harness is compositing.
    const restStart = midCount + 1
    await pointerSeries(win, 'pointermove', full.slice(restStart))
    const releasePoint = full[full.length - 1]
    const gapFromStart = Math.hypot(releasePoint[0] - full[0][0], releasePoint[1] - full[0][1])
    // Dispatch pointerup and read the synchronous post-release state in the same task:
    // the 190ms settle and the complete IPC only happen on later animation frames.
    const release = await js(win, `(() => {
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, composed: true, pointerId: 31, pointerType: 'mouse', isPrimary: true, button: 0, buttons: 0, clientX: ${releasePoint[0]}, clientY: ${releasePoint[1]} }))
      return { snap: window.__skydiveCircleDebug.snapshot(), ui: { state: document.body.dataset.state, hint: document.querySelector('#hint-text').textContent, crossClass: document.querySelector('#crosshair').className, hintBorder: getComputedStyle(document.querySelector('#hint')).borderColor } }
    })()`)
    const confirming = release.snap
    const confirmingUi = release.ui
    const completesAtRelease = circle.completes.length
    await wait(40)
    const confirmingImage = await rapidCapture(win, 'circle-confirming')
    await wait(300)
    const sent = await circleSnapshot(win)
    const sentUi = await js(win, `({ state: document.body.dataset.state, hint: document.querySelector('#hint-text').textContent, badgeHidden: document.querySelector('#size-badge').hidden })`)
    const expectedRect = boundsOfPoints(full)
    const complete = circle.completes[0]
    check('circle confirm: pointerup on a valid stroke (gap ' + Math.round(gapFromStart) + 'px from start) enters confirming with the 「已圈住」 hint and completes after the ≤190ms settle',
      gapFromStart > 24 && confirming.state === 'confirming' && confirmingUi.state === 'confirming' && confirmingUi.hint === '已圈住 · 直接说或输入指令发送'
        && confirmingUi.crossClass.includes('is-confirming')
        && circle.phases.slice(phaseStart).join(',') === 'drawing,confirming'
        && completesAtRelease === 0
        && sent.state === 'sent' && sentUi.state === 'sent' && sentUi.hint === '已圈住 · 直接说或输入指令发送' && sentUi.badgeHidden
        && confirming.points === full.length && confirming.rect && sent.rect && JSON.stringify(confirming.rect) === JSON.stringify(sent.rect)
        && circle.completes.length === 1
        && confirming.shape === 'ellipse' && confirming.curves >= 72 && confirming.polygon === confirming.curves
        && sent.shape === 'ellipse' && sent.polygon === confirming.polygon,
      { gapFromStart, confirming, confirmingUi, sent, sentUi, completes: circle.completes })
    const polygonBounds = Array.isArray(complete?.polygon) ? boundsOfPoints(complete.polygon.map((p) => [p.x, p.y])) : undefined
    check('circle complete (camera flow): settles via confirming then reports integer DIP rect + snapped ellipse outline (≥72 dense vertices, clockwise, unique first, inside rect) + shape',
      !!complete && !!complete.rect && ['x', 'y', 'width', 'height'].every((key) => Number.isInteger(complete.rect[key]))
        && nearRect(complete.rect, expectedRect) && nearRect(sent.rect, expectedRect)
        && complete.rect.x >= 0 && complete.rect.y >= 0 && complete.rect.x + complete.rect.width <= view.width && complete.rect.y + complete.rect.height <= view.height
        && !('points' in complete)
        && complete.shape === 'ellipse' && Array.isArray(complete.polygon)
        && complete.polygon.length >= 72 && complete.polygon.length % 4 === 0 && complete.polygon.length === sent.polygon
        && (complete.polygon[0].x !== complete.polygon[complete.polygon.length - 1].x || complete.polygon[0].y !== complete.polygon[complete.polygon.length - 1].y)
        && polygonInsideRect(complete.polygon, complete.rect)
        && polygonMaxGap(complete.polygon) <= 5.05 && polygonSignedArea(complete.polygon) > 0
        && nearRect(polygonBounds, complete.rect, 1),
      { complete: { rect: complete?.rect, shape: complete?.shape, count: complete?.polygon?.length, maxGap: complete?.polygon ? polygonMaxGap(complete.polygon) : null, bounds: polygonBounds }, expectedRect })
    const sentCorner = await pixelAt(win, 40, 40)
    const sentCenter = await pixelAt(win, 640, 360)
    const sentScan = await scanCircle(win, 340, 160, 940, 560)
    check('circle settle: interior of the closed loop is fully melted (alpha 0), outside stays at 35% curtain, closed ice-blue outline stays crisp',
      sentCorner[3] >= 86 && sentCorner[3] <= 92 && sentCenter[3] < 6 && sentScan.clear > 80000 && sentScan.blue > 150 && sentScan.blue < sentScan.total * 0.08,
      { sentCorner, sentCenter, sentScan })
    const sentImage = await capture(win, 'circle-confirmed')
    await compositeOnMockDesktop(drawingImage, 'circle-drawing-on-light-desktop', 'light')
    await compositeOnMockDesktop(drawingImage, 'circle-drawing-on-dark-desktop', 'dark')
    await compositeOnMockDesktop(confirmingImage, 'circle-confirming-on-light-desktop', 'light')
    await compositeOnMockDesktop(confirmingImage, 'circle-confirming-on-dark-desktop', 'dark')
    await compositeOnMockDesktop(sentImage, 'circle-confirmed-on-light-desktop', 'light')
    await compositeOnMockDesktop(sentImage, 'circle-confirmed-on-dark-desktop', 'dark')

    // ── Too small: soft 「再画大一点」 notice, stay armed in the layer for a redraw ──
    await armCircleAt(win, { x: 420, y: 318 })
    const smallPhaseStart = circle.phases.length
    const cancelsBeforeSmall = circle.cancels
    const smallLoop = loopPoints({ cx: 420, cy: 318, rx: 22, ry: 16, sweep: Math.PI * 1.9, count: 36 })
    const completesBeforeSmall = circle.completes.length
    await pointerSeries(win, 'pointerdown', [smallLoop[0]])
    await pointerSeries(win, 'pointermove', smallLoop.slice(1))
    await frames(win, 2)
    const smallDrawing = await circleSnapshot(win)
    await pointerSeries(win, 'pointerup', [smallLoop[smallLoop.length - 1]])
    // Let the soft toast entrance (240ms) finish so opacity is measured at rest.
    await wait(280)
    await frames(win, 2)
    const rejected = await circleSnapshot(win)
    const rejectUi = await js(win, `(() => { const t = document.querySelector('#toast'); const cs = getComputedStyle(t); const tr = t.getBoundingClientRect(); return { hidden: t.hidden, text: t.textContent, display: cs.display, opacity: parseFloat(cs.opacity), animation: cs.animationName, border: cs.borderColor, bg: cs.backgroundImage, box: tr.toJSON(), grid: cs.gridTemplateColumns, role: t.getAttribute('role'), live: t.getAttribute('aria-live'), hint: document.querySelector('#hint-text').textContent, badgeHidden: document.querySelector('#size-badge').hidden, crossClass: document.querySelector('#crosshair').className } })()`)
    const rejectCenter = await pixelAt(win, 420, 318)
    const rejectCorner = await pixelAt(win, 40, 40)
    check('circle too small: soft 「再画大一点」 toast, stays in the armed layer (state idle, no complete, no cancel), stroke discarded and curtain restored',
      smallDrawing.state === 'drawing' && rejected.state === 'idle' && circle.completes.length === completesBeforeSmall && circle.cancels === cancelsBeforeSmall
        && circle.phases.slice(smallPhaseStart).join(',') === 'drawing,idle'
        && rejectUi.hidden === false && rejectUi.text === '再画大一点' && rejectUi.opacity > 0.9 && rejectUi.display !== 'none'
        && rejectUi.animation.includes('ch-toast-in') && rejectUi.role === 'status' && rejectUi.live === 'polite' && !rejectUi.border.includes('255, 90, 95')
        && rejectUi.box.left >= 0 && rejectUi.box.right <= view.width
        && rejectUi.hint === '按住左键拖一圈 · 松手进入微调 · Esc 取消' && rejectUi.badgeHidden && !rejectUi.crossClass.includes('is-drawing')
        && rejectCenter[3] >= 86 && rejectCenter[3] <= 92 && rejectCorner[3] >= 86 && rejectCorner[3] <= 92,
      { smallDrawing, rejected, rejectUi, rejectCenter, rejectCorner })
    const toastImage = await capture(win, 'circle-toast')
    await compositeOnMockDesktop(toastImage, 'circle-toast-on-light-desktop', 'light')
    // Redraw in the same armed layer right away: the rejected stroke must not block a new one.
    const redraw = full.slice(0, 24)
    await pointerSeries(win, 'pointerdown', [redraw[0]])
    await pointerSeries(win, 'pointermove', redraw.slice(1))
    await frames(win, 2)
    const redrawn = await circleSnapshot(win)
    const toastAfterRedraw = await js(win, `document.querySelector('#toast').hidden`)
    check('circle redraw: a new stroke starts inside the still-armed layer and dismisses the toast', redrawn.state === 'drawing' && redrawn.points === redraw.length && toastAfterRedraw === true, { redrawn, toastAfterRedraw })

    // ── Esc cancels a mid-stroke round ──
    const cancelsBeforeEsc = circle.cancels
    await js(win, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true })); true`)
    await frames(win, 2)
    const afterEsc = await circleSnapshot(win)
    const escCorner = await pixelAt(win, 40, 40)
    check('circle Esc: cancels a mid-stroke round, clears the canvas and asks main to hide (skydive:circle-cancel)',
      afterEsc.state === 'hidden' && circle.cancels === cancelsBeforeEsc + 1 && (await pixelAt(win, 640, 360))[3] < 4 && escCorner[3] < 4,
      { state: afterEsc.state, cancels: circle.cancels, escCorner })

    // ── Right-click cancels the armed layer ──
    await armCircleAt(win, { x: 600, y: 360 })
    const cancelsBeforeRight = circle.cancels
    const rightPrevented = await js(win, `(() => { const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }); window.dispatchEvent(e); return e.defaultPrevented })()`)
    await frames(win, 2)
    const afterRight = await circleSnapshot(win)
    check('circle right-click: contextmenu is prevented, the round exits and main is asked to hide',
      rightPrevented && afterRight.state === 'hidden' && circle.cancels === cancelsBeforeRight + 1 && (await pixelAt(win, 40, 40))[3] < 4,
      { rightPrevented, state: afterRight.state, cancels: circle.cancels })

    // ── Auto-close by proximity to the start (≤24px) without releasing the button ──
    // 0.9.2: auto-close snaps into a closed preview while the button is still down;
    // the camera-flow pointerup then runs the normal settle (adjust only for Alt rounds).
    await armCircleAt(win, { x: 640, y: 360 })
    const completesBeforeProximity = circle.completes.length
    const proximityPhaseStart = circle.phases.length
    const closedLoop = loopPoints({ sweep: Math.PI * 2, count: 110 })
    await pointerSeries(win, 'pointerdown', [closedLoop[0]])
    await pointerSeries(win, 'pointermove', closedLoop.slice(1))
    await frames(win, 2)
    const proximity = await circleSnapshot(win)
    const proximityCenter = await pixelAt(win, 640, 360)
    const proximityCorner = await pixelAt(win, 40, 40)
    await wait(150)
    const proximityStill = await circleSnapshot(win)
    const completesWhileClosed = circle.completes.length
    await pointerSeries(win, 'pointerup', [closedLoop[closedLoop.length - 1]])
    const proximityAfterUp = await circleSnapshot(win)
    await wait(320)
    const proximitySent = await circleSnapshot(win)
    const proximityComplete = circle.completes[completesBeforeProximity]
    check('circle auto-close (proximity): returning within 24 DIP closes into the snapped preview while still down (interior already melted, no complete yet); pointerup then confirms through the settle',
      proximity.state === 'drawing' && proximity.closedPreview === true && proximity.shape === 'ellipse' && proximity.polygon >= 72
        && proximityStill.state === 'drawing' && proximityStill.closedPreview === true && completesWhileClosed === completesBeforeProximity
        && proximityCenter[3] < 6 && proximityCorner[3] >= 86 && proximityCorner[3] <= 92
        && proximityAfterUp.state === 'confirming' && proximityAfterUp.closedPreview === false
        && proximitySent.state === 'sent' && circle.completes.length === completesBeforeProximity + 1
        && circle.phases.slice(proximityPhaseStart).join(',') === 'drawing,confirming'
        && nearRect(proximityComplete?.rect, boundsOfPoints(closedLoop)) && proximityComplete?.shape === 'ellipse'
        && Array.isArray(proximityComplete?.polygon) && proximityComplete.polygon.length >= 72,
      { proximity: { state: proximity.state, closedPreview: proximity.closedPreview, shape: proximity.shape, polygon: proximity.polygon }, still: proximityStill.state, stillClosed: proximityStill.closedPreview, centerAlpha: proximityCenter[3], corner: proximityCorner, afterUp: proximityAfterUp.state, upClosed: proximityAfterUp.closedPreview, sent: proximitySent.state, phases: circle.phases.slice(proximityPhaseStart), completesBeforeCount: completesBeforeProximity, completes: circle.completes.length - completesBeforeProximity, rect: proximityComplete?.rect, expectedRect: boundsOfPoints(closedLoop), completeShape: proximityComplete?.shape, completePolygon: proximityComplete?.polygon?.length })

    // ── Auto-close on a ~400ms pause once the stroke encloses enough area ──
    await armCircleAt(win, { x: 640, y: 360 })
    const dwellPhaseStart = circle.phases.length
    const completesBeforeDwell = circle.completes.length
    const openArc = loopPoints({ sweep: Math.PI * 1.55, count: 64 })
    await pointerSeries(win, 'pointerdown', [openArc[0]])
    await pointerSeries(win, 'pointermove', openArc.slice(1))
    await frames(win, 2)
    const beforeDwell = await circleSnapshot(win)
    await wait(190)
    const duringDwell = await circleSnapshot(win)
    await wait(480)
    const afterDwell = await circleSnapshot(win)
    const dwellCompleteBeforeUp = circle.completes.length
    await pointerSeries(win, 'pointerup', [openArc[openArc.length - 1]])
    const afterDwellUp = await circleSnapshot(win)
    await wait(320)
    const afterDwellSent = await circleSnapshot(win)
    const dwellComplete = circle.completes[completesBeforeDwell]
    check('circle auto-close (dwell): pausing ~400ms while still down closes the open arc into a snapped preview with no send; pointerup starts confirming, then the settle completes with the outline',
      beforeDwell.state === 'drawing' && duringDwell.state === 'drawing' && duringDwell.closedPreview === false
        && afterDwell.state === 'drawing' && afterDwell.closedPreview === true && afterDwell.shape === 'ellipse' && afterDwell.polygon >= 72
        && dwellCompleteBeforeUp === completesBeforeDwell
        && afterDwellUp.state === 'confirming' && afterDwellSent.state === 'sent'
        && circle.phases.slice(dwellPhaseStart).join(',') === 'drawing,confirming'
        && circle.completes.length === completesBeforeDwell + 1
        && nearRect(dwellComplete?.rect, boundsOfPoints(openArc)) && dwellComplete?.shape === 'ellipse'
        && Array.isArray(dwellComplete?.polygon) && dwellComplete.polygon.length >= 72,
      { before: beforeDwell.state, during: duringDwell.state, after: { state: afterDwell.state, closed: afterDwell.closedPreview, shape: afterDwell.shape }, afterUp: afterDwellUp.state, sent: afterDwellSent.state, phases: circle.phases.slice(dwellPhaseStart), rect: dwellComplete?.rect })

    // ── Main-driven reset (e.g. Alt released mid-stroke → skydive:circle-disarm before hide) ──
    await armCircleAt(win, { x: 640, y: 360 })
    await pointerSeries(win, 'pointerdown', [full[0]])
    await pointerSeries(win, 'pointermove', full.slice(1, 34))
    await frames(win, 2)
    const beforeReset = await circleSnapshot(win)
    win.webContents.send('skydive:circle-disarm')
    await settle(win, 160)
    const afterReset = await circleSnapshot(win)
    check('circle main-driven disarm resets the page: in-progress stroke discarded, curtain cleared, state hidden',
      beforeReset.state === 'drawing' && afterReset.state === 'hidden' && afterReset.points === 0 && (await pixelAt(win, 40, 40))[3] < 4,
      { before: beforeReset.state, after: afterReset.state, corner: await pixelAt(win, 40, 40) })

    // ══════════════════════════════════════════════════════════════════════
    // 0.9.2 — "circle what you mean": auto-snap + adjust state + outline payload
    // Alt-gesture rounds are armed with `alt:true` in the arm payload.
    // ══════════════════════════════════════════════════════════════════════

    const handleCenters = (ui, rect) => {
      const want = { nw: [rect.x, rect.y], ne: [rect.x + rect.width, rect.y], se: [rect.x + rect.width, rect.y + rect.height], sw: [rect.x, rect.y + rect.height] }
      return ui.handles.length === 4 && ['nw', 'ne', 'se', 'sw'].every((corner) => {
        const handle = ui.handles.find((h) => h.corner === corner)
        return handle && Math.abs(handle.cx - want[corner][0]) <= 1.5 && Math.abs(handle.cy - want[corner][1]) <= 1.5
      })
    }
    const ADJUST_HINT = '拖动角点/切换形状微调 · Enter 或松开 Alt 立即确认 · Esc 取消'

    // ── A. Freehand star → snap 'free' → adjust UI → shape switch → Alt release instant commit ──
    await armCircleAt(win, { x: 640, y: 360 }, 'zh', { alt: true })
    const freeArm = await circleSnapshot(win)
    const freePhaseStart = circle.phases.length
    const completesBeforeFree = circle.completes.length
    const freeStroke = starPoints({ cx: 640, cy: 360, rx: 230, ry: 164, count: 124 })
    await pointerSeries(win, 'pointerdown', [freeStroke[0]])
    await pointerSeries(win, 'pointermove', freeStroke.slice(1, 63))
    await frames(win, 2)
    const freeMidDraw = await circleSnapshot(win)
    // A repeated arm (host edge + held Alt) must never reset the live stroke.
    win.webContents.send('skydive:circle-arm', { display: { x: 0, y: 0, width: circle.width, height: circle.height, scale: SCALE }, cursor: { x: 640, y: 360 }, locale: 'zh', alt: true })
    await wait(110)
    await frames(win, 2)
    const freeAfterDupArm = await circleSnapshot(win)
    const freeDupArmPreserved = freeMidDraw.state === 'drawing' && freeMidDraw.points === 63 && freeAfterDupArm.state === 'drawing' && freeAfterDupArm.points === freeMidDraw.points && !freeAfterDupArm.closedPreview
    await pointerSeries(win, 'pointermove', freeStroke.slice(63))
    await frames(win, 2)
    await pointerSeries(win, 'pointerup', [freeStroke[freeStroke.length - 1]])
    await frames(win, 2)
    await wait(180)
    const freeAdj = await circleSnapshot(win)
    const freeUi = await adjustUiInfo(win)
    const freeRect = freeAdj.localRect
    const freeExpected = boundsOfPoints(freeStroke)
    const freeCenter = await pixelAt(win, 640, 360)
    const freeCorner = await pixelAt(win, 40, 40)
    const freeScan = await scanCircle(win, freeRect.x - 12, freeRect.y - 12, freeRect.x + freeRect.width + 12, freeRect.y + freeRect.height + 12)
    check('circle 0.9.2 freehand (Alt): star-like loop snaps to shape free and enters adjust (not confirming) with melted interior, cyan outline, no send yet; repeated arm mid-draw preserved the stroke',
      freeArm.roundAlt === true && freeDupArmPreserved && freeAdj.state === 'adjust' && freeAdj.shape === 'free'
        && freeAdj.polygon === freeAdj.curves && freeAdj.polygon > 100 && nearRect(freeRect, freeExpected)
        && circle.completes.length === completesBeforeFree && circle.phases.slice(freePhaseStart).join(',') === 'drawing,adjust'
        && freeCenter[3] < 6 && freeCorner[3] >= 86 && freeCorner[3] <= 92 && freeScan.blue > 150 && freeScan.clear > 50000,
      { roundAlt: freeArm.roundAlt, freeDupArmPreserved, freeMid: { state: freeMidDraw.state, points: freeMidDraw.points }, afterDup: { state: freeAfterDupArm.state, points: freeAfterDupArm.points, shape: freeAfterDupArm.shape }, freeAdj: { state: freeAdj.state, shape: freeAdj.shape, polygon: freeAdj.polygon, rect: freeRect }, expected: freeExpected, phases: circle.phases.slice(freePhaseStart), center: freeCenter[3], corner: freeCorner, scan: freeScan })
    check('circle 0.9.2 adjust UI (free): 4 glass corner handles on the snapped bbox, shape pills 手绘/椭圆/矩形 with 手绘 highlighted, ✓ 确认 pill, adjust hint, W×H badge, normal cursor and no reticle',
      freeUi.state === 'adjust' && freeUi.layerHidden === false && freeUi.layerDisplay !== 'none' && freeUi.layerPointer === 'none'
        && handleCenters(freeUi, freeRect)
        && freeUi.handles.every((h) => h.hit === 36 && h.cursor === 'grab' && h.dotW === 14 && h.dotBg.includes('radial-gradient') && /^调整(左上|右上|右下|左下)角$/.test(h.aria) && h.aria.includes({ nw: '左上', ne: '右上', se: '右下', sw: '左下' }[h.corner]))
        && freeUi.pills.length === 3 && freeUi.pills.map((p) => p.label).join(',') === '手绘,椭圆,矩形'
        && freeUi.pills.map((p) => p.shape).join(',') === 'free,ellipse,rect'
        && freeUi.pills.map((p) => p.pressed).join(',') === 'true,false,false'
        && freeUi.pills[0].bg.includes('linear-gradient') && !freeUi.pills[1].bg.includes('linear-gradient') && !freeUi.pills[2].bg.includes('linear-gradient')
        && freeUi.confirm.text === '✓ 确认' && freeUi.confirm.label === '确认圈选形状' && freeUi.confirm.bg.includes('linear-gradient') && freeUi.confirm.width > 50 && freeUi.confirm.height >= 30
        && freeUi.barBackdrop.includes('blur') && freeUi.barBg.includes('linear-gradient') && freeUi.barPointer === 'auto'
        && freeUi.bar.left >= 0 && freeUi.bar.right <= view.width && freeUi.bar.top > 0 && Math.abs((view.height - freeUi.bar.bottom) - 84) <= 2
        && freeUi.confirm.left >= freeUi.bar.left && freeUi.confirm.right <= freeUi.bar.right && freeUi.confirm.top >= freeUi.bar.top && freeUi.confirm.bottom <= freeUi.bar.bottom
        && freeUi.pills.every((p) => p.box.left >= freeUi.bar.left && p.box.right <= freeUi.bar.right && p.box.width > 40 && p.box.height >= 30)
        && freeUi.hint === ADJUST_HINT && freeUi.badgeHidden === false && freeUi.badgeText === `${freeRect.width} × ${freeRect.height}`
        && freeUi.bodyCursor === 'default' && freeUi.bodyClass === '' && freeUi.crossOpacity === 0,
      { freeUi, freeRect, freeAdj: { state: freeAdj.state, shape: freeAdj.shape, roundAlt: freeAdj.roundAlt }, ADJUST_HINT })
    const freeAdjustRaw = await capture(win, 'circle-adjust-free')
    await compositeOnMockDesktop(freeAdjustRaw, 'circle-adjust-free-on-light-desktop', 'light')
    await compositeOnMockDesktop(freeAdjustRaw, 'circle-adjust-free-on-dark-desktop', 'dark')

    // Shape switching: keys 1/2/3, Tab cycle and pill clicks; bbox stays put while outline regenerates.
    const freePolygonInitial = freeAdj.polygon
    const keyStates = []
    keyStates.push(['3', (await overlayKey(win, '3'))])
    keyStates.push(['2', (await overlayKey(win, '2'))])
    keyStates.push(['1', (await overlayKey(win, '1'))])
    const tabStates = []
    for (let index = 0; index < 3; index += 1) tabStates.push(await overlayKey(win, 'Tab'))
    await frames(win, 2)
    const tabEnd = await circleSnapshot(win)
    const clickEllipse = await clickAdjust(win, '.shape-pill[data-shape="ellipse"]')
    await wait(230)
    const uiAfterClickEllipse = await adjustUiInfo(win)
    const clickRect = await clickAdjust(win, '.shape-pill[data-shape="rect"]')
    await wait(230)
    const uiAfterClickRect = await adjustUiInfo(win)
    const clickFree = await clickAdjust(win, '.shape-pill[data-shape="free"]')
    await wait(230)
    const uiAfterClickFree = await adjustUiInfo(win)
    const switchedRect = await overlayKey(win, '3')
    const switchedEllipse = await overlayKey(win, '2')
    const switchedBackFree = await overlayKey(win, '1')
    await frames(win, 1)
    check('circle 0.9.2 shape switching: keys 3/2/1 → 矩形/椭圆/手绘, Tab cycles 手绘→椭圆→矩形→手绘, pill clicks highlight the active shape (gradient) and regenerate the outline inside the same bbox',
      keyStates.every(([, result]) => result.prevented === true)
        && keyStates.map(([, result]) => result.snap.shape).join(',') === 'rect,ellipse,free'
        && keyStates.every(([, result]) => JSON.stringify(result.snap.localRect) === JSON.stringify(freeRect))
        && tabStates.every((result) => result.prevented === true)
        && tabStates.map((result) => result.snap.shape).join(',') === 'ellipse,rect,free' && tabEnd.shape === 'free'
        && keyStates[0][1].snap.polygon !== freePolygonInitial && keyStates[1][1].snap.polygon % 4 === 0 && keyStates[1][1].snap.polygon >= 72
        && keyStates[2][1].snap.polygon === freePolygonInitial && tabEnd.polygon === freePolygonInitial
        && clickEllipse.shape === 'ellipse' && clickRect.shape === 'rect' && clickFree.shape === 'free'
        && uiAfterClickEllipse.pills.map((p) => p.pressed).join(',') === 'false,true,false' && uiAfterClickEllipse.pills[1].bg.includes('linear-gradient')
        && uiAfterClickRect.pills.map((p) => p.pressed).join(',') === 'false,false,true' && uiAfterClickRect.pills[2].bg.includes('linear-gradient')
        && uiAfterClickFree.pills.map((p) => p.pressed).join(',') === 'true,false,false' && uiAfterClickFree.pills[0].bg.includes('linear-gradient')
        && uiAfterClickEllipse.badgeText === `${freeRect.width} × ${freeRect.height}` && uiAfterClickRect.hint === ADJUST_HINT
        && switchedRect.snap.shape === 'rect' && switchedEllipse.snap.shape === 'ellipse' && switchedBackFree.snap.shape === 'free' && switchedBackFree.snap.polygon === freePolygonInitial,
      { keys: keyStates.map(([k, r]) => ({ key: k, prevented: r.prevented, shape: r.snap.shape, polygon: r.snap.polygon, rect: r.snap.localRect })), tabs: tabStates.map((r) => ({ prevented: r.prevented, shape: r.snap.shape, polygon: r.snap.polygon })), clicks: { ellipse: clickEllipse.shape, rect: clickRect.shape, free: clickFree.shape, ellPressed: uiAfterClickEllipse.pills.map((p) => p.pressed), rectPressed: uiAfterClickRect.pills.map((p) => p.pressed), ellBg: uiAfterClickEllipse.pills[1].bg.slice(0, 60), initialFreePolygon: freePolygonInitial } })

    // Alt released while adjusting → immediate commit of the current shape (no settle phase).
    const freeFinal = await circleSnapshot(win)
    const completesBeforeFreeCommit = circle.completes.length
    const freeCommitAt = Date.now()
    win.webContents.send('skydive:circle-commit', { reason: 'alt-up' })
    let freeCommitted
    for (let attempt = 0; attempt < 40; attempt += 1) {
      freeCommitted = await circleSnapshot(win)
      if (freeCommitted.state === 'sent') break
      await wait(4)
    }
    const freeCommitMs = Date.now() - freeCommitAt
    await wait(260)
    const freeAfterSettleWindow = await circleSnapshot(win)
    win.webContents.send('skydive:circle-commit', { reason: 'alt-up' })
    await wait(80)
    const freeAfterDuplicateCommit = await circleSnapshot(win)
    const freeComplete = circle.completes[circle.completes.length - 1]
    const freeCompletePolygon = freeComplete?.polygon
    const freeCenterSent = await pixelAt(win, 640, 360)
    const freeCornerSent = await pixelAt(win, 40, 40)
    check('circle 0.9.2 Alt release in adjust → instant commit: state jumps straight to sent (no confirming phase, <190ms), one complete with rect + sampled free polygon (' + freeFinal.polygon + ' vertices) + shape free; late/duplicate commit ignored',
      freeCommitted?.state === 'sent' && freeCommitted.shape === 'free' && freeCommitted.polygon === freeFinal.polygon
        && freeCommitMs < 190 && circle.completes.length === completesBeforeFreeCommit + 1
        && circle.phases.slice(freePhaseStart).join(',') === 'drawing,adjust'
        && freeAfterSettleWindow.state === 'sent' && freeAfterSettleWindow.polygon === freeFinal.polygon
        && freeAfterDuplicateCommit.state === 'sent' && circle.completes.length === completesBeforeFreeCommit + 1
        && freeComplete?.shape === 'free' && Array.isArray(freeCompletePolygon) && freeCompletePolygon.length === freeFinal.polygon && freeCompletePolygon.length > 100
        && JSON.stringify(freeComplete.rect) === JSON.stringify(freeRect)
        && ['x', 'y', 'width', 'height'].every((key) => Number.isInteger(freeComplete.rect[key]))
        && polygonInsideRect(freeCompletePolygon, freeComplete.rect, 0.05) && polygonMaxGap(freeCompletePolygon) <= 8
        && Math.abs(polygonSignedArea(freeCompletePolygon)) > 1000
        && !(freeCompletePolygon[0].x === freeCompletePolygon[freeCompletePolygon.length - 1].x && freeCompletePolygon[0].y === freeCompletePolygon[freeCompletePolygon.length - 1].y)
        && freeCenterSent[3] < 6 && freeCornerSent[3] >= 86 && freeCornerSent[3] <= 92,
      { freeFinal: { state: freeFinal.state, shape: freeFinal.shape, polygon: freeFinal.polygon, rect: freeFinal.localRect }, freeCommitted: { state: freeCommitted?.state, shape: freeCommitted?.shape, polygon: freeCommitted?.polygon }, freeCommitMs, afterWait: freeAfterSettleWindow.state, afterDup: freeAfterDuplicateCommit.state, countDelta: circle.completes.length - completesBeforeFreeCommit, phases: circle.phases.slice(freePhaseStart), complete: { shape: freeComplete?.shape, rect: freeComplete?.rect, polygon: freeCompletePolygon?.length, maxGap: freeCompletePolygon ? polygonMaxGap(freeCompletePolygon) : null }, center: freeCenterSent[3], corner: freeCornerSent[3] })
    const freeSentRaw = await capture(win, 'circle-confirmed-free')
    await compositeOnMockDesktop(freeSentRaw, 'circle-confirmed-free-on-dark-desktop', 'dark')

    // ── B. Hand-drawn ellipse → snap 'ellipse' → adjust → repeated arm ignored → Enter confirms through settle ──
    await armCircleAt(win, { x: 640, y: 360 }, 'zh', { alt: true })
    const ellPhaseStart = circle.phases.length
    const ellCompletesBefore = circle.completes.length
    const ellStroke = loopPoints({ cx: 640, cy: 360, rx: 262, ry: 158, sweep: Math.PI * 2, count: 120, wobble: 0.035 })
    await pointerSeries(win, 'pointerdown', [ellStroke[0]])
    await pointerSeries(win, 'pointermove', ellStroke.slice(1))
    await frames(win, 2)
    await pointerSeries(win, 'pointerup', [ellStroke[ellStroke.length - 1]])
    await frames(win, 2)
    const ellAdj = await circleSnapshot(win)
    const ellUi = await adjustUiInfo(win)
    const ellRect = ellAdj.localRect
    const ellCenter = await pixelAt(win, 640, 360)
    const ellCorner = await pixelAt(win, 40, 40)
    const ellScan = await scanCircle(win, ellRect.x - 12, ellRect.y - 12, ellRect.x + ellRect.width + 12, ellRect.y + ellRect.height + 12)
    check('circle 0.9.2 ellipse snap (Alt): hand-drawn wobbling loop classifies as ellipse, enters adjust with a dense clockwise-style outline (≥72, multiple of 4), 椭圆 pill active, interior fully melted, outline drawn, badge matches, nothing sent yet',
      ellAdj.state === 'adjust' && ellAdj.roundAlt === true && ellAdj.shape === 'ellipse' && ellAdj.closedPreview === false
        && ellAdj.polygon === ellAdj.curves && ellAdj.polygon >= 72 && ellAdj.polygon % 4 === 0 && nearRect(ellRect, boundsOfPoints(ellStroke))
        && ellUi.layerHidden === false && ellUi.pills.map((p) => p.pressed).join(',') === 'false,true,false' && ellUi.pills[1].bg.includes('linear-gradient')
        && ellUi.handles.map((h) => h.corner).join(',') === 'nw,ne,se,sw' && handleCenters(ellUi, ellRect)
        && ellUi.hint === ADJUST_HINT && ellUi.badgeHidden === false && ellUi.badgeText === `${ellRect.width} × ${ellRect.height}`
        && ellUi.confirm.text === '✓ 确认' && ellUi.barBackdrop.includes('blur') && ellUi.bodyCursor === 'default'
        && circle.completes.length === ellCompletesBefore && circle.phases.slice(ellPhaseStart).join(',') === 'drawing,adjust'
        && ellCenter[3] < 6 && ellCorner[3] >= 86 && ellCorner[3] <= 92 && ellScan.blue > 150 && ellScan.clear > 60000,
      { ellAdj: { state: ellAdj.state, shape: ellAdj.shape, polygon: ellAdj.polygon, rect: ellRect, expected: boundsOfPoints(ellStroke) }, ellUi: { pills: ellUi.pills.map((p) => ({ shape: p.shape, pressed: p.pressed, bg: p.bg.slice(0, 40) })), handles: ellUi.handles.map((h) => [h.corner, h.cx, h.cy]), hint: ellUi.hint, badge: ellUi.badgeText, confirm: ellUi.confirm.text }, phases: circle.phases.slice(ellPhaseStart), center: ellCenter[3], corner: ellCorner, scan: ellScan })
    const ellAdjustRaw = await capture(win, 'circle-adjust-ellipse')
    await compositeOnMockDesktop(ellAdjustRaw, 'circle-adjust-ellipse-on-light-desktop', 'light')
    await compositeOnMockDesktop(ellAdjustRaw, 'circle-adjust-ellipse-on-dark-desktop', 'dark')
    // Repeated arm while adjusting must not reset the box or drop back to idle.
    win.webContents.send('skydive:circle-arm', { display: { x: 0, y: 0, width: circle.width, height: circle.height, scale: SCALE }, cursor: { x: 640, y: 360 }, locale: 'zh', alt: true })
    await wait(100)
    await frames(win, 2)
    const ellAfterDupArm = await circleSnapshot(win)
    const ellUiAfterDupArm = await adjustUiInfo(win)
    check('circle 0.9.2 repeated arm while adjusting is ignored: shape, bbox and outline survive, adjust layer stays visible and no extra phase is emitted',
      ellAfterDupArm.state === 'adjust' && ellAfterDupArm.shape === 'ellipse' && JSON.stringify(ellAfterDupArm.localRect) === JSON.stringify(ellRect)
        && ellAfterDupArm.polygon === ellAdj.polygon && ellUiAfterDupArm.layerHidden === false && ellUiAfterDupArm.handles.length === 4
        && circle.phases.slice(ellPhaseStart).join(',') === 'drawing,adjust',
      { after: { state: ellAfterDupArm.state, shape: ellAfterDupArm.shape, rect: ellAfterDupArm.localRect, polygon: ellAfterDupArm.polygon }, before: { polygon: ellAdj.polygon, rect: ellRect }, layerHidden: ellUiAfterDupArm.layerHidden, phases: circle.phases.slice(ellPhaseStart) })

    // Enter in adjust: synchronous confirming (settle), hides adjust UI, then complete with ellipse outline.
    const ellEnter = await overlayKey(win, 'Enter')
    const ellConfirming = ellEnter.snap
    const ellConfirmingUi = await adjustUiInfo(win)
    await wait(330)
    const ellSent = await circleSnapshot(win)
    const ellComplete = circle.completes[circle.completes.length - 1]
    const ellPolygon = ellComplete?.polygon
    const ellCompleteRect = ellComplete?.rect
    let ellRadialError = Infinity
    if (ellCompleteRect && Array.isArray(ellPolygon)) {
      const ecx = ellCompleteRect.x + ellCompleteRect.width / 2
      const ecy = ellCompleteRect.y + ellCompleteRect.height / 2
      ellRadialError = Math.max(...ellPolygon.map((p) => Math.abs(Math.hypot((p.x - ecx) / (ellCompleteRect.width / 2), (p.y - ecy) / (ellCompleteRect.height / 2)) - 1)))
    }
    const ellSentCenter = await pixelAt(win, 640, 360)
    const ellSentCorner = await pixelAt(win, 40, 40)
    const ellSentScan = await scanCircle(win, ellRect.x - 12, ellRect.y - 12, ellRect.x + ellRect.width + 12, ellRect.y + ellRect.height + 12)
    check('circle 0.9.2 ellipse confirm (Enter): key is prevented, state → confirming with adjust UI hidden, ≤190ms settle then one complete carrying rect + screen-DIP ellipse outline (adaptive ≥72 vertices, max gap ≤5 DIP, clockwise, radial error ≈0, inside rect) + shape ellipse; interior melted',
      ellEnter.prevented === true && ellConfirming.state === 'confirming' && ellConfirmingUi.state === 'confirming' && ellConfirmingUi.layerHidden === true
        && ellConfirming.shape === 'ellipse' && ellConfirming.polygon === ellAdj.polygon && ellSent.state === 'sent' && ellSent.shape === 'ellipse' && ellSent.polygon === ellAdj.polygon
        && circle.phases.slice(ellPhaseStart).join(',') === 'drawing,adjust,confirming' && circle.completes.length === ellCompletesBefore + 1
        && ellComplete?.shape === 'ellipse' && Array.isArray(ellPolygon) && ellPolygon.length === ellAdj.polygon && ellPolygon.length >= 72 && ellPolygon.length % 4 === 0
        && JSON.stringify(ellCompleteRect) === JSON.stringify(ellRect) && ['x', 'y', 'width', 'height'].every((key) => Number.isInteger(ellCompleteRect[key]))
        && polygonInsideRect(ellPolygon, ellCompleteRect) && polygonMaxGap(ellPolygon) <= 5.05 && polygonSignedArea(ellPolygon) > 0 && ellRadialError < 1e-6
        && nearRect(ellSent.rect, ellRect) && nearRect(boundsOfPoints(ellPolygon.map((p) => [p.x, p.y])), ellCompleteRect, 1)
        && ellSentCenter[3] < 6 && ellSentCorner[3] >= 86 && ellSentCorner[3] <= 92 && ellSentScan.blue > 150 && ellSentScan.clear > 60000,
      { ellEnter: { prevented: ellEnter.prevented, state: ellConfirming.state, shape: ellConfirming.shape, polygon: ellConfirming.polygon }, confirmingUi: { state: ellConfirmingUi.state, layerHidden: ellConfirmingUi.layerHidden }, ellSent: { state: ellSent.state, shape: ellSent.shape, polygon: ellSent.polygon, rect: ellSent.rect }, complete: { shape: ellComplete?.shape, rect: ellCompleteRect, polygon: ellPolygon?.length, maxGap: Array.isArray(ellPolygon) ? polygonMaxGap(ellPolygon) : null, radialError: ellRadialError, area: Array.isArray(ellPolygon) ? polygonSignedArea(ellPolygon) : null }, phases: circle.phases.slice(ellPhaseStart), center: ellSentCenter[3], corner: ellSentCorner[3], scan: ellSentScan })

    // ── C. Wobbly rounded rectangle → snap 'rect' → adjust → drag SE + NW handles → ✓ confirm ──
    await armCircleAt(win, { x: 640, y: 360 }, 'zh', { alt: true })
    const rectPhaseStart = circle.phases.length
    const rectCompletesBefore = circle.completes.length
    const rectStroke = rectStrokePoints({ left: 395, top: 214, right: 885, bottom: 520, radius: 24, step: 6, jitter: 1.4 })
    await pointerSeries(win, 'pointerdown', [rectStroke[0]])
    await pointerSeries(win, 'pointermove', rectStroke.slice(1))
    await frames(win, 2)
    await pointerSeries(win, 'pointerup', [rectStroke[rectStroke.length - 1]])
    await frames(win, 2)
    const rectAdj = await circleSnapshot(win)
    const rectUi = await adjustUiInfo(win)
    const rect0 = rectAdj.localRect
    const rectCenter0 = await pixelAt(win, 640, 367)
    const rectCorner0 = await pixelAt(win, 40, 40)
    const rectScan0 = await scanCircle(win, rect0.x - 12, rect0.y - 12, rect0.x + rect0.width + 12, rect0.y + rect0.height + 12)
    check('circle 0.9.2 rect snap (Alt): slightly wobbly axis-aligned rounded box classifies as rect, enters adjust with the 矩形 pill active, 4 handles on its bbox, dense rounded outline + melted interior, nothing sent yet',
      rectAdj.state === 'adjust' && rectAdj.roundAlt === true && rectAdj.shape === 'rect' && rectAdj.closedPreview === false
        && rectAdj.polygon === rectAdj.curves && rectAdj.polygon > 150 && nearRect(rect0, boundsOfPoints(rectStroke))
        && rectUi.layerHidden === false && rectUi.pills.map((p) => p.pressed).join(',') === 'false,false,true' && rectUi.pills[2].bg.includes('linear-gradient')
        && handleCenters(rectUi, rect0) && rectUi.hint === ADJUST_HINT && rectUi.badgeText === `${rect0.width} × ${rect0.height}` && rectUi.confirm.text === '✓ 确认'
        && circle.completes.length === rectCompletesBefore && circle.phases.slice(rectPhaseStart).join(',') === 'drawing,adjust'
        && rectCenter0[3] < 6 && rectCorner0[3] >= 86 && rectCorner0[3] <= 92 && rectScan0.blue > 150 && rectScan0.clear > 100000,
      { rectAdj: { state: rectAdj.state, shape: rectAdj.shape, polygon: rectAdj.polygon, rect: rect0, expected: boundsOfPoints(rectStroke) }, pills: rectUi.pills.map((p) => ({ shape: p.shape, pressed: p.pressed, bg: p.bg.slice(0, 40) })), phases: circle.phases.slice(rectPhaseStart), center: rectCenter0[3], corner: rectCorner0, scan: rectScan0 })
    const rectAdjustRaw = await capture(win, 'circle-adjust-rect')
    await compositeOnMockDesktop(rectAdjustRaw, 'circle-adjust-rect-on-light-desktop', 'light')
    await compositeOnMockDesktop(rectAdjustRaw, 'circle-adjust-rect-on-dark-desktop', 'dark')

    // Drag the SE handle +44/+32: opposite NW stays fixed, shape regenerates inside the enlarged box.
    const seStart = [rect0.x + rect0.width, rect0.y + rect0.height]
    await handlePointer(win, 'se', 'pointerdown', seStart)
    await frames(win, 2)
    const seGrabbed = await circleSnapshot(win)
    const seGrabbedUi = await adjustUiInfo(win)
    await handlePointer(win, 'se', 'pointermove', [seStart[0] + 44, seStart[1] + 32])
    await frames(win, 2)
    const seDragged = await circleSnapshot(win)
    const seDraggedUi = await adjustUiInfo(win)
    const rect1 = seDragged.localRect
    const rect1Expected = { x: rect0.x, y: rect0.y, width: rect0.width + 44, height: rect0.height + 32 }
    check('circle 0.9.2 resize handle (SE): pointerdown grabs the corner (cursor grabbing, handle highlighted), pointermove grows the box from the fixed NW corner, regenerates the rounded-rect outline, moves all four handles, updates the badge and emits no phase/complete',
      seGrabbed.resizing === 'se' && JSON.stringify(seGrabbed.localRect) === JSON.stringify(rect0) && seGrabbedUi.bodyClass.includes('is-resizing')
        && seGrabbedUi.handles.find((h) => h.corner === 'se').dragging === true && seGrabbedUi.handles.find((h) => h.corner === 'se').cursor === 'grabbing'
        && seDragged.state === 'adjust' && seDragged.shape === 'rect' && seDragged.resizing === 'se' && JSON.stringify(rect1) === JSON.stringify(rect1Expected)
        && seDragged.polygon !== rectAdj.polygon && seDragged.polygon > rectAdj.polygon
        && handleCenters(seDraggedUi, rect1)
        && Math.abs(seDraggedUi.handles.find((h) => h.corner === 'nw').cx - rect0.x) <= 1.5 && Math.abs(seDraggedUi.handles.find((h) => h.corner === 'nw').cy - rect0.y) <= 1.5
        && Math.abs(seDraggedUi.handles.find((h) => h.corner === 'se').cx - (rect0.x + rect0.width + 44)) <= 1.5 && Math.abs(seDraggedUi.handles.find((h) => h.corner === 'se').cy - (rect0.y + rect0.height + 32)) <= 1.5
        && seDraggedUi.badgeText === `${rect1.width} × ${rect1.height}` && seDraggedUi.hint === ADJUST_HINT && seDraggedUi.pills.map((p) => p.pressed).join(',') === 'false,false,true'
        && circle.phases.slice(rectPhaseStart).join(',') === 'drawing,adjust' && circle.completes.length === rectCompletesBefore,
      { seGrabbed: { state: seGrabbed.state, resizing: seGrabbed.resizing, rect: seGrabbed.localRect }, dragged: { rect: rect1, expected: rect1Expected, polygon: seDragged.polygon, oldPolygon: rectAdj.polygon, shape: seDragged.shape, resizing: seDragged.resizing }, handles: seDraggedUi.handles.map((h) => [h.corner, h.cx, h.cy, h.dragging, h.cursor]), badge: seDraggedUi.badgeText, phases: circle.phases.slice(rectPhaseStart), countDelta: circle.completes.length - rectCompletesBefore })
    const seDraggingRaw = await rapidCapture(win, 'circle-adjust-rect-dragging')
    await compositeOnMockDesktop(seDraggingRaw, 'circle-adjust-rect-dragging-on-light-desktop', 'light')
    await handlePointer(win, 'se', 'pointerup', [seStart[0] + 44, seStart[1] + 32])
    await frames(win, 1)
    const seReleased = await circleSnapshot(win)
    const seReleasedUi = await adjustUiInfo(win)
    // Drag the NW handle −24/−18: SE stays fixed, box grows toward the top-left.
    const nwStart = [rect1.x, rect1.y]
    await handlePointer(win, 'nw', 'pointerdown', nwStart)
    await handlePointer(win, 'nw', 'pointermove', [nwStart[0] - 24, nwStart[1] - 18])
    await frames(win, 2)
    const nwDragged = await circleSnapshot(win)
    const nwDraggedUi = await adjustUiInfo(win)
    const rect2 = nwDragged.localRect
    const rect2Expected = { x: rect1.x - 24, y: rect1.y - 18, width: rect1.width + 24, height: rect1.height + 18 }
    await handlePointer(win, 'nw', 'pointerup', [nwStart[0] - 24, nwStart[1] - 18])
    await frames(win, 1)
    const nwReleased = await circleSnapshot(win)
    const nwReleasedUi = await adjustUiInfo(win)
    check('circle 0.9.2 resize handles (NW after SE): pointerup ends resizing without leaving adjust; dragging NW grows left/top while SE stays fixed, outline + handles + badge follow, still no phase/complete',
      seReleased.state === 'adjust' && seReleased.resizing === null && seReleasedUi.bodyClass === '' && seReleasedUi.handles.every((h) => h.dragging === false && h.cursor === 'grab') && JSON.stringify(seReleased.localRect) === JSON.stringify(rect1)
        && nwDragged.resizing === 'nw' && nwDragged.shape === 'rect' && JSON.stringify(rect2) === JSON.stringify(rect2Expected)
        && Math.abs(nwDraggedUi.handles.find((h) => h.corner === 'se').cx - (rect1.x + rect1.width)) <= 1.5 && Math.abs(nwDraggedUi.handles.find((h) => h.corner === 'se').cy - (rect1.y + rect1.height)) <= 1.5
        && handleCenters(nwDraggedUi, rect2) && nwDraggedUi.badgeText === `${rect2.width} × ${rect2.height}` && nwDraggedUi.pills.map((p) => p.pressed).join(',') === 'false,false,true'
        && nwReleased.state === 'adjust' && nwReleased.resizing === null && JSON.stringify(nwReleased.localRect) === JSON.stringify(rect2) && nwReleasedUi.bodyClass === '' && nwReleasedUi.handles.every((h) => h.dragging === false)
        && circle.phases.slice(rectPhaseStart).join(',') === 'drawing,adjust' && circle.completes.length === rectCompletesBefore,
      { seReleased: { state: seReleased.state, resizing: seReleased.resizing, rect: seReleased.localRect, bodyClass: seReleasedUi.bodyClass }, nwDragged: { state: nwDragged.state, shape: nwDragged.shape, resizing: nwDragged.resizing, rect: rect2, expected: rect2Expected }, nwHandles: nwDraggedUi.handles.map((h) => [h.corner, h.cx, h.cy]), nwReleased: { state: nwReleased.state, resizing: nwReleased.resizing, rect: nwReleased.localRect, bodyClass: nwReleasedUi.bodyClass }, phases: circle.phases.slice(rectPhaseStart), countDelta: circle.completes.length - rectCompletesBefore })
    const rectResizedRaw = await capture(win, 'circle-adjust-rect-resized')
    await compositeOnMockDesktop(rectResizedRaw, 'circle-adjust-rect-resized-on-light-desktop', 'light')

    // ✓ button confirms the adjusted rectangle: settle pulse, then rect + rounded outline + shape.
    const rectAfterResize = await circleSnapshot(win)
    const rectFinalPolygonCount = rectAfterResize.polygon
    const rectConfirmClick = await clickAdjust(win, '#adjust-confirm')
    const rectConfirmingUi = await adjustUiInfo(win)
    await wait(330)
    const rectSent = await circleSnapshot(win)
    const rectComplete = circle.completes[circle.completes.length - 1]
    const rectPolygon = rectComplete?.polygon
    const rectCompleteRect = rectComplete?.rect
    let roundedCornersOk = false
    let cornerArcSampled = false
    if (rectCompleteRect && Array.isArray(rectPolygon)) {
      const radius = Math.min(24, Math.min(rectCompleteRect.width, rectCompleteRect.height) * 0.18)
      const arcCenters = [[rectCompleteRect.x + radius, rectCompleteRect.y + radius], [rectCompleteRect.x + rectCompleteRect.width - radius, rectCompleteRect.y + radius], [rectCompleteRect.x + rectCompleteRect.width - radius, rectCompleteRect.y + rectCompleteRect.height - radius], [rectCompleteRect.x + radius, rectCompleteRect.y + rectCompleteRect.height - radius]]
      roundedCornersOk = rectPolygon.every((p) => arcCenters.every(([ax, ay]) => Math.hypot(p.x - ax, p.y - ay) >= radius - 0.02))
      cornerArcSampled = rectPolygon.some((p) => p.x > rectCompleteRect.x + 5 && p.x < rectCompleteRect.x + radius && p.y > rectCompleteRect.y + 5 && p.y < rectCompleteRect.y + radius && Math.abs(Math.hypot(p.x - (rectCompleteRect.x + radius), p.y - (rectCompleteRect.y + radius)) - radius) < 0.05)
    }
    const rectSentCenter = await pixelAt(win, 640, 367)
    const rectSentCorner = await pixelAt(win, 40, 40)
    const rectSentScan = await scanCircle(win, rect2.x - 12, rect2.y - 12, rect2.x + rect2.width + 12, rect2.y + rect2.height + 12)
    check('circle 0.9.2 ✓ confirm (rect after drag): click starts confirming with adjust UI hidden, settles ≤190ms → one complete with dragged integer DIP rect + rounded rectangle outline (radius min(24, short×0.18), real arcs sampled, clockwise, ≤5 DIP gaps, inside rect) + shape rect; whole interior melted, outline crisp',
      rectConfirmClick.state === 'confirming' && rectConfirmClick.shape === 'rect' && rectConfirmingUi.state === 'confirming' && rectConfirmingUi.layerHidden === true
        && rectSent.state === 'sent' && rectSent.shape === 'rect' && rectSent.polygon === rectFinalPolygonCount && rectSent.curves === rectFinalPolygonCount
        && circle.phases.slice(rectPhaseStart).join(',') === 'drawing,adjust,confirming' && circle.completes.length === rectCompletesBefore + 1
        && rectComplete?.shape === 'rect' && Array.isArray(rectPolygon) && rectPolygon.length === rectFinalPolygonCount && rectPolygon.length > 150
        && JSON.stringify(rectCompleteRect) === JSON.stringify(rect2) && ['x', 'y', 'width', 'height'].every((key) => Number.isInteger(rectCompleteRect[key]))
        && polygonInsideRect(rectPolygon, rectCompleteRect) && polygonMaxGap(rectPolygon) <= 5.05 && polygonSignedArea(rectPolygon) > 0
        && roundedCornersOk && cornerArcSampled
        && nearRect(boundsOfPoints(rectPolygon.map((p) => [p.x, p.y])), rectCompleteRect, 1)
        && rectSentCenter[3] < 6 && rectSentCorner[3] >= 86 && rectSentCorner[3] <= 92 && rectSentScan.blue > 150 && rectSentScan.clear > 100000,
      { click: { state: rectConfirmClick.state, shape: rectConfirmClick.shape, polygon: rectConfirmClick.polygon }, confirmingUi: { state: rectConfirmingUi.state, layerHidden: rectConfirmingUi.layerHidden }, sent: { state: rectSent.state, shape: rectSent.shape, polygon: rectSent.polygon, rect: rectSent.rect }, finalRect: rect2, complete: { shape: rectComplete?.shape, rect: rectCompleteRect, polygon: rectPolygon?.length, maxGap: Array.isArray(rectPolygon) ? polygonMaxGap(rectPolygon) : null, area: Array.isArray(rectPolygon) ? polygonSignedArea(rectPolygon) : null, roundedCornersOk, cornerArcSampled }, phases: circle.phases.slice(rectPhaseStart), center: rectSentCenter[3], corner: rectSentCorner[3], scan: rectSentScan })
    const rectSentRaw = await capture(win, 'circle-confirmed-rect')
    await compositeOnMockDesktop(rectSentRaw, 'circle-confirmed-rect-on-light-desktop', 'light')

    // ── D. Double-click confirms the adjusted shape (ellipse) ──
    await armCircleAt(win, { x: 640, y: 360 }, 'zh', { alt: true })
    const dblPhaseStart = circle.phases.length
    const dblCompletesBefore = circle.completes.length
    const dblStroke = loopPoints({ cx: 640, cy: 360, rx: 208, ry: 128, sweep: Math.PI * 2, count: 92, wobble: 0.03 })
    await pointerSeries(win, 'pointerdown', [dblStroke[0]])
    await pointerSeries(win, 'pointermove', dblStroke.slice(1))
    await pointerSeries(win, 'pointerup', [dblStroke[dblStroke.length - 1]])
    await frames(win, 2)
    const dblAdj = await circleSnapshot(win)
    const dblDispatch = await js(win, `(() => { const e = new MouseEvent('dblclick', { bubbles: true, cancelable: true, view: window }); window.dispatchEvent(e); return { prevented: e.defaultPrevented, snap: window.__skydiveCircleDebug.snapshot() } })()`)
    await wait(330)
    const dblSent = await circleSnapshot(win)
    const dblComplete = circle.completes[circle.completes.length - 1]
    check('circle 0.9.2 double-click confirms adjust: after the stroke snapped (ellipse) and entered adjust, dblclick is prevented and moves to confirming, then one complete with shape ellipse + matching outline polygon',
      dblAdj.state === 'adjust' && dblAdj.shape === 'ellipse' && dblDispatch.prevented === true && dblDispatch.snap.state === 'confirming' && dblDispatch.snap.shape === 'ellipse'
        && dblSent.state === 'sent' && circle.completes.length === dblCompletesBefore + 1 && circle.phases.slice(dblPhaseStart).join(',') === 'drawing,adjust,confirming'
        && dblComplete?.shape === 'ellipse' && Array.isArray(dblComplete.polygon) && dblComplete.polygon.length === dblAdj.polygon && JSON.stringify(dblComplete.rect) === JSON.stringify(dblAdj.localRect),
      { dblAdj: { state: dblAdj.state, shape: dblAdj.shape, polygon: dblAdj.polygon }, dispatch: { prevented: dblDispatch.prevented, state: dblDispatch.snap.state, shape: dblDispatch.snap.shape }, sent: dblSent.state, countDelta: circle.completes.length - dblCompletesBefore, phases: circle.phases.slice(dblPhaseStart), complete: { shape: dblComplete?.shape, polygon: dblComplete?.polygon?.length, rect: dblComplete?.rect } })

    // ── E. Esc and right-click cancel while adjusting (no send) ──
    const cancelsBeforeAdjustEsc = circle.cancels
    const completesBeforeAdjustCancel = circle.completes.length
    await armCircleAt(win, { x: 640, y: 360 }, 'zh', { alt: true })
    const escStroke = loopPoints({ cx: 640, cy: 360, rx: 200, ry: 126, sweep: Math.PI * 2, count: 90, wobble: 0.03 })
    await pointerSeries(win, 'pointerdown', [escStroke[0]])
    await pointerSeries(win, 'pointermove', escStroke.slice(1))
    await pointerSeries(win, 'pointerup', [escStroke[escStroke.length - 1]])
    await frames(win, 2)
    const beforeAdjustEsc = await circleSnapshot(win)
    const escInAdjust = await overlayKey(win, 'Escape')
    await frames(win, 2)
    const afterAdjustEsc = await circleSnapshot(win)
    const escAdjustCorner = await pixelAt(win, 40, 40)
    // Right-click while adjusting a rect round.
    await armCircleAt(win, { x: 640, y: 360 }, 'zh', { alt: true })
    const rightStroke = rectStrokePoints({ left: 430, top: 250, right: 850, bottom: 470, radius: 18, step: 7, jitter: 1 })
    await pointerSeries(win, 'pointerdown', [rightStroke[0]])
    await pointerSeries(win, 'pointermove', rightStroke.slice(1))
    await pointerSeries(win, 'pointerup', [rightStroke[rightStroke.length - 1]])
    await frames(win, 2)
    const beforeAdjustRight = await circleSnapshot(win)
    const rightInAdjust = await js(win, `(() => { const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }); window.dispatchEvent(e); return { prevented: e.defaultPrevented, snap: window.__skydiveCircleDebug.snapshot() } })()`)
    await frames(win, 2)
    const rightAdjustCorner = await pixelAt(win, 40, 40)
    const afterAdjustRight = await circleSnapshot(win)
    check('circle 0.9.2 cancel in adjust: Esc and right-click (contextmenu) both exit the adjusted shape without sending, ask main to hide (skydive:circle-cancel twice), clear the canvas and leave no complete',
      beforeAdjustEsc.state === 'adjust' && escInAdjust.prevented === true && escInAdjust.snap.state === 'hidden' && afterAdjustEsc.state === 'hidden' && escAdjustCorner[3] < 4
        && beforeAdjustRight.state === 'adjust' && beforeAdjustRight.shape === 'rect' && rightInAdjust.prevented === true && rightInAdjust.snap.state === 'hidden' && afterAdjustRight.state === 'hidden' && rightAdjustCorner[3] < 4
        && circle.cancels === cancelsBeforeAdjustEsc + 2 && circle.completes.length === completesBeforeAdjustCancel,
      { beforeEsc: beforeAdjustEsc.state, esc: { prevented: escInAdjust.prevented, state: escInAdjust.snap.state }, afterEsc: afterAdjustEsc.state, cornerEsc: escAdjustCorner[3], beforeRight: { state: beforeAdjustRight.state, shape: beforeAdjustRight.shape }, right: { prevented: rightInAdjust.prevented, state: rightInAdjust.snap.state }, afterRight: afterAdjustRight.state, cornerRight: rightAdjustCorner[3], cancelDelta: circle.cancels - cancelsBeforeAdjustEsc, completeDelta: circle.completes.length - completesBeforeAdjustCancel })

    // ── prefers-reduced-motion: no settle/pulse delay, completion is immediate (via CDP emulation when available) ──
    let emulatedReduced = false
    try {
      win.webContents.debugger.attach('1.3')
      await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
      await wait(120)
      await armCircleAt(win, { x: 640, y: 360 })
      const reducedBefore = await circleSnapshot(win)
      emulatedReduced = reducedBefore.reducedMotion === true
      if (emulatedReduced) {
        const completesBefore = circle.completes.length
        const reducedLoop = loopPoints({ sweep: Math.PI * 1.8, count: 72 })
        await pointerSeries(win, 'pointerdown', [reducedLoop[0]])
        await pointerSeries(win, 'pointermove', reducedLoop.slice(1))
        await pointerSeries(win, 'pointerup', [reducedLoop[reducedLoop.length - 1]])
        await frames(win, 3)
        const reducedDone = await circleSnapshot(win)
        const reducedPromptMs = await js(win, `(() => { const c = document.querySelector('#crosshair'); const cs = getComputedStyle(c); return { transition: cs.transitionDuration, ring: getComputedStyle(document.querySelector('.ch-ring')).transitionDuration, toastIn: getComputedStyle(document.querySelector('#toast')).animationName } })()`)
        check('circle reduced motion: emulated prefers-reduced-motion → immediate completion (no 190ms settle) and 1ms CSS transitions',
          reducedBefore.reducedMotion === true && reducedDone.state === 'sent' && circle.completes.length === completesBefore + 1
            && reducedPromptMs.transition.startsWith('0.001s') && (reducedPromptMs.ring.startsWith('0.001s') || reducedPromptMs.ring.startsWith('0s')),
          { reducedBefore: reducedBefore.reducedMotion, reducedDone: reducedDone.state, reducedPromptMs })
      }
    } catch (error) {
      log('reduced-motion emulation unavailable:', error && error.message || String(error))
    } finally {
      try { if (win.webContents.debugger.isAttached()) win.webContents.debugger.detach() } catch {}
    }
    if (!emulatedReduced) log('reduced-motion emulation not supported in this runtime; CSS/JS fallbacks stay covered by helper tests')

    const errors = report.console.slice(consoleStart).map((c) => c.text).filter((t) => /Uncaught|TypeError|ReferenceError|SyntaxError|Refused to/.test(t))
    check('circle overlay: no uncaught runtime errors during the full circle scenario', errors.length === 0, errors)
  } finally {
    if (circle.win && !circle.win.isDestroyed()) circle.win.destroy()
    circle.win = null
  }
}

// ── Boot ───────────────────────────────────────────────────────────────────
const timeout = setTimeout(() => {
  report.errors.push({ kind: 'harness-timeout' })
  finish(2)
}, 240000)

let finished = false
function finish(code) {
  if (finished) return
  finished = true
  clearTimeout(timeout)
  report.finishedAt = new Date().toISOString()
  report.passed = report.checks.filter((c) => c.pass).length
  report.failed = report.checks.filter((c) => !c.pass).length
  fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2))
  log(`DONE passed=${report.passed} failed=${report.failed} errors=${report.errors.length}`)
  if (report.failed > 0 || report.errors.length > 0) log('FAILED CHECKS', JSON.stringify(report.checks.filter((c) => !c.pass), null, 2))
  for (const win of BrowserWindow.getAllWindows()) {
    try { win.destroy() } catch {}
  }
  app.exit(code ?? (report.failed > 0 || report.errors.length > 0 ? 1 : 0))
}

app.whenReady().then(async () => {
  registerIpc()
  try {
    if (!SKIP.has('floating')) await phaseFloating()
    if (!SKIP.has('frame')) await phaseFrame()
    if (!SKIP.has('guide')) await phaseGuide()
    if (!SKIP.has('circle')) await phaseCircle()
  } catch (error) {
    report.errors.push({ kind: 'exception', message: error && error.message, stack: error && error.stack })
    log('EXCEPTION', error && error.stack || String(error))
  }
  finish()
}).catch((error) => {
  report.errors.push({ kind: 'boot', message: String(error), stack: error && error.stack })
  log('BOOT-ERROR', String(error))
  finish(2)
})

app.on('window-all-closed', () => {
  // Keep running until finish() is called explicitly.
})
