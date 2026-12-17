/**
 * Circle-to-Ask: pure geometry, protocol parsing and the overlay session state
 * machine. Nothing here imports Electron or Node, so the same module is bundled
 * for the helper main process AND imported by the overlay page (circle.js) via
 * `../lib/circle-geometry.js`, and every rule is unit-tested under node --test.
 *
 * Coordinates in this module are DIP (device independent pixels). The overlay
 * page works in local DIP (0..viewport); the helper main process works in screen
 * DIP (display.bounds) and converts to physical pixels when writing to the host.
 */

export interface CirclePoint {
  readonly x: number
  readonly y: number
}

export interface CircleRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface CircleDisplay extends CircleRect {
  readonly scale: number
}

export interface CircleLimits {
  /** The pen within this many DIP of the stroke start closes the loop. */
  readonly closeDistance: number
  /** A still pen this long closes a loop that already encloses enough area. */
  readonly dwellMs: number
  /** Smallest accepted width and height of the selection rectangle (DIP). */
  readonly minSide: number
  /** Smallest accepted enclosed area (DIP²). */
  readonly minArea: number
  /** Smallest accepted stroke length (DIP). */
  readonly minPathLength: number
  /** Pointer samples closer than this to the previous kept sample are dropped. */
  readonly minPointDistance: number
}

/** Algorithm thresholds shared by the overlay renderer and the main process. */
export const CIRCLE_LIMITS: CircleLimits = Object.freeze({
  closeDistance: 24,
  dwellMs: 400,
  minSide: 24,
  minArea: 1600,
  minPathLength: 120,
  minPointDistance: 2,
})

export type CircleRejectReason = 'too-few-points' | 'too-short' | 'too-small'

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isFinitePoint(value: unknown): value is CirclePoint {
  if (typeof value !== 'object' || value === null) return false
  const point = value as { x?: unknown; y?: unknown }
  return isFiniteNumber(point.x) && isFiniteNumber(point.y)
}

/**
 * Thin a pointer stream: keep the first sample, then only samples at least
 * `minDistance` from the last kept one. The true final sample is always kept so
 * the stroke ends under the pointer. Non-finite samples are ignored.
 */
export function simplifyCirclePoints(
  points: readonly CirclePoint[],
  minDistance: number = CIRCLE_LIMITS.minPointDistance,
): CirclePoint[] {
  const threshold = isFiniteNumber(minDistance) && minDistance > 0 ? minDistance : 0
  const min2 = threshold * threshold
  const out: CirclePoint[] = []
  let lastSource: CirclePoint | undefined
  for (const point of points) {
    if (!isFinitePoint(point)) continue
    lastSource = point
    const last = out[out.length - 1]
    if (last === undefined) {
      out.push({ x: point.x, y: point.y })
      continue
    }
    const dx = point.x - last.x
    const dy = point.y - last.y
    if (dx * dx + dy * dy >= min2) out.push({ x: point.x, y: point.y })
  }
  const last = out[out.length - 1]
  if (last !== undefined && lastSource !== undefined && (last.x !== lastSource.x || last.y !== lastSource.y)) {
    out.push({ x: lastSource.x, y: lastSource.y })
  }
  return out
}

/** Consecutive exact duplicates removed; used before Catmull-Rom tangents. */
function dedupeConsecutive(points: readonly CirclePoint[]): CirclePoint[] {
  const out: CirclePoint[] = []
  for (const point of points) {
    const last = out[out.length - 1]
    if (last === undefined || last.x !== point.x || last.y !== point.y) out.push({ x: point.x, y: point.y })
  }
  return out
}

/** Length of the polyline through `points` (DIP). */
export function circlePathLength(points: readonly CirclePoint[]): number {
  let total = 0
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1] as CirclePoint
    const current = points[index] as CirclePoint
    total += Math.hypot(current.x - previous.x, current.y - previous.y)
  }
  return total
}

/**
 * Area enclosed when the last point is joined back to the first (shoelace, DIP²).
 * This is the "has the stroke enclosed an area" estimate used for closure and
 * for the minimum-size rejection; the captured rectangle itself is the bounds.
 */
export function polygonArea(points: readonly CirclePoint[]): number {
  if (points.length < 3) return 0
  let sum = 0
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index] as CirclePoint
    const next = points[(index + 1) % points.length] as CirclePoint
    sum += current.x * next.y - next.x * current.y
  }
  return Math.abs(sum) / 2
}

/** Axis-aligned bounding box of the samples, in the samples' own DIP space. */
export function circleBounds(points: readonly CirclePoint[]): CircleRect | undefined {
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const point of points) {
    if (!isFinitePoint(point)) continue
    if (point.x < minX) minX = point.x
    if (point.y < minY) minY = point.y
    if (point.x > maxX) maxX = point.x
    if (point.y > maxY) maxY = point.y
  }
  if (minX === Number.POSITIVE_INFINITY) return undefined
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}

/** Integer DIP rectangle: edges are rounded independently so width/height stay >= 1. */
export function roundCircleRect(rect: CircleRect): CircleRect {
  const left = Math.round(rect.x)
  const top = Math.round(rect.y)
  const right = Math.round(rect.x + rect.width)
  const bottom = Math.round(rect.y + rect.height)
  return { x: left, y: top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) }
}

/** Intersect `rect` with `bounds`; the result may be empty (width/height 0). */
export function clampCircleRect(rect: CircleRect, bounds: CircleRect): CircleRect {
  const left = Math.max(rect.x, bounds.x)
  const top = Math.max(rect.y, bounds.y)
  const right = Math.min(rect.x + rect.width, bounds.x + bounds.width)
  const bottom = Math.min(rect.y + rect.height, bounds.y + bounds.height)
  return { x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) }
}

