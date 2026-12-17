#!/usr/bin/env node
/**
 * dsh-skydive session performance analyzer.
 *
 * Reads a Skydive session log (.jsonl.zstd — including concatenated zstd frames —
 * or plain .jsonl), computes per-turn timings, tool / CUA PTC latency summaries
 * and anomaly counts, prints a human summary and optionally JSON.
 *
 * Zero npm dependencies. Uses node:zlib's zstdDecompressSync (Node >= 22.15/23+)
 * when present, with an external `zstd -dc` fallback and plain .jsonl support.
 *
 * Usage:
 *   node tools/perf/analyze-session.mjs <session.jsonl|session.jsonl.zstd> [--json] [--last N] [--all]
 *
 * Exported API (for tests and future tooling):
 *   readSessionFile, decompressSessionBuffer, parseSessionText, analyzeEvents,
 *   analyzeSessionFile, formatHuman, SCHEMA_VERSION
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export const SCHEMA_VERSION = 1
export const DEFAULT_LAST = 30
export const PTC_SLOWEST_LIMIT = 10
export const NO_TOOL_SAMPLE_LIMIT = 5

const ZSTD_MAGIC = 0xfd2fb528
const ZSTD_SKIPPABLE_MIN = 0x184d2a50
const ZSTD_SKIPPABLE_MAX = 0x184d2a5f
const ZSTD_DICT_ID_BYTES = [0, 1, 2, 4]

export const CAVEATS = [
  '模型侧估算 = 整轮耗时 − 工具配对耗时合计（toolMs）。同一轮里并行/重叠的工具调用各自计入一次，因此估算值可能偏小甚至为负；它包含请求排队、模型推理、流式传输与 harness 循环开销，是近似值。',
  '工具耗时只统计能按 callId 配对的 tool/call → tool/result；缺少 result 的调用不计入耗时，但计入调用数。',
  '每轮 token 为 assistant/message.usage 逐条求和；本日志的 inputTokens 是未命中缓存的新增输入，totalTokens ≈ input + output + cacheRead。',
  'aborted / error 轮（包括用户中途打断）也计入总耗时与模型侧估算；无工具、无 assistant 输出的极短轮不代表模型延迟。',
  '历史会话只代表当时的模型、网络、上下文与任务分布，不代表未来，也不能单独当作优化效果；优化后需用同一任务做 A/B 复测。',
]

// ── small utilities ────────────────────────────────────────────────────────

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

function toNumber(value) {
  return isFiniteNumber(value) ? value : null
}

function numOrZero(value) {
  return isFiniteNumber(value) ? value : 0
}

export function percentileNearestRank(sortedAsc, q) {
  const n = sortedAsc.length
  if (n === 0) return null
  const idx = Math.min(n - 1, Math.max(0, Math.ceil(q * n) - 1))
  return sortedAsc[idx]
}

export function medianSorted(sortedAsc) {
  const n = sortedAsc.length
  if (n === 0) return null
  const mid = Math.floor(n / 2)
  const value = n % 2 === 1 ? sortedAsc[mid] : (sortedAsc[mid - 1] + sortedAsc[mid]) / 2
  return Math.round(value)
}

function quantile(sortedAsc, q) {
  const value = percentileNearestRank(sortedAsc, q)
  return value === null ? null : Math.round(value)
}

function shortText(text, max) {
  const compact = String(text ?? '').replace(/\s+/g, ' ').trim()
  return compact.length > max ? `${compact.slice(0, max - 1)}…` : compact
}

// ── zstd container (concatenated frames) ───────────────────────────────────

/**
 * Split a zstd buffer into its individual frames. Node's zstdDecompressSync only
 * decodes the first frame, while DSH session logs are append-written as many
 * concatenated frames. Skips zstd skippable frames. Throws on malformed input.
 */
export function splitZstdFrames(buf) {
  if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf)
  const frames = []
  let off = 0
  const n = buf.length
  while (off < n) {
    if (n - off < 4) throw new Error(`truncated zstd frame header at byte ${off}`)
    const magic = buf.readUInt32LE(off)
    if (magic >= ZSTD_SKIPPABLE_MIN && magic <= ZSTD_SKIPPABLE_MAX) {
      if (n - off < 8) throw new Error(`truncated zstd skippable frame at byte ${off}`)
      const skipSize = buf.readUInt32LE(off + 4)
      off += 8 + skipSize
      if (off > n) throw new Error('truncated zstd skippable frame payload')
      continue
    }
    if (magic !== ZSTD_MAGIC) throw new Error(`invalid zstd magic 0x${magic.toString(16)} at byte ${off}`)
    const start = off
    off += 4
    if (off >= n) throw new Error('truncated zstd frame header')
    const fhd = buf[off++]
    if ((fhd >> 3) & 1) throw new Error('zstd frame has reserved header bit set')
    const fcsFlag = fhd >> 6
    const singleSegment = (fhd >> 5) & 1
    const checksumFlag = (fhd >> 2) & 1
    const dictIdFlag = fhd & 3
    if (!singleSegment) {
      off += 1 // window descriptor
      if (off > n) throw new Error('truncated zstd window descriptor')
    }
    off += ZSTD_DICT_ID_BYTES[dictIdFlag]
    if (fcsFlag === 0) off += singleSegment ? 1 : 0
    else if (fcsFlag === 1) off += 2
    else if (fcsFlag === 2) off += 4
    else off += 8
    if (off > n) throw new Error('truncated zstd frame header fields')
    for (;;) {
      if (off + 3 > n) throw new Error('truncated zstd block header')
      const bh = buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16)
      off += 3
      const last = bh & 1
      const blockType = (bh >> 1) & 3
      const blockSize = bh >>> 3
      if (blockType === 3) throw new Error('reserved zstd block type')
      if (blockType === 0 || blockType === 2) off += blockSize
      else if (blockType === 1) off += 1
      if (off > n) throw new Error('truncated zstd block payload')
      if (last) break
    }
    if (checksumFlag) off += 4
    if (off > n) throw new Error('truncated zstd checksum')
    frames.push(buf.subarray(start, off))
  }
  return frames
}

function runExternalZstd(filePath) {
  const result = spawnSync('zstd', ['-dc', '--no-progress', filePath], { maxBuffer: 1024 * 1024 * 512, windowsHide: true })
  if (result.error) return { ok: false, error: result.error }
  if (result.status !== 0) {
    return { ok: false, error: new Error((result.stderr && result.stderr.toString('utf8').trim()) || `zstd exited with status ${result.status}`) }
  }
  return { ok: true, text: result.stdout.toString('utf8') }
}

function looksLikeTextJsonl(buf) {
  const head = buf.subarray(0, Math.min(buf.length, 4096)).toString('utf8').replace(/^\uFEFF/, '').trimStart()
  return head.startsWith('{') || head.startsWith('[')
}

/**
 * Decode a session buffer to UTF-8 text. Accepts plain JSONL or zstd (multi-frame).
 * Throws an Error with a clear message when the file is neither or decompression fails.
 */
