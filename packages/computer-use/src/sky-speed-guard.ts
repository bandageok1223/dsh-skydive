/**
 * Pre-dispatch latency guard for the Skydive performance preset.
 *
 * This module is deliberately pure at its policy boundary: it lexes the CUA
 * program and the pwsh command locally, then returns a synchronous ToolGuard
 * denial or undefined. It does not run, rewrite, catch, or wrap any tool.
 *
 * Policy:
 * - `cua_run_code`: reject fixed numeric waits >= 800 ms (`setTimeout` and the
 *   common `await sleep(...)` helper); allow shorter adaptive/polling waits.
 * - `pwsh`: reject invocations of `yt-dlp` unless they carry a bounded socket
 *   timeout (0 < seconds <= 5) and zero retries.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ToolExecution, ToolGuard, ToolGuardDenial } from '@deepseek-ai/dsh-tools'

export const name = 'tool-sky-speed-guard'
/** Cordis gates service access on declared injection; tools must be declared before apply reads ctx.tools. */
export const inject = ['tools'] as const

export const SKY_SPEED_GUARD_ENABLE_ENV = 'DSH_SKYDIVE_SPEED_GUARD'
export const SKY_SPEED_GUARD_SOURCE = 'SkySpeedGuard'
export const SKY_BLIND_WAIT_BLOCKED = 'SKY_BLIND_WAIT_BLOCKED'
export const SKY_BOUNDED_NETWORK_REQUIRED = 'SKY_BOUNDED_NETWORK_REQUIRED'
export const BLIND_WAIT_THRESHOLD_MS = 800
export const YT_DLP_MAX_SOCKET_TIMEOUT_SECONDS = 5
export const YT_DLP_RECOMMENDED_ARGS = '--socket-timeout 3 --retries 0 --extractor-retries 0'

export interface SkySpeedGuardConfig {
  /** Defaults to true. Set false to disable the guard unless the environment overrides it. */
  readonly enabled?: boolean
}

export interface SkySpeedGuardExecution {
  readonly name: string
  readonly arguments: unknown
}

export type BlindWaitKind = 'setTimeout' | 'sleep'

export interface BlindWaitFinding {
  readonly kind: BlindWaitKind
  /** Parsed numeric delay in milliseconds. */
  readonly delayMs: number
}

/**
 * Resolve the default-on switch. Recognised environment values override config;
 * otherwise config.enabled:false is the only way to turn the guard off.
 */
export function resolveSkySpeedGuardEnabled(
  config?: SkySpeedGuardConfig | null,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const raw = env[SKY_SPEED_GUARD_ENABLE_ENV]
  if (raw !== undefined) {
    const value = raw.trim().toLowerCase()
    if (['0', 'false', 'off', 'no'].includes(value)) return false
    if (['1', 'true', 'on', 'yes'].includes(value)) return true
  }
  return config?.enabled !== false
}

type TokenKind = 'identifier' | 'number' | 'punctuator' | 'literal'

interface CodeToken {
  readonly kind: TokenKind
  readonly value: string
}

const REGEX_PRECEDING_KEYWORDS = new Set([
  'await', 'case', 'delete', 'do', 'else', 'extends', 'in', 'instanceof',
  'new', 'of', 'return', 'throw', 'typeof', 'void', 'yield',
])

const MULTI_CHAR_PUNCTUATORS = [
  '>>>=', '===', '!==', '>>>', '**=', '&&=', '||=', '??=', '<<=', '>>=',
  '...', '=>', '==', '!=', '<=', '>=', '++', '--', '&&', '||', '??', '?.',
  '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<', '>>', '**',
]

function isIdentifierStart(ch: string | undefined): boolean {
  if (ch === undefined) return false
  const code = ch.charCodeAt(0)
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 36 || code > 127
}

function isDigit(ch: string | undefined): boolean {
  if (ch === undefined) return false
  const code = ch.charCodeAt(0)
  return code >= 48 && code <= 57
}

function isIdentifierPart(ch: string | undefined): boolean {
  return isIdentifierStart(ch) || isDigit(ch)
}

