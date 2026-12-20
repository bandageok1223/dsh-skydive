/**
 * Progress-aware circuit breaker for tool-driven desktop loops.
 *
 * The planner is allowed to recover from an ordinary stale observation. It is
 * not allowed to burn an unbounded number of model turns retrying a broken
 * native transport or repeatedly asking for foreground access. This module
 * observes the final DSH tool results and installs a monotonic ToolGuard that
 * denies further guarded calls for a bounded cooldown after repeated HARD
 * failures. Pure state machine + thin Cordis wiring; no desktop APIs here.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ToolExecution, ToolExecutionResult, ToolGuard } from '@deepseek-ai/dsh-tools'

export const name = 'tool-cua-progress-guard'
/** Cordis gates service access on declared injection; tools must be declared before apply reads ctx.tools. */
export const inject = ['tools'] as const
export const CUA_PROGRESS_GUARD_ENABLE_ENV = 'DSH_SKYDIVE_PROGRESS_GUARD'
export const CUA_PROGRESS_GUARD_SOURCE = 'skydive-progress-guard'
export const CUA_CIRCUIT_OPEN = 'CUA_CIRCUIT_OPEN'

export interface CuaProgressGuardConfig {
  readonly enabled?: boolean
  /** Number of hard failures retained in the rolling window before opening. Integer 2..12. */
  readonly failureThreshold?: number
  /** Rolling window for counting hard failures. Integer 5000..600000 ms. */
  readonly windowMs?: number
  /** Initial denial period after opening. Integer 1000..300000 ms. */
  readonly cooldownMs?: number
  /** Tool names observed and guarded. Defaults to the CUA program and typed CUA actions; generic shell stays available for independent verification. */
  readonly tools?: readonly string[]
  /** Test seam; production uses Date.now. */
  readonly now?: () => number
}

export interface CuaProgressGuardOptions {
  readonly failureThreshold: number
  readonly windowMs: number
  readonly cooldownMs: number
  readonly tools: readonly string[]
  readonly now: () => number
}

type ResultView = Pick<ToolExecutionResult, 'isError'> & {
  readonly error?: { readonly message?: string; readonly info?: { readonly code?: string; readonly reason?: string } }
  readonly content?: readonly unknown[]
  readonly value?: unknown
}
type ExecutionView = Pick<ToolExecution, 'name'> & { readonly agent?: { readonly id?: unknown } }

export interface CuaCircuitSnapshot {
  readonly recentFailures: number
  readonly hardFailureCount: number
  readonly lastCode?: string
  readonly openUntil?: number
  readonly totalHardFailures: number
}

interface BreakerState {
  readonly failures: number[]
  lastCode?: string
  openUntil?: number
  totalHardFailures: number
}

/**
 * Hard failures are transport/foreground faults that a blind retry typically
 * cannot fix. Normal observation-precondition errors are deliberately absent:
 * OBSERVATION_REQUIRED/STALE_SNAPSHOT/WINDOW_CHANGED are recoverable by taking
 * a fresh snapshot and must not open the circuit by themselves.
 */
export const HARD_CUA_FAILURE_CODES: readonly string[] = Object.freeze([
  'NATIVE_EXITED',
  'NATIVE_EOF',
  'NATIVE_IO',
  'NATIVE_OPERATION',
  'NATIVE_CLEANUP',
  'NATIVE_CANCELLED',
  'FOREGROUND_DENIED',
  'FOREGROUND_REQUIRED',
  'WINDOW_OBSCURED',
  'APP_ACCESS_REQUIRED',
])

const PROGRESS_STATUSES = new Set(['matched', 'selected', 'noop', 'dispatched'])

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function textFromContent(content: unknown): string[] {
  if (!Array.isArray(content)) return []
  const texts: string[] = []
  for (const block of content) {
    const record = asRecord(block)
    if (record?.type === 'text' && typeof record.text === 'string') texts.push(record.text)
  }
  return texts
}

function resultParts(result: ResultView): string[] {
  const pieces = [...textFromContent(result.content)]
  if (result.isError) {
    if (typeof result.error?.info?.code === 'string') pieces.push(result.error.info.code)
    if (typeof result.error?.info?.reason === 'string') pieces.push(result.error.info.reason)
    if (typeof result.error?.message === 'string') pieces.push(result.error.message)
  } else {
    const value = asRecord(result.value)
    if (value) {
      if (typeof value.code === 'string') pieces.push(value.code)
      if (typeof value.message === 'string') pieces.push(value.message)
      if (Array.isArray(value.logs)) {
        for (const line of value.logs) if (typeof line === 'string') pieces.push(line)
      }
    }
  }
  return pieces.map(piece => piece.slice(0, 200_000))
}

