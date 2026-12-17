import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { executeTestTool, mountCoreToolsRuntime } from './fixtures/dsh-runtime.ts'
import { createFakeDesktopBackend } from '../src/fake.ts'
import { resolveComputerUseConfig } from '../src/config.ts'
import { applyComputerUse } from '../src/plugin.ts'
import {
  GUIDE_DEFAULT_DURATION_MS,
  GUIDE_SERVICE,
  GUIDE_TOOL_NAME,
  normalizeGuideItems,
  parseGuideDurationMs,
  registerGuideAnnotate,
  type GuideAnnotationService,
} from '../src/guide.ts'

const SIGNAL = new AbortController().signal
const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

async function setup(service?: GuideAnnotationService) {
  const ctx = new Context()
  contexts.push(ctx)
  await mountCoreToolsRuntime(ctx)
  if (service !== undefined) ctx.provide(GUIDE_SERVICE, service)
  registerGuideAnnotate(ctx)
  return ctx
}

let call = 0
function annotate(ctx: Context, args: unknown) {
  return executeTestTool(ctx, {
    signal: SIGNAL,
    callId: ToolCallId(`guide-${++call}`),
    name: GUIDE_TOOL_NAME,
    arguments: args,
  })
}

function text(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
}

describe('guide_annotate', () => {
  it('validates §3 item shapes and accepts all four kinds', () => {
    const items = normalizeGuideItems([
      { kind: 'circle', x: 500, y: 300, radius: 60, label: '点这里' },
      { kind: 'rect', x: 100, y: 120, w: 300, h: 80 },
      { kind: 'arrow', fromX: 300, fromY: 400, toX: 500, toY: 300 },
      { kind: 'label', x: 500, y: 300, text: '先打开设置' },
    ])
    expect(items).toHaveLength(4)
    expect(items[0]).toEqual({ kind: 'circle', x: 500, y: 300, radius: 60, label: '点这里' })
    expect(items[3]).toEqual({ kind: 'label', x: 500, y: 300, text: '先打开设置' })
    expect(() => normalizeGuideItems([])).toThrow(/at least one/u)
    expect(() => normalizeGuideItems([{ kind: 'circle', x: 500, y: 300, radius: 0 }])).toThrow(/radius/u)
    expect(() => normalizeGuideItems([{ kind: 'circle', x: 1001, y: 0, radius: 10 }])).toThrow(/items\[0\]/u)
    expect(() => normalizeGuideItems([{ kind: 'label', x: 0, y: 0, text: '' }])).toThrow(/text/u)
    expect(() => normalizeGuideItems([{ kind: 'arrow', fromX: 0, fromY: 0, toX: 10 }])).toThrow(/toY/u)
    expect(parseGuideDurationMs(undefined)).toBeUndefined()
    expect(parseGuideDurationMs(1234.6)).toBe(1235)
    expect(() => parseGuideDurationMs(499)).toThrow(/durationMs/u)
    expect(() => parseGuideDurationMs(60001)).toThrow(/durationMs/u)
    expect(GUIDE_DEFAULT_DURATION_MS).toBe(5000)
  })

  it('forwards a valid call to the host service and returns its confirmation', async () => {
    const calls: { items: unknown[]; durationMs: number | undefined }[] = []
    const service: GuideAnnotationService = {
      annotate(items, durationMs) {
        calls.push({ items: [...items], durationMs })
        return {
          ok: true,
          delivered: true,
          count: items.length,
          durationMs: durationMs ?? 5000,
          message: '已在用户屏幕上显示 1 个引导标注，持续 5 秒。',
        }
      },
      connected: () => true,
      defaultDurationMs: () => 5000,
    }
    const ctx = await setup(service)
    const result = await annotate(ctx, {
      items: [{ kind: 'rect', x: 100, y: 120, w: 300, h: 80, label: '设置' }],
    })
    expect(result.isError).toBe(false)
    expect(calls).toHaveLength(1)
    expect(calls[0]?.items).toEqual([{ kind: 'rect', x: 100, y: 120, w: 300, h: 80, label: '设置' }])
    expect(calls[0]?.durationMs).toBeUndefined()
    expect(text(result)).toContain('1 个引导标注')

    await annotate(ctx, {
      items: [{ kind: 'arrow', fromX: 300, fromY: 400, toX: 500, toY: 300 }],
      durationMs: 7000,
    })
    expect(calls[1]?.durationMs).toBe(7000)
  })

  it('reports a clear message when the host service or helper is missing', async () => {
    const ctx = await setup()
    const result = await annotate(ctx, {
      items: [{ kind: 'label', x: 500, y: 300, text: '先打开设置' }],
    })
    expect(result.isError).toBe(false)
    expect(text(result)).toContain('未就绪')

    const disconnected: GuideAnnotationService = {
      annotate(items) {
        return {
          ok: false,
          delivered: false,
          count: items.length,
          durationMs: 5000,
          message: 'Skydive 标识未连接或未运行，1 个标注没有显示。请先启用 Skydive 后再试。',
        }
      },
      connected: () => false,
      defaultDurationMs: () => 5000,
    }
    const ctx2 = await setup(disconnected)
    const missing = await annotate(ctx2, {
      items: [{ kind: 'label', x: 500, y: 300, text: '先打开设置' }],
    })
    expect(missing.isError).toBe(false)
    expect(text(missing)).toContain('未连接')
  })

  it('is registered by the Computer Use plugin next to the GUI tools', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountCoreToolsRuntime(ctx)
    applyComputerUse(ctx, createFakeDesktopBackend(), resolveComputerUseConfig({}))
    expect(ctx.tools.get(GUIDE_TOOL_NAME)).toBeDefined()
    expect(ctx.tools.get('click')).toBeDefined()
  })
})