export function decompressSessionBuffer(buf, { filePath = '<memory>', allowExternal = true } = {}) {
  if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf)
  if (buf.length === 0) return { text: '', format: 'empty', warnings: [] }
  if (looksLikeTextJsonl(buf)) return { text: buf.toString('utf8').replace(/^\uFEFF/, ''), format: 'jsonl', warnings: [] }
  const hasZstdMagic = buf.length >= 4 && buf.readUInt32LE(0) >= ZSTD_SKIPPABLE_MIN && buf.readUInt32LE(0) <= ZSTD_SKIPPABLE_MAX
    || (buf.length >= 4 && buf.readUInt32LE(0) === ZSTD_MAGIC)
  if (!hasZstdMagic) {
    throw new Error(`unrecognized session file ${filePath}: expected zstd magic 28 b5 2f fd or JSONL text starting with "{".`)
  }
  const warnings = []
  const zstd = typeof zlib.zstdDecompressSync === 'function' ? zlib.zstdDecompressSync : null
  if (zstd) {
    try {
      const frames = splitZstdFrames(buf)
      const chunks = frames.map((frame) => zstd(frame))
      return { text: Buffer.concat(chunks).toString('utf8'), format: 'zstd', warnings }
    } catch (error) {
      warnings.push(`built-in multi-frame zstd decode failed: ${error.message}`)
    }
  } else {
    warnings.push('node:zlib has no zstdDecompressSync in this Node version')
  }
  if (allowExternal) {
    const external = runExternalZstd(filePath)
    if (external.ok) {
      warnings.push('decompressed with external zstd CLI')
      return { text: external.text, format: 'zstd', warnings }
    }
    warnings.push(`external zstd CLI fallback failed: ${external.error.message}`)
  }
  const hint = zstd
    ? ''
    : ' Node built-in zstd is unavailable; install zstd or decompress manually: zstd -dc <file> > session.jsonl and pass the .jsonl instead.'
  throw new Error(`failed to decompress zstd session ${filePath}: ${warnings.join('; ')}.${hint}`)
}

export function readSessionFile(filePath, options = {}) {
  let buf
  try {
    buf = fs.readFileSync(filePath)
  } catch (error) {
    throw new Error(`cannot read session file ${filePath}: ${error.message}`)
  }
  const decoded = decompressSessionBuffer(buf, { filePath, ...options })
  return {
    text: decoded.text,
    format: decoded.format === 'empty' && path.extname(filePath).includes('zstd') ? 'zstd' : decoded.format,
    bytes: buf.length,
    warnings: decoded.warnings,
  }
}

// ── event parsing ──────────────────────────────────────────────────────────

export function parseSessionText(text) {
  const warnings = []
  const events = []
  const badLines = []
  const lines = String(text ?? '').split(/\r?\n/)
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim()
    if (line === '') continue
    try {
      const value = JSON.parse(line)
      if (value !== null && typeof value === 'object' && !Array.isArray(value)) events.push(value)
      else badLines.push({ line: i + 1, reason: 'not a JSON object' })
    } catch (error) {
      badLines.push({ line: i + 1, reason: error.message })
    }
  }
  if (badLines.length > 0) {
    warnings.push(`skipped ${badLines.length} unparsable line(s): ${badLines.slice(0, 3).map((b) => `L${b.line}`).join(', ')}${badLines.length > 3 ? '…' : ''}`)
  }
  return { events, totalLines: lines.filter((l) => l.trim() !== '').length, badLines, warnings }
}

// ── analysis helpers ───────────────────────────────────────────────────────

function eventData(event) {
  return event && typeof event.data === 'object' && event.data !== null ? event.data : {}
}

function sessionMetaFrom(event) {
  const d = eventData(event)
  // The first `session` record stores its fields at the top level.
  const merged = { ...event, ...(d && (d.id !== undefined || d.sessionId !== undefined) ? d : {}) }
  return merged
}

function parseTurnNumber(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && /^\d+$/.test(value)) return Number(value)
  return null
}

function parseArguments(value) {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) return value
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value)
      if (parsed !== null && typeof parsed === 'object') return parsed
    } catch { /* not JSON */ }
  }
  return {}
}

function summarizeArgs(argumentsValue) {
  const args = parseArguments(argumentsValue)
  const params = args.params !== undefined ? args.params : args
  let text
  try {
    text = JSON.stringify(params)
  } catch {
    text = String(params)
  }
  if (text === undefined) text = '{}'
  return shortText(text, 140)
}

function classifyTurnError(error) {
  if (error === null || error === undefined) return { errorClass: 'unknown', code: null, message: '' }
  const rawMessage = typeof error === 'string' ? error : (typeof error.message === 'string' ? error.message : '')
  let embedded = null
  if (typeof rawMessage === 'string') {
    const brace = rawMessage.indexOf('{')
    if (brace >= 0) {
      try {
        embedded = JSON.parse(rawMessage.slice(brace))
      } catch { embedded = null }
    }
  }
  const code = (typeof error === 'object' && typeof error.code === 'string') ? error.code : (embedded && typeof embedded.code === 'string' ? embedded.code : null)
  const className = (embedded && typeof embedded.type === 'string' && embedded.type !== '')
    ? embedded.type
    : (embedded && typeof embedded.code === 'string' && embedded.code !== '' ? embedded.code : (code ?? 'unknown'))
  return { errorClass: String(className), code, message: shortText(rawMessage || String(error), 240) }
}

function usageOf(data) {
  const usage = data && typeof data.usage === 'object' && data.usage !== null ? data.usage : null
  if (usage === null) return null
  return {
    inputTokens: numOrZero(usage.inputTokens),
    outputTokens: numOrZero(usage.outputTokens),
    cacheReadTokens: numOrZero(usage.cacheReadTokens),
    totalTokens: isFiniteNumber(usage.totalTokens)
      ? usage.totalTokens
      : numOrZero(usage.inputTokens) + numOrZero(usage.outputTokens) + numOrZero(usage.cacheReadTokens),
  }
}

function makeTurn(number) {
  return {
    number,
    startMs: null,
    endMs: null,
    firstEventMs: null,
    reason: null,
    steps: new Set(),
    assistantSteps: new Set(),
    assistantMessages: 0,
    assistantAttempts: 0,
    assistantTimes: [],
    calls: [],
    unmatchedResults: [],
    results: [],
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, totalTokens: 0 },
    usageMessages: 0,
  }
}

function durationStats(durationsMs) {
  const sorted = durationsMs.filter(isFiniteNumber).slice().sort((a, b) => a - b)
  if (sorted.length === 0) return { totalMs: 0, medianMs: null, p90Ms: null, maxMs: null }
  return {
    totalMs: sorted.reduce((a, b) => a + b, 0),
    medianMs: medianSorted(sorted),
    p90Ms: quantile(sorted, 0.9),
    maxMs: sorted[sorted.length - 1],
  }
}

function compressStatsLabel(reason) {
  if (!reason || typeof reason !== 'object') return { reasonKind: 'unknown', reasonSubkind: null }
  const reasonKind = typeof reason.kind === 'string' ? reason.kind : 'unknown'
  const sub = reason.reason && typeof reason.reason === 'object' && typeof reason.reason.kind === 'string'
    ? reason.reason.kind
    : (typeof reason.reason === 'string' ? reason.reason : null)
  return { reasonKind, reasonSubkind: sub }
}

