import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildLassoActionMessage,
  CIRCLE_SHAPE_LIMITS,
  CIRCLE_LIMITS,
  CircleGestureSession,
  circleBounds,
  circlePathLength,
  circleRejectReason,
  circleShapeMetrics,
  clampPolygonToRect,
  clampCircleRect,
  clampCircleRectToDisplay,
  classifyCircleShape,
  ellipsePolygon,
  finalizeCircle,
  freehandPolygon,
  mapPolygonToRect,
  normalizePolygon,
  polygonArea,
  readCircleDisplay,
  readCircleGesture,
  readCirclePolygon,
  readCircleRect,
  readCircleShape,
  resolveCircleCompletion,
  resizeRectFromCorner,
  roundCircleRect,
  roundedRectPolygon,
  roundedRectRadius,
  shapePolygon,
  shouldAutoCloseByProximity,
  shouldAutoCloseOnDwell,
  simplifyCirclePoints,
  smoothClosedGeometry,
  smoothClosedSvgPath,
  type CircleDisplay,
  type CirclePoint,
} from '../src/circle-geometry.ts'

/** Circle sampled clockwise from angle 0; sweep < 2π leaves a gap at the end. */
function ring(cx: number, cy: number, radius: number, count = 48, sweep = Math.PI * 2): CirclePoint[] {
  const points: CirclePoint[] = []
  for (let index = 0; index <= count; index += 1) {
    const angle = (index / count) * sweep
    points.push({ x: cx + Math.cos(angle) * radius, y: cy + Math.sin(angle) * radius })
  }
  return points
}

function rectPoints(width: number, height: number, x = 0, y = 0): CirclePoint[] {
  return [
    { x, y },
    { x: x + width * 0.5, y },
    { x: x + width, y },
    { x: x + width, y: y + height * 0.5 },
    { x: x + width, y: y + height },
    { x: x + width * 0.5, y: y + height },
    { x, y: y + height },
    { x, y: y + height * 0.5 },
    { x, y: y + 1 },
  ]
}

describe('circle thresholds and measurements', () => {
  it('uses the documented Circle-to-Ask constants', () => {
    assert.deepEqual({ ...CIRCLE_LIMITS }, {
      closeDistance: 24,
      dwellMs: 400,
      minSide: 24,
      minArea: 1600,
      minPathLength: 120,
      minPointDistance: 2,
    })
  })

  it('thins pointer samples by distance but always keeps first and true last point', () => {
    const thinned = simplifyCirclePoints([
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 3, y: 0 },
      { x: 3, y: 1 },
    ], 2)
    assert.deepEqual(thinned, [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 1 }])
    // A single sample and non-finite garbage never invent points.
    assert.deepEqual(simplifyCirclePoints([{ x: 5, y: 6 }]), [{ x: 5, y: 6 }])
    assert.deepEqual(simplifyCirclePoints([
      { x: Number.NaN, y: 0 },
      { x: 1, y: 1 },
    ]), [{ x: 1, y: 1 }])
  })

  it('measures path length, signed-independent area and bounding box', () => {
    const right = [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 4 }]
    assert.equal(circlePathLength(right), 7)
    const square = [{ x: 10, y: 10 }, { x: 110, y: 10 }, { x: 110, y: 110 }, { x: 10, y: 110 }]
    const reversed = [...square].reverse()
    assert.equal(polygonArea(square), 10_000)
    assert.equal(polygonArea(reversed), 10_000)
    assert.equal(polygonArea(square.slice(0, 2)), 0)
    assert.deepEqual(circleBounds(square), { x: 10, y: 10, width: 100, height: 100 })
    assert.equal(circleBounds([]), undefined)
  })

  it('rounds edges independently and clamps rectangles into a display', () => {
    assert.deepEqual(roundCircleRect({ x: 10.4, y: 20.6, width: 30.2, height: 40.4 }), { x: 10, y: 21, width: 31, height: 40 })
    assert.deepEqual(roundCircleRect({ x: 5.2, y: 5.2, width: 0.1, height: 0.1 }), { x: 5, y: 5, width: 1, height: 1 })
    assert.deepEqual(
      clampCircleRect({ x: -20, y: 20, width: 100, height: 80 }, { x: 0, y: 0, width: 50, height: 60 }),
      { x: 0, y: 20, width: 50, height: 40 },
    )
    assert.deepEqual(
      clampCircleRectToDisplay({ x: -20.4, y: 20.2, width: 100.2, height: 80.4 }, { x: 0, y: 0, width: 50, height: 60 }),
      { x: 0, y: 20, width: 50, height: 40 },
    )
    assert.equal(clampCircleRectToDisplay({ x: 200, y: 200, width: 20, height: 20 }, { x: 0, y: 0, width: 100, height: 100 }), undefined)
  })
})

describe('circle finalization and rejection reasons', () => {
  it('accepts a freehand loop: integer bounding-box rectangle + simplified points', () => {
    const result = finalizeCircle(ring(400, 300, 120, 48))
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.deepEqual(result.rect, { x: 280, y: 180, width: 240, height: 240 })
    assert.ok(result.points.length >= 40)
    assert.ok(Math.abs(result.area - Math.PI * 120 * 120) < 800)
    assert.ok(Math.abs(result.length - Math.PI * 240) < 6)
  })

  it('clamps the rectangle to the display bounds passed by the overlay', () => {
    const stroke = rectPoints(220, 160, -30, 40)
    const result = finalizeCircle(stroke, { display: { x: 0, y: 0, width: 1000, height: 800 } })
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.deepEqual(result.rect, { x: 0, y: 40, width: 190, height: 160 })
    // Entirely outside the display: nothing selectable.
    const outside = finalizeCircle(ring(1500, 300, 120), { display: { x: 0, y: 0, width: 1000, height: 800 } })
    assert.equal(outside.ok, false)
    if (!outside.ok) assert.equal(outside.reason, 'too-small')
  })

  it('rejects a scribble with too few points', () => {
    assert.equal(circleRejectReason([{ x: 0, y: 0 }, { x: 100, y: 100 }]), 'too-few-points')
    const result = finalizeCircle(rectPoints(200, 200).slice(0, 3))
    assert.equal(result.ok, false)
    if (!result.ok) assert.equal(result.reason, 'too-few-points')
  })

  it('rejects a short stroke even when it is far from its start', () => {
    const short = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }, { x: 30, y: 0 }, { x: 40, y: 0 }, { x: 50, y: 0 }]
    assert.equal(circleRejectReason(short), 'too-short')
    const result = finalizeCircle(short)
    assert.equal(result.ok, false)
    if (!result.ok) assert.equal(result.reason, 'too-short')
  })

  it('rejects loops that are too narrow or enclose too little area', () => {
    // 20 × 200 sliver: long enough and large area, but narrower than 24px.
    assert.equal(circleRejectReason(rectPoints(20, 200)), 'too-small')
    // 32 × 32 square: sides and length pass, enclosed area 1024 < 1600.
    assert.equal(circleRejectReason(rectPoints(32, 32)), 'too-small')
    // 41 × 40 rectangle: sides pass, area 1640 passes.
    assert.equal(circleRejectReason(rectPoints(41, 40)), undefined)
    const small = finalizeCircle(ring(100, 100, 20))
    assert.equal(small.ok, false)
    if (!small.ok) {
      assert.equal(small.reason, 'too-small')
      assert.ok(small.area < 1600)
    }
  })
})

