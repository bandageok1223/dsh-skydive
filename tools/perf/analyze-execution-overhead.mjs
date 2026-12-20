#!/usr/bin/env node
/**
 * Non-model execution overhead from real sessions.
 *
 * A literal setTimeout in a branch that was not taken is not a real wait. For
 * each completed root call we only attribute literal timer values when their
 * total fits inside the measured tool duration; the remainder is work
 * (dispatch, screenshots, reads, or an unmeasured delay). This is a diagnostic
 * partition, not a native profiler. Network-blocking yt-dlp invocations are
 * reported separately from CUA work.
 *
 * Usage: node tools/perf/analyze-execution-overhead.mjs <session.jsonl[.zstd]> [--json]
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseSessionText, readSessionFile } from './analyze-session.mjs'

const finite = value => typeof value === 'number' && Number.isFinite(value)
const round = value => Math.round(value)

/** Syntax-only timer literals. Variable-delay polling (setTimeout(fn, ms)) is not a blind wait. */
export function literalTimerMs(code) {
  if (typeof code !== 'string') return { totalMs: 0, delays: [] }
  const delays = []
  for (const match of code.matchAll(/(?<![.\w$])setTimeout\s*\(\s*[^,;]{1,300}?,\s*(\d[\d_]*)\s*(?:,|\))/g)) {
    const value = Number(match[1].replaceAll('_', ''))
    if (Number.isFinite(value) && value >= 0) delays.push(value)
  }
  return { totalMs: delays.reduce((sum, value) => sum + value, 0), delays }
}

/** Detect an actual yt-dlp command rather than a quoted name in Get-Command discovery. */
export function isYtDlpInvocation(command) {
  if (typeof command !== 'string') return false
  return /(?:^|[\r\n;&|]\s*|\b(?:call|start-process)\s+)(?:&\s+)?(?:["'][^"'\r\n]*yt-dlp(?:\.exe)?["']|yt-dlp(?:\.exe)?)(?=\s|$)/i.test(command)
}

export function analyzeExecutionOverhead(events) {
  const ordered = [...events].filter(event => finite(event?.time)).sort((a, b) => a.time - b.time || (a.seq ?? 0) - (b.seq ?? 0))
  const spans = []
  let current
  for (const event of ordered) {
    if (event.type === 'turn/start') current = current ?? { start: event.time, tools: [] }
    else if (event.type === 'turn/end' && current) { current.end = event.time; spans.push(current); current = undefined }
  }
  if (current) spans.push(current)
  const byId = new Map()
  for (const event of ordered) {
    const data = event.data ?? {}
    const span = spans.find(item => event.time >= item.start && (item.end === undefined || event.time <= item.end))
    if (!span) continue
    if (event.type === 'tool/call') {
      let args = {}
      try { args = JSON.parse(data.arguments ?? '{}') } catch {}
      const call = { name: data.name, id: data.callId, startedAt: event.time, args }
      span.tools.push(call); byId.set(call.id, call)
    } else if (event.type === 'tool/result') {
      const message = data.message ?? {}
      const call = byId.get(message.toolCallId ?? data.toolCallId)
      if (call) { call.endedAt = event.time; call.isError = message.isError === true }
    }
  }
  const turns = spans.map((span, index) => {
    const calls = span.tools.map(call => {
      const durationMs = finite(call.endedAt) && finite(call.startedAt) ? Math.max(0, call.endedAt - call.startedAt) : null
      const code = call.name === 'cua_run_code' && typeof call.args.code === 'string' ? call.args.code : ''
      const timers = literalTimerMs(code)
      // If literal delays exceed the whole measured call, some timer was in a
      // branch that did not execute (real turn3/turn4 logs contain two such).
      const attributableSleepMs = durationMs !== null && timers.totalMs > 0 && timers.totalMs <= durationMs ? timers.totalMs : 0
      const workMs = durationMs === null ? null : Math.max(0, durationMs - attributableSleepMs)
      const ytDlpBlockingMs = call.name === 'pwsh' && isYtDlpInvocation(call.args.command) ? durationMs : 0
      return {
        ...(typeof call.args.description === 'string' ? { description: call.args.description.slice(0, 100) } : {}),
        name: call.name, durationMs, isError: call.isError ?? null,
        literalTimerMs: timers.totalMs, literalTimerCount: timers.delays.length, attributableSleepMs, workMs,
        ytDlpBlockingMs: ytDlpBlockingMs ?? 0,
      }
    })
    const sum = field => calls.reduce((total, call) => total + (call[field] ?? 0), 0)
    return {
      turn: index + 1, wallMs: span.end === undefined ? null : span.end - span.start,
      toolWallMs: sum('durationMs'), cuaWallMs: calls.filter(c => c.name === 'cua_run_code').reduce((n, c) => n + (c.durationMs ?? 0), 0),
      cuaAttributableSleepMs: calls.filter(c => c.name === 'cua_run_code').reduce((n, c) => n + c.attributableSleepMs, 0),
      cuaWorkMs: calls.filter(c => c.name === 'cua_run_code').reduce((n, c) => n + (c.workMs ?? 0), 0),
      networkBlockingMs: sum('ytDlpBlockingMs'), pwshWallMs: calls.filter(c => c.name === 'pwsh').reduce((n, c) => n + (c.durationMs ?? 0), 0), calls,
    }
  })
  const sumTurns = field => turns.reduce((total, turn) => total + (turn[field] ?? 0), 0)
  return {
    schemaVersion: 1,
    summary: {
      turns: turns.length,
      toolWallMs: sumTurns('toolWallMs'), cuaWallMs: sumTurns('cuaWallMs'), cuaAttributableSleepMs: sumTurns('cuaAttributableSleepMs'),
      cuaWorkMs: sumTurns('cuaWorkMs'), pwshWallMs: sumTurns('pwshWallMs'), networkBlockingMs: sumTurns('networkBlockingMs'),
      cuaCalls: turns.flatMap(t => t.calls).filter(c => c.name === 'cua_run_code').length,
    },
    turns,
  }
}

