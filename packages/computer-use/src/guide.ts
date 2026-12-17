/**
 * `guide_annotate`: draw guidance marks on the user's screen so they can see where to
 * click or what to do next. This is a teaching overlay, not an input tool: it never
 * moves the pointer, clicks, types, or operates an application.
 *
 * The host (skydive-host) provides `skydiveGuide`; this module only validates the model's
 * arguments and forwards them to that service.
 * @module @deepseek-ai/dsh-experimental-tool-computer-use/src/guide
 */

import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-tools'

/** Cordis service name provided by skydive-host. */
export const GUIDE_SERVICE = 'skydiveGuide'

/** Model-visible tool name. */
export const GUIDE_TOOL_NAME = 'guide_annotate'

/** Shipped overlay lifetime, in milliseconds. The host setting may differ. */
export const GUIDE_DEFAULT_DURATION_MS = 5000
export const GUIDE_MIN_DURATION_MS = 500
export const GUIDE_MAX_DURATION_MS = 60_000
export const GUIDE_MAX_ITEMS = 32

/** Design §3 annotation items. Coordinates are 0–1000 relative to the primary work area. */
export type GuideAnnotationItem =
  | { readonly kind: 'circle'; readonly x: number; readonly y: number; readonly radius: number; readonly label?: string }
  | { readonly kind: 'rect'; readonly x: number; readonly y: number; readonly w: number; readonly h: number; readonly label?: string }
  | { readonly kind: 'arrow'; readonly fromX: number; readonly fromY: number; readonly toX: number; readonly toY: number }
  | { readonly kind: 'label'; readonly x: number; readonly y: number; readonly text: string }

/** What the host service returns for one annotation batch. */
export interface GuideAnnotateOutcome {
  readonly ok: boolean
  readonly delivered: boolean
  readonly count: number
  readonly durationMs: number
  readonly message: string
}

/** The `skydiveGuide` service the host provides app-level. */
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
 * Validate one annotation item.
 * @param value - raw item from the model's arguments.
 * @returns the normalized item.
 */
export function parseGuideAnnotationItem(value: unknown): GuideAnnotationItem {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('annotation item must be an object')
  }
  const item = value as Record<string, unknown>
  if (item.kind === 'circle') {
    const label = optionalLabel(item.label, 'label')
    return {
      kind: 'circle',
      x: finiteInRange(item.x, 'x', 0, 1000),
      y: finiteInRange(item.y, 'y', 0, 1000),
      radius: finiteInRange(item.radius, 'radius', 1, 1000),
      ...label === undefined ? {} : { label },
    }
  }
  if (item.kind === 'rect') {
    const label = optionalLabel(item.label, 'label')
    return {
      kind: 'rect',
      x: finiteInRange(item.x, 'x', 0, 1000),
      y: finiteInRange(item.y, 'y', 0, 1000),
      w: finiteInRange(item.w, 'w', 1, 1000),
      h: finiteInRange(item.h, 'h', 1, 1000),
      ...label === undefined ? {} : { label },
    }
  }
  if (item.kind === 'arrow') {
    return {
      kind: 'arrow',
      fromX: finiteInRange(item.fromX, 'fromX', 0, 1000),
      fromY: finiteInRange(item.fromY, 'fromY', 0, 1000),
      toX: finiteInRange(item.toX, 'toX', 0, 1000),
      toY: finiteInRange(item.toY, 'toY', 0, 1000),
    }
  }
  if (item.kind === 'label') {
    if (typeof item.text !== 'string' || item.text.trim() === '') throw new Error('label text must be a non-empty string')
    const text = item.text.trim()
    if (text.length > 200) throw new Error('label text must be at most 200 characters')
    return {
      kind: 'label',
      x: finiteInRange(item.x, 'x', 0, 1000),
      y: finiteInRange(item.y, 'y', 0, 1000),
      text,
    }
  }
  throw new Error('kind must be one of circle, rect, arrow, label')
}

/**
 * Validate the `items` array. A malformed item is reported so the model can correct
 * its call instead of silently drawing nothing.
 * @param value - raw items from the model's arguments.
 * @returns normalized items, 1–32.
 */
export function normalizeGuideItems(value: unknown): GuideAnnotationItem[] {
  if (!Array.isArray(value)) throw new Error('items must be an array')
  if (value.length === 0) throw new Error('items must contain at least one annotation')
  if (value.length > GUIDE_MAX_ITEMS) throw new Error(`items must contain at most ${GUIDE_MAX_ITEMS} annotations`)
  return value.map((item, index) => {
    try {
      return parseGuideAnnotationItem(item)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`items[${index}]: ${message}`)
    }
  })
}

/** Validate and round a requested lifetime; omitted stays undefined so the host setting applies. */
export function parseGuideDurationMs(value: unknown): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('durationMs must be a finite number')
  if (value < GUIDE_MIN_DURATION_MS || value > GUIDE_MAX_DURATION_MS) {
    throw new Error(`durationMs must be between ${GUIDE_MIN_DURATION_MS} and ${GUIDE_MAX_DURATION_MS}`)
  }
  return Math.round(value)
}