describe('auto-close rules', () => {
  it('closes on proximity when the pen returns within 24px of its start on a valid loop', () => {
    const nearlyClosed = ring(400, 300, 120, 48, Math.PI * 2 - 0.12)
    const last = nearlyClosed[nearlyClosed.length - 1] as CirclePoint
    const first = nearlyClosed[0] as CirclePoint
    assert.ok(Math.hypot(last.x - first.x, last.y - first.y) <= CIRCLE_LIMITS.closeDistance)
    assert.equal(shouldAutoCloseByProximity(nearlyClosed), true)
    // Exactly at the 24px boundary still counts.
    assert.equal(shouldAutoCloseByProximity([...nearlyClosed.slice(0, -1), { x: first.x + 24, y: first.y }]), true)
    // 25px away does not.
    assert.equal(shouldAutoCloseByProximity([...nearlyClosed.slice(0, -1), { x: first.x + 25, y: first.y }]), false)
  })

  it('never auto-closes on proximity for tiny, thin or too-short strokes', () => {
    assert.equal(shouldAutoCloseByProximity(ring(100, 100, 20, 32, Math.PI * 2 - 0.3)), false)
    assert.equal(shouldAutoCloseByProximity([
      { x: 0, y: 0 }, { x: 150, y: 0 }, { x: 300, y: 0 }, { x: 450, y: 0 }, { x: 200, y: 6 }, { x: 2, y: 1 },
    ]), false)
    assert.equal(shouldAutoCloseByProximity([{ x: 0, y: 0 }, { x: 5, y: 0 }]), false)
  })

  it('closes on a ~400ms pause only when the stroke already encloses enough area', () => {
    const openArc = ring(400, 300, 120, 40, Math.PI * 1.6)
    assert.equal(shouldAutoCloseOnDwell(openArc, 399), false)
    assert.equal(shouldAutoCloseOnDwell(openArc, 400), true)
    assert.equal(shouldAutoCloseOnDwell(openArc, 520), true)
    assert.equal(shouldAutoCloseOnDwell(openArc, Number.NaN), false)
    // Pausing on a tiny loop or a long straight line does nothing.
    assert.equal(shouldAutoCloseOnDwell(ring(100, 100, 20, 32, Math.PI * 1.6), 600), false)
    const line: CirclePoint[] = []
    for (let x = 0; x <= 600; x += 10) line.push({ x, y: 0 })
    assert.equal(shouldAutoCloseOnDwell(line, 600), false)
    assert.equal(shouldAutoCloseOnDwell(openArc, 600, { limits: { dwellMs: 800 } }), false)
    assert.equal(shouldAutoCloseOnDwell(openArc, 800, { limits: { dwellMs: 800 } }), true)
  })
})

describe('smooth closed outline (Catmull-Rom → cubic Bézier)', () => {
  const square = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]

  it('produces one cubic per edge, starts at the first point and closes back on it', () => {
    const geometry = smoothClosedGeometry(square)
    assert.ok(geometry)
    assert.deepEqual(geometry?.start, square[0])
    assert.equal(geometry?.curves.length, 4)
    for (let index = 0; index < 4; index += 1) {
      assert.deepEqual(geometry?.curves[index]?.to, square[(index + 1) % 4])
    }
    assert.deepEqual(geometry?.curves[3]?.to, geometry?.start)
    assert.equal(smoothClosedGeometry([{ x: 1, y: 1 }]), undefined)
    assert.equal(smoothClosedGeometry([]), undefined)
  })

  it('keeps tangents continuous across vertices and degrades to straight lines at tension 0', () => {
    const geometry = smoothClosedGeometry(square)
    assert.ok(geometry)
    const count = geometry?.curves.length ?? 0
    for (let index = 0; index < count; index += 1) {
      const point = square[index] as CirclePoint
      const previous = geometry?.curves[(index - 1 + count) % count]
      const next = geometry?.curves[index]
      assert.ok(previous && next)
      const incoming = { x: point.x - previous.c2.x, y: point.y - previous.c2.y }
      const outgoing = { x: next.c1.x - point.x, y: next.c1.y - point.y }
      assert.ok(Math.abs(incoming.x - outgoing.x) < 1e-9 && Math.abs(incoming.y - outgoing.y) < 1e-9)
    }
    const straight = smoothClosedGeometry(square, 0)
    assert.deepEqual(straight?.curves[0]?.c1, square[0])
    assert.deepEqual(straight?.curves[0]?.c2, square[1])
    // Two points still form a valid degenerate closed outline.
    assert.equal(smoothClosedGeometry([{ x: 0, y: 0 }, { x: 10, y: 0 }])?.curves.length, 2)
  })

  it('serializes the closed outline as an SVG path ending in Z', () => {
    const path = smoothClosedSvgPath(square)
    assert.match(path, /^M 0 0 C /)
    assert.equal((path.match(/ C /g) ?? []).length, 4)
    assert.match(path, / Z$/)
    assert.equal(smoothClosedSvgPath([]), '')
  })
})