/** Integer-clamp a DIP rectangle to a display; undefined when nothing is left. */
export function clampCircleRectToDisplay(rect: CircleRect, display: CircleRect): CircleRect | undefined {
  const left = Math.max(Math.round(display.x), Math.round(rect.x))
  const top = Math.max(Math.round(display.y), Math.round(rect.y))
  const right = Math.min(Math.round(display.x) + Math.floor(display.width), Math.round(rect.x + rect.width))
  const bottom = Math.min(Math.round(display.y) + Math.floor(display.height), Math.round(rect.y + rect.height))
  if (right - left < 1 || bottom - top < 1) return undefined
  return { x: left, y: top, width: right - left, height: bottom - top }
}

function resolveLimits(overrides?: Partial<CircleLimits>): CircleLimits {
  if (overrides === undefined) return CIRCLE_LIMITS
  return { ...CIRCLE_LIMITS, ...overrides }
}

function rejectReasonFor(
  points: readonly CirclePoint[],
  limits: CircleLimits,
): CircleRejectReason | undefined {
  if (points.length < 4) return 'too-few-points'
  if (circlePathLength(points) < limits.minPathLength) return 'too-short'
  const bounds = circleBounds(points)
  if (bounds === undefined) return 'too-few-points'
  if (bounds.width < limits.minSide || bounds.height < limits.minSide) return 'too-small'
  if (polygonArea(points) < limits.minArea) return 'too-small'
  return undefined
}

/** Whether the stroke is large enough to become a selection; undefined = valid. */
export function circleRejectReason(
  points: readonly CirclePoint[],
  limits: Partial<CircleLimits> = {},
): CircleRejectReason | undefined {
  const resolved = resolveLimits(limits)
  return rejectReasonFor(simplifyCirclePoints(points, resolved.minPointDistance), resolved)
}

export interface CircleFinalizeOptions {
  /** Bounds the rectangle is clamped to (DIP). Defaults to the points' own bounds. */
  readonly display?: CircleRect
  readonly limits?: Partial<CircleLimits>
}

export type CircleFinalizeResult =
  | {
    readonly ok: true
    readonly rect: CircleRect
    readonly points: CirclePoint[]
    readonly area: number
    readonly length: number
  }
  | {
    readonly ok: false
    readonly reason: CircleRejectReason
    readonly width: number
    readonly height: number
    readonly area: number
    readonly length: number
  }

/**
 * Turn a finished freehand stroke into the integer DIP selection rectangle.
 * The rectangle is the stroke's bounding box (clamped to `display`), never a
 * fitted polygon: the host captures that rectangle and the page shows it.
 */
export function finalizeCircle(points: readonly CirclePoint[], options: CircleFinalizeOptions = {}): CircleFinalizeResult {
  const limits = resolveLimits(options.limits)
  const simplified = dedupeConsecutive(simplifyCirclePoints(points, limits.minPointDistance))
  const length = circlePathLength(simplified)
  const area = polygonArea(simplified)
  const bounds = circleBounds(simplified)
  const width = bounds?.width ?? 0
  const height = bounds?.height ?? 0
  const reason = rejectReasonFor(simplified, limits)
  if (reason !== undefined || bounds === undefined) {
    return { ok: false, reason: reason ?? 'too-few-points', width, height, area, length }
  }
  const rect = options.display === undefined ? bounds : clampCircleRect(bounds, options.display)
  if (rect.width < 1 || rect.height < 1) {
    return { ok: false, reason: 'too-small', width: rect.width, height: rect.height, area, length }
  }
  return { ok: true, rect: roundCircleRect(rect), points: simplified, area, length }
}

export interface CircleCloseOptions {
  readonly limits?: Partial<CircleLimits>
}

/**
 * Auto-close while drawing: the pen came back to within `closeDistance` of the
 * stroke start AND the stroke already encloses a big enough area.
 */
export function shouldAutoCloseByProximity(points: readonly CirclePoint[], options: CircleCloseOptions = {}): boolean {
  const limits = resolveLimits(options.limits)
  const simplified = simplifyCirclePoints(points, limits.minPointDistance)
  if (simplified.length < 4 || rejectReasonFor(simplified, limits) !== undefined) return false
  const first = simplified[0] as CirclePoint
  const last = simplified[simplified.length - 1] as CirclePoint
  return Math.hypot(last.x - first.x, last.y - first.y) <= limits.closeDistance
}

/**
 * Auto-close on a pause: the pen has been still for `dwellMs` and the stroke
 * already encloses enough area (no need to touch the start exactly).
 */
export function shouldAutoCloseOnDwell(
  points: readonly CirclePoint[],
  idleMs: number,
  options: CircleCloseOptions = {},
): boolean {
  const limits = resolveLimits(options.limits)
  if (!isFiniteNumber(idleMs) || idleMs < limits.dwellMs) return false
  const simplified = simplifyCirclePoints(points, limits.minPointDistance)
  return rejectReasonFor(simplified, limits) === undefined
}

export interface CubicSegment {
  /** First control point. */
  readonly c1: CirclePoint
  /** Second control point. */
  readonly c2: CirclePoint
  /** Curve endpoint. */
  readonly to: CirclePoint
}

export interface ClosedSmoothGeometry {
  readonly start: CirclePoint
  readonly curves: readonly CubicSegment[]
}

