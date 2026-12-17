/**
 * Low-cost context accounting and the cross-turn renewal policy.
 *
 * Official DSH 0.3 exposes `tokenMeter.measure(session)` (current request pressure) and
 * `contextPressure(session)` (cached provider usage plus the window denominator). We prefer
 * the former only at prompt boundaries, where accuracy matters; status reads use the O(1)
 * projection when available. A durable-log fallback keeps the guard usable on older hosts
 * and in tests: the latest assistant usage reports prompt-side pressure as
 * input + cacheRead + cacheWrite, which is the same numerator DSH uses.
 */

import { DEFAULT_CONTEXT_AUTO_RENEW, DEFAULT_CONTEXT_TOKEN_THRESHOLD, type AgentModelSelection } from './preferences.ts'

export type ContextSource = 'tokenMeter' | 'session-usage' | 'none'

/** The foreground agent telemetry surfaced in settings/chrome without touching the hot stream. */
export interface SkydiveAgentStatus {
  readonly sessionId: string | null
  readonly provider: string | null
  readonly model: string | null
  readonly reasoningEffort: string | null
  readonly contextTokens: number | null
  readonly contextWindow: number | null
  readonly contextSource: ContextSource
  readonly contextThreshold: number
  readonly effectiveContextThreshold: number | null
  readonly autoRenew: boolean
}

/** The guard never waits for the official 80% window on a long-context model. */
export const CONTEXT_WINDOW_GUARD_RATIO = 0.8

export interface DurableEventLike {
  readonly type: string
  readonly seq?: number
  readonly data: unknown
}

export interface DurableContextFacts {
  readonly tokens: number | undefined
  readonly contextWindow: number | undefined
  /** True when the last durable turn boundary is `turn/start` without its `turn/end`. */
  readonly activeTurn: boolean
  /** Latest durable model/selection, or the latest request header when no selection exists. */
  readonly selection: AgentModelSelection | undefined
  /** Number of durable `model/selection` events; more than one means a later manual switch. */
  readonly selectionCount: number
  readonly sawRequestHeader: boolean
}

export interface ContextRenewInput {
  readonly autoRenew: boolean
  readonly tokens: number | undefined | null
  readonly contextWindow?: number | undefined | null
  readonly configuredThreshold: number
  /** Runtime turn state, durable open turn, pending cards, or another busy condition. */
  readonly sessionRunning: boolean
  /** A lasso screenshot waits for this prompt; rotating would clear its pending binding. */
  readonly hasAttachment: boolean
}

export function emptyAgentStatus(policy: {
  readonly autoRenew?: boolean
  readonly tokenThreshold?: number
} = {}): SkydiveAgentStatus {
  return {
    sessionId: null,
    provider: null,
    model: null,
    reasoningEffort: null,
    contextTokens: null,
    contextWindow: null,
    contextSource: 'none',
    contextThreshold: policy.tokenThreshold ?? DEFAULT_CONTEXT_TOKEN_THRESHOLD,
    effectiveContextThreshold: null,
    autoRenew: policy.autoRenew ?? DEFAULT_CONTEXT_AUTO_RENEW,
  }
}

/**
 * Effective renewal threshold: the user's configured value, additionally bounded by 80% of
 * the model's advertised window so a small-window model is not allowed to overflow first.
 */
export function effectiveContextThreshold(
  configuredThreshold: number,
  contextWindow?: number | null,
): number {
  const configured = Number.isFinite(configuredThreshold) && configuredThreshold > 0
    ? Math.floor(configuredThreshold)
    : DEFAULT_CONTEXT_TOKEN_THRESHOLD
  if (typeof contextWindow !== 'number' || !Number.isFinite(contextWindow) || contextWindow <= 0) return configured
  return Math.max(1, Math.min(configured, Math.floor(contextWindow * CONTEXT_WINDOW_GUARD_RATIO)))
}