describe('circle protocol parsing', () => {
  it('reads the host circle-gesture message strictly', () => {
    assert.equal(readCircleGesture({ type: 'circle-gesture', armed: true }), true)
    assert.equal(readCircleGesture({ type: 'circle-gesture', armed: false }), false)
    assert.equal(readCircleGesture({ type: 'circle-gesture' }), undefined)
    assert.equal(readCircleGesture({ type: 'circle-gesture', armed: 'yes' }), undefined)
    assert.equal(readCircleGesture({ type: 'lasso-attach', armed: true }), undefined)
    assert.equal(readCircleGesture(null), undefined)
    assert.equal(readCircleGesture('circle-gesture'), undefined)
  })

  it('validates rectangles and displays', () => {
    assert.deepEqual(readCircleRect({ x: 1, y: 2, width: 3, height: 4, extra: true }), { x: 1, y: 2, width: 3, height: 4 })
    assert.equal(readCircleRect({ x: 1, y: 2, width: 0, height: 4 }), undefined)
    assert.equal(readCircleRect({ x: 1, y: 2, width: 3, height: Number.POSITIVE_INFINITY }), undefined)
    assert.deepEqual(readCircleDisplay({ x: 0, y: 0, width: 1920, height: 1080, scale: 1.5 }), { x: 0, y: 0, width: 1920, height: 1080, scale: 1.5 })
    assert.equal(readCircleDisplay({ x: 0, y: 0, width: 1920, height: 1080, scale: 0 }), undefined)
    assert.equal(readCircleDisplay({ x: 0, y: 0, width: 1920, height: 1080 }), undefined)
  })

  const display: CircleDisplay = { x: 100, y: 50, width: 800, height: 600, scale: 2 }

  it('resolves a DIP rect from the overlay: rounds, clamps to the display, rejects empty', () => {
    const resolved = resolveCircleCompletion({ rect: { x: 150.4, y: 80.6, width: 200.2, height: 100.4 } }, display)
    assert.deepEqual(resolved, { rect: { x: 150, y: 81, width: 201, height: 100 } })
    // Partly outside the covered display: clamped to its edges.
    const clamped = resolveCircleCompletion({ rect: { x: 60, y: 20, width: 120, height: 100 } }, display)
    assert.deepEqual(clamped, { rect: { x: 100, y: 50, width: 80, height: 70 } })
    // Zero-size or fully outside: nothing to capture.
    assert.equal(resolveCircleCompletion({ rect: { x: 60, y: 20, width: 30, height: 20 } }, display), undefined)
    assert.equal(resolveCircleCompletion({ rect: { x: 10, y: 10, width: 20, height: 20 } }, display), undefined)
    assert.equal(resolveCircleCompletion({ rect: { x: 100, y: 100, width: 0, height: 40 } }, display), undefined)
    assert.equal(resolveCircleCompletion(null, display), undefined)
    assert.equal(resolveCircleCompletion({}, display), undefined)
  })

  it('accepts points instead of a rect and finalizes them in screen DIP', () => {
    const points = ring(500, 350, 120, 48)
    const resolved = resolveCircleCompletion({ points }, display)
    assert.ok(resolved)
    assert.deepEqual(resolved?.rect, { x: 380, y: 230, width: 240, height: 240 })
    assert.ok((resolved?.points?.length ?? 0) >= 40)
    // Points outside the display clamp; invalid point arrays are rejected.
    assert.equal(resolveCircleCompletion({ points: ring(2000, 2000, 120) }, display), undefined)
    assert.equal(resolveCircleCompletion({ points: [{ x: 1, y: 2 }, { x: 'x', y: 3 }] }, display), undefined)
    assert.equal(resolveCircleCompletion({ points: [] }, display), undefined)
    assert.equal(resolveCircleCompletion({ points: [{ x: 1, y: 1 }] }, display), undefined)
  })

  it('builds the lasso-action message: DIP → physical on win32, identity elsewhere', () => {
    const rect = { x: 120, y: 70, width: 200, height: 100 }
    const toPhysical = (_window: null, input: { x: number, y: number, width: number, height: number }) => ({
      x: input.x * 1.5 + 10,
      y: input.y * 1.5 + 20,
      width: input.width * 1.5,
      height: input.height * 1.5,
    })
    const win = buildLassoActionMessage(rect, display, toPhysical, 'win32')
    assert.deepEqual(win, {
      type: 'lasso-action',
      action: 'send',
      rect,
      physicalRect: { x: 190, y: 125, width: 300, height: 150 },
      display,
      physicalDisplay: { x: 160, y: 95, width: 1200, height: 900, scale: 2 },
    })
    assert.deepEqual(win.display, { x: 100, y: 50, width: 800, height: 600, scale: 2 })
    const mac = buildLassoActionMessage(rect, display, toPhysical, 'darwin')
    assert.deepEqual(mac.physicalRect, rect)
    assert.deepEqual(mac.physicalDisplay, display)
    const noConverter = buildLassoActionMessage(rect, display, undefined, 'win32')
    assert.deepEqual(noConverter.physicalRect, rect)
    assert.deepEqual(noConverter.physicalDisplay, display)
    const broken = buildLassoActionMessage(rect, display, () => ({ x: Number.NaN, y: 0, width: 0, height: 0 }), 'win32')
    assert.deepEqual(broken.physicalRect, rect)
    assert.deepEqual(broken.physicalDisplay, display)
  })
})

