import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountCoreToolsRuntime } from './fixtures/dsh-runtime.ts'
import type { SkyBrowserReceipt } from '../src/sky-browser.ts'
import {
  apply, createSkyPlaybookTool, executeSkyPlaybook, loadPlaybooks, SKY_PLAYBOOK_TOOL_NAME, validatePlaybook,
} from '../src/sky-playbook.ts'

const cleanup: (() => void | Promise<void>)[] = []
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn() })
function dir() { const value = mkdtempSync(join(tmpdir(), 'sky-playbook-')); cleanup.push(() => rmSync(value, { recursive: true, force: true })); return value }
function file(dirname: string, name = 'demo.mp4', bytes = 16) { const path = join(dirname, name); writeFileSync(path, Buffer.alloc(bytes, 3)); return path }
const DEFINITION = {
  schemaVersion: 1, name: 'upload-form', version: '1.0.0', description: 'Fill and upload on a semantic form.',
  params: { title: { type: 'string', minLength: 1, maxLength: 200 }, desc: { type: 'string', minLength: 0, maxLength: 2000 }, video: { type: 'file' } },
  steps: [
    { id: 'details', action: 'fill', fields: [{ target: { name: '标题', role: 'textbox', type: 'text' }, text: '{{title}}' }, { target: { name: '简介', role: 'textbox' }, text: '{{desc}}' }] },
    { id: 'prepare', action: 'click', target: { name: '准备投稿', role: 'button' } },
    { id: 'attach', action: 'upload', target: { type: 'file' }, file: '{{video}}' },
    { id: 'accepted', action: 'expect', text: '已接收 {{videoName}}', timeoutMs: 800 },
  ],
}

describe('reviewed recipe loading and validation', () => {
  it('loads bounded declarative recipes and reports invalid siblings without throwing', () => {
    const root = dir()
    writeFileSync(join(root, 'ok.json'), JSON.stringify(DEFINITION))
    writeFileSync(join(root, 'bad.json'), JSON.stringify({ ...DEFINITION, name: 'bad', steps: [{ id: 'x', action: 'evaluate', expression: 'alert(1)' }] }))
    writeFileSync(join(root, 'ignored.txt'), 'not a recipe')
    const loaded = loadPlaybooks(root)
    expect(loaded.recipes.map(r => r.name)).toEqual(['upload-form'])
    expect(loaded.diagnostics).toEqual([expect.objectContaining({ file: 'bad.json', code: 'RECIPE_INVALID' })])
    expect(loaded.diagnostics[0]?.message).toMatch(/unsupported action/)
    expect(loadPlaybooks(join(root, 'missing')).diagnostics[0]?.code).toBe('RECIPES_DIR_NOT_FOUND')
  })

  it('rejects executable/unknown fields, duplicate ids, bad bounds and undeclared templates', () => {
    const base = structuredClone(DEFINITION) as any
    expect(validatePlaybook(base).name).toBe('upload-form')
    const cases: ((draft: any) => void)[] = [
      d => { d.schemaVersion = 2 }, d => { d.name = 'Bad Name' }, d => { d.version = 'v1' }, d => { d.expression = 'arbitrary()' },
      d => { d.params.title.minLength = 5; d.params.title.maxLength = 2 }, d => { d.params.evil = { type: 'object' } },
      d => { d.steps[0].id = d.steps[1].id }, d => { d.steps[0].fields[0].text = '{{undeclared}}' },
      d => { d.steps[1].target = {} }, d => { d.steps[1].left = 10 }, d => { d.steps[0].fields[0].text = 'hidden\u0000' },
      d => { d.steps[3].timeoutMs = 100 }, d => { d.steps = [] },
    ]
    for (const mutate of cases) { const draft = structuredClone(base); mutate(draft); expect(() => validatePlaybook(draft)).toThrow() }
    const undeclared = structuredClone(base); undeclared.steps[3].text = '{{size}}'; expect(() => validatePlaybook(undeclared)).toThrow(/undeclared parameter size/)
  })
})

