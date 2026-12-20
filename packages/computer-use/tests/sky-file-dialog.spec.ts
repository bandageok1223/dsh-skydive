import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { executeTestTool, mountCoreToolsRuntime } from './fixtures/dsh-runtime.ts'
import {
  apply,
  compileChooseFile,
  createSkyFileDialogTool,
  createWindowsUiaFileDialogExecutor,
  executeSkyFileDialog,
  resolveSkyFileDialogEnabled,
  SKY_FILE_DIALOG_ENABLE_ENV,
  SKY_FILE_DIALOG_TOOL_NAME,
  WINDOWS_UIA_OPEN_DIALOG_SCRIPT,
  type NativeDialogRaw,
  type SkyFileDialogExecutor,
} from '../src/sky-file-dialog.ts'

const roots: string[] = []
const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose?.()
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'sky-file-dialog-'))
  roots.push(dir)
  const file = join(dir, '稿件 sample.mp4')
  writeFileSync(file, Buffer.alloc(4096, 7))
  return { dir, file, real: realpathSync.native(file) }
}

describe('canary policy and input compilation', () => {
  it('is default-off with explicit env override', () => {
    expect(resolveSkyFileDialogEnabled({}, {})).toBe(false)
    expect(resolveSkyFileDialogEnabled({ enabled: true }, {})).toBe(true)
    expect(resolveSkyFileDialogEnabled({ enabled: false }, { [SKY_FILE_DIALOG_ENABLE_ENV]: '1' })).toBe(true)
    expect(resolveSkyFileDialogEnabled({ enabled: true }, { [SKY_FILE_DIALOG_ENABLE_ENV]: 'off' })).toBe(false)
    expect(resolveSkyFileDialogEnabled({ enabled: true }, { [SKY_FILE_DIALOG_ENABLE_ENV]: 'unexpected' })).toBe(true)
  })

  it('accepts one existing regular file and normalizes only the allowed fields', () => {
    const { file, real } = fixture()
    expect(compileChooseFile({ op: 'choose', path: file }, { platform: 'win32' })).toEqual({
      version: 1, op: 'choose', path: real, dialogTitles: ['打开', 'Open'], timeoutMs: 8000,
    })
    expect(compileChooseFile({ op: 'choose', path: file, dialogTitle: '  选择文件 ', timeoutMs: 15000 }, { platform: 'win32' })).toMatchObject({
      dialogTitles: ['选择文件'], timeoutMs: 15000,
    })
  })

  it('rejects unsupported platforms, traversal-looking invalid input, missing/empty/directory targets and unknown options', () => {
    const { dir, file } = fixture()
    const empty = join(dir, 'empty.bin'); writeFileSync(empty, '')
    const run = (input: unknown) => () => compileChooseFile(input, { platform: 'win32' })
    expect(() => compileChooseFile({ op: 'choose', path: file }, { platform: 'darwin' })).toThrow(/UNSUPPORTED_PLATFORM/)
    expect(run({ op: 'choose', path: 'relative.mp4' })).toThrow(/absolute/)
    expect(run({ op: 'choose', path: join(dir, 'missing.mp4') })).toThrow(/FILE_NOT_FOUND/)
    expect(run({ op: 'choose', path: empty })).toThrow(/EMPTY_FILE/)
    expect(run({ op: 'choose', path: dir })).toThrow(/NOT_A_FILE/)
    expect(run({ op: 'choose', path: file + '\u0000evil' })).toThrow(/literal absolute/)
    expect(run({ op: 'choose', path: file, dialogTitle: 'Open\nOther' })).toThrow(/dialogTitle/)
    expect(run({ op: 'choose', path: file, timeoutMs: 999 })).toThrow(/timeoutMs/)
    expect(run({ op: 'click', path: file })).toThrow(/op must be/)
    expect(run({ op: 'choose', path: file, useSystemInput: true })).toThrow(/unknown argument/)
  })
})