/** True only for a fresh prompt arriving on an idle conversation above the effective limit. */
export function shouldRenewContext(input: ContextRenewInput): boolean {
  if (!input.autoRenew || input.sessionRunning || input.hasAttachment) return false
  if (typeof input.tokens !== 'number' || !Number.isFinite(input.tokens) || input.tokens <= 0) return false
  const limit = effectiveContextThreshold(input.configuredThreshold, input.contextWindow)
  return input.tokens >= limit
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

/** Prompt-side pressure from one official TokenUsage record. */
export function pressureFromUsage(value: unknown): number | undefined {
  const usage = record(value)
  if (usage === undefined) return undefined
  const input = usage.inputTokens
  if (typeof input !== 'number' || !Number.isFinite(input) || input < 0) return undefined
  const cacheRead = typeof usage.cacheReadTokens === 'number' && Number.isFinite(usage.cacheReadTokens)
    ? Math.max(0, usage.cacheReadTokens)
    : 0
  const cacheWrite = typeof usage.cacheWriteTokens === 'number' && Number.isFinite(usage.cacheWriteTokens)
    ? Math.max(0, usage.cacheWriteTokens)
    : 0
  return Math.round(input + cacheRead + cacheWrite)
}

function selectionOf(value: unknown): AgentModelSelection | undefined {
  const item = record(value)
  if (item === undefined || typeof item.provider !== 'string' || item.provider === ''
    || typeof item.model !== 'string' || item.model === '') return undefined
  return {
    provider: item.provider,
    model: item.model,
    ...typeof item.reasoningEffort === 'string' && item.reasoningEffort !== ''
      ? { reasoningEffort: item.reasoningEffort }
      : {},
  }
}

/**
 * Fold only the durable facts the guard needs. No content is read or retained, and the
 * latest usage/denominator are independent last-wins slots exactly like DSH's projection.
 */
export function readDurableContext(events: readonly DurableEventLike[]): DurableContextFacts {
  let tokens: number | undefined
  let contextWindow: number | undefined
  let activeTurn = false
  let selection: AgentModelSelection | undefined
  let headerSelection: AgentModelSelection | undefined
  let selectionCount = 0
  let sawRequestHeader = false
  for (const event of events) {
    const data = record(event.data)
    if (event.type === 'turn/start') activeTurn = true
    else if (event.type === 'turn/end') activeTurn = false
    else if (event.type === 'model/selection') {
      const next = selectionOf(data)
      if (next !== undefined) {
        selection = next
        selectionCount += 1
      }
    } else if (event.type === 'request/context') {
      if (typeof data?.contextWindow === 'number' && Number.isFinite(data.contextWindow) && data.contextWindow > 0) {
        contextWindow = Math.round(data.contextWindow)
      }
    } else if (event.type === 'assistant/message' || event.type === 'assistant/attempt') {
      const pressure = pressureFromUsage(data?.usage)
      if (pressure !== undefined) tokens = pressure
    } else if (event.type === 'request/header') {
      const header = record(data?.header) ?? data
      const config = selectionOf(header?.config)
      if (config !== undefined) {
        headerSelection = config
        sawRequestHeader = true
      }
      if (typeof header?.contextWindow === 'number' && Number.isFinite(header.contextWindow) && header.contextWindow > 0) {
        contextWindow = Math.round(header.contextWindow)
      }
    }
  }
  return {
    tokens,
    contextWindow,
    activeTurn,
    selection: selection ?? headerSelection,
    selectionCount,
    sawRequestHeader,
  }
}

/** Read optional fields from `tokenMeter.contextPressure` without trusting their shape. */
export function pressureFromMeter(value: unknown): { tokens?: number; contextWindow?: number } {
  const reading = record(value)
  if (reading === undefined) return {}
  const pressure = typeof reading.pressureTokens === 'number' && Number.isFinite(reading.pressureTokens) && reading.pressureTokens >= 0
    ? Math.round(reading.pressureTokens)
    : undefined
  const projected = typeof reading.projectedTokens === 'number' && Number.isFinite(reading.projectedTokens) && reading.projectedTokens >= 0
    ? Math.round(reading.projectedTokens)
    : undefined
  const window = typeof reading.contextWindow === 'number' && Number.isFinite(reading.contextWindow) && reading.contextWindow > 0
    ? Math.round(reading.contextWindow)
    : undefined
  // Current DSH returns pressureTokens only; projectedTokens is accepted for forward compatibility.
  return {
    ...pressure === undefined && projected === undefined ? {} : { tokens: Math.max(pressure ?? 0, projected ?? 0) },
    ...window === undefined ? {} : { contextWindow: window },
  }
}

/** `tokenMeter.measure` total is the measured pressure of the next request. */
export function pressureFromMeasurement(value: unknown): number | undefined {
  const total = record(value)?.totalTokens
  return typeof total === 'number' && Number.isFinite(total) && total >= 0 ? Math.round(total) : undefined
}

export function agentStatusFrom(input: {
  readonly sessionId: string | undefined
  readonly selection: AgentModelSelection | undefined
  readonly tokens: number | undefined
  readonly contextWindow: number | undefined
  readonly source: ContextSource
  readonly autoRenew: boolean
  readonly threshold: number
}): SkydiveAgentStatus {
  return {
    sessionId: input.sessionId ?? null,
    provider: input.selection?.provider ?? null,
    model: input.selection?.model ?? null,
    reasoningEffort: input.selection?.reasoningEffort ?? null,
    contextTokens: input.tokens ?? null,
    contextWindow: input.contextWindow ?? null,
    contextSource: input.source,
    contextThreshold: input.threshold,
    effectiveContextThreshold: effectiveContextThreshold(input.threshold, input.contextWindow),
    autoRenew: input.autoRenew,
  }
}
