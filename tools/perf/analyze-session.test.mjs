import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  analyzeEvents,
  analyzeSessionText,
  formatHuman,
  parseCliArgs,
  medianSorted,
  percentileNearestRank,
  splitZstdFrames,
  decompressSessionBuffer,
} from './analyze-session.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const analyzer = path.join(here, 'analyze-session.mjs')
const BASE = 1700000000000

function ev(type, seq, offsetMs, data) {
  const event = { type, seq, data }
  if (offsetMs !== undefined && offsetMs !== null) event.time = BASE + offsetMs
  return event
}

/** Deterministic synthetic session covering every analyzer feature. */
function makeEvents() {
  return [
    { type: 'session', version: 4, id: 'session-test', createdAt: BASE, cwd: '/work/demo', agentPreset: 'computer-use' },
    ev('model/selection', 1, 10, { provider: 'prov-a', model: 'model-a', reasoningEffort: 'high' }),
    ev('request/header', 2, 11, { reason: 'initial', header: { config: { provider: 'prov-a', model: 'model-a', reasoningEffort: 'high', maxTokens: 1000 } } }),
    ev('request/context', 3, 12, { provider: 'prov-a', model: 'model-a', contextWindow: 200000 }),

    // Turn 1: completed, two steps, parallel tools (out-of-order results), a missing result,
    // PTC dis/patches including an error, an unmatched PTC start and an orphan dispatch.
    ev('turn/start', 4, 1000, { turn: 1 }),
    ev('step/start', 5, 1010, { turn: 1, step: 1 }),
    ev('assistant/message', 6, 1500, { turn: 1, step: 1, usage: { inputTokens: 100, outputTokens: 20, totalTokens: 200, cacheReadTokens: 80 } }),
    ev('tool/call', 7, 1600, { turn: 1, step: 1, callId: 'c1', name: 'cua_run_code', arguments: '{"code":"x"}' }),
    ev('tool/call', 8, 1600, { turn: 1, step: 1, callId: 'c2', name: 'pwsh', arguments: '{}' }),
    ev('tool/call', 9, 1600, { turn: 1, step: 1, callId: 'c3', name: 'pwsh', arguments: '{}' }),
    ev('tool/ptc-dispatch-start', 10, 1610, { rootCallId: 'c1', parentCallId: 'c1', subCallId: 'c1:ptc:1', name: 'cua', arguments: { method: 'getApp', params: { selector: 'Notepad' } } }),
    ev('tool/ptc-dispatch', 11, 1700, { rootCallId: 'c1', parentCallId: 'c1', subCallId: 'c1:ptc:1', name: 'cua', arguments: { method: 'getApp', params: { selector: 'Notepad' } }, isError: false, content: [] }),
    ev('tool/ptc-dispatch-start', 12, 1700, { rootCallId: 'c1', parentCallId: 'c1', subCallId: 'c1:ptc:2', name: 'cua', arguments: { method: 'getCapabilities', params: {} } }),
    ev('tool/ptc-dispatch', 13, 1730, { rootCallId: 'c1', parentCallId: 'c1', subCallId: 'c1:ptc:2', name: 'cua', arguments: { method: 'getCapabilities', params: {} }, isError: true, error: { message: 'nope' }, content: [] }),
    // result for c2 arrives before c1 (parallel / out of order)
    ev('tool/result', 14, 2000, { turn: 1, step: 1, message: { role: 'tool', toolCallId: 'c2', isError: true, content: [] } }),
    ev('tool/result', 15, 2200, { turn: 1, step: 1, message: { role: 'tool', toolCallId: 'c1', isError: false, content: [] } }),
    ev('step/start', 16, 2300, { turn: 1, step: 2 }),
    ev('assistant/message', 17, 3000, { turn: 1, step: 2, usage: { inputTokens: 50, outputTokens: 10, cacheReadTokens: 0 } }),
    ev('tool/call', 18, 3100, { turn: 1, step: 2, callId: 'c4', name: 'cua_run_code', arguments: '{"code":"y"}' }),
    ev('tool/ptc-dispatch-start', 19, 3110, { rootCallId: 'c4', parentCallId: 'c4', subCallId: 'c4:ptc:1', name: 'cua', arguments: { method: 'screenshot', params: { windowId: 'w1' } } }),
    ev('tool/ptc-dispatch', 20, 3410, { rootCallId: 'c4', parentCallId: 'c4', subCallId: 'c4:ptc:1', name: 'cua', arguments: { method: 'screenshot', params: { windowId: 'w1' } }, isError: false, content: [] }),
    ev('tool/ptc-dispatch-start', 21, 3500, { rootCallId: 'c4', parentCallId: 'c4', subCallId: 'c4:ptc:2', name: 'cua', arguments: { method: 'listWindows', params: { appHandle: 'abc' } } }),
    ev('tool/ptc-dispatch', 22, 3550, { rootCallId: 'ghost', parentCallId: 'ghost', subCallId: 'ghost:ptc:1', name: 'cua', arguments: { method: 'click', params: { x: 1, y: 2 } }, isError: false, content: [] }),
    ev('tool/result', 23, 3600, { turn: 1, step: 2, message: { role: 'tool', toolCallId: 'c4', isError: false, content: [] } }),
    ev('tool/result', 24, 3700, { turn: 1, step: 2, message: { role: 'tool', toolCallId: 'zzz', isError: false, content: [] } }),
    ev('turn/end', 25, 5000, { turn: 1, reason: { kind: 'completed' } }),

    // Turn 2: aborted by user, one tool call whose result never arrived.
    ev('turn/start', 26, 6000, { turn: 2 }),
    ev('step/start', 27, 6010, { turn: 2, step: 1 }),
    ev('assistant/message', 28, 6100, { turn: 2, step: 1, usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, totalTokens: 15 } }),
    ev('tool/call', 29, 6200, { turn: 2, step: 1, callId: 'c5', name: 'pwsh', arguments: '{}' }),
    ev('turn/end', 30, 7000, { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } }),

    // Turn 3: provider error with embedded JSON type (data_inspection_failed).
    ev('turn/start', 31, 8000, { turn: 3 }),
    ev('step/start', 32, 8010, { turn: 3, step: 1 }),
    ev('turn/end', 33, 8500, { turn: 3, reason: { kind: 'error', error: { code: 'INVALID_REQUEST', message: '400: {"message":"bad input","type":"data_inspection_failed","param":null,"code":"data_inspection_failed"}' } } }),

    // Turn 4: different provider error, no steps / no assistant output.
    ev('turn/start', 34, 9000, { turn: 4 }),
    ev('turn/end', 35, 9050, { turn: 4, reason: { kind: 'error', error: { code: 'INVALID_REQUEST', message: '400: {"message":"no funds","type":"Arrearage","code":"Arrearage"}' } } }),

    // Turn 5: completed, no tool calls, assistant message without usage.
    ev('turn/start', 36, 10000, { turn: 5 }),
    ev('step/start', 37, 10010, { turn: 5, step: 1 }),
    ev('assistant/message', 38, 10500, { turn: 5, step: 1 }),
    ev('turn/end', 39, 11000, { turn: 5, reason: { kind: 'completed' } }),

    // Later model/header change wins for "last request/header config".
    ev('model/selection', 40, 11001, { provider: 'prov-b', model: 'model-b', reasoningEffort: 'max' }),
    ev('request/header', 41, 11001, { reason: 'change', header: { config: { provider: 'prov-b', model: 'model-b', reasoningEffort: 'max', maxTokens: 2000 } } }),
  ]
}

