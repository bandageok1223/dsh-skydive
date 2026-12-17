/**
 * Skydive's `sky_batch` v0 tool: a small, opt-in, fail-closed fast path for
 * known-label forms on the official Computer Use runtime. It never talks to a
 * native backend itself. Every operation is delegated through the official
 * `cua_run_code` tool and its `tools.cua` binding in the current Agent REPL.
 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool, type ToolDefinition, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import {
  compileApply,
  failureReceipt,
  SKY_BATCH_INPUT_SCHEMA,
  SKY_BATCH_LIMITS,
  SKY_BATCH_RESULT_BEGIN,
  SKY_BATCH_RESULT_END,
  SKY_BATCH_TOOL_NAME,
  SkyBatchErrorValue,
  type SkyBatchMode,
  type SkyBatchPlan,
  type SkyBatchReceipt,
  type SkyBatchStatus,
} from './sky-batch-core.ts'
import { skyBatchProgramFactory } from './sky-batch-program.ts'

export const name = 'tool-sky-batch'
export const inject = ['tools']
export const SKY_BATCH_ENABLE_ENV = 'DSH_SKYDIVE_SKY_BATCH'

export interface SkyBatchConfig {
  /** Explicit profile/preset switch. Omitted defaults to false unless DSH_SKYDIVE_SKY_BATCH enables it. */
  readonly enabled?: boolean
}

/** Resolve the canary switch: env (if set) > config.enabled > false. */
export function resolveSkyBatchEnabled(config?: SkyBatchConfig | null, env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env[SKY_BATCH_ENABLE_ENV]
  if (raw !== undefined) {
    const value = raw.trim().toLowerCase()
    if (['1', 'true', 'yes', 'on'].includes(value)) return true
    if (['0', 'false', 'no', 'off'].includes(value)) return false
  }
  return config?.enabled === true
}

type SkyBatchDeferContext = (message: never) => void
type SkyBatchConcludeTurn = () => void

export interface SkyBatchExec {
  readonly agent?: unknown
  readonly toolStep?: { declares(definition: unknown): boolean }
  readonly signal: AbortSignal
  readonly deferContext?: SkyBatchDeferContext
  readonly concludeTurn?: SkyBatchConcludeTurn
}

export interface SkyBatchHostDeps {
  readonly tools: {
    get(name: string, scope?: unknown): unknown
    execute(input: any): Promise<any>
  }
}

export interface SkyBatchHostOptions {
  readonly budgetMs?: number
}

function isRecord(value: unknown): value is Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function classifyErrorText(message: string): string {
  if (/UNKNOWN_TOOL|ToolRegistryUnavailable|ToolRegistryUnavailableError|cua_run_code.*(?:not available|unavailable)/i.test(message)) {
    return 'CUA_UNAVAILABLE'
  }
  const match = /\b([A-Z][A-Z0-9_]{2,})\b/.exec(message)
  let code = match?.[1] ?? 'OFFICIAL_ERROR'
  if (code === 'APP_NOT_FOUND') code = 'APP_UNAVAILABLE'
  else if (code === 'APP_APPROVAL_UNAVAILABLE' || code === 'APP_ACCESS_REQUIRED') code = 'APP_ACCESS_DENIED'
  return code
}

/**
 * Build the official `cua_run_code` program. The pure program factory is
 * serialized from its compiled JS body (it has no closure over this module),
 * and the plan is passed as a JSON.parse string literal — never interpolated
 * as source. A sentinel-wrapped JSON line is the only program output.
 */
export function buildSkyBatchProgramCode(plan: SkyBatchPlan): string {
  const factory = skyBatchProgramFactory.toString()
  const planLiteral = JSON.stringify(JSON.stringify(plan))
  const begin = JSON.stringify(SKY_BATCH_RESULT_BEGIN)
  const end = JSON.stringify(SKY_BATCH_RESULT_END)
  return '{ const factory = ' + factory + '; const run = factory(); '
    + 'const out = await run.runSkyBatch(JSON.parse(' + planLiteral + '), req => tools.cua(req)); '
    + 'inspect(' + begin + ' + JSON.stringify(out) + ' + end + '); }'
}