/**
 * Small ECMAScript-aware lexer. Its only job is to keep executable tokens and
 * discard comments plus string, template and regex literal bodies. Template
 * `${...}` expressions are lexed as code because they really execute.
 */
function tokenizeCode(source: string): CodeToken[] {
  const tokens: CodeToken[] = []
  const length = source.length
  let index = 0
  let regexAllowed = true

  function push(kind: TokenKind, value: string): void {
    tokens.push({ kind, value })
  }

  function readNumber(start: number): number {
    let cursor = start
    if (source[cursor] === '0' && (source[cursor + 1] === 'x' || source[cursor + 1] === 'X')) {
      cursor += 2
      while (cursor < length && /[0-9a-fA-F_]/.test(source[cursor]!)) cursor++
      if (source[cursor] === 'n') cursor++
      return cursor
    }
    if (source[cursor] === '0' && (source[cursor + 1] === 'b' || source[cursor + 1] === 'B')) {
      cursor += 2
      while (cursor < length && /[01_]/.test(source[cursor]!)) cursor++
      if (source[cursor] === 'n') cursor++
      return cursor
    }
    if (source[cursor] === '0' && (source[cursor + 1] === 'o' || source[cursor + 1] === 'O')) {
      cursor += 2
      while (cursor < length && /[0-7_]/.test(source[cursor]!)) cursor++
      if (source[cursor] === 'n') cursor++
      return cursor
    }
    if (source[cursor] === '.') {
      cursor++
      while (cursor < length && (isDigit(source[cursor]) || source[cursor] === '_')) cursor++
    } else {
      while (cursor < length && (isDigit(source[cursor]) || source[cursor] === '_')) cursor++
      if (source[cursor] === '.') {
        cursor++
        while (cursor < length && (isDigit(source[cursor]) || source[cursor] === '_')) cursor++
      }
    }
    if (source[cursor] === 'e' || source[cursor] === 'E') {
      let exponent = cursor + 1
      if (source[exponent] === '+' || source[exponent] === '-') exponent++
      if (isDigit(source[exponent]) || source[exponent] === '_') {
        cursor = exponent + 1
        while (cursor < length && (isDigit(source[cursor]) || source[cursor] === '_')) cursor++
      }
    }
    if (source[cursor] === 'n') cursor++
    return cursor
  }

  function readQuotedString(quote: string): void {
    index++
    while (index < length) {
      const ch = source[index]!
      if (ch === '\\') {
        index += Math.min(2, length - index)
        continue
      }
      if (ch === quote) {
        index++
        break
      }
      // JavaScript single/double-quoted strings cannot contain raw line breaks.
      if (ch === '\n' || ch === '\r') break
      index++
    }
    push('literal', '')
    regexAllowed = false
  }

  function readTemplate(): void {
    while (index < length) {
      const ch = source[index]!
      if (ch === '\\') {
        index += Math.min(2, length - index)
        continue
      }
      if (ch === '`') {
        index++
        regexAllowed = false
        return
      }
      if (ch === '$' && source[index + 1] === '{') {
        index += 2
        push('literal', '')
        regexAllowed = true
        scanCode(true)
        push('literal', '')
        continue
      }
      index++
    }
    regexAllowed = false
  }

  function readRegex(start: number): boolean {
    let cursor = start + 1
    let inCharacterClass = false
    while (cursor < length) {
      const ch = source[cursor]!
      if (ch === '\\') {
        if (cursor + 1 >= length) return false
        cursor += 2
        continue
      }
      if (ch === '\n' || ch === '\r') return false
      if (ch === '[') inCharacterClass = true
      else if (ch === ']') inCharacterClass = false
      else if (ch === '/' && !inCharacterClass) {
        cursor++
        while (cursor < length && isIdentifierPart(source[cursor])) cursor++
        index = cursor
        push('literal', '')
        regexAllowed = false
        return true
      }
      cursor++
    }
    return false
  }

  function scanCode(stopAtTemplateExpressionEnd: boolean): void {
    let braceDepth = 0
    while (index < length) {
      const ch = source[index]!

      if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\v' || ch === '\f' || ch === '\u00a0' || ch === '\ufeff') {
        index++
        continue
      }
      if (stopAtTemplateExpressionEnd && ch === '}' && braceDepth === 0) {
        index++
        return
      }
      if (ch === '#' && index === 0 && source[1] === '!') {
        while (index < length && source[index] !== '\n' && source[index] !== '\r') index++
        continue
      }
      if (ch === '/' && source[index + 1] === '/') {
        index += 2
        while (index < length && source[index] !== '\n' && source[index] !== '\r') index++
        continue
      }
      if (ch === '/' && source[index + 1] === '*') {
        index += 2
        while (index < length && !(source[index] === '*' && source[index + 1] === '/')) index++
        if (index < length) index += 2
        continue
      }
      if (ch === '"' || ch === "'") {
        readQuotedString(ch)
        continue
      }
      if (ch === '`') {
        index++
        push('literal', '')
        readTemplate()
        continue
      }
      if (ch === '/' && regexAllowed && readRegex(index)) continue

      if (isIdentifierStart(ch)) {
        let cursor = index + 1
        while (cursor < length && isIdentifierPart(source[cursor])) cursor++
        const value = source.slice(index, cursor)
        index = cursor
        push('identifier', value)
        regexAllowed = REGEX_PRECEDING_KEYWORDS.has(value)
        continue
      }
      if (isDigit(ch) || (ch === '.' && isDigit(source[index + 1]))) {
        const cursor = readNumber(index)
        push('number', source.slice(index, cursor))
        index = cursor
        regexAllowed = false
        continue
      }

      let punctuator = ch
      for (const candidate of MULTI_CHAR_PUNCTUATORS) {
        if (source.startsWith(candidate, index)) {
          punctuator = candidate
          break
        }
      }
      index += punctuator.length
      push('punctuator', punctuator)
      if (punctuator === '{') braceDepth++
      else if (punctuator === '}') braceDepth--
      regexAllowed = !(
        punctuator === ')' || punctuator === ']' || punctuator === '}' ||
        punctuator === '++' || punctuator === '--' || punctuator === '.'
      )
    }
  }

  scanCode(false)
  return tokens
}