describe('unit helpers', () => {
  test('median and nearest-rank P90', () => {
    assert.equal(medianSorted([]), null)
    assert.equal(medianSorted([5]), 5)
    assert.equal(medianSorted([1, 2, 3, 4]), 3) // 2.5 rounded
    assert.equal(medianSorted([1, 2, 3]), 2)
    assert.equal(percentileNearestRank([], 0.9), null)
    const ten = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
    assert.equal(percentileNearestRank(ten, 0.5), 5)
    assert.equal(percentileNearestRank(ten, 0.9), 9)
    assert.equal(percentileNearestRank(ten, 1), 10)
  })

  test('PTC latency stats aggregate per method with median / P90 / max', () => {
    const events = []
    let seq = 0
    const t0 = 1000
    events.push(ev('turn/start', ++seq, 0, { turn: 1 }))
    for (let i = 0; i < 10; i += 1) {
      const start = t0 + i * 1000
      const dur = i + 1 // 1..10 ms
      events.push(ev('tool/ptc-dispatch-start', ++seq, start, { rootCallId: `r${i}`, subCallId: `s${i}`, name: 'cua', arguments: { method: 'getApp', params: { selector: `app-${i}` } } }))
      events.push(ev('tool/ptc-dispatch', ++seq, start + dur, { rootCallId: `r${i}`, subCallId: `s${i}`, name: 'cua', arguments: { method: 'getApp', params: { selector: `app-${i}` } }, isError: i === 3, content: [] }))
    }
    events.push(ev('turn/end', ++seq, t0 + 20000, { turn: 1, reason: { kind: 'completed' } }))
    const report = analyzeEvents(events)
    assert.equal(report.ptc.methods.length, 1)
    const row = report.ptc.methods[0]
    assert.equal(row.method, 'getApp')
    assert.equal(row.count, 10)
    assert.equal(row.errors, 1)
    assert.equal(row.totalMs, 55)
    assert.equal(row.medianMs, 6) // (5 + 6) / 2 = 5.5 → rounded
    assert.equal(row.p90Ms, 9)
    assert.equal(row.maxMs, 10)
    assert.equal(report.ptc.slowest.length, 10)
    assert.equal(report.ptc.slowest[0].durationMs, 10)
    assert.deepEqual(report.ptc.slowest[0].argsSummary, '{"selector":"app-9"}')
  })
})

