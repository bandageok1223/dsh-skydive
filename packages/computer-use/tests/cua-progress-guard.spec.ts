import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { defineTool, type ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { executeTestTool, mountCoreToolsRuntime } from './fixtures/dsh-runtime.ts'
import {
  apply,
  classifyHardFailures,
  CUA_CIRCUIT_OPEN,
  CUA_PROGRESS_GUARD_ENABLE_ENV,
  CUA_PROGRESS_GUARD_SOURCE,
  CuaProgressCircuitBreaker,
  isTypedProgress,
  normalizeCuaProgressGuardOptions,
  resolveCuaProgressGuardEnabled,
} from '../src/cua-progress-guard.ts'
import * as progressGuardModule from '../src/cua-progress-guard.ts'

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

function fakeTool(name: string, run: (payload: string) => unknown) {
  return defineTool({
    name,
    description: `Progress guard fixture ${name}.`,
    parameters: { payload: { type: 'string', description: 'Test payload.' } },
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute(args) { return run(args.payload ?? '') as never },
  })
}

async function call(ctx: Context, name: string, agentId?: string, payload = 'x'): Promise<ToolExecutionResult> {
  return executeTestTool(ctx, {
    signal: new AbortController().signal,
    callId: ToolCallId(`progress-${Math.random()}`),
    name,
    arguments: { payload },
    ...(agentId === undefined ? {} : { agent: { id: agentId } as never }),
  })
}

describe('configuration and result classification', () => {
  it('defaults off with env override and validates bounded options', () => {
    expect(resolveCuaProgressGuardEnabled({}, {})).toBe(false)
    expect(resolveCuaProgressGuardEnabled({ enabled: true }, {})).toBe(true)
    expect(resolveCuaProgressGuardEnabled({ enabled: false }, { [CUA_PROGRESS_GUARD_ENABLE_ENV]: 'on' })).toBe(true)
    expect(resolveCuaProgressGuardEnabled({ enabled: true }, { [CUA_PROGRESS_GUARD_ENABLE_ENV]: '0' })).toBe(false)
    expect(normalizeCuaProgressGuardOptions()).toMatchObject({ failureThreshold: 4, windowMs: 120_000, cooldownMs: 60_000 })
    expect(normalizeCuaProgressGuardOptions().tools).toEqual(['cua_run_code', 'sky_batch', 'sky_file_dialog'])
    expect(normalizeCuaProgressGuardOptions({ tools: ['cua_run_code', 'cua_run_code'] }).tools).toEqual(['cua_run_code'])
    expect(() => normalizeCuaProgressGuardOptions({ failureThreshold: 1 })).toThrow(/failureThreshold/)
    expect(() => normalizeCuaProgressGuardOptions({ failureThreshold: 13 })).toThrow(/failureThreshold/)
    expect(() => normalizeCuaProgressGuardOptions({ cooldownMs: 999 })).toThrow(/cooldownMs/)
    expect(() => normalizeCuaProgressGuardOptions({ tools: [] })).toThrow(/tools/)
    expect(() => normalizeCuaProgressGuardOptions({ tools: ['bad name!'] })).toThrow(/invalid tool name/)
    expect(() => normalizeCuaProgressGuardOptions({ now: 'tomorrow' as never })).toThrow(/now/)
  })

  it('extracts hard native/foreground codes from thrown errors and successful log payloads', () => {
    expect(classifyHardFailures({ isError: true, error: { message: 'NATIVE_OPERATION 0x80070057 while reading dialog' } })).toEqual(['NATIVE_OPERATION'])
    expect(classifyHardFailures({ isError: false, value: { logs: ['ERR NATIVE_IO: NATIVE_EOF', 'cleanup NATIVE_CLEANUP'] } })).toEqual(['NATIVE_EOF'])
    expect(classifyHardFailures({ isError: false, content: [{ type: 'text', text: 'ERROR preflight: FOREGROUND_DENIED unavailable' }] })).toEqual(['FOREGROUND_DENIED'])
  })

  it('does not count ordinary stale-observation errors, code-like prose or untyped success as failure progress', () => {
    expect(classifyHardFailures({ isError: true, error: { message: 'OBSERVATION_REQUIRED: take a fresh screenshot' } })).toEqual([])
    expect(classifyHardFailures({ isError: true, error: { message: 'WINDOW_CHANGED; STALE_SNAPSHOT' } })).toEqual([])
    expect(classifyHardFailures({ isError: false, value: { text: 'the string NATIVE_EXITED is documentation only', status: 'ok' } })).toEqual([])
    expect(isTypedProgress({ isError: false, value: { ok: true, status: 'matched' } })).toBe(true)
    expect(isTypedProgress({ isError: false, value: { ok: true, status: 'selected' } })).toBe(true)
    expect(isTypedProgress({ isError: false, value: { ok: true, status: 'completed', op: 'fill' } })).toBe(true)
    expect(isTypedProgress({ isError: false, value: { ok: true, status: 'completed', op: 'upload' } })).toBe(true)
    expect(isTypedProgress({ isError: false, value: { ok: true, status: 'completed', op: 'inspect' } })).toBe(false)
    expect(isTypedProgress({ isError: false, value: { ok: true, status: 'completed', op: 'targets' } })).toBe(false)
    expect(isTypedProgress({ isError: false, value: { ok: true, status: 'completed', op: 'run', dispatched: 4 } })).toBe(true)
    expect(isTypedProgress({ isError: false, value: { ok: true, status: 'completed', op: 'run', dispatched: 0 } })).toBe(false)
    expect(isTypedProgress({ isError: false, value: { ok: false, status: 'matched' } })).toBe(false)
    expect(isTypedProgress({ isError: true, value: { ok: true, status: 'matched' } })).toBe(false)
    expect(isTypedProgress({ isError: false, value: { logs: ['screenshot'] } })).toBe(false)
  })

  it('never classifies its own CUA_CIRCUIT_OPEN denial as another native failure', () => {
    const denial = {
      isError: true,
      content: [{ type: 'text', text: 'Error: CUA_CIRCUIT_OPEN: 4 hard CUA failures (latest NATIVE_EXITED) occurred' }],
      error: { message: 'paused', info: { name: CUA_PROGRESS_GUARD_SOURCE, code: CUA_CIRCUIT_OPEN, reason: 'NATIVE_EXITED' } },
    }
    expect(classifyHardFailures(denial)).toEqual([])
  })
})

describe('deterministic sliding-window breaker', () => {
  function clock(start = 1_000_000) {
    const state = { value: start }
    return { now: () => state.value, advance(ms: number) { state.value += ms } }
  }
  const hard = (code = 'NATIVE_OPERATION'): ToolExecutionResult => ({ isError: true, error: { message: `${code}: broken bridge` }, content: [] })

  it('opens after changing hard-error codes accumulate, not only when one error repeats', () => {
    const time = clock()
    const breaker = new CuaProgressCircuitBreaker({ enabled: true, failureThreshold: 3, windowMs: 10_000, cooldownMs: 5_000, now: time.now })
    const exec = { name: 'cua_run_code', agent: { id: 'agent-a' } }
    breaker.observe(exec, hard('NATIVE_OPERATION'))
    breaker.observe(exec, hard('FOREGROUND_DENIED'))
    expect(breaker.guard(exec as never)).toBeUndefined()
    breaker.observe(exec, { isError: false, value: { logs: ['ERR NATIVE_IO: NATIVE_EOF'] } })
    expect(breaker.guard(exec as never)).toMatchObject({ info: { name: CUA_PROGRESS_GUARD_SOURCE, code: CUA_CIRCUIT_OPEN, reason: 'NATIVE_EOF' } })
    expect(breaker.snapshot('agent-a')).toMatchObject({ recentFailures: 3, hardFailureCount: 3, lastCode: 'NATIVE_EOF', openUntil: time.now() + 5_000 })
  })

  it('neutral screenshot/shell successes do not erase action-path failures, while a typed receipt resets them', () => {
    const time = clock()
    const breaker = new CuaProgressCircuitBreaker({ enabled: true, failureThreshold: 3, windowMs: 10_000, cooldownMs: 5_000, now: time.now })
    const exec = { name: 'cua_run_code', agent: { id: 'agent-a' } }
    breaker.observe(exec, hard())
    breaker.observe(exec, { isError: false, value: { logs: ['screenshot captured'] } })
    breaker.observe(exec, hard('NATIVE_EXITED'))
    expect(breaker.snapshot('agent-a').recentFailures).toBe(2)
    breaker.observe(exec, { isError: false, value: { ok: true, status: 'selected' } })
    expect(breaker.snapshot('agent-a')).toMatchObject({ recentFailures: 0, totalHardFailures: 0 })
    breaker.observe(exec, hard())
    breaker.observe(exec, hard())
    expect(breaker.guard(exec as never)).toBeUndefined()
    breaker.observe(exec, hard())
    expect(breaker.guard(exec as never)).toBeDefined()
  })

  it('lets an unguarded structured browser action reset CUA failures as real progress', () => {
    const breaker = new CuaProgressCircuitBreaker({ enabled: true, failureThreshold: 2, windowMs: 10_000, cooldownMs: 5_000 })
    const cua = { name: 'cua_run_code', agent: { id: 'agent-a' } }
    breaker.observe(cua, hard())
    breaker.observe({ name: 'sky_browser', agent: { id: 'agent-a' } }, { isError: false, value: { ok: true, status: 'completed', op: 'fill' } })
    expect(breaker.snapshot('agent-a').recentFailures).toBe(0)
    breaker.observe(cua, hard())
    expect(breaker.guard(cua as never)).toBeUndefined()
    breaker.observe({ name: 'sky_browser', agent: { id: 'agent-a' } }, { isError: false, value: { ok: true, status: 'completed', op: 'inspect' } })
    expect(breaker.snapshot('agent-a').recentFailures).toBe(1)
    breaker.observe(cua, hard())
    expect(breaker.guard(cua as never)).toBeDefined()
    expect(breaker.guard({ name: 'sky_browser', agent: { id: 'agent-a' } } as never)).toBeUndefined()
  })

  it('prunes failures outside the rolling window, isolates agents and reopens a fresh window after cooldown', () => {
    const time = clock()
    const breaker = new CuaProgressCircuitBreaker({ enabled: true, failureThreshold: 3, windowMs: 10_000, cooldownMs: 5_000, now: time.now })
    const a = { name: 'cua_run_code', agent: { id: 'agent-a' } }
    const b = { name: 'cua_run_code', agent: { id: 'agent-b' } }
    breaker.observe(a, hard()); time.advance(10_001)
    breaker.observe(a, hard()); breaker.observe(a, hard())
    expect(breaker.snapshot('agent-a').recentFailures).toBe(2)
    breaker.observe(b, hard()); breaker.observe(b, hard())
    expect(breaker.snapshot('agent-b').recentFailures).toBe(2)
    expect(breaker.guard(b as never)).toBeUndefined()
    breaker.observe(a, hard())
    expect(breaker.guard(a as never)).toMatchObject({ info: { code: CUA_CIRCUIT_OPEN } })
    expect(breaker.guard(b as never)).toBeUndefined()
    expect(breaker.guard({ name: 'read', agent: { id: 'agent-a' } } as never)).toBeUndefined()
    time.advance(4_999)
    expect(breaker.guard(a as never)).toBeDefined()
    time.advance(1)
    expect(breaker.guard(a as never)).toBeUndefined()
    expect(breaker.snapshot('agent-a').recentFailures).toBe(0)
    breaker.observe(a, hard())
    expect(breaker.guard(a as never)).toBeUndefined()
  })

  it('a denial does not increment failures, move lastCode or extend the original cooldown', () => {
    const time = clock()
    const breaker = new CuaProgressCircuitBreaker({ enabled: true, failureThreshold: 2, windowMs: 10_000, cooldownMs: 5_000, now: time.now })
    const exec = { name: 'cua_run_code', agent: { id: 'agent-a' } }
    breaker.observe(exec, hard('NATIVE_EXITED'))
    breaker.observe(exec, hard('FOREGROUND_DENIED'))
    const opened = breaker.snapshot('agent-a')
    expect(opened).toMatchObject({ recentFailures: 2, totalHardFailures: 2, lastCode: 'FOREGROUND_DENIED' })
    const denial: ToolExecutionResult = { isError: true, content: [{ type: 'text', text: 'CUA_CIRCUIT_OPEN latest NATIVE_EXITED' }], error: { message: 'paused', info: { name: CUA_PROGRESS_GUARD_SOURCE, code: CUA_CIRCUIT_OPEN, reason: 'FOREGROUND_DENIED' } } }
    time.advance(1_000)
    for (let i = 0; i < 8; i++) breaker.observe(exec, denial)
    expect(breaker.snapshot('agent-a')).toMatchObject({ recentFailures: 2, totalHardFailures: 2, lastCode: 'FOREGROUND_DENIED', openUntil: opened.openUntil })
    expect(breaker.guard(exec as never)).toBeDefined()
    time.advance(4_000)
    expect(breaker.guard(exec as never)).toBeUndefined()
  })
})

describe('real DSH tool pipeline wiring', () => {
  it('declares Cordis tools injection so the real plugin loader does not deny ctx.tools', () => {
    expect(progressGuardModule.name).toBe('tool-cua-progress-guard')
    expect(progressGuardModule.inject).toEqual(['tools'])
  })

  it('stays inactive by default and mounts monotonic guard + final-result observer when enabled', async () => {
    const ctx = new Context(); contexts.push(ctx)
    await mountCoreToolsRuntime(ctx)
    let runs = 0
    ctx.tools.register(fakeTool('cua_run_code', () => { runs++; throw new Error('NATIVE_EXITED: helper gone') }))
    apply(ctx, {})
    for (let i = 0; i < 5; i++) await call(ctx, 'cua_run_code', 'inactive-agent')
    expect(runs).toBe(5)
    apply(ctx, { enabled: true, failureThreshold: 3, windowMs: 10_000, cooldownMs: 5_000 })
    for (let i = 0; i < 3; i++) expect((await call(ctx, 'cua_run_code', 'active-agent')).isError).toBe(true)
    expect(runs).toBe(8)
    const denied = await call(ctx, 'cua_run_code', 'active-agent')
    expect(runs).toBe(8)
    expect(denied.isError).toBe(true)
    expect(denied.error.info).toMatchObject({ name: CUA_PROGRESS_GUARD_SOURCE, code: CUA_CIRCUIT_OPEN })
    expect(JSON.stringify(denied.content)).toContain('Do not replay the batch')
  })

  it('denies only guarded tools for the tripped agent; coordination and other agents still execute', async () => {
    const ctx = new Context(); contexts.push(ctx)
    await mountCoreToolsRuntime(ctx)
    let cuaRuns = 0
    let otherRuns = 0
    let echoRuns = 0
    ctx.tools.register(fakeTool('cua_run_code', () => { cuaRuns++; return { logs: ['ERR FOREGROUND_DENIED: foreground belongs to user'] } }))
    ctx.tools.register(fakeTool('pwsh', () => { otherRuns++; throw new Error('NATIVE_IO: pipe closed') }))
    ctx.tools.register(fakeTool('echo', () => { echoRuns++; return { ok: true, status: 'coordination' } }))
    apply(ctx, { enabled: true, tools: ['cua_run_code', 'pwsh'], failureThreshold: 2, windowMs: 10_000, cooldownMs: 5_000 })
    await call(ctx, 'cua_run_code', 'A', 'outer-success-with-nested-error')
    await call(ctx, 'pwsh', 'A', 'different-transport-error')
    expect(cuaRuns).toBe(1); expect(otherRuns).toBe(1)
    const deniedCua = await call(ctx, 'cua_run_code', 'A')
    const deniedShell = await call(ctx, 'pwsh', 'A')
    expect(deniedCua.isError).toBe(true); expect(deniedShell.isError).toBe(true)
    expect(cuaRuns).toBe(1); expect(otherRuns).toBe(1)
    const echo = await call(ctx, 'echo', 'A')
    const otherAgent = await call(ctx, 'cua_run_code', 'B', 'independent-agent')
    expect(echo.isError).toBe(false); expect(otherAgent.isError).toBe(false)
    expect(echoRuns).toBe(1); expect(cuaRuns).toBe(2)
  })

  it('resets the real runtime breaker on a typed successful receipt', async () => {
    const ctx = new Context(); contexts.push(ctx)
    await mountCoreToolsRuntime(ctx)
    let cuaRuns = 0
    let progressRuns = 0
    ctx.tools.register(fakeTool('cua_run_code', () => { cuaRuns++; throw new Error('WINDOW_OBSCURED: overlay covers dialog') }))
    ctx.tools.register(fakeTool('sky_file_dialog', () => { progressRuns++; return { ok: true, version: 1, status: 'selected' } }))
    apply(ctx, { enabled: true, tools: ['cua_run_code', 'sky_file_dialog'], failureThreshold: 3, windowMs: 10_000, cooldownMs: 5_000 })
    await call(ctx, 'cua_run_code', 'A'); await call(ctx, 'cua_run_code', 'A')
    const selected = await call(ctx, 'sky_file_dialog', 'A')
    expect(selected.isError).toBe(false)
    await call(ctx, 'cua_run_code', 'A'); await call(ctx, 'cua_run_code', 'A')
    expect((await call(ctx, 'cua_run_code', 'A')).isError).toBe(true)
    expect(cuaRuns).toBe(5)
    expect(progressRuns).toBe(1)
    expect((await call(ctx, 'cua_run_code', 'A')).isError).toBe(true)
    expect(cuaRuns).toBe(5)
  })
})