function isPunctuator(token: CodeToken | undefined, value: string): boolean {
  return token?.kind === 'punctuator' && token.value === value
}

function callOpenIndex(tokens: readonly CodeToken[], afterCallee: number): number | undefined {
  let cursor = afterCallee
  if (isPunctuator(tokens[cursor], '?.')) cursor++
  return isPunctuator(tokens[cursor], '(') ? cursor : undefined
}

function isCallBoundary(token: CodeToken | undefined): boolean {
  return isPunctuator(token, ',') || isPunctuator(token, ')')
}

/** Find the second top-level argument of a call (the delay of setTimeout). */
function secondArgumentStart(tokens: readonly CodeToken[], openParen: number): number | undefined {
  let depth = 0
  for (let cursor = openParen + 1; cursor < tokens.length; cursor++) {
    const token = tokens[cursor]!
    if (token.kind !== 'punctuator') continue
    if (token.value === '(' || token.value === '[' || token.value === '{') {
      depth++
      continue
    }
    if (token.value === ')' || token.value === ']' || token.value === '}') {
      if (depth === 0) return undefined
      depth--
      continue
    }
    if (depth === 0 && token.value === ',') return cursor + 1
    if (depth === 0 && token.value === ';') return undefined
  }
  return undefined
}

function numericValue(raw: string): number {
  const normalized = raw.replaceAll('_', '')
  return Number(normalized.endsWith('n') ? normalized.slice(0, -1) : normalized)
}

interface ParsedNumericConstant {
  readonly value: number
  readonly next: number
}

