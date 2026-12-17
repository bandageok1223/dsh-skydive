/**
 * Pure validation and receipt types for `sky_batch` v0. This module has no
 * desktop, DSH, or Node dependency; the only side-effect boundary is the
 * official `cua_run_code` program in `sky-batch-program.ts`.
 */

export const SKY_BATCH_TOOL_NAME = 'sky_batch'
export const SKY_BATCH_PLAN_VERSION = 1 as const
export const SKY_BATCH_RESULT_BEGIN = '__SKY_BATCH_RESULT_V1__'
export const SKY_BATCH_RESULT_END = '__SKY_BATCH_RESULT_END_V1__'

export const SKY_BATCH_LIMITS = Object.freeze({
  fields: 8,
  labelChars: 256,
  valueChars: 1024,
  untilChars: 256,
  read: 8,
  queryChars: 256,
  queryTerms: 8,
  totalPlanChars: 16384,
  defaultMaxElements: 2000,
  defaultMaxDepth: 25,
  maxElements: 4000,
  maxDepth: 48,
  maxSteps: 12,
  hostBudgetMs: 35_000,
  programBudgetMs: 28_000,
  receiptTimeoutMs: 3000,
  resultLines: 24,
  resultChars: 6000,
})

export type SkyBatchMode = 'preview' | 'run'
export type SkyBatchStatus = 'preview' | 'matched' | 'dispatched' | 'noop' | 'stopped' | 'aborted' | 'needs_window' | 'unavailable'

export interface SkyBatchField {
  readonly label: string
  readonly value: string
}

export interface SkyBatchPlanStep {
  readonly id: string
  readonly op: 'setValue' | 'invoke' | 'expect'
  readonly target?: { readonly name: string }
  readonly value?: string
  readonly text?: string
  readonly outsideEditable?: true
}

export interface SkyBatchPlan {
  readonly version: typeof SKY_BATCH_PLAN_VERSION
  readonly op: 'apply'
  readonly app: string
  readonly windowId?: string
  readonly mode: SkyBatchMode
  readonly limits: { readonly maxElements: number; readonly maxDepth: number }
  readonly steps: readonly SkyBatchPlanStep[]
  readonly readback: readonly string[]
  readonly queryTerms?: readonly string[]
}

export interface SkyBatchCompletedStep {
  readonly id: string
  readonly op: 'setValue' | 'invoke' | 'expect'
  readonly name: string
  readonly outcome: 'already_equal' | 'would_set' | 'would_invoke' | 'would_expect' | 'set' | 'invoked' | 'matched' | 'not_needed'
}

export interface SkyBatchReadback {
  readonly name: string
  readonly value?: string
  readonly found?: boolean
}

export interface SkyBatchWindow {
  readonly windowId: string
  readonly title?: string
  readonly isOnScreen?: boolean
}

export interface SkyBatchStepRef {
  readonly id?: string
  readonly op?: string
  readonly name?: string
}

export interface SkyBatchError {
  readonly code: string
  readonly message: string
  readonly step?: SkyBatchStepRef
  readonly dispatched: number
  readonly mayHaveSideEffects: boolean
  readonly retry: 'reobserve'
}

export interface SkyBatchMetrics {
  readonly reads: number
  readonly dispatched: number
  readonly setValues: number
  readonly invokes: number
  readonly polls: number
  readonly waits: number
  readonly steps: number
  readonly officialCalls: number
  readonly durationMs: number
}

export interface SkyBatchReceipt {
  readonly ok: boolean
  readonly status: SkyBatchStatus
  readonly planVersion: typeof SKY_BATCH_PLAN_VERSION
  readonly mode: SkyBatchMode
  readonly matched: boolean
  readonly changed: number
  readonly target: { readonly app: string; readonly windowId: string } | null
  readonly completed: readonly SkyBatchCompletedStep[]
  readonly readback?: readonly SkyBatchReadback[]
  readonly evidence: { readonly lines: readonly string[]; readonly truncated: boolean }
  readonly windows?: readonly SkyBatchWindow[]
  readonly error?: SkyBatchError
  readonly metrics: SkyBatchMetrics
}