/**
 * Closed Catmull-Rom spline converted to cubic Bezier segments. Each segment
 * runs from the previous endpoint (or `start`) through c1/c2 to `to`; the final
 * curve ends exactly on `start`, so the loop closes smoothly. `tension` 1 is the
 * standard Catmull-Rom spline, 0 collapses every segment to a straight line.
 */
export function smoothClosedGeometry(points: readonly CirclePoint[], tension = 1): ClosedSmoothGeometry | undefined {
  const finite = points.filter(isFinitePoint)
  const pts = dedupeConsecutive(finite)
  const count = pts.length
  if (count < 2) return undefined
  const k = (isFiniteNumber(tension) ? tension : 1) / 6
  const curves: CubicSegment[] = []
  for (let index = 0; index < count; index += 1) {
    const p0 = pts[(index - 1 + count) % count] as CirclePoint
    const p1 = pts[index] as CirclePoint
    const p2 = pts[(index + 1) % count] as CirclePoint
    const p3 = pts[(index + 2) % count] as CirclePoint
    curves.push({
      c1: { x: p1.x + (p2.x - p0.x) * k, y: p1.y + (p2.y - p0.y) * k },
      c2: { x: p2.x - (p3.x - p1.x) * k, y: p2.y - (p3.y - p1.y) * k },
      to: { x: p2.x, y: p2.y },
    })
  }
  return { start: { x: (pts[0] as CirclePoint).x, y: (pts[0] as CirclePoint).y }, curves }
}

function formatCoordinate(value: number): string {
  return String(Math.round(value * 100) / 100)
}

/** Closed smooth outline as an SVG path string (`M … C … Z`). */
export function smoothClosedSvgPath(points: readonly CirclePoint[], tension = 1): string {
  const geometry = smoothClosedGeometry(points, tension)
  if (geometry === undefined) return ''
  const parts = [`M ${formatCoordinate(geometry.start.x)} ${formatCoordinate(geometry.start.y)}`]
  for (const curve of geometry.curves) {
    parts.push(
      `C ${formatCoordinate(curve.c1.x)} ${formatCoordinate(curve.c1.y)} ${formatCoordinate(curve.c2.x)} ${formatCoordinate(curve.c2.y)} ${formatCoordinate(curve.to.x)} ${formatCoordinate(curve.to.y)}`,
    )
  }
  parts.push('Z')
  return parts.join(' ')
}

/* ----- Snapped shapes, outlines and adjustment geometry (0.9.2) ----- */

export type CircleShape = 'free' | 'ellipse' | 'rect'
export type CircleCorner = 'nw' | 'ne' | 'se' | 'sw'

export const CIRCLE_SHAPE_LIMITS = Object.freeze({
  /** Rect snap: enclosed area / bounding-box area must be at least this close to 1. */
  rectFillMin: 0.86,
  /** Rect snap: fraction of samples hugging one of the four bbox edges. */
  rectEdgeCoverageMin: 0.8,
  rectEdgeToleranceRatio: 0.09,
  rectEdgeToleranceMin: 10,
  rectEdgeToleranceMax: 28,
  /** Ellipse snap: mean and p90 normalized radial error against the bbox ellipse. */
  ellipseMeanErrorMax: 0.085,
  ellipseP90ErrorMax: 0.2,
  /** Rounded rectangle radius = min(24, shortSide * 0.18). */
  roundedRectRadiusMax: 24,
  roundedRectRadiusRatio: 0.18,
  /** Target spacing of sampled outline vertices, in DIP. */
  polygonStep: 5,
  /** An ellipse outline never ships fewer than 72 points. */
  ellipseMinPoints: 72,
  polygonMaxPoints: 4096,
  /** Corner drags never shrink a selection below this many DIP per side. */
  adjustMinSide: 24,
})

export interface RoundedRectOptions {
  readonly radius?: number
  readonly maxStep?: number
}

export interface EllipsePolygonOptions {
  /** Exact vertex count; when omitted the count adapts to perimeter (>= 72). */
  readonly points?: number
  readonly maxStep?: number
}

export interface FreehandPolygonOptions {
  readonly maxStep?: number
  readonly tension?: number
  readonly minSpacing?: number
}

export interface ShapePolygonOptions {
  /** Free outline normalized into the unit box (see normalizePolygon). */
  readonly freeNormalized?: readonly CirclePoint[]
  readonly maxStep?: number
  readonly ellipsePoints?: number
  readonly radius?: number
}

export interface CircleShapeMetrics {
  readonly width: number
  readonly height: number
  readonly area: number
  readonly fillRatio: number
  readonly edgeCoverage: number
  readonly ellipseMeanError: number
  readonly ellipseP90Error: number
}

export interface ResizeRectOptions {
  readonly minSize?: number
  /** Display bounds the dragged corner is clamped into. */
  readonly bounds?: CircleRect
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max))
}

function roundCoordinate(value: number): number {
  return Math.round(value * 100) / 100
}

function pushDistinct(list: CirclePoint[], x: number, y: number): void {
  const last = list[list.length - 1]
  if (last !== undefined && Math.hypot(last.x - x, last.y - y) < 1e-6) return
  list.push({ x, y })
}

/** Corner radius used when a stroke snaps to (or is switched to) a rounded rectangle. */
export function roundedRectRadius(rect: CircleRect): number {
  const short = Math.min(rect.width, rect.height)
  if (!Number.isFinite(short) || short <= 0) return 0
  return Math.max(0, Math.min(
    CIRCLE_SHAPE_LIMITS.roundedRectRadiusMax,
    short * CIRCLE_SHAPE_LIMITS.roundedRectRadiusRatio,
    short / 2,
  ))
}