describe('circle overlay session state machine', () => {
  it('arms once and ignores a second arm while visible', () => {
    const session = new CircleGestureSession()
    assert.equal(session.state, 'hidden')
    assert.equal(session.visible, false)
    assert.equal(session.arm(), true)
    assert.equal(session.state, 'armed')
    assert.equal(session.visible, true)
    assert.equal(session.arm(), false)
    assert.equal(session.state, 'armed')
  })

  it('tracks idle/drawing/confirming phases from the renderer and returns to armed after a rejected stroke', () => {
    const session = new CircleGestureSession()
    session.arm()
    assert.equal(session.reportPhase('drawing'), 'drawing')
    // Released too small: renderer reports idle, overlay stays armed for a redraw.
    assert.equal(session.reportPhase('idle'), 'armed')
    assert.equal(session.state, 'armed')
    assert.equal(session.reportPhase('drawing'), 'drawing')
    assert.equal(session.reportPhase('confirming'), 'confirming')
    // Late drawing/idle reports cannot pull a confirming stroke back.
    assert.equal(session.reportPhase('drawing'), 'confirming')
    assert.equal(session.reportPhase('idle'), 'confirming')
  })

  it('cancels an in-progress stroke when Alt is released mid-draw, resetting the page', () => {
    const session = new CircleGestureSession()
    session.arm()
    session.reportPhase('drawing')
    const result = session.disarm()
    assert.deepEqual(result, { hide: true, reset: true, commit: false, state: 'hidden' })
    assert.equal(session.state, 'hidden')
    // A late complete from the aborted renderer is never accepted.
    assert.equal(session.complete(), false)
    // Releasing Alt before any stroke also just hides.
    session.arm()
    assert.deepEqual(session.disarm(), { hide: true, reset: true, commit: false, state: 'hidden' })
  })

  it('keeps a stroke that was already released: a late disarm during confirming does not cancel it', () => {
    const session = new CircleGestureSession()
    session.arm()
    session.reportPhase('drawing')
    session.reportPhase('confirming')
    const late = session.disarm()
    assert.deepEqual(late, { hide: false, reset: false, commit: false, state: 'confirming' })
    assert.equal(session.visible, true)
    // Esc / hide / duplicate confirms during the settle tail are ignored too.
    assert.equal(session.cancelRequest(), false)
    assert.equal(session.hideRequest(), false)
    assert.equal(session.complete(), true)
    assert.equal(session.state, 'sent')
    assert.equal(session.visible, false)
  })

  it('keeps a sent capture sent: late disarm/hide/complete cannot undo or duplicate it', () => {
    const session = new CircleGestureSession()
    session.arm()
    session.reportPhase('drawing')
    session.reportPhase('confirming')
    session.disarm()
    assert.equal(session.complete(), true)
    assert.deepEqual(session.disarm(), { hide: false, reset: false, commit: false, state: 'sent' })
    assert.equal(session.complete(), false)
    assert.equal(session.cancelRequest(), false)
    assert.equal(session.hideRequest(), false)
    assert.equal(session.reportPhase('idle'), 'sent')
    assert.equal(session.state, 'sent')
    // Only a new arm starts the next round.
    assert.equal(session.arm(), true)
    assert.equal(session.state, 'armed')
  })

  it('accepts a direct confirming/completion (reduced motion) and cancels from idle', () => {
    const session = new CircleGestureSession()
    session.arm()
    assert.equal(session.complete(), false, 'an idle armed overlay has no stroke to capture')
    assert.equal(session.reportPhase('confirming'), 'confirming')
    assert.equal(session.complete(), true)
    assert.equal(session.state, 'sent')

    const second = new CircleGestureSession()
    second.arm()
    assert.equal(second.cancelRequest(), true, 'Esc on the empty armed overlay hides it')
    assert.equal(second.state, 'hidden')
    assert.equal(second.complete(), false)
    assert.equal(second.cancelRequest(), false)

    const third = new CircleGestureSession()
    third.arm()
    third.reportPhase('drawing')
    assert.equal(third.hideRequest(), true)
    assert.equal(third.state, 'hidden')
  })

  it('forceHide drops a confirming or drawing layer back to hidden', () => {
    const session = new CircleGestureSession()
    session.arm()
    session.reportPhase('drawing')
    assert.equal(session.forceHide(), 'idle')
    assert.equal(session.state, 'hidden')
    assert.equal(session.complete(), false)
    session.arm()
    session.reportPhase('confirming')
    assert.equal(session.forceHide(), 'idle')
    assert.equal(session.state, 'hidden')
    assert.equal(session.disarm().hide, false)
  })
})

/* ----- 0.9.2: snapped shapes, outlines, adjustment and polygon protocol ----- */

function signedPolygonArea(points: readonly CirclePoint[]): number {
  let sum = 0
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index] as CirclePoint
    const next = points[(index + 1) % points.length] as CirclePoint
    sum += current.x * next.y - next.x * current.y
  }
  return sum / 2
}

function maxStepGap(points: readonly CirclePoint[]): number {
  let max = 0
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index] as CirclePoint
    const next = points[(index + 1) % points.length] as CirclePoint
    max = Math.max(max, Math.hypot(next.x - current.x, next.y - current.y))
  }
  return max
}

/** Smooth hand-drawn-ish ellipse in local DIP. */
function ellipseStroke(cx: number, cy: number, rx: number, ry: number, count = 110, wobble = 0.035): CirclePoint[] {
  const points: CirclePoint[] = []
  for (let index = 0; index < count; index += 1) {
    const t = index / count
    const angle = startAngle + Math.PI * 2 * t
    const radius = 1 + wobble * Math.sin(t * Math.PI * 7) + 0.018 * Math.sin(t * Math.PI * 13 + 1.1)
    points.push({ x: cx + Math.cos(angle) * rx * radius, y: cy + Math.sin(angle) * ry * radius })
  }
  return points
}
const startAngle = -2.2

/** Rounded rectangle stroke with optional jitter, sampled around the perimeter. */
function rectStroke(left: number, top: number, right: number, bottom: number, radius: number, step = 6, jitter = 0): CirclePoint[] {
  const points: CirclePoint[] = []
  const add = (x: number, y: number): void => {
    const index = points.length
    points.push({ x: x + Math.sin(index * 1.7) * jitter, y: y + Math.cos(index * 2.3) * jitter })
  }
  const segment = (x1: number, y1: number, x2: number, y2: number): void => {
    const count = Math.max(1, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / step))
    for (let index = 0; index < count; index += 1) add(x1 + (x2 - x1) * index / count, y1 + (y2 - y1) * index / count)
  }
  const arc = (cx: number, cy: number, from: number, to: number): void => {
    const count = Math.max(2, Math.ceil(Math.abs(to - from) * radius / step))
    for (let index = 0; index < count; index += 1) {
      const angle = from + (to - from) * index / count
      add(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius)
    }
  }
  if (radius <= 0.01) {
    segment(left, top, right, top)
    segment(right, top, right, bottom)
    segment(right, bottom, left, bottom)
    segment(left, bottom, left, top)
  } else {
    segment(left + radius, top, right - radius, top)
    arc(right - radius, top + radius, -Math.PI / 2, 0)
    segment(right, top + radius, right, bottom - radius)
    arc(right - radius, bottom - radius, 0, Math.PI / 2)
    segment(right - radius, bottom, left + radius, bottom)
    arc(left + radius, bottom - radius, Math.PI / 2, Math.PI)
    segment(left, bottom - radius, left, top + radius)
    arc(left + radius, top + radius, Math.PI, Math.PI * 1.5)
  }
  return points
}