/** Validate the small, canonical subset before trusting a program receipt. */
export function validateSkyBatchReceipt(value: unknown, expectedMode?: SkyBatchMode): SkyBatchReceipt {
  if (!isRecord(value) || typeof value.ok !== 'boolean' || typeof value.status !== 'string'
    || !['preview', 'matched', 'dispatched', 'noop', 'stopped', 'aborted', 'needs_window', 'unavailable'].includes(value.status)
    || value.planVersion !== 1 || (value.mode !== 'preview' && value.mode !== 'run')
    || typeof value.matched !== 'boolean' || !Number.isInteger(value.changed) || value.changed < 0
    || (expectedMode !== undefined && value.mode !== expectedMode)
    || !Array.isArray(value.completed) || !isRecord(value.evidence)
    || !Array.isArray(value.evidence.lines) || typeof value.evidence.truncated !== 'boolean'
    || value.evidence.lines.length > SKY_BATCH_LIMITS.resultLines
    || !value.evidence.lines.every((line: unknown) => typeof line === 'string')
    || value.evidence.lines.reduce((sum: number, line: string) => sum + line.length, 0) > SKY_BATCH_LIMITS.resultChars
    || !isRecord(value.metrics)) {
    throw new SkyBatchErrorValue('PROGRAM_PROTOCOL_ERROR', 'sky_batch program returned a malformed receipt envelope')
  }
  for (const key of ['reads', 'dispatched', 'setValues', 'invokes', 'polls', 'waits', 'steps', 'officialCalls']) {
    if (!Number.isInteger(value.metrics[key]) || value.metrics[key] < 0) throw new SkyBatchErrorValue('PROGRAM_PROTOCOL_ERROR', `sky_batch receipt has invalid metric ${key}`)
  }
  if (typeof value.metrics.durationMs !== 'number' || !Number.isFinite(value.metrics.durationMs) || value.metrics.durationMs < 0) {
    throw new SkyBatchErrorValue('PROGRAM_PROTOCOL_ERROR', 'sky_batch receipt has invalid durationMs')
  }
  if (value.target !== null && (!isRecord(value.target) || typeof value.target.app !== 'string' || typeof value.target.windowId !== 'string')) {
    throw new SkyBatchErrorValue('PROGRAM_PROTOCOL_ERROR', 'sky_batch receipt has invalid target')
  }
  for (const [index, step] of value.completed.entries()) {
    if (!isRecord(step) || typeof step.id !== 'string' || typeof step.op !== 'string' || typeof step.outcome !== 'string') {
      throw new SkyBatchErrorValue('PROGRAM_PROTOCOL_ERROR', `sky_batch receipt has malformed completed[${index}]`)
    }
  }
  if (!value.ok && (!isRecord(value.error) || typeof value.error.code !== 'string' || typeof value.error.message !== 'string'
    || !Number.isInteger(value.error.dispatched) || value.error.dispatched < 0
    || typeof value.error.mayHaveSideEffects !== 'boolean' || value.error.retry !== 'reobserve')) {
    throw new SkyBatchErrorValue('PROGRAM_PROTOCOL_ERROR', 'sky_batch failure receipt is missing its structured error')
  }
  return value as SkyBatchReceipt
}

/** Extract only the sentinel-delimited JSON emitted by our program. */
export function extractSkyBatchReceipt(text: string, expectedMode?: SkyBatchMode): SkyBatchReceipt {
  const trimmed = text.trim()
  if (!trimmed.startsWith(SKY_BATCH_RESULT_BEGIN) || !trimmed.endsWith(SKY_BATCH_RESULT_END)) {
    throw new SkyBatchErrorValue('PROGRAM_PROTOCOL_ERROR', 'sky_batch program output is missing its result sentinel')
  }
  const payload = trimmed.slice(SKY_BATCH_RESULT_BEGIN.length, trimmed.length - SKY_BATCH_RESULT_END.length)
  let parsed: unknown
  try { parsed = JSON.parse(payload) } catch { throw new SkyBatchErrorValue('PROGRAM_PROTOCOL_ERROR', 'sky_batch program output is not valid JSON') }
  return validateSkyBatchReceipt(parsed, expectedMode)
}