describe('typed receipt boundary', () => {
  it('returns verified selected receipt without exposing the path and reports wall metrics', async () => {
    const { file, real } = fixture()
    const seen: unknown[] = []
    const executor: SkyFileDialogExecutor = { async choose(request) { seen.push(request); return { ok: true, status: 'submitted', dialogTitle: '打开', processId: 42, processName: 'chrome', filenameVerified: true, invoked: true, dialogClosed: true } } }
    const receipt = await executeSkyFileDialog({ op: 'choose', path: file }, { executor, platform: 'win32' })
    expect(receipt).toMatchObject({
      ok: true, version: 1, status: 'selected', fileName: basename(real), sizeBytes: statSync(real).size,
      dialog: { title: '打开', processId: 42, processName: 'chrome' },
      verified: { filenameBeforeInvoke: true, dialogClosed: true },
    })
    expect(receipt).not.toHaveProperty('code')
    expect(JSON.stringify(receipt)).not.toContain(dirname(real))
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ path: real, dialogTitles: ['打开', 'Open'], timeoutMs: 8000 })
    expect((receipt as any).metrics.durationMs).toBeGreaterThanOrEqual(0)
  })

  it('fails closed with normalized statuses and sanitized candidate context', async () => {
    const { file } = fixture()
    const response = (raw: NativeDialogRaw) => executeSkyFileDialog({ op: 'choose', path: file }, { platform: 'win32', executor: { async choose() { return raw } } })
    await expect(response({ ok: false, status: 'not_found', code: 'DIALOG_NOT_FOUND', message: 'none', dispatched: 0 })).resolves.toMatchObject({ ok: false, status: 'not_found', dispatched: 0, mayHaveSideEffects: false })
    await expect(response({ ok: false, status: 'ambiguous', code: 'DIALOG_AMBIGUOUS', message: 'two', dispatched: 0, candidates: [{ title: '打开', processId: 7 }, { title: '打开', processId: 8 }] })).resolves.toMatchObject({ ok: false, status: 'ambiguous', candidates: [{ title: '打开', processId: 7 }, { title: '打开', processId: 8 }] })
    await expect(response({ ok: false, status: 'unsupported', code: 'VALUE_PATTERN_UNAVAILABLE', message: 'no', dispatched: 0 })).resolves.toMatchObject({ ok: false, status: 'unsupported', dispatched: 0 })
    await expect(response({ ok: false, status: 'timeout', code: 'UIA_HELPER_TIMEOUT', message: 'slow', dispatched: 0 })).resolves.toMatchObject({ ok: false, status: 'failed', code: 'UIA_HELPER_TIMEOUT' })
  })

  it('never treats a dialog that stayed open as selected and preserves uncertainty', async () => {
    const { file } = fixture()
    const executor: SkyFileDialogExecutor = { async choose() { return { ok: true, status: 'submitted', dialogTitle: '打开', processId: 42, filenameVerified: true, invoked: true, dialogClosed: false } } }
    const receipt = await executeSkyFileDialog({ op: 'choose', path: file }, { executor, platform: 'win32' })
    expect(receipt).toMatchObject({ ok: false, status: 'unconfirmed', code: 'DIALOG_STILL_OPEN', dispatched: 2, mayHaveSideEffects: true })
  })

  it('maps executor throws and unsupported platform to safe receipts', async () => {
    const { file } = fixture()
    await expect(executeSkyFileDialog({ op: 'choose', path: file }, { platform: 'linux' })).resolves.toMatchObject({ ok: false, status: 'unsupported', code: 'UNSUPPORTED_PLATFORM' })
    await expect(executeSkyFileDialog({ op: 'choose', path: file }, { platform: 'win32', executor: { async choose() { throw new Error('helper exploded') } } })).resolves.toMatchObject({ ok: false, status: 'failed', code: 'EXECUTOR_THREW', dispatched: 0 })
  })
})