function processEvents(events) {
  const warnings = []
  const sessionRaw = events.find((e) => e && e.type === 'session') ?? null
  const sessionEvent = sessionRaw ? sessionMetaFrom(sessionRaw) : {}
  const selectionHistory = []
  const headerHistory = []
  let sessionModel = sessionRaw?.model ?? null
  let lastContext = null

  let currentTurn = null
  let autoTurn = 0
  const turns = new Map()
  const callsByCallId = new Map()
  const orderedCalls = []
  const ptcStarts = []
  const ptcStartsByKey = new Map()
  const ptcDispatches = []
  let orphanToolResults = 0
  let orphanToolResultSamples = []

  let firstEventMs = null
  let lastEventMs = null

  function ensureTurn(number) {
    let t = turns.get(number)
    if (!t) {
      t = makeTurn(number)
      turns.set(number, t)
    }
    return t
  }

  function resolveTurn(d) {
    let n = parseTurnNumber(d?.turn)
    if (n === null) {
      if (currentTurn !== null) n = currentTurn
      else {
        autoTurn += 1
        n = autoTurn
      }
    }
    return ensureTurn(n)
  }

  function registerStart(t, ms) {
    if (isFiniteNumber(ms)) {
      if (t.startMs === null || ms < t.startMs) t.startMs = ms
    }
  }

  for (const event of events) {
    if (!event || typeof event !== 'object') continue
    const type = typeof event.type === 'string' ? event.type : ''
    const d = eventData(event)
    const time = toNumber(event.time)
    if (isFiniteNumber(time)) {
      if (firstEventMs === null || time < firstEventMs) firstEventMs = time
      if (lastEventMs === null || time > lastEventMs) lastEventMs = time
    }
    switch (type) {
      case 'session':
        if (typeof d.model === 'string' || typeof sessionRaw?.model === 'string' || (d.model && typeof d.model === 'object')) {
          if (sessionModel === null) sessionModel = d.model ?? null
        }
        break
      case 'model/selection':
        selectionHistory.push({
          seq: toNumber(event.seq),
          timeMs: time,
          provider: d.provider ?? null,
          model: d.model ?? null,
          reasoningEffort: d.reasoningEffort ?? null,
        })
        break
      case 'request/header': {
        const config = d.header && typeof d.header === 'object' && d.header.config && typeof d.header.config === 'object' ? d.header.config : null
        headerHistory.push({
          seq: toNumber(event.seq),
          timeMs: time,
          reason: typeof d.reason === 'string' ? d.reason : null,
          config: config ? {
            provider: config.provider ?? null,
            model: config.model ?? null,
            reasoningEffort: config.reasoningEffort ?? null,
            maxTokens: toNumber(config.maxTokens),
          } : null,
        })
        break
      }
      case 'request/context': {
        const context = { provider: d.provider ?? null, model: d.model ?? null, contextWindow: toNumber(d.contextWindow) }
        lastContext = context
        break
      }
      case 'turn/start': {
        let n = parseTurnNumber(d.turn)
        if (n === null) {
          autoTurn += 1
          n = autoTurn
        }
        const t = ensureTurn(n)
        currentTurn = n
        registerStart(t, time)
        if (isFiniteNumber(time) && (t.firstEventMs === null || time < t.firstEventMs)) t.firstEventMs = time
        break
      }
      case 'turn/end': {
        const t = resolveTurn(d)
        if (isFiniteNumber(time)) t.endMs = time
        t.reason = d.reason ?? null
        break
      }
      case 'step/start': {
        const t = resolveTurn(d)
        const step = parseTurnNumber(d.step)
        t.steps.add(step === null ? `#${t.steps.size + 1}` : step)
        if (isFiniteNumber(time) && (t.firstEventMs === null || time < t.firstEventMs)) t.firstEventMs = time
        break
      }
      case 'step/end':
        break
      case 'assistant/attempt': {
        const t = resolveTurn(d)
        t.assistantAttempts += 1
        break
      }
      case 'assistant/message': {
        const t = resolveTurn(d)
        t.assistantMessages += 1
        if (isFiniteNumber(time)) t.assistantTimes.push(time)
        const step = parseTurnNumber(d.step)
        if (step !== null) t.assistantSteps.add(step)
        const usage = usageOf(d)
        if (usage !== null) {
          t.usageMessages += 1
          t.usage.inputTokens += usage.inputTokens
          t.usage.outputTokens += usage.outputTokens
          t.usage.cacheReadTokens += usage.cacheReadTokens
          t.usage.totalTokens += usage.totalTokens
        }
        break
      }
      case 'tool/call': {
        const t = resolveTurn(d)
        const callId = typeof d.callId === 'string' && d.callId !== '' ? d.callId : null
        const call = {
          turn: t.number,
          step: parseTurnNumber(d.step),
          callId,
          name: typeof d.name === 'string' && d.name !== '' ? d.name : '(unknown)',
          timeMs: time,
          seq: toNumber(event.seq),
          resultTimeMs: null,
          durationMs: null,
          paired: false,
          isError: false,
          pairedAnon: false,
        }
        t.calls.push(call)
        orderedCalls.push(call)
        if (callId !== null && !callsByCallId.has(callId)) callsByCallId.set(callId, call)
        break
      }
      case 'tool/result': {
        const t = resolveTurn(d)
        const message = d.message && typeof d.message === 'object' ? d.message : {}
        let callId = null
        if (typeof message.toolCallId === 'string' && message.toolCallId !== '') callId = message.toolCallId
        else if (message.source && typeof message.source === 'object' && typeof message.source.callId === 'string') callId = message.source.callId
        else if (typeof d.toolCallId === 'string') callId = d.toolCallId
        else if (typeof d.callId === 'string') callId = d.callId
        const isError = message.isError === true || (d.error !== undefined && d.error !== null)
        const result = { turn: t.number, callId, timeMs: time, isError, seq: toNumber(event.seq) }
        t.results.push(result)
        let matched = null
        if (callId !== null) {
          const candidate = callsByCallId.get(callId)
          if (candidate && !candidate.paired) matched = candidate
        }
        if (matched === null) {
          // Tolerate old logs without callIds: pair the oldest unmatched call in the same turn.
          matched = t.calls.find((c) => !c.paired) ?? null
          if (matched !== null && callId !== null && matched.callId !== null && matched.callId !== callId) matched = null
          if (matched !== null) matched.pairedAnon = true
        }
        if (matched !== null) {
          matched.paired = true
          matched.resultTimeMs = time
          matched.isError = isError
          matched.durationMs = isFiniteNumber(time) && isFiniteNumber(matched.timeMs) && time >= matched.timeMs ? time - matched.timeMs : null
        } else {
          orphanToolResults += 1
          if (orphanToolResultSamples.length < 5) orphanToolResultSamples.push({ turn: t.number, callId, timeMs: time })
        }
        break
      }
      case 'tool/ptc-dispatch-start': {
        const key = typeof d.subCallId === 'string' && d.subCallId !== '' ? d.subCallId : `anon:${ptcStarts.length + 1}`
        const args = parseArguments(d.arguments)
        const start = {
          key,
          timeMs: time,
          seq: toNumber(event.seq),
          name: typeof d.name === 'string' ? d.name : null,
          method: typeof args.method === 'string' ? args.method : null,
          arguments: d.arguments,
          rootCallId: typeof d.rootCallId === 'string' ? d.rootCallId : (typeof d.parentCallId === 'string' ? d.parentCallId : null),
          parentCallId: typeof d.parentCallId === 'string' ? d.parentCallId : null,
          matched: false,
        }
        ptcStarts.push(start)
        if (!ptcStartsByKey.has(key)) ptcStartsByKey.set(key, [])
        ptcStartsByKey.get(key).push(start)
        break
      }
      case 'tool/ptc-dispatch': {
        const key = typeof d.subCallId === 'string' && d.subCallId !== '' ? d.subCallId : null
        const args = parseArguments(d.arguments)
        const method = typeof args.method === 'string' && args.method !== '' ? args.method : (typeof d.name === 'string' ? d.name : '(unknown)')
        const dispatch = {
          key,
          timeMs: time,
          seq: toNumber(event.seq),
          method,
          arguments: d.arguments,
          argsSummary: summarizeArgs(d.arguments),
          isError: d.isError === true,
          rootCallId: typeof d.rootCallId === 'string' ? d.rootCallId : (typeof d.parentCallId === 'string' ? d.parentCallId : null),
          start: null,
          durationMs: null,
        }
        if (key !== null) {
          const queue = ptcStartsByKey.get(key)
          if (queue) {
            const start = queue.find((s) => !s.matched)
            if (start) {
              start.matched = true
              dispatch.start = start
              dispatch.durationMs = isFiniteNumber(time) && isFiniteNumber(start.timeMs) && time >= start.timeMs ? time - start.timeMs : null
            }
          }
        }
        ptcDispatches.push(dispatch)
        break
      }
      default:
        break
    }
  }

  // Turns that only appeared through non-turn events still need a firstEvent time.
  for (const t of turns.values()) {
    if (t.startMs === null) t.startMs = t.firstEventMs ?? null
  }

  const orderedTurns = [...turns.values()].sort((a, b) => a.number - b.number)
  const callById = new Map()
  for (const call of orderedCalls) if (call.callId !== null && !callById.has(call.callId)) callById.set(call.callId, call)

  return {
    sessionEvent,
    sessionModel,
    selectionHistory,
    headerHistory,
    lastContext,
    turns: orderedTurns,
    orderedCalls,
    callById,
    ptcStarts,
    ptcDispatches,
    orphanToolResults,
    orphanToolResultSamples,
    firstEventMs,
    lastEventMs,
    warnings,
  }
}