function fmt(ms) { return ms === null ? 'n/a' : `${(ms / 1000).toFixed(3)}s` }
export function formatExecutionOverhead(report) {
  const s = report.summary
  const lines = [
    `tools ${fmt(s.toolWallMs)} | CUA ${fmt(s.cuaWallMs)} = attributable blind timer ${fmt(s.cuaAttributableSleepMs)} + other CUA work ${fmt(s.cuaWorkMs)} | pwsh ${fmt(s.pwshWallMs)} (yt-dlp blocking ${fmt(s.networkBlockingMs)})`,
  ]
  for (const turn of report.turns) {
    lines.push(`turn ${turn.turn}: tools ${fmt(turn.toolWallMs)}, CUA timer ${fmt(turn.cuaAttributableSleepMs)}, CUA work ${fmt(turn.cuaWorkMs)}, network ${fmt(turn.networkBlockingMs)}`)
    for (const call of turn.calls) lines.push(`  ${String(call.durationMs).padStart(6)}ms  timer=${String(call.attributableSleepMs).padStart(5)} work=${String(call.workMs).padStart(5)}  ${call.name} ${call.description ?? ''}`)
  }
  return lines.join('\n')
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2); const file = args.find(arg => !arg.startsWith('--'))
  if (!file) { console.error('usage: analyze-execution-overhead.mjs <session.jsonl[.zstd]> [--json] [--last-turns N]'); process.exitCode = 2 }
  else {
    const parsed = parseSessionText(readSessionFile(file).text)
    const report = analyzeExecutionOverhead(parsed.events)
    const lastIndex = args.indexOf('--last-turns'); const last = lastIndex >= 0 ? Number(args[lastIndex + 1]) : undefined
    if (Number.isInteger(last) && last > 0) {
      const kept = report.turns.slice(-last)
      report.turns = kept
      const sum = field => kept.reduce((total, turn) => total + turn[field], 0)
      report.summary = { turns: kept.length, toolWallMs: sum('toolWallMs'), cuaWallMs: sum('cuaWallMs'), cuaAttributableSleepMs: sum('cuaAttributableSleepMs'), cuaWorkMs: sum('cuaWorkMs'), pwshWallMs: sum('pwshWallMs'), networkBlockingMs: sum('networkBlockingMs'), cuaCalls: kept.flatMap(t => t.calls).filter(c => c.name === 'cua_run_code').length }
    }
    console.log(args.includes('--json') ? JSON.stringify(report, null, 2) : formatExecutionOverhead(report))
  }
}
