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

/**
 * A long-lived voice conversation accumulates old screenshots, tool receipts and
 * unrelated tasks. At 100k that history is already expensive to route; real
 * TTFT measurements showed several seconds at only ~50k. A clearly new,
 * self-contained request at this lower boundary gets a clean conversation,
 * while follow-ups keep the existing history up to the configured threshold.
 */
export const FRESH_TASK_RENEWAL_TOKENS = 40_000

/**
 * Conservative task-boundary detection. Only short, explicit, self-contained
 * imperatives qualify; anything that may depend on prior screens, objects,
 * corrections or task state stays in the current conversation.
 */
export function isSelfContainedNewTask(prompt: string | undefined): boolean {
  if (typeof prompt !== 'string') return false
  const text = prompt.trim()
  if (!text) return false
  const compact = text.replace(/[\s\p{P}\p{S}]/gu, '')
  const cjkLength = Array.from(compact).filter(ch => /[\u3400-\u9fff]/u.test(ch)).length
  const englishWords = text.match(/[A-Za-z]+(?:'[A-Za-z]+)?/g) ?? []
  // Explicit verbs plus the anaphora exclusions below make short commands such
  // as the real “帮我打开油管。” self-contained; the earlier length-10 gate
  // missed it and left the next request on a costly 70k-token history.
  if (cjkLength < 4 && englishWords.length < 2) return false
  // Anaphora, corrections and continuations need the existing referents.
  if (/^(?:继续|接着|然后|还有|另外|以及|再|下面|接下来|现在|同样|照这|按这|它|他|她|这个|那个|这些|那些|第一条|上一条|第[一二三四五六七八九十\d]+条|改成|改为|换成|换掉|取消|算了|停|暂停|不要|别)/u.test(text)) return false
  if (/(?:这个|那个|这些|那些|它们|它|刚才|之前|前面|上面|刚才的|前面的|同样的|照刚才)/u.test(text)) return false
  if (/^(?:this|that|it|they|those|these|same|again|continue|keep going|now|next|instead|actually|change|undo|cancel|stop|don['’]?t)\b/i.test(text)) return false
  if (/\b(?:this|that|it|its|they|them|those|these|previous|earlier|same|above|again)\b/i.test(text)) return false
  // Must begin with a task verb (optional polite mobile prefix), not a question.
  const imperative = /^(?:(?:请|麻烦|帮我|帮忙|能不能|可以|能否)\s*)?(?:打开|搜索|查找|查询|查一下|看看|查看|截屏|截图|创建|新建|写|编辑|修改|保存|下载|上传|整理|列出|对比|制作|播放|发送|填写|填入|进入|运行|检查|修复|实现|优化|更新|重启|关闭|删除|移动|复制|设置|调整|翻译|总结|解释|朗读|购买|预订|打开|调研|研究)/u
  const english = /^(?:please\s+)?(?:open|search|find|look\s+up|check|create|write|edit|save|download|upload|organize|list|compare|make|play|send|fill|enter|run|fix|implement|optimize|update|restart|close|delete|move|copy|set|adjust|translate|summari[sz]e|explain|research|book|buy)\b/i
  if (!imperative.test(text) && !english.test(text)) return false
  return !/[?？]\s*$/u.test(text)
}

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
  /** The new user's text, used only for conservative task-boundary detection. */
  readonly prompt?: string | undefined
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
  if (input.tokens >= limit) return true
  const boundary = Math.min(limit, FRESH_TASK_RENEWAL_TOKENS)
  return input.tokens >= boundary && isSelfContainedNewTask(input.prompt)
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