function buildReport(events, sourceInfo, options = {}) {
  const last = Number.isInteger(options.last) && options.last >= 0 ? options.last : DEFAULT_LAST
  const all = options.all === true
  const processed = processEvents(events)
  const warnings = [...(sourceInfo?.warnings ?? []), ...processed.warnings]

  // Session metadata.
  const s = processed.sessionEvent ?? {}
  const createdAtMs = toNumber(s.createdAt)
  const lastSelection = processed.selectionHistory.length > 0 ? processed.selectionHistory[processed.selectionHistory.length - 1] : null
  const lastHeader = processed.headerHistory.length > 0 ? processed.headerHistory[processed.headerHistory.length - 1] : null
  const headerConfig = lastHeader?.config ?? null
  const ctx = processed.lastContext
  let sessionModel = processed.sessionModel
  if (typeof sessionModel !== 'object' || sessionModel === null) sessionModel = null
  const provider = headerConfig?.provider ?? lastSelection?.provider ?? sessionModel?.provider ?? ctx?.provider ?? null
  const model = headerConfig?.model ?? lastSelection?.model ?? sessionModel?.model ?? ctx?.model ?? null
  const reasoningEffort = headerConfig?.reasoningEffort ?? lastSelection?.reasoningEffort ?? sessionModel?.reasoningEffort ?? null
  const maxTokens = headerConfig?.maxTokens ?? null
  const contextWindow = ctx?.contextWindow ?? null
  const startedAtMs = processed.firstEventMs ?? createdAtMs ?? null
  const endedAtMs = processed.lastEventMs ?? startedAtMs
  const wallDurationMs = isFiniteNumber(startedAtMs) && isFiniteNumber(endedAtMs) ? Math.max(0, endedAtMs - startedAtMs) : null

  // Turn rows and aggregates.
  const turnRows = []
  const toolAgg = new Map()
  const toolDurations = new Map()
  const statusCounts = new Map()
  const abortedByCounts = new Map()
  const errorClassCounts = new Map()
  const errorSamples = []
  let totalDurationMs = 0
  let totalSteps = 0
  let totalAssistantMessages = 0
  let totalToolCalls = 0
  let totalPairedToolCalls = 0
  let totalUnpairedToolCalls = 0
  let totalToolMs = 0
  let totalModelMsAccumulator = 0
  let totalCacheRead = 0
  let totalInput = 0
  let totalOutput = 0
  let totalTokens = 0
  let completed = 0
  let aborted = 0
  let errorTurns = 0
  let otherStatus = 0
  let turnsWithCua = 0
  let totalToolErrors = 0
  const completedCuaTurns = []
  const noToolTurns = []

  for (const t of processed.turns) {
    const durationMs = isFiniteNumber(t.startMs) && isFiniteNumber(t.endMs) ? Math.max(0, t.endMs - t.startMs) : null
    const steps = t.steps.size > 0 ? t.steps.size : t.assistantSteps.size
    const stepsSource = t.steps.size > 0 ? 'step/start' : (t.assistantSteps.size > 0 ? 'assistant/message' : 'none')
    const firstAssistantMs = isFiniteNumber(t.startMs) && t.assistantTimes.length > 0
      ? Math.max(0, Math.min(...t.assistantTimes) - t.startMs)
      : null
    const callTimes = t.calls.map((c) => c.timeMs).filter(isFiniteNumber)
    const firstActionMs = isFiniteNumber(t.startMs) && callTimes.length > 0
      ? Math.max(0, Math.min(...callTimes) - t.startMs)
      : null
    let toolMs = 0
    let pairedCalls = 0
    let unpairedCalls = 0
    let cuaCalls = 0
    let toolErrors = 0
    for (const call of t.calls) {
      if (call.name === 'cua_run_code') cuaCalls += 1
      if (!toolAgg.has(call.name)) {
        toolAgg.set(call.name, { name: call.name, count: 0, paired: 0, unpaired: 0, errors: 0 })
        toolDurations.set(call.name, [])
      }
      const agg = toolAgg.get(call.name)
      agg.count += 1
      if (call.paired) {
        pairedCalls += 1
        agg.paired += 1
        if (isFiniteNumber(call.durationMs)) {
          toolMs += call.durationMs
          toolDurations.get(call.name).push(call.durationMs)
        }
        if (call.isError) {
          agg.errors += 1
          toolErrors += 1
        }
      } else {
        unpairedCalls += 1
        agg.unpaired += 1
      }
    }
    const { reasonKind, reasonSubkind } = compressStatsLabel(t.reason)
    let errorClass = null
    let errorCode = null
    let errorMessage = null
    if (reasonKind === 'error') {
      errorTurns += 1
      const classified = classifyTurnError(t.reason?.error)
      errorClass = classified.errorClass
      errorCode = classified.code
      errorMessage = classified.message
      errorClassCounts.set(errorClass, (errorClassCounts.get(errorClass) ?? 0) + 1)
      if (errorSamples.length < 20) {
        errorSamples.push({ turn: t.number, errorClass, code: errorCode, message: errorMessage })
      }
    } else if (reasonKind === 'aborted') {
      aborted += 1
      const by = reasonSubkind ?? 'unknown'
      abortedByCounts.set(by, (abortedByCounts.get(by) ?? 0) + 1)
    } else if (reasonKind === 'completed') {
      completed += 1
    } else if (reasonKind === 'unknown') {
      // turn/end missing entirely → unterminated
      if (t.endMs === null) otherStatus += 1
      else otherStatus += 1
    } else {
      otherStatus += 1
    }
    const statusKey = reasonKind + (reasonSubkind ? `:${reasonSubkind}` : '')
    statusCounts.set(statusKey, (statusCounts.get(statusKey) ?? 0) + 1)
    const modelMsApprox = durationMs === null ? null : durationMs - toolMs
    const hasCua = cuaCalls > 0
    if (hasCua) turnsWithCua += 1
    if (durationMs !== null) totalDurationMs += durationMs
    totalSteps += steps
    totalAssistantMessages += t.assistantMessages
    totalToolCalls += t.calls.length
    totalPairedToolCalls += pairedCalls
    totalUnpairedToolCalls += unpairedCalls
    totalToolMs += toolMs
    totalToolErrors += toolErrors
    totalCacheRead += t.usage.cacheReadTokens
    totalInput += t.usage.inputTokens
    totalOutput += t.usage.outputTokens
    totalTokens += t.usage.totalTokens
    if (isFiniteNumber(modelMsApprox)) totalModelMsAccumulator += modelMsApprox
    const row = {
      turn: t.number,
      startedAtMs: t.startMs,
      endedAtMs: t.endMs,
      startedAt: isFiniteNumber(t.startMs) ? new Date(t.startMs).toISOString() : null,
      durationMs,
      steps,
      stepsSource,
      firstAssistantMs,
      firstActionMs,
      assistantMessages: t.assistantMessages,
      usageMessages: t.usageMessages,
      assistantAttempts: t.assistantAttempts,
      toolCalls: t.calls.length,
      pairedToolCalls: pairedCalls,
      unpairedToolCalls: unpairedCalls,
      toolMs,
      modelMsApprox,
      reasonKind,
      reasonSubkind,
      status: statusKey,
      errorClass,
      errorMessage,
      hasCuaRunCode: hasCua,
      cuaRunCodeCalls: cuaCalls,
      cacheReadTokens: t.usage.cacheReadTokens,
      inputTokens: t.usage.inputTokens,
      outputTokens: t.usage.outputTokens,
      totalTokens: t.usage.totalTokens,
    }
    turnRows.push(row)
    if (t.calls.length === 0 && durationMs !== null) {
      noToolTurns.push({ turn: t.number, durationMs, steps, status: statusKey, cacheReadTokens: t.usage.cacheReadTokens, assistantMessages: t.assistantMessages })
    }
    if (reasonKind === 'completed' && hasCua) {
      completedCuaTurns.push({ turn: t.number, durationMs, steps, toolCalls: t.calls.length, toolMs, modelMsApprox })
    }
  }
  // Tool summary rows.
  const toolRows = [...toolAgg.values()].map((agg) => {
    const stats = durationStats(toolDurations.get(agg.name) ?? [])
    return {
      name: agg.name,
      count: agg.count,
      paired: agg.paired,
      unpaired: agg.unpaired,
      errors: agg.errors,
      totalMs: stats.totalMs,
      medianMs: stats.medianMs,
      maxMs: stats.maxMs,
    }
  }).sort((a, b) => b.totalMs - a.totalMs || b.count - a.count || a.name.localeCompare(b.name))

  // PTC dispatch summary.
  const ptcMethods = new Map()
  const ptcDurations = new Map()
  const ptcMatched = processed.ptcDispatches.filter((d) => d.start !== null)
  const ptcOrphans = processed.ptcDispatches.filter((d) => d.start === null)
  const ptcUnmatchedStarts = processed.ptcStarts.filter((s) => !s.matched)
  let ptcTotalMs = 0
  let ptcErrors = 0
  for (const dispatch of processed.ptcDispatches) {
    const method = dispatch.method || '(unknown)'
    if (!ptcMethods.has(method)) {
      ptcMethods.set(method, { method, count: 0, paired: 0, errors: 0 })
      ptcDurations.set(method, [])
    }
    const agg = ptcMethods.get(method)
    agg.count += 1
    if (dispatch.isError) {
      agg.errors += 1
      ptcErrors += 1
    }
    if (dispatch.start !== null) {
      agg.paired += 1
      if (isFiniteNumber(dispatch.durationMs)) {
        ptcDurations.get(method).push(dispatch.durationMs)
        ptcTotalMs += dispatch.durationMs
      }
    }
  }
  const ptcMethodRows = [...ptcMethods.values()].map((agg) => {
    const stats = durationStats(ptcDurations.get(agg.method) ?? [])
    return {
      method: agg.method,
      count: agg.count,
      paired: agg.paired,
      errors: agg.errors,
      totalMs: stats.totalMs,
      medianMs: stats.medianMs,
      p90Ms: stats.p90Ms,
      maxMs: stats.maxMs,
    }
  }).sort((a, b) => b.totalMs - a.totalMs || b.count - a.count || a.method.localeCompare(b.method))

  const ptcSlowest = processed.ptcDispatches
    .filter((d) => isFiniteNumber(d.durationMs))
    .map((d) => {
      const rootCall = d.rootCallId !== null ? processed.callById.get(d.rootCallId) : null
      return {
        method: d.method,
        argsSummary: d.argsSummary,
        durationMs: d.durationMs,
        isError: d.isError,
        subCallId: d.key,
        rootCallId: d.rootCallId,
        turn: rootCall?.turn ?? null,
        step: rootCall?.step ?? null,
      }
    })
    .sort((a, b) => b.durationMs - a.durationMs || String(a.subCallId ?? '').localeCompare(String(b.subCallId ?? '')))
    .slice(0, PTC_SLOWEST_LIMIT)

  // Turn slicing for output.
  const slice = all ? turnRows : turnRows.slice(Math.max(0, turnRows.length - last))
  const turnsShown = { all, last: all ? null : last, shown: slice.length, total: turnRows.length }

  // Status/error orderings (stable: descending count, then key).
  const sortCountMap = (map, keyName) => [...map.entries()]
    .map(([key, count]) => ({ [keyName]: key, count }))
    .sort((a, b) => b.count - a.count || String(a[keyName]).localeCompare(String(b[keyName])))
  const statusCountsArr = sortCountMap(statusCounts, 'status')
  const abortedByArr = sortCountMap(abortedByCounts, 'by')
  const errorClassesArr = sortCountMap(errorClassCounts, 'errorClass')
  const dataInspectionFailed = errorClassCounts.get('data_inspection_failed') ?? 0
  const usageTotal = totalInput + totalOutput + totalCacheRead
  const cacheHitRate = (totalInput + totalCacheRead) > 0 ? totalCacheRead / (totalInput + totalCacheRead) : 0
  const modelShareApprox = totalDurationMs > 0 ? totalModelMsAccumulator / totalDurationMs : null
  const toolShareApprox = totalDurationMs > 0 ? totalToolMs / totalDurationMs : null
  const firstActionValues = turnRows.map((row) => row.firstActionMs).filter(isFiniteNumber).sort((a, b) => a - b)
  const firstActionStats = {
    samples: firstActionValues.length,
    medianMs: medianSorted(firstActionValues),
    avgMs: firstActionValues.length > 0 ? Math.round(firstActionValues.reduce((a, b) => a + b, 0) / firstActionValues.length) : null,
  }

  noToolTurns.sort((a, b) => a.durationMs - b.durationMs || a.turn - b.turn)

  const summary = {
    turns: turnRows.length,
    completedTurns: completed,
    abortedTurns: aborted,
    errorTurns,
    otherTurns: otherStatus,
    statusCounts: statusCountsArr,
    abortedBy: abortedByArr,
    errorClasses: errorClassesArr,
    dataInspectionFailed,
    totalDurationMs,
    totalSteps,
    totalAssistantMessages,
    totalToolCalls,
    totalPairedToolCalls,
    totalUnpairedToolCalls,
    totalToolMs,
    totalModelMsApprox: totalModelMsAccumulator,
    modelShareApprox,
    toolShareApprox,
    totalToolErrors,
    totalCacheReadTokens: totalCacheRead,
    totalInputTokens: totalInput,
    totalOutputTokens: totalOutput,
    totalTokens,
    totalTokensComputed: usageTotal,
    cacheHitRate,
    turnsWithCuaRunCode: turnsWithCua,
    firstAction: firstActionStats,
    completedCuaTurnCount: completedCuaTurns.length,
    completedCuaTurns,
    ptc: {
      dispatches: processed.ptcDispatches.length,
      matched: ptcMatched.length,
      unmatchedStarts: ptcUnmatchedStarts.length,
      orphanDispatches: ptcOrphans.length,
      totalMs: ptcTotalMs,
      errors: ptcErrors,
    },
  }

  const report = {
    schemaVersion: SCHEMA_VERSION,
    source: {
      path: sourceInfo?.path ?? null,
      format: sourceInfo?.format ?? 'unknown',
      bytes: sourceInfo?.bytes ?? null,
      textBytes: sourceInfo?.textBytes ?? null,
      totalLines: sourceInfo?.totalLines ?? null,
      badLines: sourceInfo?.badLines ?? 0,
      warnings,
    },
    session: {
      sessionId: typeof s.id === 'string' ? s.id : (typeof s.sessionId === 'string' ? s.sessionId : null),
      agentPreset: typeof s.agentPreset === 'string' ? s.agentPreset : null,
      cwd: typeof s.cwd === 'string' ? s.cwd : null,
      createdAtMs: createdAtMs,
      createdAt: isFiniteNumber(createdAtMs) ? new Date(createdAtMs).toISOString() : null,
      startedAtMs,
      startedAt: isFiniteNumber(startedAtMs) ? new Date(startedAtMs).toISOString() : null,
      endedAtMs,
      endedAt: isFiniteNumber(endedAtMs) ? new Date(endedAtMs).toISOString() : null,
      wallDurationMs,
      turns: turnRows.length,
      modelSelection: lastSelection ? { provider: lastSelection.provider, model: lastSelection.model, reasoningEffort: lastSelection.reasoningEffort } : null,
      selectionHistory: processed.selectionHistory,
      headerConfig,
      headerHistory: processed.headerHistory,
      contextWindow,
      provider,
      model,
      reasoningEffort,
      maxTokens,
    },
    summary,
    turnsRange: turnsShown,
    turns: slice,
    tools: toolRows,
    ptc: {
      total: summary.ptc,
      methods: ptcMethodRows,
      slowest: ptcSlowest,
    },
    anomalies: {
      errors: { count: errorTurns, classes: errorClassesArr, dataInspectionFailed, samples: errorSamples },
      aborted: { count: aborted, by: abortedByArr },
      noToolTurns: {
        count: noToolTurns.length,
        minSamples: noToolTurns.slice(0, NO_TOOL_SAMPLE_LIMIT),
        note: 'turns with zero tool calls, fastest first; very short aborted turns may have no assistant output at all',
      },
      toolErrors: { count: totalToolErrors },
      pairing: {
        toolCalls: totalToolCalls,
        toolCallsPaired: totalPairedToolCalls,
        toolCallsUnpaired: totalUnpairedToolCalls,
        orphanToolResults: processed.orphanToolResults,
        orphanToolResultSamples: processed.orphanToolResultSamples,
        ptcDispatchStarts: processed.ptcStarts.length,
        ptcDispatches: processed.ptcDispatches.length,
        ptcUnmatchedStarts: ptcUnmatchedStarts.length,
        ptcOrphanDispatches: ptcOrphans.length,
      },
    },
    caveats: CAVEATS,
  }
  return report
}