describe('analyzeEvents on the synthetic session', () => {
  const events = makeEvents()
  const report = analyzeEvents(events, { all: true })

  test('session metadata uses the last header config and keeps histories', () => {
    const s = report.session
    assert.equal(s.sessionId, 'session-test')
    assert.equal(s.agentPreset, 'computer-use')
    assert.equal(s.cwd, '/work/demo')
    assert.equal(s.turns, 5)
    assert.equal(s.createdAtMs, BASE)
    assert.equal(s.provider, 'prov-b')
    assert.equal(s.model, 'model-b')
    assert.equal(s.reasoningEffort, 'max')
    assert.equal(s.maxTokens, 2000)
    assert.equal(s.contextWindow, 200000)
    assert.equal(s.wallDurationMs, 11001 - 10)
    assert.equal(s.startedAt, new Date(BASE + 10).toISOString())
    assert.equal(s.endedAt, new Date(BASE + 11001).toISOString())
    assert.equal(s.selectionHistory.length, 2)
    assert.equal(s.selectionHistory[0].reasoningEffort, 'high')
    assert.equal(s.headerHistory.length, 2)
    assert.equal(s.headerHistory[1].reason, 'change')
    assert.equal(s.modelSelection.model, 'model-b')
    assert.equal(s.headerConfig.maxTokens, 2000)
  })

  test('per-turn duration, steps, usage, statuses and cua flag', () => {
    const [t1, t2, t3, t4, t5] = report.turns
    assert.equal(t1.turn, 1)
    assert.equal(t1.durationMs, 4000)
    assert.equal(t1.steps, 2)
    assert.equal(t1.stepsSource, 'step/start')
    assert.equal(t1.firstAssistantMs, 500) // first assistant/message 1500 − turn start 1000
    assert.equal(t1.firstActionMs, 600) // first tool/call 1600 − turn start 1000
    assert.equal(t1.assistantMessages, 2)
    assert.equal(t1.usageMessages, 2)
    assert.equal(t1.toolCalls, 4)
    assert.equal(t1.pairedToolCalls, 3)
    assert.equal(t1.unpairedToolCalls, 1)
    assert.equal(t1.toolMs, 1500) // c2 400 + c1 600 + c4 500
    assert.equal(t1.modelMsApprox, 2500)
    assert.equal(t1.status, 'completed')
    assert.equal(t1.hasCuaRunCode, true)
    assert.equal(t1.cuaRunCodeCalls, 2)
    assert.equal(t1.cacheReadTokens, 80)
    assert.equal(t1.inputTokens, 150)
    assert.equal(t1.outputTokens, 30)
    assert.equal(t1.totalTokens, 260) // 200 + computed 60

    assert.equal(t2.durationMs, 1000)
    assert.equal(t2.status, 'aborted:user')
    assert.equal(t2.reasonKind, 'aborted')
    assert.equal(t2.reasonSubkind, 'user')
    assert.equal(t2.toolCalls, 1)
    assert.equal(t2.unpairedToolCalls, 1)
    assert.equal(t2.pairedToolCalls, 0)
    assert.equal(t2.toolMs, 0)
    assert.equal(t2.modelMsApprox, 1000)
    assert.equal(t2.hasCuaRunCode, false)

    assert.equal(t3.durationMs, 500)
    assert.equal(t3.status, 'error')
    assert.equal(t3.errorClass, 'data_inspection_failed')
    assert.equal(t3.steps, 1)
    assert.equal(t4.durationMs, 50)
    assert.equal(t4.errorClass, 'Arrearage')
    assert.equal(t4.steps, 0)
    assert.equal(t4.stepsSource, 'none')
    assert.equal(t4.firstActionMs, null)
    assert.equal(t4.firstAssistantMs, null)
    assert.equal(t4.usageMessages, 0)
    assert.equal(t4.modelMsApprox, 50)

    assert.equal(t5.durationMs, 1000)
    assert.equal(t5.status, 'completed')
    assert.equal(t5.toolCalls, 0)
    assert.equal(t5.assistantMessages, 1)
    assert.equal(t5.totalTokens, 0)
    assert.equal(t5.toolCalls, 0)
  })

  test('summary aggregates and token totals', () => {
    const sm = report.summary
    assert.equal(sm.turns, 5)
    assert.equal(sm.completedTurns, 2)
    assert.equal(sm.abortedTurns, 1)
    assert.equal(sm.errorTurns, 2)
    assert.equal(sm.totalDurationMs, 6550)
    assert.equal(sm.totalSteps, 5)
    assert.equal(sm.totalAssistantMessages, 4)
    assert.equal(sm.totalToolCalls, 5)
    assert.equal(sm.totalPairedToolCalls, 3)
    assert.equal(sm.totalUnpairedToolCalls, 2)
    assert.equal(sm.totalToolMs, 1500)
    assert.equal(sm.totalModelMsApprox, 5050)
    assert.equal(sm.totalCacheReadTokens, 80)
    assert.equal(sm.totalInputTokens, 160)
    assert.equal(sm.totalOutputTokens, 35)
    assert.equal(sm.totalTokens, 275)
    assert.equal(sm.totalToolErrors, 1)
    assert.equal(sm.turnsWithCuaRunCode, 1)
    assert.deepEqual(sm.firstAction, { samples: 2, medianMs: 400, avgMs: 400 })
    assert.equal(sm.completedCuaTurnCount, 1)
    assert.equal(sm.completedCuaTurns[0].turn, 1)
    assert.ok(Math.abs(sm.modelShareApprox - 5050 / 6550) < 1e-9)
    assert.deepEqual(sm.errorClasses, [
      { errorClass: 'Arrearage', count: 1 },
      { errorClass: 'data_inspection_failed', count: 1 },
    ])
    assert.equal(sm.dataInspectionFailed, 1)
    assert.deepEqual(sm.abortedBy, [{ by: 'user', count: 1 }])
    assert.deepEqual(sm.statusCounts.map((s) => [s.status, s.count]), [
      ['completed', 2], ['error', 2], ['aborted:user', 1],
    ])
  })

  test('tool summary pairs calls by callId (parallel, out-of-order, missing result)', () => {
    const byName = Object.fromEntries(report.tools.map((t) => [t.name, t]))
    assert.deepEqual(Object.keys(byName), ['cua_run_code', 'pwsh'])
    assert.deepEqual(byName.cua_run_code, {
      name: 'cua_run_code', count: 2, paired: 2, unpaired: 0, errors: 0, totalMs: 1100, medianMs: 550, maxMs: 600,
    })
    assert.deepEqual(byName.pwsh, {
      name: 'pwsh', count: 3, paired: 1, unpaired: 2, errors: 1, totalMs: 400, medianMs: 400, maxMs: 400,
    })
  })

  test('PTC dispatch pairing, per-method summary, slowest list and error counts', () => {
    const total = report.ptc.total
    assert.deepEqual(total, { dispatches: 4, matched: 3, unmatchedStarts: 1, orphanDispatches: 1, totalMs: 420, errors: 1 })
    const methods = Object.fromEntries(report.ptc.methods.map((m) => [m.method, m]))
    assert.deepEqual(methods.screenshot, { method: 'screenshot', count: 1, paired: 1, errors: 0, totalMs: 300, medianMs: 300, p90Ms: 300, maxMs: 300 })
    assert.deepEqual(methods.getApp, { method: 'getApp', count: 1, paired: 1, errors: 0, totalMs: 90, medianMs: 90, p90Ms: 90, maxMs: 90 })
    assert.equal(methods.getCapabilities.errors, 1)
    assert.equal(methods.getCapabilities.totalMs, 30)
    assert.equal(methods.click.paired, 0)
    assert.equal(methods.click.totalMs, 0)
    assert.equal(methods.click.medianMs, null)
    assert.deepEqual(report.ptc.methods.map((m) => m.method), ['screenshot', 'getApp', 'getCapabilities', 'click'])

    assert.equal(report.ptc.slowest.length, 3) // calls without a start have no duration
    assert.deepEqual(report.ptc.slowest.map((d) => [d.method, d.durationMs, d.isError, d.turn, d.step]), [
      ['screenshot', 300, false, 1, 2],
      ['getApp', 90, false, 1, 1],
      ['getCapabilities', 30, true, 1, 1],
    ])
    assert.equal(report.ptc.slowest[0].argsSummary, '{"windowId":"w1"}')
    assert.equal(report.ptc.slowest[1].argsSummary, '{"selector":"Notepad"}')
    assert.equal(report.ptc.slowest[1].subCallId, 'c1:ptc:1')
    assert.equal(report.ptc.slowest[1].rootCallId, 'c1')
  })

  test('anomalies: error classes, aborted counts, fastest no-tool turns, pairing', () => {
    const a = report.anomalies
    assert.equal(a.errors.count, 2)
    assert.equal(a.errors.dataInspectionFailed, 1)
    assert.deepEqual(a.errors.classes, [
      { errorClass: 'Arrearage', count: 1 },
      { errorClass: 'data_inspection_failed', count: 1 },
    ])
    assert.equal(a.errors.samples.length, 2)
    assert.equal(a.errors.samples[0].turn, 3)
    assert.equal(a.errors.samples[0].errorClass, 'data_inspection_failed')
    assert.equal(a.errors.samples[0].code, 'INVALID_REQUEST')
    assert.match(a.errors.samples[0].message, /bad input/)
    assert.equal(a.errors.samples[1].turn, 4)
    assert.equal(a.errors.samples[1].errorClass, 'Arrearage')
    assert.deepEqual(a.aborted, { count: 1, by: [{ by: 'user', count: 1 }] })
    assert.equal(a.noToolTurns.count, 3)
    assert.deepEqual(a.noToolTurns.minSamples.map((n) => n.turn), [4, 3, 5])
    assert.deepEqual(a.noToolTurns.minSamples.map((n) => n.durationMs), [50, 500, 1000])
    assert.equal(a.noToolTurns.minSamples[0].assistantMessages, 0)
    assert.equal(a.toolErrors.count, 1)
    assert.deepEqual(a.pairing, {
      toolCalls: 5,
      toolCallsPaired: 3,
      toolCallsUnpaired: 2,
      orphanToolResults: 1,
      orphanToolResultSamples: [{ turn: 1, callId: 'zzz', timeMs: BASE + 3700 }],
      ptcDispatchStarts: 4,
      ptcDispatches: 4,
      ptcUnmatchedStarts: 1,
      ptcOrphanDispatches: 1,
    })
  })

  test('--last slices turns but leaves whole-session aggregates intact; --all exports everything', () => {
    const last2 = analyzeEvents(events, { last: 2 })
    assert.equal(last2.turns.length, 2)
    assert.deepEqual(last2.turns.map((t) => t.turn), [4, 5])
    assert.deepEqual(last2.turnsRange, { all: false, last: 2, shown: 2, total: 5 })
    assert.equal(last2.summary.totalDurationMs, 6550)
    assert.equal(last2.tools.length, 2)
    assert.equal(last2.ptc.methods.length, 4)
    const all = analyzeEvents(events, { all: true, last: 1 })
    assert.equal(all.turns.length, 5)
    assert.deepEqual(all.turnsRange, { all: true, last: null, shown: 5, total: 5 })
    const def = analyzeEvents(events)
    assert.equal(def.turns.length, 5) // fewer than default 30
  })

  test('JSON output has a stable schema and deterministic content', () => {
    const a = JSON.stringify(analyzeEvents(events, { all: true }))
    const b = JSON.stringify(analyzeEvents(events, { all: true }))
    assert.equal(a, b)
    const r = JSON.parse(a)
    assert.deepEqual(Object.keys(r), ['schemaVersion', 'source', 'session', 'summary', 'turnsRange', 'turns', 'tools', 'ptc', 'anomalies', 'caveats'])
    assert.deepEqual(Object.keys(r.turns[0]), [
      'turn', 'startedAtMs', 'endedAtMs', 'startedAt', 'durationMs', 'steps', 'stepsSource',
      'firstAssistantMs', 'firstActionMs', 'assistantMessages', 'usageMessages', 'assistantAttempts', 'toolCalls', 'pairedToolCalls', 'unpairedToolCalls',
      'toolMs', 'modelMsApprox', 'reasonKind', 'reasonSubkind', 'status', 'errorClass', 'errorMessage',
      'hasCuaRunCode', 'cuaRunCodeCalls', 'cacheReadTokens', 'inputTokens', 'outputTokens', 'totalTokens',
    ])
    assert.deepEqual(Object.keys(r.tools[0]), ['name', 'count', 'paired', 'unpaired', 'errors', 'totalMs', 'medianMs', 'maxMs'])
    assert.deepEqual(Object.keys(r.ptc), ['total', 'methods', 'slowest'])
    assert.deepEqual(Object.keys(r.ptc.methods[0]), ['method', 'count', 'paired', 'errors', 'totalMs', 'medianMs', 'p90Ms', 'maxMs'])
    assert.deepEqual(Object.keys(r.ptc.slowest[0]), ['method', 'argsSummary', 'durationMs', 'isError', 'subCallId', 'rootCallId', 'turn', 'step'])
    assert.ok(Array.isArray(r.caveats) && r.caveats.length > 0)
    assert.equal(r.schemaVersion, 1)
  })
})