/** Parse a numeric literal with optional unary signs and wrapping parentheses. */
function parseNumericConstant(tokens: readonly CodeToken[], start: number, depth = 0): ParsedNumericConstant | undefined {
  if (depth > 16) return undefined
  let cursor = start
  let sign = 1
  while (true) {
    if (isPunctuator(tokens[cursor], '+')) {
      cursor++
      continue
    }
    if (isPunctuator(tokens[cursor], '-')) {
      sign = -sign
      cursor++
      continue
    }
    break
  }
  const token = tokens[cursor]
  if (token === undefined) return undefined
  if (token.kind === 'number') {
    const value = numericValue(token.value)
    if (Number.isNaN(value)) return undefined
    return { value: sign * value, next: cursor + 1 }
  }
  if (isPunctuator(token, '(')) {
    const inner = parseNumericConstant(tokens, cursor + 1, depth + 1)
    if (inner === undefined || !isPunctuator(tokens[inner.next], ')')) return undefined
    return { value: sign * inner.value, next: inner.next + 1 }
  }
  return undefined
}

/**
 * Return every fixed numeric blind wait in executable CUA code. Comments and
 * literal text are ignored; template interpolation expressions are inspected.
 */
export function scanBlindWaits(code: string): readonly BlindWaitFinding[] {
  if (typeof code !== 'string' || code.length === 0) return []
  const tokens = tokenizeCode(code)
  const findings: BlindWaitFinding[] = []
  for (let cursor = 0; cursor < tokens.length; cursor++) {
    const token = tokens[cursor]!
    if (token.kind !== 'identifier') continue

    if (token.value === 'setTimeout') {
      const open = callOpenIndex(tokens, cursor + 1)
      if (open === undefined) continue
      const delayStart = secondArgumentStart(tokens, open)
      if (delayStart === undefined) continue
      const parsed = parseNumericConstant(tokens, delayStart)
      if (parsed === undefined || !isCallBoundary(tokens[parsed.next])) continue
      if (parsed.value >= BLIND_WAIT_THRESHOLD_MS) findings.push({ kind: 'setTimeout', delayMs: parsed.value })
      continue
    }

    if (token.value === 'await' && tokens[cursor + 1]?.kind === 'identifier' && tokens[cursor + 1]?.value === 'sleep') {
      const open = callOpenIndex(tokens, cursor + 2)
      if (open === undefined) continue
      const parsed = parseNumericConstant(tokens, open + 1)
      if (parsed === undefined || !isCallBoundary(tokens[parsed.next])) continue
      if (parsed.value >= BLIND_WAIT_THRESHOLD_MS) findings.push({ kind: 'sleep', delayMs: parsed.value })
    }
  }
  return findings
}

export function findBlindWait(code: string): BlindWaitFinding | undefined {
  return scanBlindWaits(code)[0]
}

function blindWaitReason(finding: BlindWaitFinding): string {
  const call = finding.kind === 'setTimeout' ? 'setTimeout' : 'await sleep'
  return `${SKY_BLIND_WAIT_BLOCKED}: blocked ${call} with a fixed numeric delay of ${finding.delayMs} ms; previous runs measured 35.7s+19.8s fixed blind waits. Replace the >=800 ms setTimeout/fixed delay with adaptive waiting: prefer the installed globalThis.__skyPace.act / globalThis.__skyPace.goto / globalThis.__skyPace.title helpers when available, or use short-interval (<800 ms) state/screen polling and continue as soon as the observed state changes. Adding or editing comments does not bypass this guard; actually replace the blocking wait.`
}

/** Pure guard decision for a CUA program. */
export function checkBlindWait(code: string): ToolGuardDenial | undefined {
  const finding = findBlindWait(code)
  if (finding === undefined) return undefined
  return {
    reason: blindWaitReason(finding),
    info: { name: SKY_SPEED_GUARD_SOURCE, code: SKY_BLIND_WAIT_BLOCKED },
  }
}

/**
 * Split a PowerShell command into simple-command segments, stripping quotes,
 * comments and redirection/pipeline boundaries. It is intentionally modest:
 * enough structure to tell an executable invocation from quoted prose.
 */
