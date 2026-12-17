/**
 * Circle-to-Ask fullscreen overlay page (browser ES module).
 *
 * 0.9.2 — "circle what you mean": the closed stroke is auto-snapped to a shape
 * ('rect' rounded rectangle / 'ellipse' / 'free' smoothed hand-drawn outline).
 * With the global-Alt gesture a valid release enters `adjust`: corner handles,
 * shape pills (手绘 / 椭圆 / 矩形) and ✓ confirm. Releasing Alt while adjusting
 * confirms the current shape immediately. The camera-button flow (no Alt)
 * confirms directly on pointerup through the short settle pulse.
 *
 * Rendering: one transparent canvas rebuilt at most once per animation frame.
 *   1. fill the viewport with the 35% navy curtain
 *   2. destination-out: melt a soft hole along the live stroke; for a closed
 *      shape melt the whole interior so the real screen underneath shows
 *   3. source-over: 2.5px ice-blue gradient stroke, glow, icy core and a short
 *      fading comet tail ending in a bright bead under the pen tip
 * Geometry (thresholds, snapping, outline sampling, adjust resize, session
 * rules) lives in src/circle-geometry.ts and is imported from the built
 * lib bundle, so overlay and helper main share the exact same rules.
 */

import {
  CIRCLE_LIMITS,
  CIRCLE_SHAPE_LIMITS,
  circleBounds,
  classifyCircleShape,
  finalizeCircle,
  freehandPolygon,
  normalizePolygon,
  resizeRectFromCorner,
  shapePolygon,
  shouldAutoCloseByProximity,
  shouldAutoCloseOnDwell,
} from '../lib/circle-geometry.js'

const api = window.dshSkydiveCircle

/* Motion + paint parameters (pixels are CSS/DIP). */
const CONFIRM_MS = 190
const ENTER_MS = 140
const DIM_ALPHA = 0.35
const STROKE_WIDTH = 2.5
const GLOW_BLUR = 13
const MELT_WIDE = 46
const MELT_MID = 24
const MELT_CORE = 10
const COMET_TAIL_PX = 132
const TOAST_MS = 1600
const SHAPES = ['free', 'ellipse', 'rect']
const HANDLE_CORNERS = ['nw', 'ne', 'se', 'sw']
const STROKE_STOPS = [
  [0, '#a4f0ff'],
  [0.2, '#6bd8ff'],
  [0.5, '#45a8ff'],
  [0.78, '#3f82ff'],
  [1, '#7ad8ff'],
]

const COPY = {
  zh: {
    idle: '按住左键拖一圈 · 松手进入微调 · Esc 取消',
    drawing: '按住左键拖一圈 · 回到起点或稍作停顿自动闭合',
    adjust: '拖动角点/切换形状微调 · Enter 或松开 Alt 立即确认 · Esc 取消',
    confirm: '已圈住 · 直接说或输入指令发送',
    sent: '已圈住 · 直接说或输入指令发送',
    tooSmall: '再画大一点',
    shapeFree: '手绘',
    shapeEllipse: '椭圆',
    shapeRect: '矩形',
    shapesLabel: '形状',
    adjustLabel: '调整圈选形状',
    confirmLabel: '确认圈选形状',
    confirmText: '确认',
    handles: { nw: '调整左上角', ne: '调整右上角', se: '调整右下角', sw: '调整左下角' },
  },
  en: {
    idle: 'Drag to circle · release to refine · Esc cancels',
    drawing: 'Press and drag to circle · return to the start or pause to close',
    adjust: 'Drag corners or switch shape · Enter or release Alt to confirm · Esc cancels',
    confirm: 'Circled · speak now or type a command',
    sent: 'Circled · speak now or type a command',
    tooSmall: 'Draw a bigger loop',
    shapeFree: 'Freehand',
    shapeEllipse: 'Ellipse',
    shapeRect: 'Rectangle',
    shapesLabel: 'Shape',
    adjustLabel: 'Adjust selection shape',
    confirmLabel: 'Confirm selection shape',
    confirmText: 'Confirm',
    handles: { nw: 'Resize top-left corner', ne: 'Resize top-right corner', se: 'Resize bottom-right corner', sw: 'Resize bottom-left corner' },
  },
}

const root = document.documentElement
const canvas = document.querySelector('#stage')
const ctx = canvas !== null && typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null
const crosshair = document.querySelector('#crosshair')
const badge = document.querySelector('#size-badge')
const badgeText = document.querySelector('#size-badge-text')
const hint = document.querySelector('#hint')
const hintText = document.querySelector('#hint-text')
const toast = document.querySelector('#toast')
const adjustLayer = document.querySelector('#adjust-layer')
const adjustBar = document.querySelector('#adjust-bar')
const shapePills = [...document.querySelectorAll('.shape-pill')]
const adjustConfirm = document.querySelector('#adjust-confirm')
const adjustConfirmLabel = document.querySelector('#adjust-confirm-label')
const handles = [...document.querySelectorAll('.corner-handle')]

const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
let reduced = reducedMotionQuery.matches === true