function textFromCandidates(value: any, content: any): string[] {
  const candidates: string[] = []
  if (isRecord(value) && Array.isArray(value.logs) && value.logs.every((entry: unknown) => typeof entry === 'string')) {
    const joined = value.logs.join('')
    if (joined) candidates.push(joined)
  }
  if (Array.isArray(content)) {
    const joined = content.filter((block: any) => block?.type === 'text' && typeof block.text === 'string')
      .map((block: any) => block.text as string).join('')
    if (joined) candidates.push(joined)
  }
  return candidates
}

/**
 * Host bridge used by the registered tool and directly testable with fake tools.
 * It only calls the public `ctx.tools` facade.
 */
export async function executeSkyBatch(
  rawArgs: unknown,
  exec: SkyBatchExec,
  deps: SkyBatchHostDeps,
  options: SkyBatchHostOptions = {},
): Promise<SkyBatchReceipt> {
  let plan: SkyBatchPlan
  try {
    plan = compileApply(rawArgs)
  } catch (error) {
    if (error instanceof SkyBatchErrorValue) return failureReceipt(rawArgs, 'stopped', error.code, error.message)
    return failureReceipt(rawArgs, 'stopped', 'INVALID_ARGUMENT', error instanceof Error ? error.message : String(error))
  }

  let entry: any
  try {
    entry = deps.tools.get('cua_run_code', exec.agent)
  } catch (error) {
    return failureReceipt(plan, 'unavailable', 'CUA_UNAVAILABLE', error instanceof Error ? error.message : String(error))
  }
  if (!entry || (exec.toolStep !== undefined && !exec.toolStep.declares(entry))) {
    return failureReceipt(plan, 'unavailable', 'CUA_UNAVAILABLE', 'Official cua_run_code is not available/declared in this model step')
  }
  if (!exec.signal || typeof exec.signal.aborted !== 'boolean') {
    return failureReceipt(plan, 'unavailable', 'INVALID_PROGRAM_INPUT', 'A caller AbortSignal is required')
  }
  if (exec.signal.aborted) return failureReceipt(plan, 'aborted', 'ABORTED', 'sky_batch was aborted before dispatch')

  const budgetMs = Number.isFinite(options.budgetMs) ? Math.max(Number(options.budgetMs), 1) : SKY_BATCH_LIMITS.hostBudgetMs
  const budget = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; budget.abort(new Error('SKY_BATCH_TIMEOUT')) }, budgetMs)
  const signal = AbortSignal.any([exec.signal, budget.signal])
  let batch: any
  try {
    const code = buildSkyBatchProgramCode(plan)
    batch = await deps.tools.execute({
      agent: exec.agent,
      toolStep: exec.toolStep,
      signal,
      calls: [{
        type: 'tool-call',
        name: 'cua_run_code',
        id: 'sky-' + randomUUID(),
        arguments: JSON.stringify({ code, description: 'Skydive sky_batch (official CUA)' }),
      }],
    })
  } catch (error: any) {
    const uncertain = { mayHaveSideEffects: true }
    if (exec.signal.aborted) return failureReceipt(plan, 'aborted', 'ABORTED', 'sky_batch was aborted before completion', undefined, uncertain)
    if (timedOut || budget.signal.aborted || error?.name === 'AbortError' || error?.name === 'TimeoutError') {
      return failureReceipt(plan, 'stopped', 'TIMEOUT', `sky_batch exceeded its ${budgetMs} ms budget`, undefined, uncertain)
    }
    const message = error instanceof Error ? error.message : String(error)
    const code = classifyErrorText(message)
    return failureReceipt(plan, 'stopped', code, message, undefined, code === 'CUA_UNAVAILABLE' ? { mayHaveSideEffects: false } : uncertain)
  } finally {
    clearTimeout(timer)
  }

  if (isRecord(batch) && Array.isArray(batch.additionalContexts)) {
    for (const message of batch.additionalContexts) exec.deferContext?.(message as never)
  }
  if (batch?.concluded === true) exec.concludeTurn?.()
  const item = batch?.results?.[0]?.result
  if (!isRecord(item)) return failureReceipt(plan, 'stopped', 'PROGRAM_PROTOCOL_ERROR', 'Official cua_run_code returned no result', undefined, { mayHaveSideEffects: true })
  if (item.isError) {
    const uncertain = { mayHaveSideEffects: true }
    if (exec.signal.aborted) return failureReceipt(plan, 'aborted', 'ABORTED', 'sky_batch was aborted before completion', undefined, uncertain)
    if (timedOut || budget.signal.aborted) return failureReceipt(plan, 'stopped', 'TIMEOUT', `sky_batch exceeded its ${budgetMs} ms budget`, undefined, uncertain)
    const message = typeof item.error?.message === 'string' ? item.error.message : 'Official cua_run_code failed'
    const code = classifyErrorText(message)
    return failureReceipt(plan, 'stopped', code, message, undefined, code === 'CUA_UNAVAILABLE' ? { mayHaveSideEffects: false } : uncertain)
  }
  const value = item.value
  if (isRecord(value) && value.outputTruncated === true) {
    return failureReceipt(plan, 'stopped', 'OUTPUT_TRUNCATED', 'Official cua_run_code output was truncated; inspect current state and do not replay', undefined, { mayHaveSideEffects: true })
  }
  let lastError: unknown
  for (const candidate of textFromCandidates(value, item.content)) {
    try {
      return extractSkyBatchReceipt(candidate, plan.mode)
    } catch (error) {
      lastError = error
    }
  }
  const message = lastError instanceof Error ? lastError.message : 'Official cua_run_code returned no sentinel-wrapped receipt'
  return failureReceipt(plan, 'stopped', 'PROGRAM_PROTOCOL_ERROR', message, undefined, { mayHaveSideEffects: true })
}