/** Five-lobed flower / star-ish hand-drawn loop. */
function starStroke(cx: number, cy: number, rx: number, ry: number, count = 120): CirclePoint[] {
  const points: CirclePoint[] = []
  for (let index = 0; index < count; index += 1) {
    const angle = -Math.PI / 2 + (index / count) * Math.PI * 2
    const radius = 0.74 + 0.26 * Math.cos(5 * (angle + Math.PI / 2))
    points.push({ x: cx + Math.cos(angle) * rx * radius, y: cy + Math.sin(angle) * ry * radius })
  }
  return points
}

function diamondStroke(cx: number, cy: number, radius: number): CirclePoint[] {
  const vertices = [[0, -radius], [radius, 0], [0, radius], [-radius, 0]]
  const points: CirclePoint[] = []
  for (let edge = 0; edge < 4; edge += 1) {
    const a = vertices[edge] as number[]
    const b = vertices[(edge + 1) % 4] as number[]
    for (let index = 0; index < 24; index += 1) {
      points.push({ x: cx + (a[0] as number) + ((b[0] as number) - (a[0] as number)) * index / 24, y: cy + (a[1] as number) + ((b[1] as number) - (a[1] as number)) * index / 24 })
    }
  }
  return points
}

describe('snapped shapes and outline sampling (0.9.2)', () => {
  const box = { x: 100, y: 200, width: 300, height: 180 }

  it('uses rounded-rectangle radius min(24, shortSide × 0.18)', () => {
    assert.equal(roundedRectRadius(box), 24)
    assert.equal(roundedRectRadius({ x: 0, y: 0, width: 100, height: 200 }), 18)
    assert.ok(Math.abs(roundedRectRadius({ x: 0, y: 0, width: 40, height: 40 }) - 7.2) < 1e-9)
    assert.equal(roundedRectRadius({ x: 0, y: 0, width: 0, height: 40 }), 0)
  })

  it('samples a clockwise rounded rectangle every ≤5 DIP with real rounded corners and no repeated first point', () => {
    const polygon = roundedRectPolygon(box)
    assert.ok(polygon.length > 60)
    assert.notDeepEqual(polygon[0], polygon[polygon.length - 1])
    assert.ok(signedPolygonArea(polygon) > 0, 'clockwise in screen coordinates (y down)')
    assert.ok(maxStepGap(polygon) <= 5.01, `max gap ${maxStepGap(polygon)}`)
    const bounds = circleBounds(polygon)
    assert.ok(bounds !== undefined)
    assert.ok(Math.abs((bounds as { x: number }).x - box.x) < 0.01 && Math.abs((bounds as { y: number }).y - box.y) < 0.01)
    assert.ok(Math.abs((bounds as { width: number }).width - box.width) < 0.01 && Math.abs((bounds as { height: number }).height - box.height) < 0.01)
    // The actual rounded corner cuts the (100,200) square corner: every vertex stays
    // on or outside the quarter circle centered at (124,224) with radius 24.
    assert.equal(polygon.every((point) => Math.hypot(point.x - 124, point.y - 224) >= 24 - 0.01), true)
    // A sharp rectangle keeps corners. A zero-size rectangle yields no outline.
    const sharp = roundedRectPolygon(box, { radius: 0 })
    assert.ok(sharp.some((point) => Math.abs(point.x - 100) < 0.01 && Math.abs(point.y - 200) < 0.01))
    assert.equal(roundedRectPolygon({ x: 0, y: 0, width: 0, height: 10 }).length, 0)
    // Very small selections shrink the radius with the short side (no self-intersecting arcs).
    const small = roundedRectPolygon({ x: 0, y: 0, width: 12, height: 30 })
    assert.ok(small.length >= 12 && small.every((point) => point.x >= -0.01 && point.x <= 12.01 && point.y >= -0.01 && point.y <= 30.01))
  })

  it('samples an ellipse with an exact count when requested and adaptively (≥72, ~5 DIP spacing) by default', () => {
    const exact = ellipsePolygon(box, { points: 72 })
    assert.equal(exact.length, 72)
    assert.deepEqual(exact[0], { x: 400, y: 290 })
    assert.ok((exact[1] as CirclePoint).y > 290, 'clockwise: angle increases downward')
    assert.notDeepEqual(exact[71], exact[0])
    const adaptive = ellipsePolygon(box)
    assert.ok(adaptive.length > 72 && adaptive.length <= 4096, `adaptive count ${adaptive.length}`)
    assert.ok(maxStepGap(adaptive) <= 5.01, `max gap ${maxStepGap(adaptive)}`)
    assert.ok(signedPolygonArea(adaptive) > 0)
    const bounds = circleBounds(adaptive)
    assert.ok(bounds !== undefined)
    assert.ok(Math.abs((bounds as { x: number }).x - 100) < 0.01 && Math.abs((bounds as { width: number }).width - 300) < 0.01)
    assert.ok(Math.abs((bounds as { y: number }).y - 200) < 0.01 && Math.abs((bounds as { height: number }).height - 180) < 0.01)
    // Tiny ellipses still ship 72 vertices by default.
    assert.equal(ellipsePolygon({ x: 0, y: 0, width: 20, height: 12 }).length, 72)
    assert.equal(ellipsePolygon({ x: 0, y: 0, width: 0, height: 12 }).length, 0)
  })

  it('turns a freehand stroke into a smooth dense closed polygon and remaps it into any rect', () => {
    const polygon = freehandPolygon(ellipseStroke(400, 300, 130, 90), { maxStep: 5 })
    assert.ok(polygon.length > 100 && polygon.length < 600, `freehand count ${polygon.length}`)
    assert.notDeepEqual(polygon[0], polygon[polygon.length - 1])
    assert.ok(maxStepGap(polygon) <= 6.5, `freehand max gap ${maxStepGap(polygon)}`)
    const bounds = circleBounds(polygon)
    assert.ok(bounds !== undefined)
    assert.ok(Math.abs((bounds as { width: number }).width - 260) < 8 && Math.abs((bounds as { height: number }).height - 180) < 8)
    const normalized = normalizePolygon(polygon)
    assert.ok(normalized.every((point) => point.x >= -1e-9 && point.x <= 1 + 1e-9 && point.y >= -1e-9 && point.y <= 1 + 1e-9))
    const target = { x: 10, y: 20, width: 100, height: 50 }
    const mapped = mapPolygonToRect(normalized, target)
    const mb = circleBounds(mapped)
    assert.ok(mb !== undefined)
    assert.ok(Math.abs((mb as { x: number }).x - 10) < 0.01 && Math.abs((mb as { width: number }).width - 100) < 0.01)
    assert.equal(freehandPolygon([]).length, 0)
    assert.equal(freehandPolygon([{ x: 1, y: 1 }]).length, 0)
  })

  it('dispatches shapePolygon and stretches the normalized free outline with the box', () => {
    const rect = { x: 10, y: 20, width: 100, height: 50 }
    const normalized = [{ x: 0, y: 0 }, { x: 1, y: 0.2 }, { x: 0.5, y: 1 }]
    assert.deepEqual(shapePolygon('free', rect, { freeNormalized: normalized }), [
      { x: 10, y: 20 }, { x: 110, y: 30 }, { x: 60, y: 70 },
    ])
    assert.equal(shapePolygon('ellipse', rect, { ellipsePoints: 72 }).length, 72)
    assert.ok(shapePolygon('rect', rect, { radius: 5 }).length > 20)
    assert.ok(shapePolygon('free', rect).length >= 3, 'free without data still yields a valid fallback outline')
  })
})