/** hidden → idle (armed, waiting) → drawing → adjust → confirming → sent. */
let state = 'hidden'
let locale = (root.lang || navigator.language || 'zh').toLowerCase().startsWith('en') ? 'en' : 'zh'
let display = { x: 0, y: 0, width: 1, height: 1, scale: 1 }
let viewport = { width: Math.max(1, window.innerWidth || 1), height: Math.max(1, window.innerHeight || 1) }
let dpr = 1
let points = []
let activePointerId
let captured = false
/** True for rounds opened by the global Alt gesture: release enters adjust and Alt-up commits. */
let roundAlt = false
/** Camera-button / no-Alt direct confirm or explicit confirm settle animation. */
let confirm = null
/** Active adjust model: { shape, rect (local integer DIP), freeNorm, polygon }. */
let adjust = null
/** Auto-closed preview while the mouse button is still down (still state 'drawing'). */
let autoClosed = null
/** Active corner-handle drag inside adjust. */
let resizing = null
let resizeCapture = null
let lastMoveAt = 0
let dwellTimer
let toastTimer
let frame = 0
let enterStart = 0
let hadFocus = false

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), Math.max(min, max))
}

function copy() {
  return COPY[locale] ?? COPY.zh
}

function viewportRect() {
  return { x: 0, y: 0, width: viewport.width, height: viewport.height }
}

function setLocale(next) {
  if (next !== 'zh' && next !== 'en') return
  locale = next
  root.lang = next
  document.body.dataset.locale = next
  applyHint()
  refreshAdjustLabels()
  if (toast !== null && !toast.hidden) toast.textContent = copy().tooSmall
}

function applyHint() {
  if (hintText === null) return
  let text
  if (state === 'adjust') text = copy().adjust
  else if (state === 'confirming' || state === 'sent') text = copy().confirm
  else if (state === 'drawing') text = copy().drawing
  else text = copy().idle
  if (hintText.textContent !== text) hintText.textContent = text
}

function refreshAdjustLabels() {
  const words = copy()
  if (adjustBar !== null) {
    adjustBar.setAttribute('aria-label', words.adjustLabel)
    const pills = document.querySelector('#shape-pills')
    if (pills !== null) pills.setAttribute('aria-label', words.shapesLabel)
  }
  if (adjustConfirm !== null) adjustConfirm.setAttribute('aria-label', words.confirmLabel)
  if (adjustConfirmLabel !== null) adjustConfirmLabel.textContent = words.confirmText
  for (const pill of shapePills) {
    const label = pill.querySelector('[data-shape-label]')
    if (label === null) continue
    const text = pill.dataset.shape === 'free' ? words.shapeFree : pill.dataset.shape === 'ellipse' ? words.shapeEllipse : words.shapeRect
    if (label.textContent !== text) label.textContent = text
  }
  for (const handle of handles) {
    const corner = handle.dataset.corner
    const label = corner === undefined ? undefined : words.handles[corner]
    if (typeof label === 'string') handle.setAttribute('aria-label', label)
  }
}

function setState(next) {
  state = next
  document.body.dataset.state = next
  applyHint()
}

function invalidate() {
  if (frame !== 0) return
  frame = requestAnimationFrame(tick)
}

/* ── Sizing: CSS pixels stay DIP, the backing store follows DPR / display scale ── */

function resizeCanvas() {
  viewport = {
    width: Math.max(1, window.innerWidth || display.width || 1),
    height: Math.max(1, window.innerHeight || display.height || 1),
  }
  // The helper main sends the scale factor of the display the overlay covers.
  // Prefer whichever of the window DPR and that display scale is larger so the
  // backing store stays sharp even when an offscreen/remote surface reports 1.
  const ratio = Math.max(window.devicePixelRatio || 1, display.scale || 1)
  dpr = Math.max(1, Math.min(4, Number.isFinite(ratio) && ratio > 0 ? ratio : 1))
  if (canvas !== null) {
    canvas.width = Math.max(1, Math.round(viewport.width * dpr))
    canvas.height = Math.max(1, Math.round(viewport.height * dpr))
    canvas.style.width = `${viewport.width}px`
    canvas.style.height = `${viewport.height}px`
  }
  invalidate()
}

/* ── Pointer helpers ──────────────────────────────────────────────────────── */

function localPoint(event) {
  return {
    x: clamp(Number.isFinite(event.clientX) ? event.clientX : 0, 0, viewport.width),
    y: clamp(Number.isFinite(event.clientY) ? event.clientY : 0, 0, viewport.height),
  }
}

function moveCrosshair(point) {
  if (crosshair === null) return
  crosshair.style.transform = `translate3d(${point.x}px, ${point.y}px, 0)`
}

function capturePointer(pointerId) {
  try {
    root.setPointerCapture(pointerId)
    captured = true
  } catch {
    // Synthetic events (visual harness) and already-released pointers have no capture.
    captured = false
  }
}

function releasePointer(pointerId = activePointerId) {
  if (!captured || pointerId === undefined) return
  captured = false
  try {
    root.releasePointerCapture(pointerId)
  } catch {
    // Capture may already be gone with the pointer.
  }
}

function clearDwell() {
  if (dwellTimer !== undefined) {
    clearTimeout(dwellTimer)
    dwellTimer = undefined
  }
}

/** Check for the "pen paused" auto-close exactly when dwellMs has elapsed. */
function scheduleDwellCheck() {
  clearDwell()
  if (state !== 'drawing' || autoClosed !== null) return
  const elapsed = performance.now() - lastMoveAt
  const wait = Math.max(8, CIRCLE_LIMITS.dwellMs - elapsed + 8)
  dwellTimer = setTimeout(() => {
    dwellTimer = undefined
    if (state !== 'drawing' || autoClosed !== null) return
    const idle = performance.now() - lastMoveAt
    if (shouldAutoCloseOnDwell(points, idle)) {
      autoCloseStroke()
      return
    }
    scheduleDwellCheck()
  }, wait)
}