describe('Windows UIA transport boundary', () => {
  it('passes only base64 request data and accepts one strict verified JSON line', async () => {
    const { file, real } = fixture()
    let captured: { script: string; payload: string; timeout: number } | undefined
    const executor = createWindowsUiaFileDialogExecutor(async (script, payload, timeout) => {
      captured = { script, payload, timeout }
      return { stdout: JSON.stringify({ ok: true, status: 'submitted', dialogTitle: '打开', processId: 42, processName: 'chrome', filenameVerified: true, invoked: true, dialogClosed: true }) + '\r\n', stderr: '', timedOut: false, code: 0 }
    })
    const receipt = await executeSkyFileDialog({ op: 'choose', path: file }, { platform: 'win32', executor })
    expect(receipt.ok).toBe(true)
    expect(captured?.script).toBe(WINDOWS_UIA_OPEN_DIALOG_SCRIPT)
    const decoded = JSON.parse(Buffer.from(captured!.payload, 'base64').toString('utf8'))
    expect(decoded).toEqual({ path: real, dialogTitles: ['打开', 'Open'], timeoutMs: 8000 })
    expect(captured!.script).toContain('SkyOpenDialogNativeBridge')
    expect(captured!.script).toContain('SetText($filenameHandle, $wantedPath)')
    expect(captured!.script).toContain('ControlId($_) -eq 1')
    expect(captured!.script).toContain('PostMessage(hWnd, 0x00F5')
    expect(captured!.script).not.toContain(real)
  })

  it('normalizes helper timeout, non-zero exit, empty output and malformed success', async () => {
    const { file } = fixture()
    const result = async (spawned: { stdout: string; stderr: string; timedOut: boolean; code: number | null }) => executeSkyFileDialog({ op: 'choose', path: file }, { platform: 'win32', executor: createWindowsUiaFileDialogExecutor(async () => spawned) })
    const base = { stdout: '', stderr: '', timedOut: false, code: 0 }
    await expect(result({ ...base, timedOut: true })).resolves.toMatchObject({ ok: false, status: 'failed', code: 'UIA_HELPER_TIMEOUT' })
    await expect(result({ ...base, code: 1, stderr: 'boom' })).resolves.toMatchObject({ ok: false, status: 'failed', code: 'UIA_HELPER_EXIT' })
    await expect(result(base)).resolves.toMatchObject({ ok: false, status: 'failed', code: 'UIA_EMPTY_RESPONSE' })
    await expect(result({ ...base, stdout: '{"ok":true,"status":"submitted"}' })).resolves.toMatchObject({ ok: false, status: 'failed', code: 'UIA_PROTOCOL_ERROR' })
    await expect(result({ ...base, stdout: 'not-json' })).resolves.toMatchObject({ ok: false, status: 'failed', code: 'UIA_PROTOCOL_ERROR' })
  })
})

describe('Cordis registration', () => {
  it('projects a strict typed schema and only registers when the canary is enabled', async () => {
    const ctx = new Context(); contexts.push(ctx)
    await mountCoreToolsRuntime(ctx)
    apply(ctx, {})
    expect(ctx.tools.get(SKY_FILE_DIALOG_TOOL_NAME)).toBeUndefined()
    apply(ctx, { enabled: true })
    const tool = ctx.tools.get(SKY_FILE_DIALOG_TOOL_NAME)
    expect(tool?.name).toBe('sky_file_dialog')
    expect(tool?.description).toMatch(/single|ONE/i)
    expect(tool?.parameters).toMatchObject({ type: 'object', additionalProperties: false, required: ['op', 'path'] })
    expect((tool?.parameters as any).properties.op.const).toBe('choose')
    // The registered default executor is Windows-only; platform guards return a receipt rather than throwing.
    const synthetic = await (createSkyFileDialogTool({ executor: { async choose() { throw new Error('must not execute on invalid input') } } }).execute as any)({ op: 'choose', path: 'relative.mp4' }, {})
    expect(synthetic).toMatchObject({ ok: false, status: 'invalid', dispatched: 0 })
  })

  it('passes a verified receipt end-to-end through the real DSH tool runtime and output schema', async () => {
    const ctx = new Context(); contexts.push(ctx)
    await mountCoreToolsRuntime(ctx)
    const { file } = fixture()
    const seen: unknown[] = []
    ctx.tools.register(createSkyFileDialogTool({
      executor: {
        async choose(request) {
          seen.push(request)
          return { ok: true, status: 'submitted', dialogTitle: '打开', processId: 42, processName: 'chrome', filenameVerified: true, invoked: true, dialogClosed: true }
        },
      },
    }))
    const result = await executeTestTool(ctx, {
      signal: new AbortController().signal, callId: ToolCallId('sky-file-dialog-e2e'),
      name: SKY_FILE_DIALOG_TOOL_NAME, arguments: { op: 'choose', path: file },
    })
    expect(result.isError).toBe(false)
    expect((result as any).value).toMatchObject({ ok: true, version: 1, status: 'selected', fileName: basename(file), verified: { filenameBeforeInvoke: true, dialogClosed: true } })
    expect(seen).toHaveLength(1)
  })
})