/**
 * Clockwise (screen coordinates) rounded-rectangle outline sampled every
 * `maxStep` DIP or less. First point is not repeated; ≥ 12 vertices for any
 * positive rectangle. `radius` defaults to roundedRectRadius(rect).
 */
export function roundedRectPolygon(rect: CircleRect, options: RoundedRectOptions = {}): CirclePoint[] {
  const width = rect.width
  const height = rect.height
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return []
  const step = Math.max(1, isFiniteNumber(options.maxStep) && options.maxStep > 0 ? options.maxStep : CIRCLE_SHAPE_LIMITS.polygonStep)
  const radius = Math.min(
    Math.max(0, isFiniteNumber(options.radius) ? options.radius : roundedRectRadius(rect)),
    Math.min(width, height) / 2,
  )
  const left = rect.x
  const top = rect.y
  const right = left + width
  const bottom = top + height
  const points: CirclePoint[] = []
  const addSegment = (x1: number, y1: number, x2: number, y2: number): void => {
    const length = Math.hypot(x2 - x1, y2 - y1)
    const count = Math.max(1, Math.ceil(length / step))
    for (let index = 0; index < count; index += 1) {
      pushDistinct(points, x1 + (x2 - x1) * index / count, y1 + (y2 - y1) * index / count)
    }
  }
  const addArc = (cx: number, cy: number, start: number, end: number): void => {
    const arcLength = Math.abs(end - start) * radius
    const count = Math.max(2, Math.ceil(arcLength / step))
    for (let index = 0; index < count; index += 1) {
      const angle = start + (end - start) * index / count
      pushDistinct(points, cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius)
    }
  }
  if (radius <= 1e-6) {
    addSegment(left, top, right, top)
    addSegment(right, top, right, bottom)
    addSegment(right, bottom, left, bottom)
    addSegment(left, bottom, left, top)
  } else {
    // Clockwise on screen (y grows downwards), starting on the top edge.
    addSegment(left + radius, top, right - radius, top)
    addArc(right - radius, top + radius, -Math.PI / 2, 0)
    addSegment(right, top + radius, right, bottom - radius)
    addArc(right - radius, bottom - radius, 0, Math.PI / 2)
    addSegment(right - radius, bottom, left + radius, bottom)
    addArc(left + radius, bottom - radius, Math.PI / 2, Math.PI)
    addSegment(left, bottom - radius, left, top + radius)
    addArc(left + radius, top + radius, Math.PI, Math.PI * 1.5)
  }
  while (points.length > 1) {
    const first = points[0] as CirclePoint
    const last = points[points.length - 1] as CirclePoint
    if (Math.hypot(first.x - last.x, first.y - last.y) < 1e-6) points.pop()
    else break
  }
  return points
}

/**
 * Clockwise ellipse outline inscribed in `rect`. With `points` the vertex count
 * is exact (>= 3). Without it the count follows the fastest parametric speed
 * (2π·max(rx,ry)/maxStep) so consecutive vertices are never farther apart than
 * maxStep DIP, and never drops below 72 points (capped at 4096).
 */
export function ellipsePolygon(rect: CircleRect, options: EllipsePolygonOptions = {}): CirclePoint[] {
  const width = rect.width
  const height = rect.height
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return []
  const rx = width / 2
  const ry = height / 2
  const cx = rect.x + rx
  const cy = rect.y + ry
  let count: number
  if (options.points !== undefined && isFiniteNumber(options.points)) {
    count = clampNumber(Math.round(options.points), 3, CIRCLE_SHAPE_LIMITS.polygonMaxPoints)
  } else {
    const step = Math.max(1, isFiniteNumber(options.maxStep) && options.maxStep > 0 ? options.maxStep : CIRCLE_SHAPE_LIMITS.polygonStep)
    const adaptive = Math.max(CIRCLE_SHAPE_LIMITS.ellipseMinPoints, Math.ceil((Math.PI * 2 * Math.max(rx, ry)) / step))
    // Multiple of 4: the four cardinal vertices are always present, so the
    // sampled outline touches the bounding rect exactly on every side.
    count = clampNumber(Math.ceil(adaptive / 4) * 4, 4, CIRCLE_SHAPE_LIMITS.polygonMaxPoints)
  }
  const points: CirclePoint[] = []
  for (let index = 0; index < count; index += 1) {
    const angle = (index / count) * Math.PI * 2
    points.push({ x: cx + Math.cos(angle) * rx, y: cy + Math.sin(angle) * ry })
  }
  return points
}

function cubicAt(p0: number, c1: number, c2: number, p3: number, t: number): number {
  const u = 1 - t
  return u * u * u * p0 + 3 * u * u * t * c1 + 3 * u * t * t * c2 + t * t * t * p3
}

function decimatePolygon(points: readonly CirclePoint[], maxPoints: number): CirclePoint[] {
  if (points.length <= maxPoints) return points.filter(isFinitePoint).map((point) => ({ x: point.x, y: point.y }))
  const out: CirclePoint[] = []
  const stride = points.length / maxPoints
  for (let index = 0; index < maxPoints; index += 1) {
    const point = points[Math.min(points.length - 1, Math.floor(index * stride))] as CirclePoint
    out.push({ x: point.x, y: point.y })
  }
  return out
}

