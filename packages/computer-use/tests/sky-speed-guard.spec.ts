import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { defineTool, type ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { executeTestTool, mountCoreToolsRuntime } from './fixtures/dsh-runtime.ts'
import * as speedGuardModule from '../src/sky-speed-guard.ts'
import {
  apply,
  checkBlindWait,
  checkYtDlpCommand,
  findBlindWait,
  guardToolExecution,
  resolveSkySpeedGuardEnabled,
  scanBlindWaits,
  SKY_BLIND_WAIT_BLOCKED,
  SKY_BOUNDED_NETWORK_REQUIRED,
  SKY_SPEED_GUARD_ENABLE_ENV,
  SKY_SPEED_GUARD_SOURCE,
} from '../src/sky-speed-guard.ts'

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

function fakeCodeTool(run: (code: string) => unknown) {
  return defineTool({
    name: 'cua_run_code',
    description: 'Speed guard CUA fixture.',
    parameters: { code: { type: 'string', description: 'Program code.' } },
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute(args) { return run(args.code ?? '') as never },
  })
}

function fakeShellTool(run: (command: string) => unknown) {
  return defineTool({
    name: 'pwsh',
    description: 'Speed guard shell fixture.',
    parameters: { command: { type: 'string', description: 'Shell command.' } },
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute(args) { return run(args.command ?? '') as never },
  })
}

async function call(ctx: Context, name: 'cua_run_code' | 'pwsh', input: string): Promise<ToolExecutionResult> {
  const args = name === 'cua_run_code' ? { code: input } : { command: input }
  return executeTestTool(ctx, {
    signal: new AbortController().signal,
    callId: ToolCallId(`speed-${Math.random()}`),
    name,
    arguments: args,
  })
}

describe('configuration and Cordis identity', () => {
  it('defaults on and honors config plus environment off switches', () => {
    expect(resolveSkySpeedGuardEnabled()).toBe(true)
    expect(resolveSkySpeedGuardEnabled({}, {})).toBe(true)
    expect(resolveSkySpeedGuardEnabled(undefined, {})).toBe(true)
    expect(resolveSkySpeedGuardEnabled({ enabled: false }, {})).toBe(false)
    for (const value of ['0', 'false', 'FALSE', ' off ', 'no']) {
      expect(resolveSkySpeedGuardEnabled({ enabled: true }, { [SKY_SPEED_GUARD_ENABLE_ENV]: value })).toBe(false)
    }
    for (const value of ['1', 'true', 'on', 'yes']) {
      expect(resolveSkySpeedGuardEnabled({ enabled: false }, { [SKY_SPEED_GUARD_ENABLE_ENV]: value })).toBe(true)
    }
    expect(resolveSkySpeedGuardEnabled({ enabled: false }, { [SKY_SPEED_GUARD_ENABLE_ENV]: 'unrecognised' })).toBe(false)
    expect(resolveSkySpeedGuardEnabled({}, { [SKY_SPEED_GUARD_ENABLE_ENV]: 'unrecognised' })).toBe(true)
  })

  it('exports the required Cordis plugin identity', () => {
    expect(speedGuardModule.name).toBe('tool-sky-speed-guard')
    expect(speedGuardModule.inject).toEqual(['tools'])
  })
})

describe('CUA blind-wait policy', () => {
  it('blocks setTimeout with numeric literal delays at and above 800 ms', () => {
    const equal = checkBlindWait('await page.click("OK"); setTimeout(() => {}, 800)')
    expect(equal).toBeDefined()
    expect(equal?.reason.startsWith(`${SKY_BLIND_WAIT_BLOCKED}:`)).toBe(true)
    expect(equal?.info).toEqual({ name: SKY_SPEED_GUARD_SOURCE, code: SKY_BLIND_WAIT_BLOCKED })
    expect(findBlindWait('setTimeout(fn, 801)')).toEqual({ kind: 'setTimeout', delayMs: 801 })
    expect(findBlindWait('setTimeout(fn, 1_200)')).toEqual({ kind: 'setTimeout', delayMs: 1200 })
    expect(findBlindWait('setTimeout(function(a, b) { return [a, b] }, 8e2)')).toEqual({ kind: 'setTimeout', delayMs: 800 })
    expect(findBlindWait('setTimeout(fn, 0x320)')?.delayMs).toBe(800)
    expect(findBlindWait('setTimeout(fn, (900))')?.delayMs).toBe(900)
  })

  it('allows short polling delays below 800 ms, ordinary clicks and non-literal delays', () => {
    expect(checkBlindWait('await page.click("OK");')).toBeUndefined()
    expect(checkBlindWait('setTimeout(() => poll(), 799)')).toBeUndefined()
    expect(checkBlindWait('setTimeout(poll, 300)')).toBeUndefined()
    expect(checkBlindWait('setTimeout(poll, 0)')).toBeUndefined()
    expect(checkBlindWait('setTimeout(poll, 7.99e2)')).toBeUndefined()
    expect(checkBlindWait('setTimeout(poll)')).toBeUndefined()
    expect(checkBlindWait('setTimeout(poll, pollInterval)')).toBeUndefined()
    expect(checkBlindWait('setTimeout(poll, 800 * 0)')).toBeUndefined()
  })

  it('gives actionable feedback about measured waits and short state/screen polling', () => {
    const denied = checkBlindWait('setTimeout(() => {}, 1000)')
    expect(denied).toBeDefined()
    expect(denied?.reason).toContain('35.7s+19.8s')
    expect(denied?.reason).toContain('>=800 ms')
    expect(denied?.reason).toContain('<800 ms')
    expect(denied?.reason).toContain('globalThis.__skyPace.act')
    expect(denied?.reason).toContain('globalThis.__skyPace.goto')
    expect(denied?.reason).toContain('globalThis.__skyPace.title')
    expect(denied?.reason).toMatch(/adaptive/i)
    expect(denied?.reason).toMatch(/state\/screen polling/i)
    expect(denied?.reason).toMatch(/comments?/i)
    expect(denied?.reason).toMatch(/does not bypass/i)
  })

  it('ignores setTimeout and sleep text inside comments, strings, templates and regex literals', () => {
    const code = [
      "const single = 'setTimeout(() => {}, 1000)';",
      'const double = "await sleep(1200)";',
      "const escaped = 'it\\'s setTimeout(fn, 900)';",
      '// setTimeout(fn, 2000)',
      '/* await sleep(1500); setTimeout(fn, 800) */',
      'const template = `setTimeout(fn, 700) and still ${"await sleep(1400)"}`;',
      'const regex = /setTimeout\\(fn, 1000\\)/;',
      'await page.click("OK");',
    ].join('\n')
    expect(scanBlindWaits(code)).toEqual([])
    expect(checkBlindWait(code)).toBeUndefined()
  })

  it('still catches real calls split by comments, template expressions and after division', () => {
    expect(findBlindWait('setTimeout /* timer */ (() => {}, /* delay */ 900)')?.delayMs).toBe(900)
    expect(findBlindWait('const s = `ready ${setTimeout(fn, 850)}`')?.delayMs).toBe(850)
    expect(findBlindWait('const ratio = total / count; setTimeout(fn, 901)')?.delayMs).toBe(901)
    expect(scanBlindWaits('setTimeout(fn, 800); await sleep(900)')).toEqual([
      { kind: 'setTimeout', delayMs: 800 },
      { kind: 'sleep', delayMs: 900 },
    ])
  })

  it('blocks common await sleep numeric delays at 800 ms while allowing shorter or dynamic ones', () => {
    expect(findBlindWait('await sleep(800)')).toEqual({ kind: 'sleep', delayMs: 800 })
    expect(findBlindWait('await sleep(1_250)')?.delayMs).toBe(1250)
    expect(findBlindWait('await sleep?.(8e2)')?.delayMs).toBe(800)
    expect(findBlindWait('await /* pause */ sleep( /* ms */ 950)')?.delayMs).toBe(950)
    expect(checkBlindWait('await sleep(799)')).toBeUndefined()
    expect(checkBlindWait('await sleep(delayMs)')).toBeUndefined()
    expect(checkBlindWait('async function f() { await page.click("OK") }')).toBeUndefined()
    const denied = checkBlindWait('await sleep(1000)')
    expect(denied?.reason.startsWith(`${SKY_BLIND_WAIT_BLOCKED}:`)).toBe(true)
    expect(denied?.info).toEqual({ name: SKY_SPEED_GUARD_SOURCE, code: SKY_BLIND_WAIT_BLOCKED })
  })

  it('routes only cua_run_code code strings through the pure decision', () => {
    expect(guardToolExecution({ name: 'read', arguments: { code: 'setTimeout(fn, 1000)' } })).toBeUndefined()
    expect(guardToolExecution({ name: 'cua_run_code', arguments: { code: 42 } })).toBeUndefined()
    expect(guardToolExecution({ name: 'cua_run_code', arguments: { code: 'await page.click("OK")' } })).toBeUndefined()
    expect(guardToolExecution({ name: 'cua_run_code', arguments: { code: 'setTimeout(fn, 800)' } })?.info).toEqual({
      name: SKY_SPEED_GUARD_SOURCE,
      code: SKY_BLIND_WAIT_BLOCKED,
    })
  })
})

describe('yt-dlp bounded-network policy', () => {
  it('rejects unbounded or incompletely bounded yt-dlp invocations with exact correction flags', () => {
    const unbounded = [
      'yt-dlp https://example.test/watch?v=1',
      'yt-dlp --socket-timeout 3 https://example.test/watch?v=1',
      'yt-dlp --retries 0 https://example.test/watch?v=1',
      'yt-dlp --socket-timeout 6 --retries 0 https://example.test/watch?v=1',
      'yt-dlp --socket-timeout 3 --retries 1 https://example.test/watch?v=1',
      'yt-dlp --socket-timeout 3 --retries 2 https://example.test/watch?v=1',
      'yt-dlp --socket-timeout 0 --retries 0 https://example.test/watch?v=1',
    ]
    for (const command of unbounded) {
      const denied = checkYtDlpCommand(command)
      expect(denied, command).toBeDefined()
      expect(denied?.reason.startsWith(`${SKY_BOUNDED_NETWORK_REQUIRED}:`)).toBe(true)
      expect(denied?.reason).toContain('--socket-timeout 3 --retries 0 --extractor-retries 0')
      expect(denied?.info).toEqual({ name: SKY_SPEED_GUARD_SOURCE, code: SKY_BOUNDED_NETWORK_REQUIRED })
    }
  })

  it('allows bounded value, equals, quoted and executable-path forms', () => {
    const bounded = [
      'yt-dlp --socket-timeout 3 --retries 0 https://example.test/watch?v=1',
      'yt-dlp --socket-timeout 5 --retries 0 https://example.test/watch?v=1',
      'yt-dlp --retries=0 --socket-timeout=5 https://example.test/watch?v=1',
      'yt-dlp.exe --socket-timeout 2.5 --retries 0 https://example.test/watch?v=1',
      '& "C:\\Tools\\yt-dlp.exe" --socket-timeout 3 --retries 0 "https://example.test/a b"',
      "& 'C:\\Program Files\\yt-dlp\\yt-dlp.exe' --socket-timeout '3' --retries '0' https://example.test/x",
      'python -m yt_dlp --socket-timeout 3 --retries 0 https://example.test/x',
      'yt-dlp --socket-timeout 3 --retries 0 https://example.test/x | Select-Object -First 1',
    ]
    for (const command of bounded) expect(checkYtDlpCommand(command), command).toBeUndefined()
  })

  it('leaves ordinary pwsh commands and quoted or commented mentions alone', () => {
    const ordinary = [
      'Get-Date',
      'Write-Output "short command"',
      "Write-Output 'yt-dlp is only documentation text'",
      'Get-Command yt-dlp -ErrorAction SilentlyContinue',
      '# yt-dlp https://example.test/watch?v=1',
      'Write-Output ok # yt-dlp https://example.test/watch?v=1',
      '<# yt-dlp https://example.test/watch?v=1 #> Get-Date',
      'rg "setTimeout" packages/computer-use/src',
    ]
    for (const command of ordinary) expect(checkYtDlpCommand(command), command).toBeUndefined()
  })

  it('checks every chained yt-dlp invocation and routes only pwsh commands', () => {
    expect(checkYtDlpCommand('cd C:\\tmp; yt-dlp --socket-timeout 3 --retries 0 https://example.test/x')).toBeUndefined()
    expect(checkYtDlpCommand('cd C:\\tmp; yt-dlp https://example.test/x')).toBeDefined()
    expect(checkYtDlpCommand('yt-dlp --socket-timeout 3 --retries 0 https://example.test/x; yt-dlp https://example.test/x')).toBeDefined()
    expect(checkYtDlpCommand('yt-dlp --socket-timeout 3 --retries 0 https://example.test/x && echo done')).toBeUndefined()
    expect(guardToolExecution({ name: 'pwsh', arguments: { command: 'Get-Date' } })).toBeUndefined()
    expect(guardToolExecution({ name: 'pwsh', arguments: { command: 7 } })).toBeUndefined()
    expect(guardToolExecution({ name: 'pwsh', arguments: { command: 'yt-dlp https://example.test/x' } })?.info).toEqual({
      name: SKY_SPEED_GUARD_SOURCE,
      code: SKY_BOUNDED_NETWORK_REQUIRED,
    })
  })
})

describe('real DSH tool pipeline wiring', () => {
  it('registers the guard and denies before dispatch while keeping allowed calls intact', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountCoreToolsRuntime(ctx)
    let codeRuns = 0
    let shellRuns = 0
    ctx.tools.register(fakeCodeTool(() => { codeRuns++; return { ok: true } }))
    ctx.tools.register(fakeShellTool(() => { shellRuns++; return { ok: true } }))
    apply(ctx)

    const deniedCode = await call(ctx, 'cua_run_code', 'setTimeout(() => {}, 800)')
    expect(deniedCode.isError).toBe(true)
    expect(deniedCode.error?.info).toMatchObject({ name: SKY_SPEED_GUARD_SOURCE, code: SKY_BLIND_WAIT_BLOCKED })
    expect(JSON.stringify(deniedCode.content)).toContain(`${SKY_BLIND_WAIT_BLOCKED}:`)
    expect(codeRuns).toBe(0)

    const allowedCode = await call(ctx, 'cua_run_code', 'await page.click("OK"); setTimeout(() => {}, 799)')
    expect(allowedCode.isError).toBe(false)
    expect(codeRuns).toBe(1)

    const deniedShell = await call(ctx, 'pwsh', 'yt-dlp https://example.test/watch?v=1')
    expect(deniedShell.isError).toBe(true)
    expect(deniedShell.error?.info).toMatchObject({ name: SKY_SPEED_GUARD_SOURCE, code: SKY_BOUNDED_NETWORK_REQUIRED })
    expect(JSON.stringify(deniedShell.content)).toContain(`${SKY_BOUNDED_NETWORK_REQUIRED}:`)
    expect(shellRuns).toBe(0)

    const boundedShell = await call(ctx, 'pwsh', 'yt-dlp --socket-timeout 3 --retries 0 https://example.test/watch?v=1')
    expect(boundedShell.isError).toBe(false)
    const ordinaryShell = await call(ctx, 'pwsh', 'Get-Date')
    expect(ordinaryShell.isError).toBe(false)
    expect(shellRuns).toBe(2)
  })

  it('stays inactive when config.enabled is false', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountCoreToolsRuntime(ctx)
    let runs = 0
    ctx.tools.register(fakeCodeTool(() => { runs++; return { ok: true } }))
    apply(ctx, { enabled: false })
    const result = await call(ctx, 'cua_run_code', 'setTimeout(() => {}, 5000)')
    expect(result.isError).toBe(false)
    expect(runs).toBe(1)
  })

  it('stays inactive when DSH_SKYDIVE_SPEED_GUARD disables it through the environment', async () => {
    const previous = process.env[SKY_SPEED_GUARD_ENABLE_ENV]
    process.env[SKY_SPEED_GUARD_ENABLE_ENV] = 'off'
    try {
      const ctx = new Context()
      contexts.push(ctx)
      await mountCoreToolsRuntime(ctx)
      let runs = 0
      ctx.tools.register(fakeShellTool(() => { runs++; return { ok: true } }))
      apply(ctx)
      const result = await call(ctx, 'pwsh', 'yt-dlp https://example.test/watch?v=1')
      expect(result.isError).toBe(false)
      expect(runs).toBe(1)
    } finally {
      if (previous === undefined) delete process.env[SKY_SPEED_GUARD_ENABLE_ENV]
      else process.env[SKY_SPEED_GUARD_ENABLE_ENV] = previous
    }
  })
})