describe('stroke auto-snap classification (0.9.2)', () => {
  it('documents the snap thresholds', () => {
    assert.equal(CIRCLE_SHAPE_LIMITS.rectFillMin, 0.86)
    assert.equal(CIRCLE_SHAPE_LIMITS.rectEdgeCoverageMin, 0.8)
    assert.equal(CIRCLE_SHAPE_LIMITS.ellipseMeanErrorMax, 0.085)
    assert.equal(CIRCLE_SHAPE_LIMITS.ellipseP90ErrorMax, 0.2)
    assert.equal(CIRCLE_SHAPE_LIMITS.roundedRectRadiusMax, 24)
    assert.equal(CIRCLE_SHAPE_LIMITS.roundedRectRadiusRatio, 0.18)
    assert.equal(CIRCLE_SHAPE_LIMITS.polygonStep, 5)
    assert.equal(CIRCLE_SHAPE_LIMITS.ellipseMinPoints, 72)
    assert.equal(CIRCLE_SHAPE_LIMITS.adjustMinSide, 24)
  })

  it('snaps axis-aligned rectangles and rounded / slightly wobbly boxes to rect', () => {
    const samples = [
      rectStroke(395, 210, 885, 510, 0.01, 8),
      rectStroke(395, 210, 885, 510, 22),
      rectStroke(395, 210, 885, 510, 24, 5, 1.5),
      rectStroke(395, 210, 885, 510, 22, 6, 3),
      rectStroke(395, 330, 885, 390, 10),
    ]
    for (const sample of samples) {
      const metrics = circleShapeMetrics(sample)
      assert.equal(classifyCircleShape(sample), 'rect', `fill=${metrics.fillRatio.toFixed(3)} edge=${metrics.edgeCoverage.toFixed(2)}`)
      assert.ok(metrics.fillRatio >= 0.86 && metrics.edgeCoverage >= 0.8)
    }
  })

  it('snaps circles and hand-drawn ellipses (any aspect ratio) to ellipse', () => {
    const samples = [
      ellipseStroke(640, 360, 262, 158, 110, 0.035),
      ellipseStroke(640, 360, 180, 180, 90, 0),
      ellipseStroke(640, 360, 90, 240, 100, 0.02),
      ring(400, 300, 120, 48),
    ]
    for (const sample of samples) {
      const metrics = circleShapeMetrics(sample)
      assert.equal(classifyCircleShape(sample), 'ellipse', `mean=${metrics.ellipseMeanError.toFixed(3)} p90=${metrics.ellipseP90Error.toFixed(3)}`)
      assert.ok(metrics.ellipseMeanError <= 0.085 && metrics.ellipseP90Error <= 0.2)
    }
  })

  it('keeps irregular strokes free: star, diamond (rotated square) and triangle', () => {
    const samples = [
      starStroke(640, 360, 230, 165, 120),
      starStroke(640, 360, 180, 180, 90),
      diamondStroke(640, 360, 180),
      [{ x: 640, y: 190 }, { x: 700, y: 260 }, { x: 850, y: 500 }, { x: 640, y: 500 }, { x: 430, y: 500 }, { x: 580, y: 260 }],
    ]
    for (const sample of samples) {
      const metrics = circleShapeMetrics(sample)
      assert.equal(classifyCircleShape(sample), 'free', `fill=${metrics.fillRatio.toFixed(3)} edge=${metrics.edgeCoverage.toFixed(2)} mean=${metrics.ellipseMeanError.toFixed(3)} p90=${metrics.ellipseP90Error.toFixed(3)}`)
    }
  })

  it('is deterministic for identical samples regardless of starting index', () => {
    const ellipse = ellipseStroke(640, 360, 262, 158, 110, 0.035)
    for (let repeat = 0; repeat < 20; repeat += 1) assert.equal(classifyCircleShape(ellipse), 'ellipse')
    const rotated = [...ellipse.slice(37), ...ellipse.slice(0, 37)]
    assert.equal(classifyCircleShape(rotated), 'ellipse')
    const rectangle = rectStroke(395, 210, 885, 510, 22, 6, 2)
    const rectangleRotated = [...rectangle.slice(11), ...rectangle.slice(0, 11)]
    assert.equal(classifyCircleShape(rectangle), 'rect')
    assert.equal(classifyCircleShape(rectangleRotated), 'rect')
    assert.equal(classifyCircleShape([{ x: 0, y: 0 }, { x: 1, y: 1 }]), 'free')
  })
})

