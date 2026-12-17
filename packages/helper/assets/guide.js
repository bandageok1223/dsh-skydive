import { renderAnnotation } from './guide-render.js'

const api = window.skydiveGuide
const stage = document.querySelector('#stage')
const shapeLayer = document.querySelector('#shape-layer')
const labels = document.querySelector('#labels')

const FADE_MS = 320
const DEFAULT_DURATION_MS = 5000
const MAX_DURATION_MS = 60000
const MIN_DURATION_MS = 500

let durationTimer
let fadeTimer

function clearTimers() {
  if (durationTimer !== undefined) {
    clearTimeout(durationTimer)
    durationTimer = undefined
  }
  if (fadeTimer !== undefined) {
    clearTimeout(fadeTimer)
    fadeTimer = undefined
  }
}

function clear() {
  clearTimers()
  stage.classList.remove('visible', 'leaving')
  shapeLayer.replaceChildren()
  labels.replaceChildren()
}

/**
 * Draw one host annotation payload. Items carry 0–1000 ratios of the primary
 * work area; resize is parented by main process, so innerWidth/innerHeight are
 * the work area pixels. Invalid items are skipped individually.
 */
function show(payload) {
  if (payload === null || typeof payload !== 'object') return
  clearTimers()
  const width = window.innerWidth
  const height = window.innerHeight
  const durationMs = typeof payload.durationMs === 'number' && Number.isFinite(payload.durationMs)
    ? Math.min(MAX_DURATION_MS, Math.max(MIN_DURATION_MS, Math.round(payload.durationMs)))
    : DEFAULT_DURATION_MS
  const result = renderAnnotation(payload.items, width, height, { shapeLayer, labels })
  if (result.count === 0) {
    clear()
    return
  }
  stage.classList.remove('leaving')
  stage.classList.add('visible')
  durationTimer = setTimeout(() => {
    durationTimer = undefined
    stage.classList.add('leaving')
    fadeTimer = setTimeout(() => {
      fadeTimer = undefined
      stage.classList.remove('visible', 'leaving')
      shapeLayer.replaceChildren()
      labels.replaceChildren()
    }, FADE_MS)
  }, durationMs)
}

if (typeof api?.onAnnotation === 'function') {
  api.onAnnotation((payload) => { show(payload) })
}
if (typeof api?.onClear === 'function') {
  api.onClear(() => { clear() })
}