/** Extract known hard transport/foreground codes from one final tool result. */
export function classifyHardFailures(result: ResultView): readonly string[] {
  // A denial produced by this breaker is a policy stop, never new evidence of
  // a native failure. Its reason names the original failure (for example
  // "latest NATIVE_EXITED"); scanning that reason made every denied retry
  // extend the cooldown, so waiting for the timer could never succeed.
  if (result.isError && result.error?.info?.code === CUA_CIRCUIT_OPEN) return []
  const pieces = resultParts(result)
  // A thrown/error result is failure context. For a non-error wrapper (for
  // example cua_run_code returning a successful program whose inspect log
  // caught a nested error), require explicit error-shaped evidence so source
  // prose that merely mentions a code cannot open the breaker.
  const failureText = result.isError
    ? pieces.join('\n')
    : pieces.filter(piece => /\b(?:ERR(?:OR)?|FAILED|FAILURE|EXCEPTION|REJECTED|UNCAUGHT|THREW)\b/i.test(piece)
      || /^\s*(?:"?(?:NATIVE_(?:EXITED|EOF|IO|OPERATION|CLEANUP|CANCELLED)|FOREGROUND_(?:DENIED|REQUIRED)|WINDOW_OBSCURED|APP_ACCESS_REQUIRED)\b)/.test(piece)).join('\n')
  const found: string[] = []
  // Test each code independently so one result mentioning both EOF and IO is
  // counted once per code, not once per regex alternative at the same index.
  for (const code of HARD_CUA_FAILURE_CODES) {
    if (new RegExp(`\\b${code}\\b`).test(failureText)) found.push(code)
  }
  // NATIVE_IO and NATIVE_EOF often describe one disconnect; count one event
  // per failing call using the first/most specific code only.
  return found.slice(0, 1)
}

/**
 * Explicit typed success receipts are progress. A screenshot or neutral shell
 * exit is not treated as progress because the real regression alternated
 * successful reads with failed input attempts; those reads did not erase the
 * evidence that the action path was broken.
 */
export function isTypedProgress(result: ResultView): boolean {
  if (result.isError) return false
  const value = asRecord(result.value)
  if (value?.ok !== true || typeof value.status !== 'string') return false
  if (PROGRESS_STATUSES.has(value.status)) return true
  // sky_browser inspect/targets are neutral observations; a completed typed
  // mutation is progress. sky_browser is not guarded by default, so a healthy
  // structured route resets CUA failures and remains usable while CUA is open.
  return value.status === 'completed' && typeof value.op === 'string'
    && (['fill', 'click', 'upload'].includes(value.op) || (value.op === 'run' && typeof value.dispatched === 'number' && value.dispatched > 0))
}

export function resolveCuaProgressGuardEnabled(
  config?: CuaProgressGuardConfig | null,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const raw = env[CUA_PROGRESS_GUARD_ENABLE_ENV]
  if (raw !== undefined) {
    const value = raw.trim().toLowerCase()
    if (['1', 'true', 'yes', 'on'].includes(value)) return true
    if (['0', 'false', 'no', 'off'].includes(value)) return false
  }
  return config?.enabled === true
}

function intInRange(value: unknown, fallback: number, name: string, min: number, max: number): number {
  if (value === undefined) return fallback
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) throw new Error(`${name} must be an integer in ${min}..${max}`)
  return value as number
}

export function normalizeCuaProgressGuardOptions(config: CuaProgressGuardConfig = {}): CuaProgressGuardOptions {
  const failureThreshold = intInRange(config.failureThreshold, 4, 'failureThreshold', 2, 12)
  const windowMs = intInRange(config.windowMs, 120_000, 'windowMs', 5_000, 600_000)
  const cooldownMs = intInRange(config.cooldownMs, 60_000, 'cooldownMs', 1_000, 300_000)
  const rawTools = config.tools ?? ['cua_run_code', 'sky_batch', 'sky_file_dialog']
  if (!Array.isArray(rawTools) || rawTools.length === 0 || rawTools.length > 12) throw new Error('tools must contain 1..12 tool names')
  const tools: string[] = []
  for (const name of rawTools) {
    if (typeof name !== 'string' || !/^[a-z][a-z0-9_]{1,63}$/.test(name)) throw new Error('tools contains an invalid tool name')
    if (!tools.includes(name)) tools.push(name)
  }
  if (config.now !== undefined && typeof config.now !== 'function') throw new Error('now must be a function')
  return { failureThreshold, windowMs, cooldownMs, tools, now: config.now ?? Date.now }
}

/**
 * Deterministic per-agent sliding-window breaker.
 *
 * - hard failures accumulate regardless of whether the error code changes;
 * - neutral successful calls neither reset nor increment the counter;
 * - explicit typed progress resets that agent's failures and closed/open state;
 * - an open breaker denies guarded calls until now >= openUntil, then starts a
 *   fresh window. Other agents and unguarded coordination tools stay available.
 */
export class CuaProgressCircuitBreaker {
  readonly options: CuaProgressGuardOptions
  private readonly states = new Map<string, BreakerState>()

  constructor(config: CuaProgressGuardConfig = {}) {
    this.options = normalizeCuaProgressGuardOptions(config)
  }

  private key(exec: ExecutionView): string {
    return typeof exec.agent?.id === 'string' || typeof exec.agent?.id === 'number' ? String(exec.agent.id) : '<unscoped>'
  }

  private state(key: string): BreakerState {
    let state = this.states.get(key)
    if (!state) {
      state = { failures: [], totalHardFailures: 0 }
      this.states.set(key, state)
    }
    return state
  }

  private prune(state: BreakerState, now: number): void {
    const cutoff = now - this.options.windowMs
    while (state.failures.length > 0 && state.failures[0]! < cutoff) state.failures.shift()
  }

  /** Observe one final result. Only configured guarded tool names contribute. */
  observe(exec: ExecutionView, result: ResultView): void {
    const now = this.options.now()
    if (isTypedProgress(result)) {
      this.states.delete(this.key(exec))
      return
    }
    if (!this.options.tools.includes(exec.name)) return
    const codes = classifyHardFailures(result)
    if (codes.length === 0) return
    const state = this.state(this.key(exec))
    this.prune(state, now)
    state.failures.push(now)
    const primary = codes[0]
    if (primary !== undefined) state.lastCode = primary
    state.totalHardFailures++
    if (state.failures.length >= this.options.failureThreshold) {
      state.openUntil = now + this.options.cooldownMs
    }
  }

  /** Monotonic pre-dispatch guard. */
  readonly guard: ToolGuard = (exec) => {
    if (!this.options.tools.includes(exec.name)) return undefined
    const state = this.states.get(this.key(exec))
    if (!state || state.openUntil === undefined) return undefined
    const now = this.options.now()
    if (now >= state.openUntil) {
      this.states.delete(this.key(exec))
      return undefined
    }
    const waitMs = Math.max(1, state.openUntil - now)
    const recent = Math.max(0, state.failures.length)
    const code = state.lastCode ?? 'UNKNOWN_NATIVE_FAILURE'
    return {
      reason: `${CUA_CIRCUIT_OPEN}: ${recent} hard CUA failures (latest ${code}) occurred within ${this.options.windowMs} ms. Further ${exec.name} calls from this agent are paused for ${waitMs} ms. Do not replay the batch or retry alternate input scripts in this state. Use at most one independent read-only check if a result may have changed state, then report the blocker, what was verified, and the single next action the user can take.`,
      info: { name: CUA_PROGRESS_GUARD_SOURCE, code: CUA_CIRCUIT_OPEN, reason: code },
    }
  }

  snapshot(key = '<unscoped>'): CuaCircuitSnapshot {
    const state = this.states.get(key)
    if (!state) return { recentFailures: 0, hardFailureCount: 0, totalHardFailures: 0 }
    this.prune(state, this.options.now())
    return {
      recentFailures: state.failures.length,
      hardFailureCount: state.totalHardFailures,
      ...(state.lastCode === undefined ? {} : { lastCode: state.lastCode }),
      ...(state.openUntil === undefined ? {} : { openUntil: state.openUntil }),
      totalHardFailures: state.totalHardFailures,
    }
  }
}

/**
 * Cordis entry for the Skydive computer-use preset. Only registers when
 * enabled. An observer records final results; the monotonic guard denies the
 * next guarded dispatch while the relevant agent's breaker is open.
 */
export function apply(ctx: Context, config: CuaProgressGuardConfig = {}): void {
  if (!resolveCuaProgressGuardEnabled(config)) return
  const breaker = new CuaProgressCircuitBreaker(config)
  ctx.effect(() => ctx.tools.guard(breaker.guard))
  ctx.on('tools/result', (exec, result) => { breaker.observe(exec, result) })
}