describe('adjust box: corner-handle resize mapping (0.9.2)', () => {
  const bounds = { x: 0, y: 0, width: 1000, height: 800 }
  const rect = { x: 300, y: 200, width: 240, height: 160 }

  it('moves the dragged corner while the opposite corner stays fixed', () => {
    assert.deepEqual(resizeRectFromCorner(rect, 'nw', { x: 280, y: 180 }, { bounds }), { x: 280, y: 180, width: 260, height: 180 })
    assert.deepEqual(resizeRectFromCorner(rect, 'ne', { x: 580, y: 170 }, { bounds }), { x: 300, y: 170, width: 280, height: 190 })
    assert.deepEqual(resizeRectFromCorner(rect, 'se', { x: 570, y: 380 }, { bounds }), { x: 300, y: 200, width: 270, height: 180 })
    assert.deepEqual(resizeRectFromCorner(rect, 'sw', { x: 250, y: 400 }, { bounds }), { x: 250, y: 200, width: 290, height: 200 })
  })

  it('rounds pointer coordinates and clamps the dragged corner to the display bounds', () => {
    assert.deepEqual(resizeRectFromCorner(rect, 'se', { x: 570.4, y: 379.6 }, { bounds }), { x: 300, y: 200, width: 270, height: 180 })
    assert.deepEqual(resizeRectFromCorner(rect, 'se', { x: 2000, y: 2000 }, { bounds }), { x: 300, y: 200, width: 700, height: 600 })
    assert.deepEqual(resizeRectFromCorner(rect, 'nw', { x: -50, y: -30 }, { bounds }), { x: 0, y: 0, width: 540, height: 360 })
    assert.deepEqual(resizeRectFromCorner(rect, 'ne', { x: 1500, y: -10 }, { bounds }), { x: 300, y: 0, width: 700, height: 360 })
    assert.deepEqual(resizeRectFromCorner(rect, 'sw', { x: -10, y: 1500 }, { bounds }), { x: 0, y: 200, width: 540, height: 600 })
  })

  it('enforces the minimum side (24 DIP default) and never flips across the opposite corner', () => {
    assert.deepEqual(resizeRectFromCorner(rect, 'nw', { x: 900, y: 700 }, { bounds }), { x: 516, y: 336, width: 24, height: 24 })
    assert.deepEqual(resizeRectFromCorner(rect, 'se', { x: 0, y: 0 }, { bounds }), { x: 300, y: 200, width: 24, height: 24 })
    assert.deepEqual(resizeRectFromCorner(rect, 'ne', { x: 0, y: 900 }, { bounds }), { x: 300, y: 336, width: 24, height: 24 })
    assert.deepEqual(resizeRectFromCorner(rect, 'sw', { x: 900, y: 0 }, { bounds }), { x: 516, y: 200, width: 24, height: 24 })
    assert.deepEqual(resizeRectFromCorner(rect, 'se', { x: 310, y: 210 }, { bounds, minSize: 40 }), { x: 300, y: 200, width: 40, height: 40 })
  })
})

describe('outline protocol and lasso-action polygon (0.9.2)', () => {
  it('reads shape ids and cleans polygon vertex lists', () => {
    assert.equal(readCircleShape('free'), 'free')
    assert.equal(readCircleShape('ellipse'), 'ellipse')
    assert.equal(readCircleShape('rect'), 'rect')
    assert.equal(readCircleShape('triangle'), undefined)
    assert.equal(readCircleShape(null), undefined)
    const square = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }, { x: 0, y: 0 }]
    assert.deepEqual(readCirclePolygon(square), [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }])
    assert.equal(readCirclePolygon([{ x: 0, y: 0 }, { x: 1, y: 1 }]), undefined)
    assert.equal(readCirclePolygon([{ x: 0, y: 0 }, { x: 1, y: 'x' }, { x: 2, y: 2 }]), undefined)
    assert.equal(readCirclePolygon('not-an-array'), undefined)
    assert.equal(readCirclePolygon([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }], 3), undefined)
  })

  it('clamps polygon vertices into the crop rectangle and rounds to 0.01 DIP', () => {
    const rect = { x: 100, y: 50, width: 200, height: 100 }
    assert.deepEqual(clampPolygonToRect([
      { x: 80, y: 40 }, { x: 350.126, y: 40 }, { x: 350.126, y: 180.004 }, { x: 80, y: 180.004 },
    ], rect), [
      { x: 100, y: 50 }, { x: 300, y: 50 }, { x: 300, y: 150 }, { x: 100, y: 150 },
    ])
  })

  const display: CircleDisplay = { x: 100, y: 50, width: 800, height: 600, scale: 2 }

  it('resolveCircleCompletion carries the renderer outline (local DIP) and shape', () => {
    const polygon = [{ x: 40, y: 30 }, { x: 180, y: 30 }, { x: 180, y: 110 }, { x: 40, y: 110 }]
    const resolved = resolveCircleCompletion({ rect: { x: 150.4, y: 80.6, width: 200.2, height: 100.4 }, polygon, shape: 'ellipse' }, display)
    assert.deepEqual(resolved, { rect: { x: 150, y: 81, width: 201, height: 100 }, polygon, shape: 'ellipse' })
    // Missing or malformed outline: omitted, so the host falls back to a clean rect crop.
    const bare = resolveCircleCompletion({ rect: { x: 150, y: 80, width: 200, height: 100 } }, display)
    assert.deepEqual(bare, { rect: { x: 150, y: 80, width: 200, height: 100 } })
    assert.equal('polygon' in (bare ?? {}), false)
    const bad = resolveCircleCompletion({ rect: { x: 150, y: 80, width: 200, height: 100 }, polygon: [{ x: 1, y: 2 }], shape: 'rect' }, display)
    assert.equal('polygon' in (bad ?? {}), false)
    // Polygon present without a valid shape defaults to 'free'.
    const defaulted = resolveCircleCompletion({ rect: { x: 150, y: 80, width: 200, height: 100 }, polygon, shape: 'nope' }, display)
    assert.equal(defaulted?.shape, 'free')
  })

  it('buildLassoActionMessage adds display.x/y to local polygon vertices, clamps into rect and keeps physical conversion', () => {
    const rect = { x: 120, y: 70, width: 200, height: 100 }
    const localPolygon = [{ x: 40, y: 30 }, { x: 180, y: 30 }, { x: 180, y: 110 }, { x: 40, y: 110 }, { x: 40, y: 30 }]
    const toPhysical = (_window: null, input: { x: number, y: number, width: number, height: number }) => ({
      x: input.x * 1.5 + 10, y: input.y * 1.5 + 20, width: input.width * 1.5, height: input.height * 1.5,
    })
    const message = buildLassoActionMessage(rect, display, toPhysical, 'win32', localPolygon, 'rect')
    assert.deepEqual(message.polygon, [{ x: 140, y: 80 }, { x: 280, y: 80 }, { x: 280, y: 160 }, { x: 140, y: 160 }])
    assert.equal(message.shape, 'rect')
    assert.deepEqual(message.rect, rect)
    assert.deepEqual(message.physicalRect, { x: 190, y: 125, width: 300, height: 150 })
    assert.deepEqual(message.physicalDisplay, { x: 160, y: 95, width: 1200, height: 900, scale: 2 })
    // Vertices outside the crop rect are clamped into it; closing duplicate is dropped.
    const oversizedLocal = [{ x: 0, y: 0 }, { x: 260, y: 0 }, { x: 260, y: 160 }, { x: 0, y: 160 }, { x: 0, y: 0 }]
    const clamped = buildLassoActionMessage(rect, display, undefined, 'darwin', oversizedLocal, 'ellipse')
    assert.deepEqual(clamped.polygon, [{ x: 120, y: 70 }, { x: 320, y: 70 }, { x: 320, y: 170 }, { x: 120, y: 170 }])
    assert.equal(clamped.shape, 'ellipse')
    assert.deepEqual(clamped.physicalRect, rect)
    // Negative-origin secondary display: local + display offset, still clamped to the screen rect.
    const negativeDisplay: CircleDisplay = { x: -1920, y: -100, width: 1920, height: 1080, scale: 1 }
    const negativeRect = { x: -1900, y: -90, width: 300, height: 200 }
    const secondary = buildLassoActionMessage(negativeRect, negativeDisplay, undefined, 'linux', [{ x: 10, y: 20 }, { x: 310, y: 20 }, { x: 150, y: 220 }], 'free')
    assert.deepEqual(secondary.polygon, [{ x: -1900, y: -80 }, { x: -1610, y: -80 }, { x: -1770, y: 110 }])
    assert.equal(secondary.shape, 'free')
  })

  it('omits polygon & shape for missing/invalid outlines so the host falls back to a clean rect crop', () => {
    const rect = { x: 120, y: 70, width: 200, height: 100 }
    const noPolygon = buildLassoActionMessage(rect, display, undefined, 'darwin')
    assert.equal('polygon' in noPolygon, false)
    assert.equal('shape' in noPolygon, false)
    const invalid = buildLassoActionMessage(rect, display, undefined, 'darwin', [{ x: 1, y: 2 }], 'rect')
    assert.equal('polygon' in invalid, false)
    assert.equal('shape' in invalid, false)
  })
})

