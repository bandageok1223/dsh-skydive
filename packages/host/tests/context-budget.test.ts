import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  CONTEXT_WINDOW_GUARD_RATIO,
  agentStatusFrom,
  effectiveContextThreshold,
  emptyAgentStatus,
  pressureFromMeasurement,
  pressureFromMeter,
  pressureFromUsage,
  readDurableContext,
  shouldRenewContext,
} from '../src/context-budget.ts'

describe('context budget', () => {
  it('uses the configured threshold, additionally bounded to 80% of a small model window', () => {
    assert.equal(CONTEXT_WINDOW_GUARD_RATIO, 0.8)
    assert.equal(effectiveContextThreshold(200_000, 1_000_000), 200_000)
    assert.equal(effectiveContextThreshold(200_000, 128_000), 102_400)
    assert.equal(effectiveContextThreshold(200_000, undefined), 200_000)
    assert.equal(effectiveContextThreshold(16_000, 16_000), 12_800)
    assert.equal(effectiveContextThreshold(0, undefined), 100_000)
  })

  it('renews only an idle, auto-enabled, attachment-free new prompt above the limit', () => {
    const base = {
      autoRenew: true,
      tokens: 200_000,
      contextWindow: 1_000_000,
      configuredThreshold: 200_000,
      sessionRunning: false,
      hasAttachment: false,
    }
    assert.equal(shouldRenewContext(base), true)
    assert.equal(shouldRenewContext({ ...base, tokens: 199_999 }), false)
    assert.equal(shouldRenewContext({ ...base, autoRenew: false }), false)
    assert.equal(shouldRenewContext({ ...base, sessionRunning: true }), false, 'a running turn is never reset')
    assert.equal(shouldRenewContext({ ...base, hasAttachment: true }), false, 'a pending lasso must not be cleared')
    assert.equal(shouldRenewContext({ ...base, tokens: undefined }), false)
    assert.equal(shouldRenewContext({ ...base, tokens: null }), false)
    assert.equal(shouldRenewContext({ ...base, tokens: Number.NaN }), false)
    assert.equal(shouldRenewContext({ ...base, contextWindow: 200_000, tokens: 160_000 }), true, '160k = 80% of 200k')
    assert.equal(shouldRenewContext({ ...base, contextWindow: 200_000, tokens: 159_999 }), false)
  })

  it('derives prompt-side pressure from provider usage without counting output twice', () => {
    assert.equal(pressureFromUsage({ inputTokens: 1111, cacheReadTokens: 355_840, cacheWriteTokens: 200, outputTokens: 224, totalTokens: 357_375 }), 357_151)
    assert.equal(pressureFromUsage({ inputTokens: 0 }), 0)
    assert.equal(pressureFromUsage({ inputTokens: -1 }), undefined)
    assert.equal(pressureFromUsage(undefined), undefined)
    assert.equal(pressureFromUsage({ outputTokens: 4 }), undefined)
    assert.equal(pressureFromUsage({ inputTokens: '5' }), undefined)
  })

  it('folds durable selection, usage, denominator and turn boundary without reading content', () => {
    const facts = readDurableContext([
      { type: 'model/selection', seq: 1, data: { provider: 'qwen-token-plan-cn', model: 'deepseek-v4.1-flash-1214', reasoningEffort: 'max' } },
      { type: 'turn/start', seq: 2, data: { turn: 1 } },
      { type: 'request/context', seq: 3, data: { provider: 'qwen-token-plan-cn', model: 'deepseek-v4.1-flash-1214', contextWindow: 1_000_000 } },
      { type: 'assistant/message', seq: 4, data: { usage: { inputTokens: 100, cacheReadTokens: 300_000, cacheWriteTokens: 900, outputTokens: 500 } } },
      { type: 'assistant/attempt', seq: 5, data: { usage: { inputTokens: 50, cacheReadTokens: 10 } } },
      { type: 'turn/end', seq: 6, data: { turn: 1 } },
    ])
    assert.equal(facts.tokens, 60)
    assert.equal(facts.contextWindow, 1_000_000)
    assert.equal(facts.activeTurn, false)
    assert.equal(facts.selectionCount, 1)
    assert.deepEqual(facts.selection, { provider: 'qwen-token-plan-cn', model: 'deepseek-v4.1-flash-1214', reasoningEffort: 'max' })
  })

  it('keeps an open turn active and falls back to a request header when no selection event exists', () => {
    const facts = readDurableContext([
      { type: 'request/header', data: { header: { config: { provider: 'p', model: 'm', reasoningEffort: 'high', maxTokens: 4096 } } } },
      { type: 'request/context', data: { contextWindow: 128_000 } },
      { type: 'assistant/message', data: { usage: { inputTokens: 1000, cacheReadTokens: 120_000 } } },
      { type: 'turn/start', data: { turn: 2 } },
    ])
    assert.equal(facts.activeTurn, true)
    assert.equal(facts.selectionCount, 0)
    assert.equal(facts.sawRequestHeader, true)
    assert.deepEqual(facts.selection, { provider: 'p', model: 'm', reasoningEffort: 'high' })
    assert.equal(facts.tokens, 121_000)
    assert.equal(facts.contextWindow, 128_000)
    assert.equal(readDurableContext([]).activeTurn, false)
    assert.equal(readDurableContext([]).selection, undefined)
  })

  it('reads optional tokenMeter shapes defensively', () => {
    assert.deepEqual(pressureFromMeter({ pressureTokens: 356_951, contextWindow: 1_000_000 }), { tokens: 356_951, contextWindow: 1_000_000 })
    assert.deepEqual(pressureFromMeter({ pressureTokens: 100, projectedTokens: 140, contextWindow: 128_000 }), { tokens: 140, contextWindow: 128_000 })
    assert.deepEqual(pressureFromMeter(undefined), {})
    assert.deepEqual(pressureFromMeter({ pressureTokens: -1, contextWindow: 0 }), {})
    assert.equal(pressureFromMeasurement({ totalTokens: 357_175 }), 357_175)
    assert.equal(pressureFromMeasurement({ totalTokens: Number.POSITIVE_INFINITY }), undefined)
    assert.equal(pressureFromMeasurement(null), undefined)
  })

  it('builds a serializable status snapshot and an empty fallback', () => {
    const empty = emptyAgentStatus({ autoRenew: false, tokenThreshold: 160_000 })
    assert.equal(empty.sessionId, null)
    assert.equal(empty.provider, null)
    assert.equal(empty.contextTokens, null)
    assert.equal(empty.contextThreshold, 160_000)
    assert.equal(empty.autoRenew, false)
    assert.equal(empty.effectiveContextThreshold, null)
    const status = agentStatusFrom({
      sessionId: 'session-a',
      selection: { provider: 'p', model: 'm', reasoningEffort: 'low' },
      tokens: 12_000,
      contextWindow: 128_000,
      source: 'tokenMeter',
      autoRenew: true,
      threshold: 200_000,
    })
    assert.deepEqual(status, {
      sessionId: 'session-a',
      provider: 'p',
      model: 'm',
      reasoningEffort: 'low',
      contextTokens: 12_000,
      contextWindow: 128_000,
      contextSource: 'tokenMeter',
      contextThreshold: 200_000,
      effectiveContextThreshold: 102_400,
      autoRenew: true,
    })
  })
})