/** Analyze already-parsed events (throws if events is not an array). */
export function analyzeEvents(events, options = {}) {
  if (!Array.isArray(events)) throw new TypeError('analyzeEvents expects an array of events')
  return buildReport(events, options.source ?? {}, options)
}

/** Parse and analyze session text. */
export function analyzeSessionText(text, options = {}) {
  const parsed = parseSessionText(text)
  return buildReport(parsed.events, {
    path: options.path ?? null,
    format: options.format ?? 'text',
    bytes: options.bytes ?? null,
    textBytes: Buffer.byteLength(String(text ?? ''), 'utf8'),
    totalLines: parsed.totalLines,
    badLines: parsed.badLines.length,
    warnings: [...(options.warnings ?? []), ...parsed.warnings],
  }, options)
}

/** Read a session file from disk and analyze it. */
export function analyzeSessionFile(filePath, options = {}) {
  const loaded = readSessionFile(filePath, options)
  return analyzeSessionText(loaded.text, {
    ...options,
    path: filePath,
    format: loaded.format,
    bytes: loaded.bytes,
    warnings: loaded.warnings,
  })
}

// ── human formatting ───────────────────────────────────────────────────────

export function formatDuration(ms) {
  if (!isFiniteNumber(ms)) return '-'
  if (ms >= 10000) return `${(ms / 1000).toFixed(1)}s`
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`
  return `${Math.round(ms)}ms`
}

function formatInt(n) {
  if (!isFiniteNumber(n)) return '-'
  return Math.round(n).toLocaleString('en-US')
}

function formatPercent(ratio) {
  if (!isFiniteNumber(ratio)) return '-'
  return `${(ratio * 100).toFixed(1)}%`
}

function pad(value, width, align = 'left') {
  const text = String(value ?? '')
  if (text.length >= width) return text
  return align === 'right' ? text.padStart(width) : text.padEnd(width)
}

function table(columns, rows) {
  const widths = columns.map((c) => Math.max(c.label.length, ...rows.map((r) => String(c.get(r) ?? '').length)))
  const header = columns.map((c, i) => pad(c.label, widths[i], c.align)).join('  ')
  const lines = [header, columns.map((c, i) => '-'.repeat(widths[i])).join('  ')]
  for (const row of rows) lines.push(columns.map((c, i) => pad(c.get(row) ?? '', widths[i], c.align)).join('  '))
  return lines
}

function shortTime(iso) {
  if (!iso) return '-'
  // '2026-12-16T14:50:18.085Z' -> '12-16 14:50:18' (UTC)
  return iso.slice(5, 19).replace('T', ' ')
}

function turnStatusText(row) {
  if (row.reasonKind === 'error') return `error:${row.errorClass ?? 'unknown'}`
  if (row.reasonSubkind) return `${row.reasonKind}:${row.reasonSubkind}`
  return row.reasonKind
}

export function formatHuman(report, { color = false } = {}) {
  const out = []
  const s = report.session
  const sm = report.summary
  out.push(`Skydive session analysis  (schema v${report.schemaVersion})`)
  out.push(`  file: ${report.source.path ?? '-'}  [${report.source.format}${report.source.bytes !== null ? `, ${formatInt(report.source.bytes)} bytes` : ''}]`)
  out.push(`  session: ${s.sessionId ?? '-'}   preset: ${s.agentPreset ?? '-'}   cwd: ${s.cwd ?? '-'}`)
  out.push(`  created: ${s.createdAt ?? '-'}   events: ${s.startedAt ?? '-'} → ${s.endedAt ?? '-'}   wall: ${formatDuration(s.wallDurationMs)}`)
  out.push(`  model/selection: ${s.modelSelection ? `${s.modelSelection.provider ?? '-'} / ${s.modelSelection.model ?? '-'} / reasoningEffort=${s.modelSelection.reasoningEffort ?? '-'}` : '-'}`)
  out.push(`  last request/header config: provider=${s.provider ?? '-'} model=${s.model ?? '-'} reasoningEffort=${s.reasoningEffort ?? '-'} maxTokens=${s.maxTokens ?? '-'} contextWindow=${s.contextWindow ?? '-'}`)
  out.push(`  turns: ${sm.turns}  (completed ${sm.completedTurns}, aborted ${sm.abortedTurns}${sm.abortedBy.length ? ` [${sm.abortedBy.map((a) => `${a.by}:${a.count}`).join(', ')}]` : ''}, error ${sm.errorTurns}${sm.otherTurns ? `, other/open ${sm.otherTurns}` : ''})`)
  out.push(`  totals: duration=${formatDuration(sm.totalDurationMs)}  toolMs=${formatDuration(sm.totalToolMs)}  modelMs≈=${formatDuration(sm.totalModelMsApprox)} (${formatPercent(sm.modelShareApprox)})  toolShare≈=${formatPercent(sm.toolShareApprox)}`)
  out.push(`  tools: ${sm.totalToolCalls} calls (${sm.totalPairedToolCalls} paired, ${sm.totalUnpairedToolCalls} unpaired, ${sm.totalToolErrors} error results)  steps=${sm.totalSteps}  assistantMessages=${sm.totalAssistantMessages}`)
  out.push(`  tokens: cacheRead=${formatInt(sm.totalCacheReadTokens)}  input(uncached)=${formatInt(sm.totalInputTokens)}  output=${formatInt(sm.totalOutputTokens)}  total=${formatInt(sm.totalTokens)}  cacheHit=${formatPercent(sm.cacheHitRate)}`)
  out.push(`  cua_run_code: ${sm.turnsWithCuaRunCode} turns (completed CUA turns: ${sm.completedCuaTurnCount})   PTC: ${sm.ptc.dispatches} dispatches, ${formatDuration(sm.ptc.totalMs)}, errors=${sm.ptc.errors}`)
  out.push('')
  out.push(`Turn table — showing ${report.turnsRange.shown} of ${report.turnsRange.total} turn(s)${report.turnsRange.all ? ' (ALL)' : ` (last ${report.turnsRange.last})`}; times UTC; modelMs≈ = duration − paired toolMs (approximate)`)
  const turnColumns = [
    { label: 'turn', get: (r) => r.turn, align: 'right' },
    { label: 'start(UTC)', get: (r) => shortTime(r.startedAt) },
    { label: 'dur', get: (r) => formatDuration(r.durationMs), align: 'right' },
    { label: 'steps', get: (r) => r.steps, align: 'right' },
    { label: '1stAct', get: (r) => formatDuration(r.firstActionMs), align: 'right' },
    { label: 'calls', get: (r) => r.toolCalls, align: 'right' },
    { label: 'toolMs', get: (r) => formatDuration(r.toolMs), align: 'right' },
    { label: 'modelMs≈', get: (r) => formatDuration(r.modelMsApprox), align: 'right' },
    { label: 'cacheRead', get: (r) => formatInt(r.cacheReadTokens), align: 'right' },
    { label: 'input', get: (r) => formatInt(r.inputTokens), align: 'right' },
    { label: 'output', get: (r) => formatInt(r.outputTokens), align: 'right' },
    { label: 'status', get: (r) => turnStatusText(r) },
    { label: 'cua', get: (r) => (r.hasCuaRunCode ? 'yes' : '') },
  ]
  out.push(...table(turnColumns, report.turns).map((line) => `  ${line}`))
  out.push('')
  out.push('Tool summary — whole session (paired durations; median is standard median, max is maximum)')
  out.push(...table([
    { label: 'name', get: (r) => r.name },
    { label: 'count', get: (r) => r.count, align: 'right' },
    { label: 'paired', get: (r) => r.paired, align: 'right' },
    { label: 'unpaired', get: (r) => r.unpaired, align: 'right' },
    { label: 'errors', get: (r) => r.errors, align: 'right' },
    { label: 'totalMs', get: (r) => formatDuration(r.totalMs), align: 'right' },
    { label: 'median', get: (r) => formatDuration(r.medianMs), align: 'right' },
    { label: 'max', get: (r) => formatDuration(r.maxMs), align: 'right' },
  ], report.tools).map((line) => `  ${line}`))
  out.push('')
  out.push(`CUA PTC dispatch — whole session: dispatches=${sm.ptc.dispatches} matched=${sm.ptc.matched} unmatchedStarts=${sm.ptc.unmatchedStarts} orphanDispatches=${sm.ptc.orphanDispatches} totalMs=${formatDuration(sm.ptc.totalMs)} errors=${sm.ptc.errors}`)
  out.push('  (PTC duration = tool/ptc-dispatch.time − tool/ptc-dispatch-start.time, matched by subCallId; P90 is nearest-rank)')
  out.push(...table([
    { label: 'method', get: (r) => r.method },
    { label: 'count', get: (r) => r.count, align: 'right' },
    { label: 'paired', get: (r) => r.paired, align: 'right' },
    { label: 'errors', get: (r) => r.errors, align: 'right' },
    { label: 'totalMs', get: (r) => formatDuration(r.totalMs), align: 'right' },
    { label: 'median', get: (r) => formatDuration(r.medianMs), align: 'right' },
    { label: 'P90', get: (r) => formatDuration(r.p90Ms), align: 'right' },
    { label: 'max', get: (r) => formatDuration(r.maxMs), align: 'right' },
  ], report.ptc.methods).map((line) => `  ${line}`))
  out.push('')
  out.push(`Slowest ${report.ptc.slowest.length} PTC calls`)
  report.ptc.slowest.forEach((d, i) => {
    out.push(`  ${pad(i + 1, 2, 'right')}. ${pad(formatDuration(d.durationMs), 8, 'right')}  ${pad(d.method, 15)}  ${d.isError ? 'ERR ' : '    '} turn=${d.turn ?? '-'}  ${d.argsSummary}`)
  })
  out.push('')
  const a = report.anomalies
  out.push('Anomalies & samples')
  out.push(`  error turns: ${a.errors.count}${a.errors.classes.length ? `  (${a.errors.classes.map((c) => `${c.errorClass}=${c.count}`).join(', ')})` : ''}`)
  for (const e of a.errors.samples.slice(0, 10)) out.push(`    - turn ${e.turn} [${e.errorClass}]${e.code ? ` code=${e.code}` : ''}: ${e.message}`)
  out.push(`  aborted turns: ${a.aborted.count}${a.aborted.by.length ? `  (${a.aborted.by.map((c) => `${c.by}=${c.count}`).join(', ')})` : ''}`)
  out.push(`  turns without tool calls: ${a.noToolTurns.count}; fastest samples (${a.noToolTurns.minSamples.length}):`)
  for (const n of a.noToolTurns.minSamples) {
    out.push(`    - turn ${n.turn}: ${formatDuration(n.durationMs)}  steps=${n.steps}  assistantMessages=${n.assistantMessages}  status=${n.status}  cacheRead=${formatInt(n.cacheReadTokens)}`)
  }
  out.push(`  tool results flagged error: ${a.toolErrors.count}`)
  out.push(`  pairing: tool calls ${a.pairing.toolCalls} (paired ${a.pairing.toolCallsPaired}, unpaired ${a.pairing.toolCallsUnpaired}), orphan tool results ${a.pairing.orphanToolResults}; PTC starts ${a.pairing.ptcDispatchStarts} → dispatches ${a.pairing.ptcDispatches} (unmatched starts ${a.pairing.ptcUnmatchedStarts}, orphan dispatches ${a.pairing.ptcOrphanDispatches})`)
  if (report.source.warnings.length > 0) {
    out.push('')
    out.push('Parse / decompression warnings')
    for (const w of report.source.warnings) out.push(`  - ${w}`)
  }
  out.push('')
  out.push('Caveats')
  for (const c of report.caveats) out.push(`  - ${c}`)
  return out.join('\n')
}

// ── CLI ────────────────────────────────────────────────────────────────────

export function parseCliArgs(argv) {
  const opts = { files: [], json: false, all: false, last: DEFAULT_LAST, out: null, help: false }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--json') opts.json = true
    else if (arg === '--all') opts.all = true
    else if (arg === '--help' || arg === '-h') opts.help = true
    else if (arg === '--last') {
      const raw = argv[++i]
      if (raw === undefined || !/^\d+$/.test(raw)) throw new Error('--last expects a non-negative integer, e.g. --last 30')
      opts.last = Number(raw)
    } else if (arg.startsWith('--last=')) {
      const raw = arg.slice('--last='.length)
      if (!/^\d+$/.test(raw)) throw new Error('--last expects a non-negative integer, e.g. --last 30')
      opts.last = Number(raw)
    } else if (arg === '--out') {
      const raw = argv[++i]
      if (raw === undefined || raw === '') throw new Error('--out expects a file path')
      opts.out = raw
    } else if (arg.startsWith('--out=')) {
      const raw = arg.slice('--out='.length)
      if (raw === '') throw new Error('--out expects a file path')
      opts.out = raw
    } else if (arg.startsWith('-')) {
      throw new Error(`unknown option: ${arg}`)
    } else {
      opts.files.push(arg)
    }
  }
  return opts
}

function usageText() {
  return [
    'Usage: node tools/perf/analyze-session.mjs <session.jsonl[.zstd]> [more files...] [--json] [--last N] [--all] [--out FILE]',
    '',
    '  --json      print JSON only (stable schema; one object per file, an array when several files are given)',
    '  --last N    number of most recent turns to include in JSON/turn table (default 30)',
    '  --all       include every turn (overrides --last)',
    '  --out FILE  write the JSON/human output to FILE as UTF-8 (avoids PowerShell ">" writing UTF-16)',
    '  --help      show this help',
    '',
    'Accepts plain JSONL, single-frame zstd and concatenated-frame zstd session logs.',
    'Summary sections (tools, PTC dispatch, anomalies) always cover the whole session.',
  ].join('\n')
}

export function main(argv) {
  let opts
  try {
    opts = parseCliArgs(argv)
  } catch (error) {
    process.stderr.write(`analyze-session: ${error.message}\n${usageText()}\n`)
    return 2
  }
  if (opts.help) {
    process.stdout.write(`${usageText()}\n`)
    return 0
  }
  if (opts.files.length === 0) {
    process.stderr.write(`analyze-session: no session file given\n${usageText()}\n`)
    return 2
  }
  const reports = []
  for (const file of opts.files) {
    try {
      reports.push(analyzeSessionFile(file, { all: opts.all, last: opts.last }))
    } catch (error) {
      process.stderr.write(`analyze-session: ${error.message}\n`)
      return 1
    }
  }
  let outputText
  if (opts.json) {
    outputText = `${JSON.stringify(reports.length === 1 ? reports[0] : reports, null, 2)}\n`
  } else {
    const parts = []
    for (let i = 0; i < reports.length; i += 1) {
      if (i > 0) parts.push('\n\n')
      parts.push(`${formatHuman(reports[i])}\n`)
    }
    outputText = parts.join('')
  }
  if (opts.out !== null) {
    try {
      fs.writeFileSync(path.resolve(opts.out), outputText, 'utf8')
    } catch (error) {
      process.stderr.write(`analyze-session: cannot write ${opts.out}: ${error.message}\n`)
      return 1
    }
    process.stderr.write(`analyze-session: wrote ${opts.out}\n`)
  } else {
    process.stdout.write(outputText)
  }
  return 0
}

const isMain = (() => {
  try {
    return process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  } catch {
    return false
  }
})()

if (isMain) {
  process.exitCode = main(process.argv.slice(2))
}