/**
 * Hand-drawn outline: the closed Catmull-Rom spline through the stroke is
 * sampled into a dense polygon (roughly `maxStep` DIP between vertices). The
 * first point is not repeated; the result is capped at polygonMaxPoints.
 */
export function freehandPolygon(points: readonly CirclePoint[], options: FreehandPolygonOptions = {}): CirclePoint[] {
  const step = Math.max(1, isFiniteNumber(options.maxStep) && options.maxStep > 0 ? options.maxStep : CIRCLE_SHAPE_LIMITS.polygonStep)
  const spacing = Math.max(0.5, isFiniteNumber(options.minSpacing) && options.minSpacing > 0 ? options.minSpacing : CIRCLE_SHAPE_LIMITS.polygonStep)
  const geometry = smoothClosedGeometry(simplifyCirclePoints(points, spacing), isFiniteNumber(options.tension) ? options.tension : 1)
  if (geometry === undefined) return []
  const out: CirclePoint[] = []
  let from = geometry.start
  for (const curve of geometry.curves) {
    const length = Math.hypot(curve.c1.x - from.x, curve.c1.y - from.y)
      + Math.hypot(curve.c2.x - curve.c1.x, curve.c2.y - curve.c1.y)
      + Math.hypot(curve.to.x - curve.c2.x, curve.to.y - curve.c2.y)
    const count = Math.max(1, Math.ceil(length / step))
    for (let index = 0; index < count; index += 1) {
      const t = index / count
      pushDistinct(out, cubicAt(from.x, curve.c1.x, curve.c2.x, curve.to.x, t), cubicAt(from.y, curve.c1.y, curve.c2.y, curve.to.y, t))
    }
    from = curve.to
  }
  while (out.length > 1) {
    const first = out[0] as CirclePoint
    const last = out[out.length - 1] as CirclePoint
    if (Math.hypot(first.x - last.x, first.y - last.y) < 1e-6) out.pop()
    else break
  }
  return decimatePolygon(out, CIRCLE_SHAPE_LIMITS.polygonMaxPoints)
}

/** Map a polygon into the unit box [0,1]² relative to `bounds` (default own bounds). */
export function normalizePolygon(points: readonly CirclePoint[], bounds?: CircleRect): CirclePoint[] {
  const box = bounds ?? circleBounds(points)
  if (box === undefined || points.length === 0) return []
  const width = box.width > 0 ? box.width : 1
  const height = box.height > 0 ? box.height : 1
  return points.map((point) => ({ x: (point.x - box.x) / width, y: (point.y - box.y) / height }))
}

/** Remap normalized (0..1) vertices into a target rectangle. */
export function mapPolygonToRect(normalized: readonly CirclePoint[], rect: CircleRect): CirclePoint[] {
  return normalized.map((point) => ({ x: rect.x + point.x * rect.width, y: rect.y + point.y * rect.height }))
}

/** Final outline for a shape inside `rect` (freehand vertices remapped to the rect). */
export function shapePolygon(shape: CircleShape, rect: CircleRect, options: ShapePolygonOptions = {}): CirclePoint[] {
  if (shape === 'ellipse') {
    return ellipsePolygon(rect, {
      ...(options.ellipsePoints === undefined ? {} : { points: options.ellipsePoints }),
      ...(options.maxStep === undefined ? {} : { maxStep: options.maxStep }),
    })
  }
  if (shape === 'rect') {
    return roundedRectPolygon(rect, {
      ...(options.radius === undefined ? {} : { radius: options.radius }),
      ...(options.maxStep === undefined ? {} : { maxStep: options.maxStep }),
    })
  }
  if (options.freeNormalized !== undefined && options.freeNormalized.length >= 3) {
    return mapPolygonToRect(options.freeNormalized, rect)
  }
  return roundedRectPolygon(rect, options)
}

/**
 * Geometry metrics used by the auto snap:
 *  - fillRatio: area / bbox area (rect ≈ 1, ellipse ≈ π/4);
 *  - edgeCoverage: share of samples within edgeTolerance of a bbox side;
 *  - ellipse errors: |hypot((x-cx)/rx, (y-cy)/ry) - 1| mean and 90th percentile.
 */
export function circleShapeMetrics(points: readonly CirclePoint[], limits: typeof CIRCLE_SHAPE_LIMITS = CIRCLE_SHAPE_LIMITS): CircleShapeMetrics {
  const simplified = dedupeConsecutive(simplifyCirclePoints(points, CIRCLE_LIMITS.minPointDistance))
  const bounds = circleBounds(simplified)
  if (bounds === undefined || bounds.width <= 0 || bounds.height <= 0 || simplified.length < 3) {
    return { width: 0, height: 0, area: 0, fillRatio: 0, edgeCoverage: 0, ellipseMeanError: Number.POSITIVE_INFINITY, ellipseP90Error: Number.POSITIVE_INFINITY }
  }
  const width = bounds.width
  const height = bounds.height
  const area = polygonArea(simplified)
  const fillRatio = area / (width * height)
  const tolerance = Math.min(
    limits.rectEdgeToleranceMax,
    Math.max(limits.rectEdgeToleranceMin, Math.min(width, height) * limits.rectEdgeToleranceRatio),
  )
  const cx = bounds.x + width / 2
  const cy = bounds.y + height / 2
  const rx = width / 2
  const ry = height / 2
  let nearEdge = 0
  const errors: number[] = []
  for (const point of simplified) {
    const edgeDistance = Math.min(point.x - bounds.x, bounds.x + width - point.x, point.y - bounds.y, bounds.y + height - point.y)
    if (edgeDistance <= tolerance) nearEdge += 1
    errors.push(Math.abs(Math.hypot((point.x - cx) / rx, (point.y - cy) / ry) - 1))
  }
  errors.sort((left, right) => left - right)
  const mean = errors.reduce((sum, value) => sum + value, 0) / errors.length
  const p90 = errors[Math.min(errors.length - 1, Math.max(0, Math.ceil(errors.length * 0.9) - 1))] ?? 0
  return {
    width,
    height,
    area,
    fillRatio,
    edgeCoverage: nearEdge / simplified.length,
    ellipseMeanError: mean,
    ellipseP90Error: p90,
  }
}