const DESCRIPTION = 'Skydive fast path for ONE window with known exact UIA labels. Use only for a small authorized form edit whose field labels/values and submit label are already known from a fresh tree: fields (1..8 [label,value]) are written with official CUA setValue, every write is read back from a fresh tree, then at most one exact Invoke-capable Button submit is invoked only if a field actually changed. Optional until must be a short independent success receipt outside editable controls. Omit mode or use preview to plan without input. When the user\'s request already explicitly authorizes this exact edit, set mode=\"run\" directly in ONE call instead of spending a separate preview round; check labels/values fresh inside the program via its read-back. No system input, coordinates, typing, keys, clicks, screenshots, secrets, or arbitrary code. On any failure/timeout stop and re-observe; never replay a batch. Anything else uses official cua_run_code.'

/** Create the model-visible ToolDefinition with a strict JSON Schema projection. */
export function createSkyBatchTool(ctx: SkyBatchHostDeps): ToolDefinition {
  const base: ToolDefinition = defineTool({
    name: SKY_BATCH_TOOL_NAME,
    description: DESCRIPTION,
    parameters: {
      op: { type: 'string', const: 'apply', required: true, description: 'Only apply is supported in v0.' },
      app: { type: 'string', required: true, description: 'Exact app selector from the user or official CUA (Windows: provider id or existing absolute .exe path; never guess a title or PID). Missing permission triggers the official CUA prompt.' },
      windowId: { type: 'string', description: 'Exact windowId from official CUA. Omit only when the app has exactly one on-screen window.' },
      mode: { type: 'string', enum: ['preview', 'run'], description: 'Default preview: read and plan only. Set "run" only for an authorized edit.' },
      fields: {
        type: 'array', required: true, description: '1..8 exact [label, value] pairs; labels uniquely identify value-writable controls; one-line literal values.',
        items: { type: 'array', items: { type: 'string' } },
      },
      submit: { type: 'string', description: 'Optional exact enabled Invoke-capable Button label; invoked once only after a changed field verifies.' },
      until: { type: 'string', description: 'Optional short independent success receipt, absent at start and outside editable controls.' },
      read: { type: 'array', description: 'Optional exact enabled value-writable field labels to read from the final fresh tree; missing/disabled/ambiguous gives found:false.', items: { type: 'string' } },
      query: { type: 'string', description: 'Optional 1..8 literal terms separated by | to filter evidence lines.' },
      maxElements: { type: 'integer', description: 'UIA node limit per fresh tree read, 100..4000; default 2000.' },
      maxDepth: { type: 'integer', description: 'UIA depth limit per fresh tree read, 1..48; default 25.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          status: { type: 'string', required: true, enum: ['preview', 'matched', 'dispatched', 'noop', 'stopped', 'aborted', 'needs_window', 'unavailable'] },
          planVersion: { type: 'integer', const: 1, required: true },
          mode: { type: 'string', required: true, enum: ['preview', 'run'] },
          matched: { type: 'boolean', required: true },
          changed: { type: 'integer', required: true },
          target: {
            required: true,
            oneOf: [
              {
                type: 'object', additionalProperties: false,
                properties: { app: { type: 'string', required: true }, windowId: { type: 'string', required: true } },
              },
              { type: 'null' },
            ],
          },
          completed: {
            type: 'array', required: true,
            items: {
              type: 'object', additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                op: { type: 'string', required: true, enum: ['setValue', 'invoke', 'expect'] },
                name: { type: 'string' },
                outcome: {
                  type: 'string', required: true,
                  enum: ['already_equal', 'would_set', 'would_invoke', 'would_expect', 'set', 'invoked', 'matched', 'not_needed'],
                },
              },
            },
          },
          readback: {
            type: 'array',
            items: {
              type: 'object', additionalProperties: false,
              properties: { name: { type: 'string', required: true }, value: { type: 'string' }, found: { type: 'boolean' } },
            },
          },
          evidence: {
            type: 'object', required: true, additionalProperties: false,
            properties: {
              lines: { type: 'array', required: true, items: { type: 'string' } },
              truncated: { type: 'boolean', required: true },
            },
          },
          windows: {
            type: 'array',
            items: {
              type: 'object', additionalProperties: false,
              properties: { windowId: { type: 'string', required: true }, title: { type: 'string' }, isOnScreen: { type: 'boolean' } },
            },
          },
          error: {
            type: 'object', additionalProperties: false,
            properties: {
              code: { type: 'string', required: true },
              message: { type: 'string', required: true },
              step: {
                type: 'object', additionalProperties: false,
                properties: { id: { type: 'string' }, op: { type: 'string' }, name: { type: 'string' } },
              },
              dispatched: { type: 'integer', required: true },
              mayHaveSideEffects: { type: 'boolean', required: true },
              retry: { type: 'string', const: 'reobserve', required: true },
            },
          },
          metrics: {
            type: 'object', required: true, additionalProperties: false,
            properties: {
              reads: { type: 'integer', required: true },
              dispatched: { type: 'integer', required: true },
              setValues: { type: 'integer', required: true },
              invokes: { type: 'integer', required: true },
              polls: { type: 'integer', required: true },
              waits: { type: 'integer', required: true },
              steps: { type: 'integer', required: true },
              officialCalls: { type: 'integer', required: true },
              durationMs: { type: 'number', required: true },
            },
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    timeoutMs: 40_000,
    isConcurrencySafe: () => false,
    presentCall: args => ({ card: 'generic', title: 'Sky batch', kind: 'execute', rawInput: args }),
    async execute(args, exec) {
      const result = await executeSkyBatch(args, exec as unknown as SkyBatchExec, ctx as unknown as SkyBatchHostDeps)
      return result as never
    },
  })
  // defineTool compiles an OPEN implicit parameter root. Project the full strict
  // schema to the model; execute still goes through defineTool's validation and
  // compileApply enforces additionalProperties:false, lengths and semantics.
  return { ...base, parameters: SKY_BATCH_INPUT_SCHEMA as Record<string, unknown> }
}

/** Cordis plugin entry; only registers when explicitly enabled via config or env. */
export function apply(ctx: Context, config: SkyBatchConfig = {}): void {
  if (!resolveSkyBatchEnabled(config)) return
  ctx.tools.register(createSkyBatchTool(ctx as unknown as SkyBatchHostDeps))
}