describe('adjust / Alt-release session transitions (0.9.2)', () => {
  it('walks armed → drawing → adjust and never resets on a repeated arm while visible', () => {
    const session = new CircleGestureSession()
    assert.equal(session.arm(), true)
    assert.equal(session.reportPhase('drawing'), 'drawing')
    assert.equal(session.arm(), false, 'held Alt / repeated arm never re-arms an in-flight stroke')
    assert.equal(session.state, 'drawing')
    assert.equal(session.reportPhase('adjust'), 'adjust')
    assert.equal(session.arm(), false, 'a repeated arm while adjusting must not reset the box')
    assert.equal(session.state, 'adjust')
    assert.equal(session.visible, true)
    // Stale drawing/idle phases cannot pull adjust backwards.
    assert.equal(session.reportPhase('drawing'), 'adjust')
    assert.equal(session.reportPhase('idle'), 'adjust')
  })

  it('Alt release in adjust returns commit (not hide): the current shape is confirmed immediately', () => {
    const session = new CircleGestureSession()
    session.arm()
    session.reportPhase('drawing')
    session.reportPhase('adjust')
    assert.deepEqual(session.disarm(), { hide: false, reset: false, commit: true, state: 'adjust' })
    assert.equal(session.state, 'adjust')
    assert.equal(session.visible, true)
    // Renderer completes instantly (no intervening confirming phase is required).
    assert.equal(session.complete(), true)
    assert.equal(session.state, 'sent')
    assert.deepEqual(session.disarm(), { hide: false, reset: false, commit: false, state: 'sent' })
    assert.equal(session.complete(), false)
  })

  it('explicit confirm in adjust moves to confirming; a later Alt release is late news', () => {
    const session = new CircleGestureSession()
    session.arm()
    session.reportPhase('drawing')
    session.reportPhase('adjust')
    assert.equal(session.reportPhase('confirming'), 'confirming')
    assert.equal(session.state, 'confirming')
    assert.deepEqual(session.disarm(), { hide: false, reset: false, commit: false, state: 'confirming' })
    assert.equal(session.cancelRequest(), false)
    assert.equal(session.complete(), true)
    assert.equal(session.state, 'sent')
  })

  it('Esc / right-click / hide cancel adjust without sending a capture; drawing Alt-up still cancels', () => {
    const cancelled = new CircleGestureSession()
    cancelled.arm()
    cancelled.reportPhase('drawing')
    cancelled.reportPhase('adjust')
    assert.equal(cancelled.cancelRequest(), true)
    assert.equal(cancelled.state, 'hidden')
    assert.equal(cancelled.complete(), false)

    const hidden = new CircleGestureSession()
    hidden.arm()
    hidden.reportPhase('drawing')
    hidden.reportPhase('adjust')
    assert.equal(hidden.hideRequest(), true)
    assert.equal(hidden.state, 'hidden')

    const midStroke = new CircleGestureSession()
    midStroke.arm()
    midStroke.reportPhase('drawing')
    assert.deepEqual(midStroke.disarm(), { hide: true, reset: true, commit: false, state: 'hidden' })
    assert.equal(midStroke.complete(), false)
  })

  it('camera-flow direct confirm and forceHide behave as before', () => {
    const session = new CircleGestureSession()
    session.arm()
    session.reportPhase('drawing')
    session.reportPhase('confirming')
    assert.equal(session.complete(), true)
    assert.equal(session.state, 'sent')

    const adjusting = new CircleGestureSession()
    adjusting.arm()
    adjusting.reportPhase('drawing')
    adjusting.reportPhase('adjust')
    assert.equal(adjusting.forceHide(), 'idle')
    assert.equal(adjusting.state, 'hidden')
    assert.equal(adjusting.complete(), false)
  })
})