function annotationItemSchema() {
  return {
    oneOf: [
      {
        type: 'object',
        additionalProperties: false,
        description: 'Circle around a target. Coordinates are 0–1000 of the primary work area.',
        properties: {
          kind: { type: 'string', const: 'circle', required: true },
          x: { type: 'number', required: true, description: 'Center x, 0–1000.' },
          y: { type: 'number', required: true, description: 'Center y, 0–1000.' },
          radius: { type: 'number', required: true, description: 'Radius on the 0–1000 grid.' },
          label: { type: 'string', description: 'Optional short text beside the circle.' },
        },
      },
      {
        type: 'object',
        additionalProperties: false,
        description: 'Axis-aligned rectangle. Coordinates are 0–1000 of the primary work area.',
        properties: {
          kind: { type: 'string', const: 'rect', required: true },
          x: { type: 'number', required: true, description: 'Left edge x, 0–1000.' },
          y: { type: 'number', required: true, description: 'Top edge y, 0–1000.' },
          w: { type: 'number', required: true, description: 'Width on the 0–1000 grid.' },
          h: { type: 'number', required: true, description: 'Height on the 0–1000 grid.' },
          label: { type: 'string', description: 'Optional short text beside the rectangle.' },
        },
      },
      {
        type: 'object',
        additionalProperties: false,
        description: 'Arrow pointing from one spot to another. Coordinates are 0–1000 of the primary work area.',
        properties: {
          kind: { type: 'string', const: 'arrow', required: true },
          fromX: { type: 'number', required: true, description: 'Start x, 0–1000.' },
          fromY: { type: 'number', required: true, description: 'Start y, 0–1000.' },
          toX: { type: 'number', required: true, description: 'Arrow tip x, 0–1000.' },
          toY: { type: 'number', required: true, description: 'Arrow tip y, 0–1000.' },
        },
      },
      {
        type: 'object',
        additionalProperties: false,
        description: 'Short text caption at a position. Coordinates are 0–1000 of the primary work area.',
        properties: {
          kind: { type: 'string', const: 'label', required: true },
          x: { type: 'number', required: true, description: 'Anchor x, 0–1000.' },
          y: { type: 'number', required: true, description: 'Anchor y, 0–1000.' },
          text: { type: 'string', required: true, description: 'Caption text (at most 200 characters).' },
        },
      },
    ],
  } as const
}

/**
 * Register `guide_annotate` in the calling tool layer.
 * @param ctx - scope with the `tools` service.
 */
export function registerGuideAnnotate(ctx: Context): void {
  ctx.tools.register(defineTool({
    name: GUIDE_TOOL_NAME,
    description:
      'Draw guidance marks (circle, rectangle, arrow, or text label) on the user’s screen to teach them where to click or what to do next. '
      + 'This is a visual coaching overlay only: it does NOT move the mouse, click, type, or operate any application. '
      + 'Use it when showing the user the next step is clearer than doing it for them — for example pointing at a setting, a button, or a field. '
      + 'Coordinates are 0–1000 relative to the primary display work area (x: left→right, y: top→bottom). '
      + 'Marks disappear automatically after durationMs. Requires the Skydive indicator helper to be running; when it is not connected, the result says so and nothing is drawn.',
    parameters: {
      items: {
        type: 'array',
        required: true,
        description: 'Marks to draw, in drawing order (1–32 items).',
        items: annotationItemSchema(),
      },
      durationMs: {
        type: 'integer',
        description: 'How long the marks stay on screen, in milliseconds (500–60000). Omit to use the Skydive settings value (default 5000).',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          delivered: { type: 'boolean', required: true },
          count: { type: 'integer', required: true },
          durationMs: { type: 'integer', required: true },
          message: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.message }],
    },
    isConcurrencySafe: () => true,
    presentCall: args => ({ card: 'generic', title: 'Guide annotate', kind: 'execute', rawInput: args }),
    async execute(args) {
      const items = normalizeGuideItems(args.items)
      const requested = parseGuideDurationMs(args.durationMs)
      const service = ctx.get(GUIDE_SERVICE) as GuideAnnotationService | undefined
      if (service === undefined || typeof service.annotate !== 'function') {
        return {
          ok: false,
          delivered: false,
          count: items.length,
          durationMs: requested ?? GUIDE_DEFAULT_DURATION_MS,
          message: '引导标注没有显示：Skydive 标注服务未就绪（请确认 Skydive 已启用并正在运行）。',
        }
      }
      try {
        const outcome = service.annotate(items, requested)
        return {
          ok: outcome.ok === true,
          delivered: outcome.delivered === true,
          count: typeof outcome.count === 'number' ? outcome.count : items.length,
          durationMs: typeof outcome.durationMs === 'number' ? outcome.durationMs : requested ?? GUIDE_DEFAULT_DURATION_MS,
          message: typeof outcome.message === 'string' && outcome.message !== ''
            ? outcome.message
            : outcome.ok === true
              ? `已在用户屏幕上显示 ${items.length} 个引导标注。`
              : '引导标注没有显示：Skydive 标识未连接或未运行。',
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return {
          ok: false,
          delivered: false,
          count: items.length,
          durationMs: requested ?? GUIDE_DEFAULT_DURATION_MS,
          message: `引导标注没有显示：${message}`,
        }
      }
    },
  }))
}