/** Domain error with a stable code; always converted to a receipt at the boundary. */
export class SkyBatchErrorValue extends Error {
  constructor(readonly code: string, message: string, readonly details: { readonly step?: SkyBatchStepRef } = {}) {
    super(message)
    this.name = 'SkyBatchError'
  }
}

const SENSITIVE_LABEL = /password|passwd|密码|口令|密钥|私钥|secret|token|验证码|one[- ]?time|otp\b|api[-_ ]?key|access[-_ ]?key|cvv|cvc|card number|银行卡|信用卡/i
const CONTROL = /[\x00-\x1f\x7f\u2028\u2029]/u
const ALLOWED_KEYS = new Set(['op', 'app', 'windowId', 'mode', 'fields', 'submit', 'until', 'read', 'query', 'maxElements', 'maxDepth'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function fail(code: string, message: string): never {
  throw new SkyBatchErrorValue(code, message)
}

function oneLine(value: unknown, name: string, max: number): string {
  if (typeof value !== 'string') fail('INVALID_ARGUMENT', `${name} must be a string`)
  if (value.length > max) fail('INVALID_ARGUMENT', `${name} exceeds ${max} characters`)
  if (!value.trim()) fail('INVALID_ARGUMENT', `${name} must be non-empty`)
  if (CONTROL.test(value)) fail('INVALID_ARGUMENT', `${name} must be one literal line without control characters`)
  return value.trim()
}

function literalValue(value: unknown, name: string, max: number): string {
  if (typeof value !== 'string') fail('INVALID_ARGUMENT', `${name} must be a string`)
  if (value.length > max) fail('INVALID_ARGUMENT', `${name} exceeds ${max} characters`)
  if (CONTROL.test(value)) fail('INVALID_ARGUMENT', `${name} contains a control character; v0 fields are single-line`)
  return value
}

function integerInRange(value: unknown, name: string, min: number, max: number): number {
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) {
    fail('INVALID_ARGUMENT', `${name} must be an integer in ${min}..${max}`)
  }
  return value as number
}

function assertNotSensitive(label: string, name: string): void {
  if (SENSITIVE_LABEL.test(label)) {
    throw new SkyBatchErrorValue('SENSITIVE_FIELD', `${name} looks sensitive and is outside the fast path`)
  }
}

/**
 * Validate untrusted model arguments and compile the declarative `apply` input
 * into a closed, bounded plan. Input strings never become code.
 */
export function compileApply(input: unknown): SkyBatchPlan {
  if (!isRecord(input)) fail('INVALID_ARGUMENT', 'arguments must be an object')
  for (const key of Object.keys(input)) {
    if (!ALLOWED_KEYS.has(key)) fail('INVALID_ARGUMENT', `unknown argument: ${key}`)
  }
  if (input.op !== 'apply') fail('INVALID_ARGUMENT', 'op must be "apply"')
  const mode: SkyBatchMode = input.mode === undefined ? 'preview' : input.mode === 'preview' || input.mode === 'run'
    ? input.mode : fail('INVALID_ARGUMENT', 'mode must be "preview" or "run"')
  const app = oneLine(input.app, 'app', 512)
  const windowId = input.windowId === undefined ? undefined : oneLine(input.windowId, 'windowId', 128)
  if (!Array.isArray(input.fields) || input.fields.length < 1 || input.fields.length > SKY_BATCH_LIMITS.fields) {
    fail('INVALID_ARGUMENT', `fields must contain 1..${SKY_BATCH_LIMITS.fields} [label, value] pairs`)
  }
  const labels = new Set<string>()
  const fields: SkyBatchField[] = []
  for (const [index, pair] of input.fields.entries()) {
    if (!Array.isArray(pair) || pair.length !== 2) fail('INVALID_ARGUMENT', `fields[${index}] must be [label, value]`)
    const label = oneLine(pair[0], `fields[${index}][0]`, SKY_BATCH_LIMITS.labelChars).normalize('NFC')
    const value = literalValue(pair[1], `fields[${index}][1]`, SKY_BATCH_LIMITS.valueChars)
    const key = label.toLowerCase()
    if (labels.has(key)) fail('INVALID_ARGUMENT', `duplicate field label: ${label}`)
    labels.add(key)
    assertNotSensitive(label, `fields[${index}][0]`)
    fields.push({ label, value })
  }
  const submit = input.submit === undefined ? undefined : oneLine(input.submit, 'submit', SKY_BATCH_LIMITS.labelChars).normalize('NFC')
  const until = input.until === undefined ? undefined : oneLine(input.until, 'until', SKY_BATCH_LIMITS.untilChars).normalize('NFC')
  const readback: string[] = []
  if (input.read !== undefined) {
    if (!Array.isArray(input.read) || input.read.length > SKY_BATCH_LIMITS.read) {
      fail('INVALID_ARGUMENT', `read must be an array of at most ${SKY_BATCH_LIMITS.read} labels`)
    }
    const seen = new Set<string>()
    for (const [index, raw] of input.read.entries()) {
      const label = oneLine(raw, `read[${index}]`, SKY_BATCH_LIMITS.labelChars).normalize('NFC')
      assertNotSensitive(label, `read[${index}]`)
      const key = label.toLowerCase()
      if (seen.has(key)) fail('INVALID_ARGUMENT', `duplicate read label: ${label}`)
      seen.add(key)
      readback.push(label)
    }
  }
  let queryTerms: string[] | undefined
  if (input.query !== undefined) {
    const query = oneLine(input.query, 'query', SKY_BATCH_LIMITS.queryChars)
    queryTerms = query.split('|').map(term => term.trim()).filter(Boolean)
    if (queryTerms.length < 1 || queryTerms.length > SKY_BATCH_LIMITS.queryTerms) {
      fail('INVALID_ARGUMENT', `query must contain 1..${SKY_BATCH_LIMITS.queryTerms} literal terms`)
    }
  }
  const maxElements = input.maxElements === undefined ? SKY_BATCH_LIMITS.defaultMaxElements
    : integerInRange(input.maxElements, 'maxElements', 100, SKY_BATCH_LIMITS.maxElements)
  const maxDepth = input.maxDepth === undefined ? SKY_BATCH_LIMITS.defaultMaxDepth
    : integerInRange(input.maxDepth, 'maxDepth', 1, SKY_BATCH_LIMITS.maxDepth)
  const steps: SkyBatchPlanStep[] = []
  fields.forEach(({ label, value }, index) => {
    steps.push({ id: `field-${index}`, op: 'setValue', target: { name: label }, value })
  })
  if (submit !== undefined) steps.push({ id: 'submit', op: 'invoke', target: { name: submit } })
  if (until !== undefined) steps.push({ id: 'receipt', op: 'expect', text: until, outsideEditable: true })
  if (steps.length > SKY_BATCH_LIMITS.maxSteps) fail('INVALID_ARGUMENT', `compiled plan exceeds ${SKY_BATCH_LIMITS.maxSteps} steps`)
  const plan: SkyBatchPlan = {
    version: SKY_BATCH_PLAN_VERSION,
    op: 'apply',
    app,
    ...(windowId === undefined ? {} : { windowId }),
    mode,
    limits: { maxElements, maxDepth },
    steps,
    readback,
    ...(queryTerms === undefined ? {} : { queryTerms }),
  }
  if (JSON.stringify(plan).length > SKY_BATCH_LIMITS.totalPlanChars) {
    fail('INVALID_ARGUMENT', `compiled plan exceeds ${SKY_BATCH_LIMITS.totalPlanChars} characters`)
  }
  return plan
}

export function zeroMetrics(): SkyBatchMetrics {
  return { reads: 0, dispatched: 0, setValues: 0, invokes: 0, polls: 0, waits: 0, steps: 0, officialCalls: 0, durationMs: 0 }
}

/** Host-side failure receipt in the exact canonical shape shared with the program. */
export function failureReceipt(
  input: unknown,
  status: Extract<SkyBatchStatus, 'stopped' | 'aborted' | 'unavailable'>,
  code: string,
  message: string,
  step?: SkyBatchStepRef,
  sideEffects?: { readonly dispatched?: number; readonly mayHaveSideEffects?: boolean },
): SkyBatchReceipt {
  const mode: SkyBatchMode = isRecord(input) && input.mode === 'run' ? 'run' : 'preview'
  const safeMessage = message.length > 500 ? `${message.slice(0, 497)}...` : message
  return {
    ok: false,
    status,
    planVersion: SKY_BATCH_PLAN_VERSION,
    mode,
    matched: false,
    changed: 0,
    target: null,
    completed: [],
    evidence: { lines: [], truncated: false },
    error: {
      code,
      message: safeMessage,
      ...(step === undefined ? {} : { step }),
      dispatched: sideEffects?.dispatched ?? 0,
      mayHaveSideEffects: sideEffects?.mayHaveSideEffects ?? false,
      retry: 'reobserve',
    },
    metrics: zeroMetrics(),
  }
}

/**
 * Strict model-visible input schema. Runtime enforcement lives in compileApply;
 * this full JSON Schema is projected to the model instead of defineTool's open
 * implicit root so additionalProperties:false is visible as well as enforced.
 */
export const SKY_BATCH_INPUT_SCHEMA: Readonly<Record<string, unknown>> = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['op', 'app', 'fields'],
  properties: {
    op: { type: 'string', const: 'apply', description: 'Only apply is supported in v0.' },
    app: {
      type: 'string', minLength: 1, maxLength: 512,
      description: 'Exact app selector from the user or official CUA (Windows: provider id or existing absolute .exe path; never guess a title or PID). Missing permission triggers the official CUA prompt.',
    },
    windowId: {
      type: 'string', minLength: 1, maxLength: 128,
      description: 'Exact windowId from official CUA. Omit only when the app has exactly one on-screen window.',
    },
    mode: {
      type: 'string', enum: ['preview', 'run'], default: 'preview',
      description: 'Default preview: read and plan only, no input. Set "run" only when the user has authorized the edit.',
    },
    fields: {
      type: 'array', minItems: 1, maxItems: 8,
      description: 'Known exact [label, value] pairs. Labels must uniquely identify value-writable controls; one-line literal values only. No credentials, OTPs, or secrets.',
      items: {
        type: 'array', minItems: 2, maxItems: 2,
        items: { type: 'string' },
      },
    },
    submit: {
      type: 'string', minLength: 1, maxLength: 256,
      description: 'Optional exact label of one enabled Invoke-capable Button. Invoked once only after at least one field actually changes and reads back equal.',
    },
    until: {
      type: 'string', minLength: 1, maxLength: 256,
      description: 'Optional short success receipt that must be absent before input and appear only outside editable controls. Never a field echo, button label, or sentence.',
    },
    read: {
      type: 'array', maxItems: 8, uniqueItems: true,
      description: 'Optional exact labels to read from the final fresh tree. Sensitive labels are rejected.',
      items: { type: 'string', minLength: 1, maxLength: 256 },
    },
    query: {
      type: 'string', minLength: 1, maxLength: 256,
      description: 'Optional 1..8 literal terms separated by | used to filter returned evidence lines.',
    },
    maxElements: {
      type: 'integer', minimum: 100, maximum: 4000, default: 2000,
      description: 'UIA node visit limit for each complete tree read.',
    },
    maxDepth: {
      type: 'integer', minimum: 1, maximum: 48, default: 25,
      description: 'UIA traversal depth limit for each complete tree read.',
    },
  },
})