function hideToast() {
  if (toastTimer !== undefined) {
    clearTimeout(toastTimer)
    toastTimer = undefined
  }
  if (toast === null) return
  toast.hidden = true
  toast.classList.remove('is-showing')
}

function showToast(text) {
  if (toast === null) return
  if (toastTimer !== undefined) clearTimeout(toastTimer)
  toast.textContent = text
  toast.hidden = false
  toast.classList.remove('is-showing')
  void toast.offsetWidth
  toast.classList.add('is-showing')
  toastTimer = setTimeout(() => {
    toastTimer = undefined
    toast.hidden = true
    toast.classList.remove('is-showing')
  }, TOAST_MS)
}

function placeBadgeAt(x, y, text) {
  if (badge === null || badgeText === null) return
  if (badgeText.textContent !== text) badgeText.textContent = text
  badge.hidden = false
  const boxWidth = badge.offsetWidth || 86
  const boxHeight = badge.offsetHeight || 28
  const left = clamp(x, 8, Math.max(8, viewport.width - boxWidth - 8))
  const top = clamp(y, 8, Math.max(8, viewport.height - boxHeight - 8))
  badge.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`
}

/** Live W × H badge beside the pen tip while drawing. */
function updateBadge(tip) {
  const bounds = circleBounds(points)
  if (bounds === undefined) {
    if (badge !== null) badge.hidden = true
    return
  }
  const text = `${Math.max(0, Math.round(bounds.width))} × ${Math.max(0, Math.round(bounds.height))}`
  const boxWidth = badge === null ? 86 : badge.offsetWidth || 86
  const boxHeight = badge === null ? 28 : badge.offsetHeight || 28
  let x = tip.x + 20
  let y = tip.y + 22
  if (x + boxWidth > viewport.width - 10) x = tip.x - boxWidth - 16
  if (y + boxHeight > viewport.height - 10) y = tip.y - boxHeight - 16
  placeBadgeAt(x, y, text)
}

/** W × H badge pinned just above the adjust/confirm rectangle. */
function updateRectBadge(rect) {
  if (badge === null || badgeText === null) return
  const text = `${Math.max(0, Math.round(rect.width))} × ${Math.max(0, Math.round(rect.height))}`
  const boxHeight = badge.offsetHeight || 28
  let y = rect.y - boxHeight - 10
  if (y < 8) y = rect.y + 10
  placeBadgeAt(rect.x + 2, y, text)
}

/* ── Shape / snap model ───────────────────────────────────────────────────── */

/** Build the snapped closed model from a finished stroke. undefined = too small. */
function prepareClosed(source) {
  const result = finalizeCircle(source, { display: viewportRect() })
  if (!result.ok) return undefined
  const shape = classifyCircleShape(result.points)
  const rect = { ...result.rect }
  const freePolygon = freehandPolygon(result.points, { maxStep: CIRCLE_SHAPE_LIMITS.polygonStep })
  const freeNorm = freePolygon.length >= 3 ? normalizePolygon(freePolygon) : []
  const closed = { shape, rect, freeNorm, polygon: [] }
  closed.polygon = shapePolygon(closed.shape, closed.rect, { freeNormalized: closed.freeNorm })
  return closed
}

function syncAdjustPolygon() {
  if (adjust === null) return
  adjust.polygon = shapePolygon(adjust.shape, adjust.rect, { freeNormalized: adjust.freeNorm })
}

function hideAdjustUi() {
  if (resizeCapture !== null) {
    try {
      resizeCapture.releasePointerCapture(resizing?.pointerId)
    } catch {
      // Capture may already be gone.
    }
    resizeCapture = null
  }
  resizing = null
  if (adjustLayer !== null) adjustLayer.hidden = true
  document.body.classList.remove('is-resizing')
  for (const handle of handles) handle.classList.remove('is-dragging')
}

function refreshAdjustUi() {
  if (state !== 'adjust' || adjust === null) {
    hideAdjustUi()
    return
  }
  if (adjustLayer !== null) adjustLayer.hidden = false
  for (const handle of handles) {
    const corner = handle.dataset.corner
    const x = corner === 'nw' || corner === 'sw' ? adjust.rect.x : adjust.rect.x + adjust.rect.width
    const y = corner === 'nw' || corner === 'ne' ? adjust.rect.y : adjust.rect.y + adjust.rect.height
    handle.style.left = `${x}px`
    handle.style.top = `${y}px`
    handle.classList.toggle('is-dragging', resizing !== null && resizing.corner === corner)
  }
  document.body.classList.toggle('is-resizing', resizing !== null)
  for (const pill of shapePills) {
    pill.setAttribute('aria-pressed', String(pill.dataset.shape === adjust.shape))
  }
  updateRectBadge(adjust.rect)
}

/* ── State transitions ────────────────────────────────────────────────────── */

/** Drop everything and show nothing (window is hidden or about to hide). */
function resetAll() {
  clearDwell()
  hideToast()
  state = 'hidden'
  document.body.dataset.state = 'hidden'
  releasePointer()
  activePointerId = undefined
  hideAdjustUi()
  points = []
  confirm = null
  adjust = null
  autoClosed = null
  enterStart = 0
  if (crosshair !== null) crosshair.classList.remove('is-drawing', 'is-confirming')
  if (badge !== null) badge.hidden = true
  applyHint()
  invalidate()
}

/** Pointer/button aborted mid-stroke: stay armed and let the user draw again. */
function clearStrokeToIdle() {
  clearDwell()
  activePointerId = undefined
  points = []
  confirm = null
  autoClosed = null
  hideAdjustUi()
  setState('idle')
  if (crosshair !== null) crosshair.classList.remove('is-drawing', 'is-confirming')
  if (badge !== null) badge.hidden = true
  invalidate()
}

/** Released too small / too short / too narrow: gentle notice, keep the layer armed. */
function rejectStroke() {
  clearDwell()
  const pointer = activePointerId
  setState('idle')
  releasePointer(pointer)
  activePointerId = undefined
  points = []
  confirm = null
  autoClosed = null
  if (crosshair !== null) crosshair.classList.remove('is-drawing', 'is-confirming')
  if (badge !== null) badge.hidden = true
  api?.phase?.('idle')
  showToast(copy().tooSmall)
  invalidate()
}

/** Esc / right-click / focus loss: exit this round and ask main to hide the layer. */
function cancelRound() {
  if (state === 'confirming' || state === 'sent' || state === 'hidden') return
  resetAll()
  api?.cancel?.()
}

/** The stroke snapped while the button is still down: show the closed preview, wait for release. */
function autoCloseStroke() {
  if (state !== 'drawing' || autoClosed !== null) return
  const closed = prepareClosed(points)
  if (closed === undefined) {
    rejectStroke()
    return
  }
  clearDwell()
  autoClosed = closed
  updateRectBadge(closed.rect)
  invalidate()
}

/**
 * Pointer released on a valid stroke. Alt gesture rounds enter `adjust`; the
 * camera-button flow (no Alt held) confirms directly through the settle pulse.
 */
function releaseClosed(closed) {
  if (roundAlt) {
    enterAdjust(closed)
    return
  }
  beginConfirm(closed)
}

function enterAdjust(closed) {
  if (state !== 'drawing') return
  clearDwell()
  hideToast()
  const pointer = activePointerId
  adjust = {
    shape: closed.shape,
    rect: { ...closed.rect },
    freeNorm: closed.freeNorm,
    polygon: closed.polygon,
  }
  syncAdjustPolygon()
  autoClosed = null
  resizing = null
  setState('adjust')
  if (crosshair !== null) crosshair.classList.remove('is-drawing', 'is-confirming')
  releasePointer(pointer)
  activePointerId = undefined
  refreshAdjustUi()
  api?.phase?.('adjust')
  invalidate()
}

function setAdjustShape(next) {
  if (state !== 'adjust' || adjust === null) return
  if (!SHAPES.includes(next) || adjust.shape === next) return
  adjust.shape = next
  syncAdjustPolygon()
  refreshAdjustUi()
  invalidate()
}

function cycleAdjustShape() {
  if (state !== 'adjust' || adjust === null) return
  const index = SHAPES.indexOf(adjust.shape)
  setAdjustShape(SHAPES[(index + 1) % SHAPES.length])
}

/** Enter / double-click / ✓: freeze the current adjusted shape and run the settle pulse. */
function confirmFromAdjust() {
  if (state !== 'adjust' || adjust === null) return
  syncAdjustPolygon()
  const closed = {
    shape: adjust.shape,
    rect: { ...adjust.rect },
    freeNorm: adjust.freeNorm,
    polygon: adjust.polygon.map((point) => ({ x: point.x, y: point.y })),
  }
  beginConfirm(closed)
}

/** Alt released while adjusting: confirm the current shape instantly (no settle delay). */
function commitAdjustNow() {
  if (state !== 'adjust' || adjust === null) return
  syncAdjustPolygon()
  const localRect = { ...adjust.rect }
  const polygon = adjust.polygon.map((point) => ({ x: point.x, y: point.y }))
  const shape = adjust.shape
  const screenRect = {
    x: localRect.x + display.x,
    y: localRect.y + display.y,
    width: localRect.width,
    height: localRect.height,
  }
  adjust = null
  hideAdjustUi()
  confirm = { polygon, localRect, screenRect, shape, start: 0 }
  setState('sent')
  if (crosshair !== null) {
    crosshair.classList.remove('is-drawing')
    crosshair.classList.add('is-confirming')
  }
  if (badge !== null) badge.hidden = true
  api?.complete?.({ rect: screenRect, polygon, shape })
  invalidate()
}

/** Camera direct confirm or explicit adjust confirm: start the ≤190ms settle pulse. */
function beginConfirm(closed) {
  if (closed === null || closed === undefined) return
  clearDwell()
  hideToast()
  const pointer = activePointerId
  const polygon = closed.polygon.map((point) => ({ x: point.x, y: point.y }))
  const localRect = { ...closed.rect }
  const screenRect = {
    x: localRect.x + display.x,
    y: localRect.y + display.y,
    width: localRect.width,
    height: localRect.height,
  }
  adjust = null
  autoClosed = null
  hideAdjustUi()
  updateRectBadge(localRect)
  confirm = { polygon, localRect, screenRect, shape: closed.shape, start: performance.now() }
  setState('confirming')
  if (crosshair !== null) {
    crosshair.classList.remove('is-drawing')
    crosshair.classList.add('is-confirming')
  }
  releasePointer(pointer)
  activePointerId = undefined
  api?.phase?.('confirming')
  invalidate()
}

/** Called once the settle animation reaches its end: report rect + polygon + shape. */
function finishConfirm() {
  if (state !== 'confirming' || confirm === null) return
  setState('sent')
  if (badge !== null) badge.hidden = true
  api?.complete?.({ rect: confirm.screenRect, polygon: confirm.polygon, shape: confirm.shape })
}

/* ── Adjust controls (handles, pills, confirm, double-click, keys) ────────── */

function endResize(pointerId) {
  const handle = resizeCapture
  resizeCapture = null
  resizing = null
  if (handle !== null) {
    try {
      handle.releasePointerCapture(pointerId)
    } catch {
      // Synthetic pointers have no capture.
    }
  }
  if (state === 'adjust') refreshAdjustUi()
}

for (const handle of handles) {
  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || state !== 'adjust' || adjust === null) return
    const corner = handle.dataset.corner
    if (!HANDLE_CORNERS.includes(corner)) return
    event.preventDefault()
    event.stopPropagation()
    resizing = { corner, pointerId: event.pointerId }
    resizeCapture = handle
    try {
      handle.setPointerCapture(event.pointerId)
    } catch {
      // Synthetic events (visual harness) cannot be captured.
    }
    refreshAdjustUi()
  })
}

for (const pill of shapePills) {
  pill.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    if (pill.dataset.shape !== undefined) setAdjustShape(pill.dataset.shape)
  })
}

adjustConfirm?.addEventListener('click', (event) => {
  event.preventDefault()
  event.stopPropagation()
  confirmFromAdjust()
})

window.addEventListener('dblclick', (event) => {
  if (state !== 'adjust') return
  const target = event.target
  if (target instanceof Element && target.closest('.corner-handle, #adjust-bar') !== null) return
  event.preventDefault()
  confirmFromAdjust()
})

/* ── Pointer / keyboard listeners ─────────────────────────────────────────── */

window.addEventListener('pointerdown', (event) => {
  if (event.button === 2) {
    event.preventDefault()
    cancelRound()
    return
  }
  if (event.button !== 0) return
  if (state !== 'idle') return
  event.preventDefault()
  hideToast()
  activePointerId = event.pointerId
  captured = false
  capturePointer(event.pointerId)
  const point = localPoint(event)
  points = [point]
  confirm = null
  autoClosed = null
  adjust = null
  lastMoveAt = performance.now()
  moveCrosshair(point)
  setState('drawing')
  if (crosshair !== null) {
    crosshair.classList.remove('is-confirming')
    crosshair.classList.add('is-drawing')
  }
  if (badge !== null) badge.hidden = true
  api?.phase?.('drawing')
  scheduleDwellCheck()
  invalidate()
})

window.addEventListener('pointermove', (event) => {
  if (resizing !== null && event.pointerId === resizing.pointerId) {
    if (state !== 'adjust' || adjust === null) return
    event.preventDefault()
    const next = resizeRectFromCorner(adjust.rect, resizing.corner, localPoint(event), {
      minSize: CIRCLE_SHAPE_LIMITS.adjustMinSide,
      bounds: viewportRect(),
    })
    if (next.x !== adjust.rect.x || next.y !== adjust.rect.y || next.width !== adjust.rect.width || next.height !== adjust.rect.height) {
      adjust.rect = next
      syncAdjustPolygon()
      refreshAdjustUi()
      invalidate()
    }
    return
  }
  if (state === 'drawing' && event.pointerId === activePointerId) {
    if (autoClosed !== null) return
    const point = localPoint(event)
    moveCrosshair(point)
    const last = points[points.length - 1]
    if (last !== undefined && Math.hypot(point.x - last.x, point.y - last.y) >= CIRCLE_LIMITS.minPointDistance) {
      points.push(point)
      lastMoveAt = performance.now()
      scheduleDwellCheck()
      updateBadge(point)
      if (shouldAutoCloseByProximity(points)) {
        autoCloseStroke()
        return
      }
      invalidate()
    }
    return
  }
  if (state === 'idle') moveCrosshair(localPoint(event))
})

window.addEventListener('pointerup', (event) => {
  if (resizing !== null && event.pointerId === resizing.pointerId) {
    endResize(event.pointerId)
    return
  }
  if (event.button !== 0) return
  if (state !== 'drawing' || event.pointerId !== activePointerId) return
  event.preventDefault()
  if (autoClosed !== null) {
    const closed = autoClosed
    autoClosed = null
    releaseClosed(closed)
    return
  }
  const point = localPoint(event)
  const last = points[points.length - 1]
  if (last === undefined || point.x !== last.x || point.y !== last.y) points.push(point)
  moveCrosshair(point)
  updateBadge(point)
  const closed = prepareClosed(points)
  if (closed === undefined) {
    rejectStroke()
    return
  }
  releaseClosed(closed)
})

window.addEventListener('pointercancel', (event) => {
  if (resizing !== null && event.pointerId === resizing.pointerId) {
    endResize(event.pointerId)
    return
  }
  if (state === 'drawing') clearStrokeToIdle()
})

root.addEventListener('lostpointercapture', (event) => {
  if (state === 'drawing' && event.pointerId === activePointerId) {
    captured = false
    clearStrokeToIdle()
  }
})

window.addEventListener('contextmenu', (event) => {
  event.preventDefault()
  cancelRound()
})

window.addEventListener('keydown', (event) => {
  if (state === 'adjust') {
    if (event.key === 'Escape' || event.key === 'Esc') {
      event.preventDefault()
      cancelRound()
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      if (event.repeat !== true) confirmFromAdjust()
      return
    }
    if (event.key === '1') {
      event.preventDefault()
      setAdjustShape('free')
      return
    }
    if (event.key === '2') {
      event.preventDefault()
      setAdjustShape('ellipse')
      return
    }
    if (event.key === '3') {
      event.preventDefault()
      setAdjustShape('rect')
      return
    }
    if (event.key === 'Tab') {
      event.preventDefault()
      cycleAdjustShape()
    }
    return
  }
  if (event.key !== 'Escape' && event.key !== 'Esc') return
  event.preventDefault()
  cancelRound()
})

window.addEventListener('focus', () => { hadFocus = true })
window.addEventListener('blur', () => {
  const wasFocused = hadFocus
  hadFocus = false
  if (!wasFocused) return
  // A real focus loss (Alt+Tab, another app stealing focus) must never leave a dim
  // layer behind. A confirming/sent stroke is already past confirmation and is kept.
  if (state === 'idle' || state === 'drawing' || state === 'adjust') cancelRound()
})

window.addEventListener('resize', resizeCanvas)

const onReducedMotionChange = (event) => {
  reduced = event.matches === true
  if (state === 'confirming') invalidate()
}
if (typeof reducedMotionQuery.addEventListener === 'function') {
  reducedMotionQuery.addEventListener('change', onReducedMotionChange)
} else if (typeof reducedMotionQuery.addListener === 'function') {
  reducedMotionQuery.addListener(onReducedMotionChange)
}

/* ── Main → overlay ───────────────────────────────────────────────────────── */

api?.onArm?.((payload) => {
  if (payload === null || typeof payload !== 'object') return
  // A held Alt / repeated arm must never reset a stroke or an adjustment box.
  if (state === 'drawing' || state === 'adjust' || state === 'confirming') return
  const next = payload.display
  if (next !== null && typeof next === 'object'
    && [next.x, next.y, next.width, next.height, next.scale].every((value) => typeof value === 'number' && Number.isFinite(value))
    && next.width > 0 && next.height > 0 && next.scale > 0) {
    display = { x: next.x, y: next.y, width: next.width, height: next.height, scale: next.scale }
  }
  if (payload.locale === 'zh' || payload.locale === 'en') setLocale(payload.locale)
  roundAlt = payload.alt === true
  clearDwell()
  hideToast()
  releasePointer()
  activePointerId = undefined
  hideAdjustUi()
  points = []
  confirm = null
  adjust = null
  autoClosed = null
  hadFocus = false
  if (crosshair !== null) crosshair.classList.remove('is-drawing', 'is-confirming')
  if (badge !== null) badge.hidden = true
  resizeCanvas()
  setState('idle')
  const cursor = payload.cursor
  const start = cursor !== null && typeof cursor === 'object' && Number.isFinite(cursor.x) && Number.isFinite(cursor.y)
    ? { x: clamp(cursor.x, 0, viewport.width), y: clamp(cursor.y, 0, viewport.height) }
    : { x: viewport.width / 2, y: viewport.height / 2 }
  moveCrosshair(start)
  enterStart = reduced ? 0 : performance.now()
  invalidate()
})

api?.onDisarm?.(() => { resetAll() })

api?.onCommit?.(() => {
  if (state === 'adjust') commitAdjustNow()
})

api?.onAppearance?.((payload) => {
  if (payload !== null && typeof payload === 'object' && (payload.locale === 'zh' || payload.locale === 'en')) {
    setLocale(payload.locale)
  }
})

/* ── Canvas painting ──────────────────────────────────────────────────────── */

function iceGradient(rect) {
  const fallback = { x: 0, y: 0, width: viewport.width, height: viewport.height }
  const box = rect !== undefined && rect.width + rect.height > 0 ? rect : fallback
  const gradient = ctx.createLinearGradient(box.x, box.y, box.x + box.width, box.y + box.height)
  for (const [offset, color] of STROKE_STOPS) gradient.addColorStop(offset, color)
  return gradient
}

/** Smooth open polyline through the live samples (quadratic midpoint smoothing). */
function traceOpen(pts) {
  ctx.beginPath()
  ctx.moveTo(pts[0].x, pts[0].y)
  if (pts.length === 1) return
  if (pts.length === 2) {
    ctx.lineTo(pts[1].x, pts[1].y)
    return
  }
  for (let index = 1; index < pts.length - 1; index += 1) {
    const current = pts[index]
    const next = pts[index + 1]
    ctx.quadraticCurveTo(current.x, current.y, (current.x + next.x) / 2, (current.y + next.y) / 2)
  }
  const last = pts[pts.length - 1]
  ctx.lineTo(last.x, last.y)
}

/** Closed snapped outline from circle-geometry (dense polygon vertices). */
function tracePolygon(polygon) {
  ctx.beginPath()
  ctx.moveTo(polygon[0].x, polygon[0].y)
  for (let index = 1; index < polygon.length; index += 1) ctx.lineTo(polygon[index].x, polygon[index].y)
  ctx.closePath()
}

function meltAlong(pts) {
  ctx.save()
  ctx.globalCompositeOperation = 'destination-out'
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  traceOpen(pts)
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.38)'
  ctx.lineWidth = MELT_WIDE
  ctx.stroke()
  traceOpen(pts)
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.96)'
  ctx.lineWidth = MELT_MID
  ctx.stroke()
  traceOpen(pts)
  ctx.strokeStyle = 'rgba(0, 0, 0, 1)'
  ctx.lineWidth = MELT_CORE
  ctx.stroke()
  ctx.restore()
}

function tailSuffix(pts, maxLength) {
  if (pts.length < 2) return []
  let total = 0
  let start = pts.length - 1
  while (start > 0 && total < maxLength) {
    const a = pts[start - 1]
    const b = pts[start]
    total += Math.hypot(b.x - a.x, b.y - a.y)
    start -= 1
  }
  return pts.slice(start)
}

function paintOpenStroke(pts) {
  const bounds = circleBounds(pts)
  const gradient = iceGradient(bounds)
  ctx.save()
  ctx.globalCompositeOperation = 'source-over'
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  if (pts.length >= 2) {
    // Soft ice-blue bloom under the line (does not change the 2.5px stroke width).
    ctx.save()
    ctx.shadowColor = 'rgba(70, 184, 255, 0.85)'
    ctx.shadowBlur = GLOW_BLUR
    ctx.strokeStyle = gradient
    ctx.lineWidth = STROKE_WIDTH
    traceOpen(pts)
    ctx.stroke()
    ctx.restore()
    // The 2.5px gradient line itself.
    ctx.strokeStyle = gradient
    ctx.lineWidth = STROKE_WIDTH
    traceOpen(pts)
    ctx.stroke()
    // Thin icy core inside the line.
    ctx.strokeStyle = 'rgba(236, 251, 255, 0.7)'
    ctx.lineWidth = 1
    traceOpen(pts)
    ctx.stroke()
  } else if (pts.length === 1) {
    ctx.fillStyle = '#c4f2ff'
    ctx.shadowColor = 'rgba(86, 196, 255, 0.9)'
    ctx.shadowBlur = GLOW_BLUR
    ctx.beginPath()
    ctx.arc(pts[0].x, pts[0].y, 2.2, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.restore()
}

/** Short comet tail: faint at the far end, brighter and thicker toward the pen tip. */
function paintCometTail(pts) {
  const tail = tailSuffix(pts, COMET_TAIL_PX)
  if (tail.length < 2) return
  ctx.save()
  ctx.globalCompositeOperation = 'source-over'
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  const segments = tail.length - 1
  for (let index = 1; index < tail.length; index += 1) {
    const t = index / segments
    const alpha = Math.pow(t, 1.8) * 0.9
    ctx.beginPath()
    ctx.moveTo(tail[index - 1].x, tail[index - 1].y)
    ctx.lineTo(tail[index].x, tail[index].y)
    ctx.lineWidth = 0.9 + 2.4 * t
    ctx.strokeStyle = `rgba(170, 236, 255, ${alpha.toFixed(3)})`
    ctx.shadowColor = 'rgba(92, 200, 255, 0.9)'
    ctx.shadowBlur = 4 + 12 * t
    ctx.stroke()
  }
  const head = tail[tail.length - 1]
  ctx.shadowColor = 'rgba(124, 222, 255, 0.95)'
  ctx.shadowBlur = 14
  ctx.fillStyle = 'rgba(238, 251, 255, 0.96)'
  ctx.beginPath()
  ctx.arc(head.x, head.y, 2.1, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()
}

function paintDrawing() {
  if (points.length === 0) return
  if (points.length >= 2) meltAlong(points)
  paintOpenStroke(points)
  paintCometTail(points)
}

/** Fully melted interior + crisp ice-blue outline for a snapped closed shape. */
function paintClosedSettled(polygon, rect) {
  if (polygon === undefined || polygon === null || polygon.length < 3) return
  ctx.save()
  ctx.globalCompositeOperation = 'destination-out'
  ctx.lineJoin = 'round'
  tracePolygon(polygon)
  ctx.fillStyle = 'rgba(0, 0, 0, 1)'
  ctx.fill()
  ctx.strokeStyle = 'rgba(0, 0, 0, 1)'
  ctx.lineWidth = MELT_MID
  ctx.stroke()
  ctx.restore()

  const gradient = iceGradient(rect)
  ctx.save()
  ctx.globalCompositeOperation = 'source-over'
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.shadowColor = 'rgba(70, 184, 255, 0.9)'
  ctx.shadowBlur = GLOW_BLUR
  ctx.strokeStyle = gradient
  ctx.lineWidth = STROKE_WIDTH
  tracePolygon(polygon)
  ctx.stroke()
  ctx.shadowBlur = 0
  ctx.strokeStyle = 'rgba(238, 251, 255, 0.55)'
  ctx.lineWidth = 1
  tracePolygon(polygon)
  ctx.stroke()
  ctx.restore()
}

/**
 * Confirm/sent frame. `ease` runs 0→1 over CONFIRM_MS: the curtain inside the
 * snapped outline melts away, an ice halo expands and fades, the outline pulses
 * slightly wider/brighter and then settles back to 2.5px.
 */
function paintConfirmFrame(data, ease, progress) {
  if (data === null || data.polygon === undefined || data.polygon.length < 3) return
  const polygon = data.polygon
  const pulse = Math.sin(Math.PI * progress)

  ctx.save()
  ctx.globalCompositeOperation = 'destination-out'
  ctx.lineJoin = 'round'
  tracePolygon(polygon)
  ctx.fillStyle = `rgba(0, 0, 0, ${ease.toFixed(4)})`
  ctx.fill()
  ctx.strokeStyle = `rgba(0, 0, 0, ${Math.min(1, 0.4 + 0.6 * ease).toFixed(4)})`
  ctx.lineWidth = MELT_MID
  ctx.stroke()
  ctx.restore()

  ctx.save()
  ctx.globalCompositeOperation = 'source-over'
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.strokeStyle = `rgba(142, 232, 255, ${((1 - progress) * 0.42).toFixed(4)})`
  ctx.lineWidth = STROKE_WIDTH + 9 * progress
  tracePolygon(polygon)
  ctx.stroke()

  const gradient = iceGradient(data.localRect)
  ctx.shadowColor = 'rgba(70, 184, 255, 0.9)'
  ctx.shadowBlur = GLOW_BLUR + 18 * pulse
  ctx.strokeStyle = gradient
  ctx.lineWidth = STROKE_WIDTH + 1.5 * pulse
  tracePolygon(polygon)
  ctx.stroke()

  ctx.shadowBlur = 0
  ctx.strokeStyle = `rgba(238, 251, 255, ${(0.55 + 0.35 * (1 - progress)).toFixed(4)})`
  ctx.lineWidth = 1
  tracePolygon(polygon)
  ctx.stroke()
  ctx.restore()
}

function easeOutCubic(value) {
  return 1 - Math.pow(1 - value, 3)
}

function tick(now) {
  frame = 0
  const again = paint(now)
  if (again) invalidate()
}

function paint(now) {
  if (ctx === null) return false
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, viewport.width, viewport.height)
  if (state === 'hidden') return false

  let curtain = DIM_ALPHA
  let entering = false
  if (enterStart > 0) {
    const progress = reduced ? 1 : Math.min(1, Math.max(0, (now - enterStart) / ENTER_MS))
    curtain *= easeOutCubic(progress)
    if (progress < 1) entering = true
    else enterStart = 0
  }
  ctx.fillStyle = `rgba(4, 9, 20, ${curtain.toFixed(4)})`
  ctx.fillRect(0, 0, viewport.width, viewport.height)

  if (state === 'idle') return entering
  if (state === 'drawing') {
    if (autoClosed !== null) paintClosedSettled(autoClosed.polygon, autoClosed.rect)
    else paintDrawing()
    return entering
  }
  if (state === 'adjust') {
    if (adjust !== null) paintClosedSettled(adjust.polygon, adjust.rect)
    return entering
  }
  if (state === 'sent') {
    if (confirm !== null) paintConfirmFrame(confirm, 1, 1)
    return entering
  }
  if (confirm === null) return entering
  const progress = reduced ? 1 : Math.min(1, Math.max(0, (now - confirm.start) / CONFIRM_MS))
  paintConfirmFrame(confirm, easeOutCubic(progress), progress)
  if (progress >= 1) {
    finishConfirm()
    return entering
  }
  return true
}

/* ── Read-only snapshot for the visual harness (no input authority) ───────── */

window.__skydiveCircleDebug = {
  snapshot() {
    const active = adjust !== null ? adjust : autoClosed !== null ? autoClosed : null
    const polygon = confirm !== null ? confirm.polygon : active !== null ? active.polygon : []
    const shape = confirm !== null ? confirm.shape : active !== null ? active.shape : null
    const localRect = adjust !== null ? adjust.rect : autoClosed !== null ? autoClosed.rect : confirm !== null ? confirm.localRect : null
    const screenRect = localRect === null ? undefined : adjust !== null || autoClosed !== null
      ? { x: localRect.x + display.x, y: localRect.y + display.y, width: localRect.width, height: localRect.height }
      : { ...confirm.screenRect }
    return {
      state,
      locale,
      display: { ...display },
      viewport: { ...viewport },
      dpr,
      points: points.length,
      strokeWidth: STROKE_WIDTH,
      dimAlpha: DIM_ALPHA,
      confirmMs: CONFIRM_MS,
      enterMs: ENTER_MS,
      meltWide: MELT_WIDE,
      meltCore: MELT_CORE,
      cometTailPx: COMET_TAIL_PX,
      reducedMotion: reduced,
      rect: screenRect,
      localRect: localRect === null ? undefined : { ...localRect },
      curves: polygon.length,
      polygon: polygon.length,
      shape,
      closedPreview: autoClosed !== null,
      resizing: resizing === null ? null : resizing.corner,
      roundAlt,
      badge: badgeText === null ? '' : badgeText.textContent,
      toast: toast !== null && !toast.hidden ? toast.textContent : '',
      hint: hintText === null ? '' : hintText.textContent,
    }
  },
}

// Start hidden: main sends `skydive:circle-arm` with display/cursor/alt right before showing.
refreshAdjustLabels()
setLocale(locale)
document.body.dataset.state = 'hidden'
