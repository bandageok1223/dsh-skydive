/**
 * Skydive guide annotation renderer.
 *
 * Host `annotation` items carry ratios in 0–1000 of the primary display's work
 * area: x relative to its width, y relative to its height. A circle's `radius`
 * is scaled by the shorter work-area side so circles stay circles. This module
 * has no imports and no module-level DOM access, so the shared math can be
 * unit-tested under Node with a tiny fake DOM.
 */

export const GUIDE_COORD_MAX = 1000
export const GUIDE_SVG_NS = 'http://www.w3.org/2000/svg'
const MAX_ITEMS = 64
const LABEL_MAX_WIDTH = 320

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), Math.max(min, max))
}

/** 0–1000 ratio → pixels along one axis (extent = that axis' length). */
export function guidePoint(value, extent) {
  const ratio = finite(value) ? clamp(value, 0, GUIDE_COORD_MAX) : 0
  return (ratio / GUIDE_COORD_MAX) * extent
}

/** Circle radius ratio → pixels, relative to the shorter work-area side. */
export function guideRadius(value, width, height) {
  const ratio = finite(value) ? Math.max(0, value) : 0
  return (ratio / GUIDE_COORD_MAX) * Math.min(width, height)
}

function labelText(item, key) {
  const value = item[key]
  if (typeof value !== 'string') return ''
  const text = value.trim()
  return text === '' ? '' : text.slice(0, 160)
}

function addLabel(doc, labels, text, x, y, width, height, centered) {
  const node = doc.createElement('div')
  node.className = 'guide-label'
  node.textContent = text
  labels.appendChild(node)
  const measured = typeof node.offsetWidth === 'number' && node.offsetWidth > 0 ? node.offsetWidth : Math.min(LABEL_MAX_WIDTH, text.length * 14 + 24)
  const measuredHeight = typeof node.offsetHeight === 'number' && node.offsetHeight > 0 ? node.offsetHeight : 30
  const left = clamp(centered ? x - measured / 2 : x, 8, Math.max(8, width - measured - 8))
  const top = clamp(y, 8, Math.max(8, height - measuredHeight - 8))
  node.style.left = `${Math.round(left)}px`
  node.style.top = `${Math.round(top)}px`
  return node
}

function svgEl(doc, name, attributes) {
  const node = doc.createElementNS(GUIDE_SVG_NS, name)
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value))
  return node
}

/**
 * Draw every valid item into `shapeLayer` (SVG) and `labels` (HTML). Returns
 * how many items produced a shape or label; zero means nothing to show.
 */
export function renderAnnotation(items, width, height, layers) {
  const { shapeLayer, labels } = layers
  shapeLayer.replaceChildren()
  labels.replaceChildren()
  if (!Array.isArray(items) || !(width > 0) || !(height > 0)) return { count: 0 }
  const doc = shapeLayer.ownerDocument
  let count = 0

  for (const item of items.slice(0, MAX_ITEMS)) {
    if (item === null || typeof item !== 'object') continue
    try {
      if (item.kind === 'circle') {
        const cx = guidePoint(item.x, width)
        const cy = guidePoint(item.y, height)
        const r = Math.max(6, guideRadius(item.radius, width, height))
        shapeLayer.appendChild(svgEl(doc, 'circle', { cx, cy, r, class: 'guide-shape' }))
        count += 1
        const text = labelText(item, 'label')
        if (text !== '') addLabel(doc, labels, text, cx, cy - r - 38, width, height, true)
      } else if (item.kind === 'rect') {
        const x1 = guidePoint(item.x, width)
        const y1 = guidePoint(item.y, height)
        const x2 = guidePoint(item.x + (finite(item.w) ? item.w : 0), width)
        const y2 = guidePoint(item.y + (finite(item.h) ? item.h : 0), height)
        const x = Math.min(x1, x2)
        const y = Math.min(y1, y2)
        const w = Math.max(2, Math.abs(x2 - x1))
        const h = Math.max(2, Math.abs(y2 - y1))
        shapeLayer.appendChild(svgEl(doc, 'rect', { x, y, width: w, height: h, rx: 12, ry: 12, class: 'guide-shape' }))
        count += 1
        const text = labelText(item, 'label')
        if (text !== '') addLabel(doc, labels, text, x, y - 38, width, height, false)
      } else if (item.kind === 'arrow') {
        const x1 = guidePoint(item.fromX, width)
        const y1 = guidePoint(item.fromY, height)
        const x2 = guidePoint(item.toX, width)
        const y2 = guidePoint(item.toY, height)
        if (Math.hypot(x2 - x1, y2 - y1) < 2) continue
        shapeLayer.appendChild(svgEl(doc, 'line', {
          x1, y1, x2, y2,
          class: 'guide-arrow',
          'marker-end': 'url(#guide-arrow-head)',
        }))
        count += 1
      } else if (item.kind === 'label') {
        const text = labelText(item, 'text')
        if (text === '') continue
        const x = guidePoint(item.x, width) + 14
        const y = guidePoint(item.y, height) - 38
        addLabel(doc, labels, text, x, y, width, height, false)
        count += 1
      }
    } catch (error) {
      console.error('dsh-skydive: guide item failed', item, error)
    }
  }
  return { count }
}
