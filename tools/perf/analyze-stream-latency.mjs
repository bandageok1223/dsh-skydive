#!/usr/bin/env node
/**
 * Provider-first latency analysis for real Skydive sessions.
 * Existing analyze-session.mjs estimates model time as wall - tool duration.
 * This companion separates provider time-to-first-token (TTFT), decode stream,
 * CUA/pwsh root tool duration, literal setTimeout declarations and image
 * offload/retry evidence, so context-budget / model-route changes can be A/B'd.
 *
 * Usage: node tools/perf/analyze-stream-latency.mjs <session.jsonl[.zstd]> [--json] [--last N]
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseSessionText, readSessionFile } from './analyze-session.mjs'

const finite = value => typeof value === 'number' && Number.isFinite(value)
const round = (value, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits
const median = values => {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}
function allTimes(value) {
  const times = []
  const stack = [value]
  while (stack.length) {
    const item = stack.pop()
    if (Array.isArray(item)) stack.push(...item)
    else if (item && typeof item === 'object') {
      if (finite(item.time)) times.push(item.time)
      for (const child of Object.values(item)) if (child && typeof child === 'object') stack.push(child)
    }
  }
  return times
}
function textBlocks(message) {
  return Array.isArray(message?.content) ? message.content.filter(b => b && typeof b === 'object') : []
}
function typeOfStreamFinish(attempt) {
  if (!Array.isArray(attempt?.stream)) return undefined
  for (const item of attempt.stream) {
    const reason = item?.chunk?.type === 'finish' ? item.chunk.reason : undefined
    if (reason?.kind === 'error') {
      const f = reason.failure ?? {}
      return { code: f.code ?? 'PROVIDER_ERROR', message: String(f.message ?? '').slice(0, 240) }
    }
  }
  return undefined
}

export function analyzeStreamLatency(events) {
  const ordered = [...events].filter(e => finite(e?.time)).sort((a, b) => (a.time - b.time) || ((a.seq ?? 0) - (b.seq ?? 0)))
  const spans = []
  let open
  for (const event of ordered) {
    if (event.type === 'turn/start') {
      if (!open) open = { start: event.time, end: undefined, messages: [], tools: [], stepStarts: [], offloads: [], failedAttempts: [] }
    } else if (event.type === 'turn/end' && open) {
      open.end = event.time; spans.push(open); open = undefined
    }
  }
  if (open) spans.push(open)
  const calls = new Map()
  for (const event of ordered) {
    const span = spans.find(item => event.time >= item.start && (item.end === undefined || event.time <= item.end))
    if (!span) continue
    const data = event.data ?? {}
    if (event.type === 'step/start') span.stepStarts.push({ time: event.time, step: data.step })
    else if (event.type === 'assistant/message') span.messages.push({ event, data })
    else if (event.type === 'tool/call') {
      const call = { time: event.time, name: data.name, id: data.callId, resultTime: undefined, isError: undefined }
      try { call.arguments = JSON.parse(data.arguments ?? '{}') } catch { call.arguments = {} }
      calls.set(call.id, call); span.tools.push(call)
    } else if (event.type === 'tool/result') {
      const message = data.message ?? data
      const call = calls.get(message.toolCallId)
      if (call) { call.resultTime = event.time; call.isError = message.isError === true }
    } else if (event.type === 'image/offload') span.offloads.push({ time: event.time, count: Array.isArray(data.targets) ? data.targets.length : undefined })
    else if (event.type === 'assistant/attempt') {
      const failure = typeOfStreamFinish(data)
      if (failure) span.failedAttempts.push({ time: event.time, step: data.step, ...failure })
    }
  }
  const turns = spans.map((span, index) => {
    const firstAssistant = span.messages[0]
    const number = firstAssistant?.data?.turn ?? index + 1
    const responses = []
    for (let i = 0; i < span.messages.length; i++) {
      const { event, data } = span.messages[i]
      const times = allTimes(data.stream)
      const fallback = span.stepStarts[i]?.time ?? span.start
      const step = data.step ?? span.stepStarts[i]?.step
      const labeledStart = span.stepStarts.find(item => item.step === step)?.time
      const startedAt = labeledStart ?? fallback
      const first = times.length ? Math.min(...times) : undefined
      const usage = data.usage ?? {}
      const ttftMs = first === undefined ? undefined : Math.max(0, first - startedAt)
      const streamMs = first === undefined ? undefined : Math.max(0, event.time - first)
      responses.push({
        step, startedAt, firstChunkAt: first, arrivedAt: event.time, ttftMs, streamMs,
        outputTokens: finite(usage.outputTokens) ? usage.outputTokens : 0,
        cacheReadTokens: finite(usage.cacheReadTokens) ? usage.cacheReadTokens : 0,
        inputTokens: finite(usage.inputTokens) ? usage.inputTokens : 0,
        outputChars: textBlocks(data.message).filter(b => b.type === 'text' || b.type === 'reasoning').reduce((sum, b) => sum + String(b.text ?? b.reasoning ?? '').length, 0),
      })
    }
    let declaredSleepMs = 0
    for (const tool of span.tools) {
      if (tool.name !== 'cua_run_code' || typeof tool.arguments?.code !== 'string') continue
      for (const match of tool.arguments.code.matchAll(/setTimeout\s*\([^,]+,\s*(\d+)\s*\)/g)) declaredSleepMs += Number(match[1])
    }
    return {
      turn: number, start: span.start, end: span.end, wallMs: span.end === undefined ? undefined : span.end - span.start,
      responses, toolMs: span.tools.reduce((sum, tool) => sum + (tool.resultTime === undefined ? 0 : tool.resultTime - tool.time), 0),
      declaredSleepMs, failedAttempts: span.failedAttempts, imageOffloads: span.offloads,
    }
  })
  return { schemaVersion: 1, ...summarizeTurns(turns), perTurn: turns }
}

function summarizeTurns(turns) {
  const withWall = turns.filter(t => finite(t.wallMs))
  const responses = turns.flatMap(t => t.responses).filter(r => finite(r.ttftMs) && finite(r.streamMs))
  const ttfts = responses.map(r => r.ttftMs)
  const totalWallMs = withWall.reduce((sum, t) => sum + t.wallMs, 0)
  const totalTtftMs = ttfts.reduce((sum, n) => sum + n, 0)
  const totalStreamMs = responses.reduce((sum, r) => sum + r.streamMs, 0)
  const totalToolMs = withWall.reduce((sum, t) => sum + t.toolMs, 0)
  return {
    turns: withWall.length, completeTurns: withWall.length,
    responses: responses.length, totalWallMs, totalTtftMs, avgTtftMs: responses.length ? totalTtftMs / responses.length : null,
    medianTtftMs: median(ttfts), totalStreamMs, totalToolMs,
    modelShare: totalWallMs ? (totalTtftMs + totalStreamMs) / totalWallMs : null,
    ttftShare: totalWallMs ? totalTtftMs / totalWallMs : null,
    overheadMs: totalWallMs - totalTtftMs - totalStreamMs - totalToolMs,
    literalSleepMs: turns.reduce((sum, t) => sum + t.declaredSleepMs, 0),
    failedAttempts: turns.flatMap(t => t.failedAttempts), imageOffloads: turns.flatMap(t => t.imageOffloads),
  }
}

export function formatLatencyReport(result) {
  const sec = ms => ms === null || ms === undefined ? 'n/a' : `${round(ms / 1000)}s`
  const pct = value => value === null ? 'n/a' : `${round(value * 100, 1)}%`
  const lines = [
    `Turns ${result.turns}; model responses ${result.responses}; wall ${sec(result.totalWallMs)}`,
    `TTFT total ${sec(result.totalTtftMs)} (${pct(result.ttftShare)} of wall), avg ${sec(result.avgTtftMs)}, median ${sec(result.medianTtftMs)}`,
    `Decode stream ${sec(result.totalStreamMs)}; CUA+pwsh tools ${sec(result.totalToolMs)}; other/overhead ${sec(result.overheadMs)}`,
    `Model total share ${pct(result.modelShare)}; literal setTimeout declarations ${sec(result.literalSleepMs)}`,
    `Image offloads ${result.imageOffloads.length}; failed attempts ${result.failedAttempts.length}`,
    '',
    'turn  wall     responses  TTFT(ms each)                      streamMs  toolMs  sleepMs  cacheReadRange',
  ]
  for (const turn of result.perTurn) {
    const caches = turn.responses.map(r => r.cacheReadTokens)
    const range = caches.length ? `${Math.min(...caches)}..${Math.max(...caches)}` : '-'
    lines.push(`${String(turn.turn).padStart(4)}  ${turn.wallMs === undefined ? 'open' : sec(turn.wallMs).padStart(7)}  ${String(turn.responses.length).padStart(9)}  ${turn.responses.map(r => round(r.ttftMs ?? 0).toString().padStart(6)).join(' / ').padEnd(34)}  ${String(round(turn.responses.reduce((s, r) => s + (r.streamMs ?? 0), 0))).padStart(8)}  ${String(round(turn.toolMs)).padStart(6)}  ${String(turn.declaredSleepMs).padStart(7)}  ${range}`)
  }
  return lines.join('\n')
}

export function analyzeStreamLatencyFile(filePath, options = {}) {
  const read = readSessionFile(filePath)
  const parsed = parseSessionText(read.text)
  const result = analyzeStreamLatency(parsed.events)
  const last = options.last
  if (Number.isInteger(last) && last > 0) {
    result.perTurn = result.perTurn.slice(-last)
    Object.assign(result, summarizeTurns(result.perTurn))
  }
  return { ...result, format: read.format, bytes: read.bytes, warnings: [...read.warnings, ...parsed.warnings] }
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2); const file = args.find(a => !a.startsWith('--')); const json = args.includes('--json')
  const i = args.indexOf('--last'); const last = i >= 0 ? Number(args[i + 1]) : undefined
  if (!file) { console.error('usage: analyze-stream-latency.mjs <session.jsonl[.zstd]> [--json] [--last N]'); process.exitCode = 2 }
  else {
    try { const result = analyzeStreamLatencyFile(file, { last }); console.log(json ? JSON.stringify(result, null, 2) : formatLatencyReport(result)) }
    catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  }
}