/**
 * Auto-snap a closed stroke: axis-aligned box-like loops → 'rect'; loops whose
 * samples sit on the bounding-box ellipse → 'ellipse'; everything else 'free'.
 * Deterministic thresholds (no randomness / smoothing state) so repeated calls
 * never flip the shape.
 */
export function classifyCircleShape(points: readonly CirclePoint[], limits: typeof CIRCLE_SHAPE_LIMITS = CIRCLE_SHAPE_LIMITS): CircleShape {
  const metrics = circleShapeMetrics(points, limits)
  if (metrics.fillRatio >= limits.rectFillMin && metrics.edgeCoverage >= limits.rectEdgeCoverageMin) return 'rect'
  if (metrics.ellipseMeanError <= limits.ellipseMeanErrorMax && metrics.ellipseP90Error <= limits.ellipseP90ErrorMax) return 'ellipse'
  return 'free'
}

/**
 * Drag one corner handle of the adjustment box: the opposite corner stays
 * fixed, the pointer position becomes the dragged corner (rounded to integer
 * DIP, clamped to `bounds` and never closer than `minSize` to the opposite
 * edges). Crossing the opposite corner stops at the minimum size.
 */
export function resizeRectFromCorner(rect: CircleRect, corner: CircleCorner, pointer: CirclePoint, options: ResizeRectOptions = {}): CircleRect {
  const minSize = Math.max(1, isFiniteNumber(options.minSize) ? options.minSize : CIRCLE_SHAPE_LIMITS.adjustMinSide)
  const bounds = options.bounds
  const boundLeft = bounds === undefined ? Number.NEGATIVE_INFINITY : Math.round(bounds.x)
  const boundTop = bounds === undefined ? Number.NEGATIVE_INFINITY : Math.round(bounds.y)
  const boundRight = bounds === undefined ? Number.POSITIVE_INFINITY : Math.round(bounds.x) + Math.floor(bounds.width)
  const boundBottom = bounds === undefined ? Number.POSITIVE_INFINITY : Math.round(bounds.y) + Math.floor(bounds.height)
  let left = Math.round(rect.x)
  let top = Math.round(rect.y)
  let right = left + Math.max(Math.round(rect.width), minSize)
  let bottom = top + Math.max(Math.round(rect.height), minSize)
  const px = Number.isFinite(pointer.x) ? Math.round(pointer.x) : corner === 'nw' || corner === 'sw' ? left : right
  const py = Number.isFinite(pointer.y) ? Math.round(pointer.y) : corner === 'nw' || corner === 'ne' ? top : bottom
  if (corner === 'nw' || corner === 'sw') left = clampNumber(px, boundLeft, right - minSize)
  else right = clampNumber(px, left + minSize, boundRight)
  if (corner === 'nw' || corner === 'ne') top = clampNumber(py, boundTop, bottom - minSize)
  else bottom = clampNumber(py, top + minSize, boundBottom)
  return { x: left, y: top, width: right - left, height: bottom - top }
}

/* ----- Protocol parsing (host ↔ helper main ↔ overlay) ----- */

/** Host message `{type:'circle-gesture', armed:boolean}` → armed, or undefined. */
export function readCircleGesture(message: unknown): boolean | undefined {
  if (typeof message !== 'object' || message === null) return undefined
  const record = message as { type?: unknown; armed?: unknown }
  if (record.type !== 'circle-gesture' || typeof record.armed !== 'boolean') return undefined
  return record.armed
}

export function readCircleRect(value: unknown): CircleRect | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as { x?: unknown; y?: unknown; width?: unknown; height?: unknown }
  if (!isFiniteNumber(record.x) || !isFiniteNumber(record.y) || !isFiniteNumber(record.width) || !isFiniteNumber(record.height)) {
    return undefined
  }
  if (record.width < 1 || record.height < 1) return undefined
  return { x: record.x, y: record.y, width: record.width, height: record.height }
}

export function readCircleDisplay(value: unknown): CircleDisplay | undefined {
  const rect = readCircleRect(value)
  if (rect === undefined || typeof value !== 'object' || value === null) return undefined
  const scale = (value as { scale?: unknown }).scale
  if (!isFiniteNumber(scale) || scale <= 0) return undefined
  return { ...rect, scale }
}

export function readCircleShape(value: unknown): CircleShape | undefined {
  return value === 'free' || value === 'ellipse' || value === 'rect' ? value : undefined
}