function splitCommandSegments(command: string): string[][] {
  const segments: string[][] = []
  let segment: string[] = []
  let buffer = ''
  let hasBuffer = false

  const flushToken = (): void => {
    if (hasBuffer) {
      segment.push(buffer)
      buffer = ''
      hasBuffer = false
    }
  }
  const flushSegment = (): void => {
    flushToken()
    if (segment.length > 0) {
      segments.push(segment)
      segment = []
    }
  }

  let cursor = 0
  while (cursor < command.length) {
    const ch = command[cursor]!
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\f' || ch === '\v' || ch === '\u00a0') {
      flushToken()
      cursor++
      continue
    }
    if (ch === '<' && command[cursor + 1] === '#' && !hasBuffer) {
      flushToken()
      cursor += 2
      while (cursor < command.length && !(command[cursor] === '#' && command[cursor + 1] === '>')) cursor++
      if (cursor < command.length) cursor += 2
      continue
    }
    if (ch === '#' && !hasBuffer) {
      flushToken()
      while (cursor < command.length && command[cursor] !== '\n' && command[cursor] !== '\r') cursor++
      continue
    }
    if (ch === ';' || ch === '|' || ch === '&' || ch === '(' || ch === ')' || ch === '{' || ch === '}') {
      flushSegment()
      cursor++
      continue
    }
    if (ch === "'" || ch === '"') {
      const quote = ch
      hasBuffer = true
      cursor++
      while (cursor < command.length) {
        const inside = command[cursor]!
        if (inside === quote) {
          if (command[cursor + 1] === quote) {
            buffer += quote
            cursor += 2
            continue
          }
          cursor++
          break
        }
        if (quote === '"' && inside === '`' && cursor + 1 < command.length) {
          buffer += command[cursor + 1]!
          cursor += 2
          continue
        }
        if (quote === '"' && inside === '\\' && cursor + 1 < command.length) {
          const next = command[cursor + 1]!
          if (next === quote || next === '\\') {
            buffer += next
            cursor += 2
            continue
          }
        }
        buffer += inside
        cursor++
      }
      continue
    }
    if (ch === '`' && cursor + 1 < command.length) {
      buffer += command[cursor + 1]!
      hasBuffer = true
      cursor += 2
      continue
    }
    buffer += ch
    hasBuffer = true
    cursor++
  }
  flushSegment()
  return segments
}

function executableName(token: string): string {
  const parts = token.split(/[\\/]/)
  return (parts[parts.length - 1] ?? '').toLowerCase()
}

function isYtDlpExecutable(token: string): boolean {
  return /^yt-dlp(?:\.(?:exe|cmd|bat|ps1))?$/i.test(executableName(token))
}

function isPythonExecutable(token: string): boolean {
  return /^(?:python(?:\d+(?:\.\d+)*)?|py)(?:\.exe)?$/i.test(executableName(token))
}

const COMMAND_WRAPPERS = new Set(['sudo', 'env', 'command', 'exec', 'nohup'])

/** Return yt-dlp's own argument list when this simple command invokes it. */
function ytDlpArguments(segment: readonly string[]): readonly string[] | undefined {
  let cursor = 0
  while (cursor < segment.length) {
    const token = segment[cursor]!
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) {
      cursor++
      continue
    }
    if (COMMAND_WRAPPERS.has(executableName(token))) {
      cursor++
      while (cursor < segment.length && segment[cursor]!.startsWith('-')) cursor++
      continue
    }
    break
  }
  const commandToken = segment[cursor]
  if (commandToken === undefined) return undefined
  if (isYtDlpExecutable(commandToken)) return segment.slice(cursor + 1)
  if (!isPythonExecutable(commandToken)) return undefined

  for (let index = cursor + 1; index < segment.length; index++) {
    const arg = segment[index]!
    if (arg === '-m' && segment[index + 1]?.toLowerCase() === 'yt_dlp') {
      return segment.slice(index + 2)
    }
    if (!arg.startsWith('-')) return undefined
  }
  return undefined
}