describe('tolerance for old / incomplete logs', () => {
  test('pairs calls without callIds FIFO in the same turn and resolves events missing turn numbers', () => {
    const events = [
      { type: 'session', id: 'legacy', createdAt: BASE },
      ev('turn/start', 1, 1000, { turn: 1 }),
      ev('step/start', 2, 1005, { step: 1 }),
      ev('tool/call', 3, 1010, { name: 'x' }),
      ev('tool/call', 4, 1020, { name: 'y' }),
      ev('tool/result', 5, 1110, { message: { isError: false } }),
      ev('tool/result', 6, 1220, { message: {} }),
      ev('turn/end', 7, 1300, { reason: { kind: 'completed' } }),
    ]
    const r = analyzeEvents(events, { all: true })
    assert.equal(r.turns.length, 1)
    assert.equal(r.turns[0].steps, 1)
    assert.equal(r.turns[0].stepsSource, 'step/start')
    assert.equal(r.turns[0].toolCalls, 2)
    assert.equal(r.turns[0].pairedToolCalls, 2)
    assert.equal(r.turns[0].unpairedToolCalls, 0)
    assert.equal(r.turns[0].toolMs, 100 + 200)
    assert.equal(r.turns[0].modelMsApprox, 300 - 300)
    assert.equal(r.summary.totalToolCalls, 2)
    assert.equal(r.anomalies.pairing.orphanToolResults, 0)
    assert.equal(r.session.agentPreset, null)
    assert.equal(r.session.modelSelection, null)
    assert.equal(r.session.provider, null)
  })

  test('falls back to assistant/message steps when step/start is absent and marks unterminated turns', () => {
    const events = [
      { type: 'session', id: 'no-steps', createdAt: BASE },
      ev('turn/start', 1, 1000, { turn: 1 }),
      ev('assistant/message', 2, 1100, { turn: 1, step: 1 }),
      ev('assistant/message', 3, 1200, { turn: 1, step: 2 }),
      // no turn/end on purpose
      ev('turn/start', 4, 2000, { turn: 2 }),
      ev('turn/end', 5, 2100, { turn: 2, reason: { kind: 'completed' } }),
    ]
    const r = analyzeEvents(events, { all: true })
    const [t1, t2] = r.turns
    assert.equal(t1.steps, 2)
    assert.equal(t1.stepsSource, 'assistant/message')
    assert.equal(t1.durationMs, null)
    assert.equal(t1.modelMsApprox, null)
    assert.equal(t1.status, 'unknown')
    assert.equal(t2.durationMs, 100)
    assert.equal(r.summary.otherTurns, 1)
  })

  test('empty session, session-only log and unparsable lines do not throw', () => {
    const empty = analyzeSessionText('')
    assert.equal(empty.summary.turns, 0)
    assert.equal(empty.turns.length, 0)
    assert.equal(empty.session.sessionId, null)
    assert.equal(empty.summary.modelShareApprox, null)
    assert.match(formatHuman(empty), /turns: 0/)

    const sessionOnly = analyzeEvents([{ type: 'session', id: 's', createdAt: BASE, agentPreset: 'standard' }])
    assert.equal(sessionOnly.summary.turns, 0)
    assert.equal(sessionOnly.session.sessionId, 's')
    assert.equal(sessionOnly.anomalies.errors.count, 0)

    const parsed = analyzeSessionText('{"type":"session","id":"x"}\nnot-json\n{"type":"turn/start","time":1,"data":{"turn":1}}\n{"type":"turn/end","time":2,"data":{"turn":1,"reason":{"kind":"completed"}}}\n')
    assert.equal(parsed.source.badLines, 1)
    assert.equal(parsed.source.totalLines, 4)
    assert.equal(parsed.summary.turns, 1)
    assert.match(parsed.source.warnings[0], /unparsable/)
  })

  test('parseCliArgs validates flags', () => {
    assert.deepEqual(parseCliArgs(['a.zstd']), { files: ['a.zstd'], json: false, all: false, last: 30, out: null, help: false })
    assert.deepEqual(parseCliArgs(['a', 'b', '--json', '--all', '--last', '3']), { files: ['a', 'b'], json: true, all: true, last: 3, out: null, help: false })
    assert.equal(parseCliArgs(['--last=7', 'a']).last, 7)
    assert.equal(parseCliArgs(['--out=res.json', 'a']).out, 'res.json')
    assert.equal(parseCliArgs(['--out', 'res.json', 'a']).out, 'res.json')
    assert.throws(() => parseCliArgs(['--last', 'abc', 'a']), /--last/)
    assert.throws(() => parseCliArgs(['--out']), /--out/)
    assert.throws(() => parseCliArgs(['--bogus', 'a']), /unknown option/)
  })

  test('formatHuman renders all major sections without throwing', () => {
    const text = formatHuman(analyzeEvents(makeEvents(), { last: 3 }))
    for (const header of ['Skydive session analysis', 'Turn table', 'Tool summary', 'CUA PTC dispatch', 'Slowest', 'Anomalies & samples', 'Caveats']) {
      assert.ok(text.includes(header), `missing section ${header}`)
    }
    assert.match(text, /session-test/)
    assert.match(text, /showing 3 of 5 turn/)
    assert.match(text, /data_inspection_failed=1/)
  })
})