function cleanPolygon(points: readonly CirclePoint[], maxPoints: number): CirclePoint[] | undefined {
  if (points.length < 3 || points.length > maxPoints) return undefined
  const cleaned: CirclePoint[] = []
  for (const point of points) {
    if (!isFinitePoint(point)) return undefined
    const last = cleaned[cleaned.length - 1]
    if (last !== undefined && Math.abs(last.x - point.x) < 1e-6 && Math.abs(last.y - point.y) < 1e-6) continue
    cleaned.push({ x: point.x, y: point.y })
  }
  while (cleaned.length > 1) {
    const first = cleaned[0] as CirclePoint
    const last = cleaned[cleaned.length - 1] as CirclePoint
    if (Math.abs(first.x - last.x) < 1e-6 && Math.abs(first.y - last.y) < 1e-6) cleaned.pop()
    else break
  }
  return cleaned.length >= 3 ? cleaned : undefined
}

/**
 * Validate an outline: >= 3 finite vertices, clockwise or counter-clockwise,
 * first point not repeated at the end, consecutive duplicates collapsed.
 */
export function readCirclePolygon(value: unknown, maxPoints: number = CIRCLE_SHAPE_LIMITS.polygonMaxPoints): CirclePoint[] | undefined {
  if (!Array.isArray(value)) return undefined
  return cleanPolygon(value as CirclePoint[], maxPoints)
}

/** Clamp every vertex into `rect` (DIP), rounding to 0.01 DIP. */
export function clampPolygonToRect(polygon: readonly CirclePoint[], rect: CircleRect): CirclePoint[] {
  const maxX = rect.x + rect.width
  const maxY = rect.y + rect.height
  return polygon.map((point) => ({
    x: roundCoordinate(clampNumber(point.x, rect.x, maxX)),
    y: roundCoordinate(clampNumber(point.y, rect.y, maxY)),
  }))
}

export interface CircleCompletion {
  readonly rect: CircleRect
  /** Overlay-local DIP outline (main offsets it by display.x/y). */
  readonly polygon?: readonly CirclePoint[]
  readonly shape?: CircleShape
  readonly points?: readonly CirclePoint[]
}

/**
 * Overlay → main completion payload: `{rect, polygon, shape}` (rect in screen
 * DIP, polygon in overlay-local DIP), or `{points}` in screen DIP. The rectangle
 * is clamped to the display the overlay covered; malformed/missing outlines are
 * omitted so the host falls back to a clean rect crop.
 */
export function resolveCircleCompletion(
  payload: unknown,
  display: CircleDisplay,
): CircleCompletion | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined
  const record = payload as { rect?: unknown; points?: unknown; polygon?: unknown; shape?: unknown }
  const bounds: CircleRect = { x: display.x, y: display.y, width: display.width, height: display.height }
  const polygon = readCirclePolygon(record.polygon)
  const shape = readCircleShape(record.shape)
  const outline = polygon === undefined ? {} : { polygon, shape: shape ?? 'free' as const }
  const rect = readCircleRect(record.rect)
  if (rect !== undefined) {
    const clamped = clampCircleRectToDisplay(rect, bounds)
    return clamped === undefined ? undefined : { rect: clamped, ...outline }
  }
  if (Array.isArray(record.points)) {
    if (record.points.length === 0 || record.points.length > 8192) return undefined
    const points = record.points.filter(isFinitePoint).map((point) => ({ x: point.x, y: point.y }))
    if (points.length !== record.points.length) return undefined
    const finalized = finalizeCircle(points, { display: bounds })
    if (!finalized.ok) return undefined
    const safe = clampCircleRectToDisplay(finalized.rect, bounds) ?? finalized.rect
    return { rect: safe, points: finalized.points, ...outline }
  }
  return undefined
}

export type DipToScreenRect = (window: null, rect: CircleRect) => CircleRect

export interface CircleLassoActionMessage {
  readonly type: 'lasso-action'
  readonly action: 'send'
  readonly rect: CircleRect
  readonly physicalRect: CircleRect
  readonly display: CircleDisplay
  readonly physicalDisplay: CircleDisplay
  /** Final outline vertices, screen DIP (same coordinate space as rect). */
  readonly polygon?: readonly CirclePoint[]
  readonly shape?: CircleShape
}

/**
 * The `lasso-action` message helper main writes to the host for a confirmed
 * circle. On Windows both the selection and the display are converted from DIP
 * to physical pixels with `screen.dipToScreenRect` (Electron 42+ exposes it);
 * elsewhere physical == DIP. Invalid converter output falls back to DIP.
 */
export function buildLassoActionMessage(
  rect: CircleRect,
  display: CircleDisplay,
  dipToScreen: DipToScreenRect | undefined,
  platform: string,
  localPolygon?: readonly CirclePoint[],
  shape?: CircleShape,
): CircleLassoActionMessage {
  let physicalRect: CircleRect = rect
  let physicalDisplay: CircleDisplay = display
  if (platform === 'win32' && typeof dipToScreen === 'function') {
    const converted = readCircleRect(dipToScreen(null, rect))
    if (converted !== undefined) physicalRect = converted
    const scaled = readCircleRect(dipToScreen(null, { x: display.x, y: display.y, width: display.width, height: display.height }))
    if (scaled !== undefined) physicalDisplay = { ...scaled, scale: display.scale }
  }
  // Renderer outlines are overlay-local DIP: move them into screen DIP with the
  // display offset, clamp them into the integer DIP crop rect and drop duplicates.
  let polygon: CirclePoint[] | undefined
  if (localPolygon !== undefined) {
    const parsed = readCirclePolygon(localPolygon)
    if (parsed !== undefined) {
      const offset = parsed.map((point) => ({ x: point.x + display.x, y: point.y + display.y }))
      const clamped = cleanPolygon(clampPolygonToRect(offset, rect), CIRCLE_SHAPE_LIMITS.polygonMaxPoints)
      if (clamped !== undefined) polygon = clamped
    }
  }
  const resolvedShape = polygon === undefined ? undefined : readCircleShape(shape) ?? 'free'
  return {
    type: 'lasso-action',
    action: 'send',
    rect,
    physicalRect,
    display: { x: display.x, y: display.y, width: display.width, height: display.height, scale: display.scale },
    physicalDisplay,
    ...(polygon === undefined ? {} : { polygon, shape: resolvedShape }),
  }
}