describe('preview, parameter binding and fail-closed execution', () => {
  const validDefinition = DEFINITION
  it('validates params in preview without opening browser; rejects missing/unknown/bad file before dispatch', async () => {
    const root = dir(); writeFileSync(join(root, 'ok.json'), JSON.stringify(validDefinition)); const video = file(root)
    let calls = 0
    const browser = (async () => { calls++; throw new Error('must not open browser in preview') }) as any
    const preview = await executeSkyPlaybook({ op: 'run', name: 'upload-form', params: { title: '标题', desc: '简介', video } }, { recipesDir: root, browser })
    expect(preview).toMatchObject({ ok: true, status: 'preview', mode: 'preview', name: 'upload-form', plan: [{ id: 'details', action: 'fill' }, { id: 'prepare', action: 'click' }, { id: 'attach', action: 'upload' }, { id: 'accepted', action: 'expect' }] })
    expect(preview.metrics).toEqual({ durationMs: expect.any(Number), browserCalls: 0 }); expect(calls).toBe(0)
    for (const params of [{ desc: '简介', video }, { title: '标题', desc: '简介', video, extra: 'no' }, { title: '', desc: '简介', video }, { title: '标题', desc: '简介', video: 'relative.mp4' }]) {
      const bad = await executeSkyPlaybook({ op: 'run', name: 'upload-form', params, mode: 'run' }, { recipesDir: root, browser })
      expect(bad.ok).toBe(false); expect(bad.dispatched).toBe(0); expect(bad.code).toMatch(/PARAMETER/)
    }
    expect(calls).toBe(0)
  })

  it('lists/shows metadata and registers only when enabled with a recipe directory and endpoint', async () => {
    const root = dir(); writeFileSync(join(root, 'ok.json'), JSON.stringify(validDefinition))
    const listed = await executeSkyPlaybook({ op: 'list' }, { recipesDir: root })
    expect(listed.recipes).toEqual([{ name: 'upload-form', version: '1.0.0', description: DEFINITION.description, params: ['title', 'desc', 'video'] }])
    const shown = await executeSkyPlaybook({ op: 'show', name: 'upload-form' }, { recipesDir: root })
    expect(shown.playbook).toEqual(validDefinition)
    expect((await executeSkyPlaybook({ op: 'show', name: 'missing' }, { recipesDir: root })).code).toBe('PLAYBOOK_NOT_FOUND')
    const ctx = new Context(); cleanup.push(() => ctx.fiber.dispose()); await mountCoreToolsRuntime(ctx)
    apply(ctx, { enabled: true, recipesDir: root })
    expect(ctx.tools.get(SKY_PLAYBOOK_TOOL_NAME)).toBeUndefined()
    apply(ctx, { enabled: true, recipesDir: root, endpoint: 'http://127.0.0.1:9' })
    expect(ctx.tools.get(SKY_PLAYBOOK_TOOL_NAME)?.parameters).toMatchObject({ type: 'object', additionalProperties: false, required: ['op'] })
    const direct = createSkyPlaybookTool({ recipesDir: root, endpoint: 'http://127.0.0.1:9' })
    expect((await (direct.execute as any)({ op: 'run', name: 'upload-form', params: { title: 'x', desc: '', video: file(root) }, mode: 'preview' }, {})).status).toBe('preview')
  })

  it('stops after first failed mutation, preserves partial receipt, and never retries or proceeds to later upload', async () => {
    const root = dir(); const video = file(root)
    // Valid params only; expect template is not needed because run must stop at fill.
    writeFileSync(join(root, 'ok.json'), JSON.stringify(validDefinition))
    const calls: any[] = []
    const inspect: SkyBrowserReceipt = { ok: true, version: 1, op: 'inspect', status: 'completed', dispatched: 0, mayHaveSideEffects: false, refs: [{ ref: 's1', tag: 'input', role: 'textbox', type: 'text', name: '标题' }, { ref: 's2', tag: 'textarea', role: 'textbox', name: '简介' }], metrics: { durationMs: 1, cdpCalls: 1 } }
    const browser = (async (args: any) => {
      calls.push(args)
      if (args.op === 'inspect') return inspect
      if (args.op === 'fill') return { ok: false, version: 1, op: 'fill', status: 'failed', code: 'READBACK_MISMATCH', message: 'second field did not stick', dispatched: 2, mayHaveSideEffects: true, fields: [], metrics: { durationMs: 2, cdpCalls: 1 } }
      throw new Error('must not reach click/upload')
    }) as any
    const result = await executeSkyPlaybook({ op: 'run', name: 'upload-form', mode: 'run', targetId: 'page-1', params: { title: '新标题', desc: '新简介', video } }, { recipesDir: root, browser, endpoint: 'http://127.0.0.1:9' })
    expect(result).toMatchObject({ ok: false, status: 'failed', code: 'READBACK_MISMATCH', failedStep: 'details', dispatched: 2, mayHaveSideEffects: true })
    expect(result.completed).toHaveLength(1); expect(result.completed?.[0]).toMatchObject({ id: 'details', ok: false })
    expect(calls.map(c => c.op)).toEqual(['inspect', 'fill'])
    expect(calls[1].fields).toEqual([{ ref: 's1', text: '新标题' }, { ref: 's2', text: '新简介' }])
  })
})