describe('zstd container and CLI', () => {
  const text = makeEvents().map((e) => JSON.stringify(e)).join('\n') + '\n'
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skydive-perf-test-'))

  function runCli(args) {
    return spawnSync(process.execPath, [analyzer, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  }

  test('plain JSONL and multi-frame zstd produce the same analysis via CLI --json --all', () => {
    const jsonl = path.join(tmp, 'session.jsonl')
    fs.writeFileSync(jsonl, text)
    const plain = runCli([jsonl, '--json', '--all'])
    assert.equal(plain.status, 0, plain.stderr)
    const rep = JSON.parse(plain.stdout)
    assert.equal(rep.summary.turns, 5)
    assert.equal(rep.turnsRange.shown, 5)
    assert.equal(rep.session.sessionId, 'session-test')
    assert.equal(rep.source.format, 'jsonl')
    // stable output: same input -> byte-identical JSON
    assert.equal(runCli([jsonl, '--json', '--all']).stdout, plain.stdout)

    // Compress the log as several concatenated zstd frames (how the real session log is written).
    const lines = text.split('\n')
    const chunks = [
      `${lines.slice(0, 5).join('\n')}\n`,
      `${lines.slice(5, 20).join('\n')}\n`,
      lines.slice(20).join('\n'),
    ]
    const frames = chunks.map((c) => zlib.zstdCompressSync(Buffer.from(c, 'utf8')))
    const zstdBuf = Buffer.concat(frames)
    const zstdFile = path.join(tmp, 'session.jsonl.zstd')
    fs.writeFileSync(zstdFile, zstdBuf)
    assert.ok(splitZstdFrames(zstdBuf).length >= 3)

    const zstdRun = runCli([zstdFile, '--json', '--all'])
    assert.equal(zstdRun.status, 0, zstdRun.stderr)
    const zrep = JSON.parse(zstdRun.stdout)
    assert.equal(zrep.source.format, 'zstd')
    assert.equal(zrep.source.path, zstdFile)
    for (const key of ['session', 'summary', 'turnsRange', 'turns', 'tools', 'ptc', 'anomalies', 'caveats']) {
      assert.deepEqual(zrep[key], rep[key], `zstd and jsonl differ in ${key}`)
    }

    // CLI --last slices the turn table and JSON
    const lastRun = runCli([zstdFile, '--json', '--last', '2'])
    assert.equal(lastRun.status, 0, lastRun.stderr)
    const lastRep = JSON.parse(lastRun.stdout)
    assert.equal(lastRep.turns.length, 2)
    assert.deepEqual(lastRep.turns.map((t) => t.turn), [4, 5])
    assert.equal(lastRep.summary.turns, 5)

    // Human output for the zstd file
    const human = runCli([zstdFile, '--last', '2'])
    assert.equal(human.status, 0, human.stderr)
    assert.match(human.stdout, /Skydive session analysis/)
    assert.match(human.stdout, /showing 2 of 5 turn/)

    // --out writes UTF-8 itself (PowerShell ">" would write UTF-16 and break JSON.parse)
    const outFile = path.join(tmp, 'out.json')
    const outRun = runCli([zstdFile, '--json', '--all', '--out', outFile])
    assert.equal(outRun.status, 0, outRun.stderr)
    assert.equal(outRun.stdout, '')
    assert.match(outRun.stderr, /wrote/)
    const bytes = fs.readFileSync(outFile)
    assert.notEqual(bytes[0], 0xff) // no UTF-16 BOM
    const outRep = JSON.parse(bytes.toString('utf8'))
    assert.deepEqual(outRep.summary, rep.summary)
    assert.deepEqual(outRep.turns, rep.turns)
  })

  test('decompressSessionBuffer accepts a zstd buffer under any extension and handles skippable frames', () => {
    const frame = zlib.zstdCompressSync(Buffer.from('{"type":"session","id":"z"}\n', 'utf8'))
    const skippable = Buffer.alloc(8 + 4)
    skippable.writeUInt32LE(0x184d2a50, 0)
    skippable.writeUInt32LE(4, 4)
    const decoded = decompressSessionBuffer(Buffer.concat([skippable, frame, frame]))
    assert.equal(decoded.format, 'zstd')
    assert.equal(decoded.text, '{"type":"session","id":"z"}\n{"type":"session","id":"z"}\n')
    // Plain JSONL text behind a .zstd name is accepted as text.
    const plain = decompressSessionBuffer(Buffer.from('{"type":"session"}\n', 'utf8'), { filePath: 'x.jsonl.zstd' })
    assert.equal(plain.format, 'jsonl')
  })

  test('corrupt or truncated zstd gives a clear error and non-zero exit', () => {
    const garbage = path.join(tmp, 'garbage.jsonl.zstd')
    fs.writeFileSync(garbage, Buffer.from('this is definitely not a valid zstd frame nor jsonl', 'utf8'))
    const bad = runCli([garbage, '--json'])
    assert.notEqual(bad.status, 0)
    assert.equal(bad.stdout, '')
    assert.match(bad.stderr, /^analyze-session: /)
    assert.match(bad.stderr, /unrecognized session file|failed to decompress zstd session|zstd/i)
    assert.throws(() => decompressSessionBuffer(Buffer.from([0x28, 0xb5, 0x2f]), { filePath: 'tiny.zstd', allowExternal: false }), /zstd/i)

    const valid = zlib.zstdCompressSync(Buffer.from(text, 'utf8'))
    const truncated = path.join(tmp, 'truncated.jsonl.zstd')
    fs.writeFileSync(truncated, valid.subarray(0, Math.floor(valid.length / 2)))
    const cut = runCli([truncated, '--json'])
    assert.notEqual(cut.status, 0)
    assert.equal(cut.stdout, '')
    assert.match(cut.stderr, /^analyze-session: .*zstd/i)

    const missing = runCli([path.join(tmp, 'does-not-exist.jsonl.zstd'), '--json'])
    assert.notEqual(missing.status, 0)
    assert.match(missing.stderr, /cannot read session file/)

    const noFile = runCli(['--json'])
    assert.equal(noFile.status, 2)
    assert.match(noFile.stderr, /no session file given/)
    const help = runCli(['--help'])
    assert.equal(help.status, 0)
    assert.match(help.stdout, /Usage:/)
  })
})
