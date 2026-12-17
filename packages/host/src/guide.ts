/**
 * Guidance annotations: host side of the `guide_annotate` tool.
 *
 * The model-facing tool lives in computer-use. The host owns the helper broadcast:
 * items travel in DESIGN.skydive §3 shape and coordinates stay on the 0–1000 grid.
 */

/** Shortest and longest overlay lifetime a caller may request, in milliseconds. */
export const GUIDE_MIN_DURATION_MS = 500
export const GUIDE_MAX_DURATION_MS = 60_000

/** Shipped overlay lifetime; the settings card overrides it through {@link ProfileStore.annotationDurationMs}. */
export const GUIDE_DEFAULT_DURATION_MS = 5000

/** One mark drawn on the user's screen. Coordinates are 0–1000 relative to the primary work area. */
export type GuideAnnotationItem =
  | { readonly kind: 'circle'; readonly x: number; readonly y: number; readonly radius: number; readonly label?: string }
  | { readonly kind: 'rect'; readonly x: number; readonly y: number; readonly w: number; readonly h: number; readonly label?: string }
  | { readonly kind: 'arrow'; readonly fromX: number; readonly fromY: number; readonly toX: number; readonly toY: number }
  | { readonly kind: 'label'; readonly x: number; readonly y: number; readonly text: string }

/** What the tool receives back from {@link GuideAnnotationService.annotate}. */
export interface GuideAnnotateOutcome {
  readonly ok: boolean
  readonly delivered: boolean
  readonly count: number
  readonly durationMs: number
  readonly message: string
}

/** Service the computer-use `guide_annotate` tool looks up on the Cordis context. */
export interface GuideAnnotationService {
  annotate(items: readonly unknown[], durationMs?: number): GuideAnnotateOutcome
  connected(): boolean
  defaultDurationMs(): number
}

function finiteInRange(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${name} must be a finite number`)
  }
  if (value < min || value > max) throw new Error(`${name} must be between ${min} and ${max}`)
  return value
}

function optionalLabel(value: unknown, name: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new Error(`${name} must be a string`)
  const trimmed = value.trim()
  if (trimmed === '') return undefined
  if (trimmed.length > 200) throw new Error(`${name} must be at most 200 characters`)
  return trimmed
}

/**
 * Validate one item against the §3 shape.
 * @param value - raw item from the tool or socket caller.
 * @returns the normalized item.
 * @throws when a required field is missing or out of range.
 */
export function parseGuideAnnotationItem(value: unknown): GuideAnnotationItem {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('annotation item must be an object')
  }
  const item = value as Record<string, unknown>
  const kind = item.kind
  if (kind === 'circle') {
    const label = optionalLabel(item.label, 'label')
    return {
      kind,
      x: finiteInRange(item.x, 'x', 0, 1000),
      y: finiteInRange(item.y, 'y', 0, 1000),
      radius: finiteInRange(item.radius, 'radius', 1, 1000),
      ...label === undefined ? {} : { label },
    }
  }
  if (kind === 'rect') {
    const label = optionalLabel(item.label, 'label')
    return {
      kind,
      x: finiteInRange(item.x, 'x', 0, 1000),
      y: finiteInRange(item.y, 'y', 0, 1000),
      w: finiteInRange(item.w, 'w', 1, 1000),
      h: finiteInRange(item.h, 'h', 1, 1000),
      ...label === undefined ? {} : { label },
    }
  }
  if (kind === 'arrow') {
    return {
      kind,
      fromX: finiteInRange(item.fromX, 'fromX', 0, 1000),
      fromY: finiteInRange(item.fromY, 'fromY', 0, 1000),
      toX: finiteInRange(item.toX, 'toX', 0, 1000),
      toY: finiteInRange(item.toY, 'toY', 0, 1000),
    }
  }
  if (kind === 'label') {
    if (typeof item.text !== 'string' || item.text.trim() === '') throw new Error('label text must be a non-empty string')
    const text = item.text.trim()
    if (text.length > 200) throw new Error('label text must be at most 200 characters')
    return {
      kind,
      x: finiteInRange(item.x, 'x', 0, 1000),
      y: finiteInRange(item.y, 'y', 0, 1000),
      text,
    }
  }
  throw new Error('kind must be one of circle, rect, arrow, label')
}

/**
 * Validate the `items` list. Unknown or invalid items are dropped, and an empty
 * result is an error so the model gets a concrete reason instead of a silent no-op.
 * @param value - raw items list.
 * @returns the normalized items (1–32).
 */
export function parseGuideAnnotationItems(value: unknown): GuideAnnotationItem[] {
  if (!Array.isArray(value)) throw new Error('items must be an array')
  if (value.length === 0) throw new Error('items must contain at least one annotation')
  if (value.length > 32) throw new Error('items must contain at most 32 annotations')
  const items: GuideAnnotationItem[] = []
  for (const raw of value) {
    try {
      items.push(parseGuideAnnotationItem(raw))
    } catch {
      // A malformed mark is skipped; the valid marks still reach the screen.
    }
  }
  if (items.length === 0) throw new Error('no valid annotation items')
  return items
}

/** Round a requested duration and clamp it into the overlay range. */
export function normalizeGuideDurationMs(value: unknown, fallback = GUIDE_DEFAULT_DURATION_MS): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(GUIDE_MAX_DURATION_MS, Math.max(GUIDE_MIN_DURATION_MS, Math.round(value)))
}