/* ----- Helper main session state machine ----- */

/**
 * Visible overlay states:
 *   armed      — overlay is shown, waiting for a stroke
 *   drawing    — pointer is down and a stroke is in progress
 *   adjust     — 0.9.2: the stroke snapped to a shape and the user is refining
 *                its bounding box / shape (Alt-gesture rounds only)
 *   confirming — explicit confirm / camera direct confirm; the short settle
 *                animation is running and `complete` is imminent
 *   sent       — the capture request was written to the host; stay hidden
 * `hidden` means no overlay is on screen.
 */
export type CircleSessionState = 'hidden' | 'armed' | 'drawing' | 'adjust' | 'confirming' | 'sent'
export type CircleRendererPhase = 'idle' | 'drawing' | 'adjust' | 'confirming'

export interface CircleDisarmResult {
  /** The overlay window must be hidden. */
  readonly hide: boolean
  /** Tell the overlay page to drop its in-progress stroke and reset. */
  readonly reset: boolean
  /** 0.9.2: Alt was released in adjust — tell the page to confirm its current shape immediately. */
  readonly commit: boolean
  readonly state: CircleSessionState
}

/**
 * Pure lifecycle rules for the full-screen circle overlay. The important
 * ordering rule lives here: a late Alt release (`disarm`) must never cancel a
 * stroke the user already released (`adjust` / `confirming`) or a capture
 * already written to the host (`sent`); releasing Alt mid-stroke (`drawing`)
 * does cancel it. In `adjust`, Alt release means "confirm the current shape
 * now" (commit), not hide-then-cancel.
 */
export class CircleGestureSession {
  private current: CircleSessionState = 'hidden'

  get state(): CircleSessionState {
    return this.current
  }

  get visible(): boolean {
    return this.current === 'armed' || this.current === 'drawing' || this.current === 'adjust' || this.current === 'confirming'
  }

  /**
   * Arm for a new round: returns true when the overlay should be shown. Repeated
   * arms while the overlay is already visible (armed/drawing/adjust/confirming)
   * are ignored so a held Alt key can never reset an in-flight stroke.
   */
  arm(): boolean {
    if (this.current === 'hidden' || this.current === 'sent') {
      this.current = 'armed'
      return true
    }
    return false
  }

  /** Overlay renderer reports its phase (`idle` after a rejected stroke). */
  reportPhase(phase: CircleRendererPhase): CircleSessionState {
    if (this.current === 'armed' || this.current === 'drawing') {
      if (phase === 'drawing') this.current = 'drawing'
      else if (phase === 'adjust') this.current = 'adjust'
      else if (phase === 'confirming') this.current = 'confirming'
      else if (phase === 'idle') this.current = 'armed'
    } else if (this.current === 'adjust') {
      // Refinement can only move forward: explicit confirm / instant Alt commit.
      if (phase === 'confirming') this.current = 'confirming'
    }
    return this.current
  }

  /**
   * Renderer finished its settle animation or an instant Alt-release commit:
   * accept once, then stay sent. Only a stroke that is being refined (`adjust`),
   * settling (`confirming`) or explicitly completing while drawing can become a
   * capture; an idle, hidden or already-sent session never writes again.
   */
  complete(): boolean {
    if (this.current !== 'confirming' && this.current !== 'drawing' && this.current !== 'adjust') return false
    this.current = 'sent'
    return true
  }

  /** Esc / right-click: allowed while armed/drawing/adjust, ignored once confirming/sent. */
  cancelRequest(): boolean {
    if (this.current === 'armed' || this.current === 'drawing' || this.current === 'adjust') {
      this.current = 'hidden'
      return true
    }
    return false
  }

  /** Overlay asked to hide: same guard as cancel; a sent session stays sent. */
  hideRequest(): boolean {
    if (this.current === 'armed' || this.current === 'drawing' || this.current === 'adjust') {
      this.current = 'hidden'
      return true
    }
    return false
  }

  /** Host `circle-gesture armed:false` (Alt released). */
  disarm(): CircleDisarmResult {
    switch (this.current) {
      case 'drawing':
        this.current = 'hidden'
        return { hide: true, reset: true, commit: false, state: this.current }
      case 'armed':
        this.current = 'hidden'
        return { hide: true, reset: true, commit: false, state: this.current }
      case 'adjust':
        // Alt up while refining = "send what I have now". Stay visible and wait
        // for the renderer's instant complete (watchdog in main covers crashes).
        return { hide: false, reset: false, commit: true, state: this.current }
      case 'confirming':
        // The user already confirmed (Enter / ✓ / double-click / camera): late news.
        return { hide: false, reset: false, commit: false, state: this.current }
      case 'sent':
        // Already hidden and delivered: a late Alt up must not touch it.
        return { hide: false, reset: false, commit: false, state: this.current }
      default:
        return { hide: false, reset: false, commit: false, state: this.current }
    }
  }

  /** Watchdog: drop back to hidden after an overlay that never reported back. */
  forceHide(): CircleRendererPhase {
    this.current = 'hidden'
    return 'idle'
  }
}