function isBoundedSocketTimeout(raw: string): boolean {
  const value = raw.trim()
  if (!/^\+?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)) return false
  const seconds = Number(value)
  return Number.isFinite(seconds) && seconds > 0 && seconds <= YT_DLP_MAX_SOCKET_TIMEOUT_SECONDS
}

function isZeroRetries(raw: string): boolean {
  return /^\+?0+$/.test(raw.trim())
}

interface YtDlpNetworkPolicy {
  readonly socketTimeoutValid: boolean
  readonly retriesZero: boolean
}

function analyzeYtDlpPolicy(args: readonly string[]): YtDlpNetworkPolicy {
  let socketTimeoutValid = false
  let retriesZero = false
  for (let cursor = 0; cursor < args.length; cursor++) {
    const arg = args[cursor]!
    if (arg === '--socket-timeout' || arg.startsWith('--socket-timeout=')) {
      let raw: string | undefined
      if (arg === '--socket-timeout') {
        const candidate = args[cursor + 1]
        if (candidate !== undefined && !candidate.startsWith('--')) {
          raw = candidate
          cursor++
        }
      } else {
        raw = arg.slice('--socket-timeout='.length)
      }
      socketTimeoutValid = raw !== undefined && isBoundedSocketTimeout(raw)
      continue
    }
    if (arg === '--retries' || arg.startsWith('--retries=')) {
      let raw: string | undefined
      if (arg === '--retries') {
        const candidate = args[cursor + 1]
        if (candidate !== undefined && !candidate.startsWith('--')) {
          raw = candidate
          cursor++
        }
      } else {
        raw = arg.slice('--retries='.length)
      }
      retriesZero = raw !== undefined && isZeroRetries(raw)
    }
  }
  return { socketTimeoutValid, retriesZero }
}

/** Pure guard decision for one pwsh command string. */
export function checkYtDlpCommand(command: string): ToolGuardDenial | undefined {
  if (typeof command !== 'string' || command.length === 0) return undefined
  for (const segment of splitCommandSegments(command)) {
    const args = ytDlpArguments(segment)
    if (args === undefined) continue
    const policy = analyzeYtDlpPolicy(args)
    if (policy.socketTimeoutValid && policy.retriesZero) continue
    const issues: string[] = []
    if (!policy.socketTimeoutValid) issues.push('--socket-timeout must be >0 and <=5 seconds')
    if (!policy.retriesZero) issues.push('--retries must be 0')
    return {
      reason: `${SKY_BOUNDED_NETWORK_REQUIRED}: yt-dlp was invoked without a bounded network policy (${issues.join('; ')}). Retry with ${YT_DLP_RECOMMENDED_ARGS} added to the yt-dlp arguments.`,
      info: { name: SKY_SPEED_GUARD_SOURCE, code: SKY_BOUNDED_NETWORK_REQUIRED },
    }
  }
  return undefined
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

/**
 * Synchronous ToolGuard: return undefined to allow, or a structured denial.
 * Unknown tools and malformed/absent arguments pass through untouched.
 */
export function guardToolExecution(execution: SkySpeedGuardExecution): ToolGuardDenial | undefined {
  if (execution.name === 'cua_run_code') {
    const args = asRecord(execution.arguments)
    if (args === undefined || typeof args.code !== 'string') return undefined
    return checkBlindWait(args.code)
  }
  if (execution.name === 'pwsh') {
    const args = asRecord(execution.arguments)
    if (args === undefined || typeof args.command !== 'string') return undefined
    return checkYtDlpCommand(args.command)
  }
  return undefined
}

export const skySpeedGuard: ToolGuard = execution => guardToolExecution(execution)

/**
 * Cordis entry for the Skydive preset. No catch here on purpose: registration
 * failures must surface, and the guard only observes the pre-dispatch call.
 */
export function apply(
  ctx: Context,
  config: SkySpeedGuardConfig = {},
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (!resolveSkySpeedGuardEnabled(config, env)) return
  ctx.effect(() => ctx.tools.guard(skySpeedGuard))
}
