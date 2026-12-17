/**
 * The program-side engine for `sky_batch` v0. Everything the real CUA program
 * needs lives INSIDE `skyBatchProgramFactory` so the factory can be serialized
 * with Function.prototype.toString() and evaluated in the official
 * `cua_run_code` REPL with no imports. It calls only the supplied `call`
 * dispatcher (wired to official `tools.cua` by the Host).
 *
 * The type-only import below is erased and is never needed inside the REPL.
 */
import type {
  SkyBatchCompletedStep,
  SkyBatchError,
  SkyBatchMetrics,
  SkyBatchPlan,
  SkyBatchReadback,
  SkyBatchReceipt,
  SkyBatchStepRef,
  SkyBatchWindow,
} from './sky-batch-core.ts'

export interface SkyCuaOperation {
  readonly method: string
  readonly params: Record<string, unknown>
}

export type SkyCuaCall = (operation: SkyCuaOperation) => Promise<unknown>

export interface SkyBatchProgramElement {
  readonly id: string
  readonly role: string
  readonly name?: string
  readonly value?: string
  readonly disabled: boolean
  readonly focused: boolean
  readonly valueWritable?: boolean
  readonly selectionWritable?: boolean
  readonly selected?: boolean
  readonly expanded?: boolean
  readonly patterns: readonly string[]
  readonly bounds?: readonly number[]
  readonly helpText?: string
  readonly automationId?: string
  readonly placeholder?: string
  readonly selectedText?: string
  readonly selection?: unknown
  readonly raw: string
  readonly indent: number
}

export interface SkyBatchProgramView {
  readonly target: { readonly app: string; readonly windowId: string }
  readonly elements: readonly SkyBatchProgramElement[]
  readonly lines: readonly string[]
}

export interface SkyBatchProgramTiming {
  readonly now?: () => number
  readonly sleep?: (ms: number) => Promise<void>
  readonly receiptTimeoutMs?: number
  readonly budgetMs?: number
}

export interface SkyBatchProgramRuntime {
  runSkyBatch(plan: unknown, call: SkyCuaCall, options?: SkyBatchProgramTiming): Promise<SkyBatchReceipt>
  parseWindowsTree(tree: string): SkyBatchProgramElement[]
  hasOutsideReceipt(view: SkyBatchProgramView, text: string): boolean
}

/**
 * Self-contained factory. Keep every runtime helper nested here and use only
 * ECMAScript builtins: the Host serializes this function body into cua_run_code.
 */
export function skyBatchProgramFactory(): SkyBatchProgramRuntime {
  const FIELD_LIMIT = 8
  const VALUE_LIMIT = 1024
  const RESULT_LINES = 24
  const RESULT_CHARS = 6000
  const DEFAULT_RECEIPT_TIMEOUT = 3000
  const DEFAULT_BUDGET = 28000
  const EDITABLE_ROLES = new Set(['edit', 'document', 'combobox', 'textbox', 'spinner'])
  const STRING_PROPS = new Set(['placeholder', 'helpText', 'automationId', 'selectedText'])
  const BOOL_PROPS = new Set(['selected', 'expanded', 'valueWritable', 'selectionWritable'])
  const BARE_FLAGS = new Set(['disabled', 'focused'])
  const TREE_LIMIT = 2_000_000

  class FlowFailure extends Error {
    code: string
    details: any
    constructor(code: string, message: string, details: any = {}) {
      super(message)
      this.name = 'SkyFlowFailure'
      this.code = code
      this.details = details
    }
  }

  function isObject(value: any): boolean {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
  }

  function norm(value: any): string {
    return typeof value === 'string' ? value.trim().normalize('NFC') : ''
  }

  function failure(code: string, message: string, details: any = {}): never {
    throw new FlowFailure(code, message, details)
  }

  function decodeQuoted(source: string, start: number): { text: string; next: number } {
    if (source[start] !== '"') failure('TREE_PARSE_UNSUPPORTED', 'Expected a quoted UIA string')
    let i = start + 1
    while (i < source.length) {
      const ch = source[i]
      if (ch === '\\') { i += 2; continue }
      if (ch === '"') {
        const raw = source.slice(start, i + 1)
        let decoded: unknown
        try { decoded = JSON.parse(raw) } catch { failure('TREE_PARSE_UNSUPPORTED', 'Invalid escape in quoted UIA string') }
        if (typeof decoded !== 'string') failure('TREE_PARSE_UNSUPPORTED', 'Quoted UIA field is not a string')
        return { text: decoded, next: i + 1 }
      }
      i++
    }
    return failure('TREE_PARSE_UNSUPPORTED', 'Unterminated quoted UIA string')
  }

  function readJsonArray(source: string, start: number): { value: unknown[]; next: number } {
    if (source[start] !== '[') failure('TREE_PARSE_UNSUPPORTED', 'Expected a UIA array')
    let depth = 0
    let inString = false
    for (let i = start; i < source.length; i++) {
      const ch = source[i]
      if (inString) {
        if (ch === '\\') { i++; continue }
        if (ch === '"') inString = false
        continue
      }
      if (ch === '"') { inString = true; continue }
      if (ch === '[') depth++
      else if (ch === ']') {
        depth--
        if (depth === 0) {
          let value: unknown
          try { value = JSON.parse(source.slice(start, i + 1)) } catch { failure('TREE_PARSE_UNSUPPORTED', 'Invalid UIA array') }
          if (!Array.isArray(value)) failure('TREE_PARSE_UNSUPPORTED', 'UIA field is not an array')
          return { value, next: i + 1 }
        }
      }
    }
    return failure('TREE_PARSE_UNSUPPORTED', 'Unterminated UIA array')
  }

  /**
   * Strict parser calibrated against a real DSH 0.3.0-rc.2 Windows UIA tree:
   *   - [42/7081284] Window "Name" patterns=["Transform", "Window"]
   *     - [42/.../168] ComboBox expanded=false valueWritable=true "Owner" = "Sam" patterns=[...]
   *   - [42/.../2] Document focused selectionWritable=true "Name" = "Text" automationId="..." patterns=[...]
   * Any unknown non-empty line or unknown property rejects the whole tree: a
   * skipped ambiguous control must never make a parent look uniquely addressable.
   */
  function parseWindowsTree(tree: string): SkyBatchProgramElement[] {
    if (typeof tree !== 'string' || tree.length > TREE_LIMIT) failure('TREE_PARSE_UNSUPPORTED', 'UIA tree is missing or exceeds the safe size')
    const lines = tree.split('\n')
    const elements: SkyBatchProgramElement[] = []
    for (let index = 0; index < lines.length; index++) {
      const raw = lines[index]!.endsWith('\r') ? lines[index]!.slice(0, -1) : lines[index]!
      if (!raw.trim()) continue
      const marker = raw.trim()
      if (marker === '[One child could not be read.]' || marker === '[Child list incomplete.]'
        || marker.startsWith('[truncated:') || marker === '[menu contents omitted; includeMenus:true]') {
        failure('TREE_INCOMPLETE', 'UIA tree contains an unreadable, truncated, or omitted subtree')
      }
      const match = /^( *)- \[([^\]\s]+)\] ([A-Za-z][A-Za-z0-9]*)(.*)$/.exec(raw)
      if (!match) failure('TREE_PARSE_UNSUPPORTED', `Unsupported UIA row at line ${index + 1}`)
      const [, indent = '', id = '', role = '', rest = ''] = match
      let p = 0
      let name: string | undefined
      let value: string | undefined
      let hasName = false
      let hasValue = false
      let disabled = false
      let focused = false
      let patterns: string[] = []
      let bounds: number[] | undefined
      const props: Record<string, unknown> = {}
      const seenKeys = new Set<string>()
      while (p < rest.length) {
        if (rest[p] === ' ') { p++; continue }
        if (rest[p] === '=') {
          if (hasValue || rest[p + 1] !== ' ' || rest[p + 2] !== '"') {
            failure('TREE_PARSE_UNSUPPORTED', `Unsupported UIA value at line ${index + 1}`)
          }
          const quoted = decodeQuoted(rest, p + 2)
          value = quoted.text
          hasValue = true
          p = quoted.next
          continue
        }
        if (rest[p] === '"') {
          if (hasName) failure('TREE_PARSE_UNSUPPORTED', `Multiple unkeyed UIA strings at line ${index + 1}`)
          const quoted = decodeQuoted(rest, p)
          name = quoted.text
          hasName = true
          p = quoted.next
          continue
        }
        const word = /^[A-Za-z][A-Za-z0-9]*/.exec(rest.slice(p))
        if (!word) failure('TREE_PARSE_UNSUPPORTED', `Unexpected UIA token at line ${index + 1}`)
        const key = word[0]
        p += key.length
        if (rest[p] === '=') {
          p++
          if (seenKeys.has(key)) failure('TREE_PARSE_UNSUPPORTED', `Duplicate UIA property ${key}`)
          seenKeys.add(key)
          if (STRING_PROPS.has(key)) {
            if (rest[p] !== '"') failure('TREE_PARSE_UNSUPPORTED', `Expected string for UIA ${key}`)
            const quoted = decodeQuoted(rest, p)
            props[key] = quoted.text
            p = quoted.next
          } else if (key === 'patterns') {
            const arr = readJsonArray(rest, p)
            if (!arr.value.every(item => typeof item === 'string')) failure('TREE_PARSE_UNSUPPORTED', 'UIA patterns must be strings')
            patterns = arr.value as string[]
            p = arr.next
          } else if (key === 'bounds') {
            const arr = readJsonArray(rest, p)
            if (arr.value.length !== 4 || !arr.value.every(item => typeof item === 'number' && Number.isFinite(item))) {
              failure('TREE_PARSE_UNSUPPORTED', 'UIA bounds must be four finite numbers')
            }
            bounds = arr.value as number[]
            p = arr.next
          } else if (key === 'selection') {
            if (rest.startsWith('unavailable', p)) {
              props[key] = 'unavailable'
              p += 'unavailable'.length
            } else if (rest[p] === '[') {
              const arr = readJsonArray(rest, p)
              props[key] = arr.value
              p = arr.next
            } else failure('TREE_PARSE_UNSUPPORTED', 'Unsupported UIA selection value')
          } else if (BOOL_PROPS.has(key)) {
            const bool = /^(true|false)/.exec(rest.slice(p))
            if (!bool) failure('TREE_PARSE_UNSUPPORTED', `Expected boolean for UIA ${key}`)
            props[key] = bool[1] === 'true'
            p += bool[1]!.length
          } else {
            failure('TREE_PARSE_UNSUPPORTED', `Unsupported UIA property ${key}`)
          }
        } else if (BARE_FLAGS.has(key)) {
          if (rest[p] !== undefined && rest[p] !== ' ') failure('TREE_PARSE_UNSUPPORTED', `Expected space after UIA flag ${key}`)
          if (key === 'disabled') disabled = true
          else focused = true
        } else {
          failure('TREE_PARSE_UNSUPPORTED', `Unsupported UIA token ${key}`)
        }
      }
      const element: any = {
        id, role, disabled, focused, patterns, raw, indent: indent.length,
        ...(hasName ? { name } : {}),
        ...(hasValue ? { value } : {}),
        ...(bounds === undefined ? {} : { bounds }),
        ...props,
      }
      elements.push(element as SkyBatchProgramElement)
    }
    return elements
  }

  function roleOf(element: any): string {
    return String(element?.role ?? '').toLowerCase()
  }

  function hasOutsideReceipt(view: SkyBatchProgramView, text: string): boolean {
    const needle = norm(text).toLowerCase()
    if (!needle || !view || !Array.isArray(view.elements)) return false
    return view.elements.some((element: any) => {
      if (EDITABLE_ROLES.has(roleOf(element))) return false
      return [element.name, element.value, element.helpText, element.selectedText].some(
        value => typeof value === 'string' && norm(value).toLowerCase().includes(needle),
      )
    })
  }

  function namedElements(view: SkyBatchProgramView, name: string): SkyBatchProgramElement[] {
    const wanted = norm(name)
    return view.elements.filter(element => norm(element.name) === wanted)
  }

  /** Writable fields are resolved among valueWritable=true controls only; static labels cannot shadow them. */
  function resolveField(view: SkyBatchProgramView, name: string): { ok: true; element: any } | { ok: false; code: string; message: string } {
    const named = namedElements(view, name)
    if (named.length === 0) return { ok: false, code: 'TARGET_NOT_FOUND', message: `no control named "${name}"` }
    const writable = named.filter((element: any) => element.valueWritable === true)
    if (writable.length === 0) return { ok: false, code: 'TARGET_NOT_WRITABLE', message: `control "${name}" is not value-writable` }
    const enabled = writable.filter((element: any) => element.disabled !== true)
    if (enabled.length === 0) return { ok: false, code: 'TARGET_DISABLED', message: `control "${name}" is disabled` }
    if (enabled.length > 1) return { ok: false, code: 'TARGET_AMBIGUOUS', message: `${enabled.length} value-writable controls are named "${name}"` }
    return { ok: true, element: enabled[0] }
  }

  function resolveSubmit(view: SkyBatchProgramView, name: string): { ok: true; element: any } | { ok: false; code: string; message: string } {
    const named = namedElements(view, name)
    if (named.length === 0) return { ok: false, code: 'TARGET_NOT_FOUND', message: `no control named "${name}"` }
    const invokable = named.filter((element: any) => element.role === 'Button' && Array.isArray(element.patterns) && element.patterns.includes('Invoke'))
    if (invokable.length === 0) return { ok: false, code: 'TARGET_NOT_INVOKABLE', message: `control "${name}" is not an Invoke-capable Button` }
    const enabled = invokable.filter((element: any) => element.disabled !== true)
    if (enabled.length === 0) return { ok: false, code: 'TARGET_DISABLED', message: `button "${name}" is disabled` }
    if (enabled.length > 1) return { ok: false, code: 'TARGET_AMBIGUOUS', message: `${enabled.length} Invoke-capable Buttons are named "${name}"` }
    return { ok: true, element: enabled[0] }
  }

  function resolveRead(view: SkyBatchProgramView, name: string): any {
    const writable = namedElements(view, name).filter(
      (element: any) => element.valueWritable === true && element.disabled !== true,
    )
    return writable.length === 1 ? writable[0] : undefined
  }

  function validatePlan(plan: any): asserts plan is SkyBatchPlan {
    if (!isObject(plan) || plan.version !== 1 || plan.op !== 'apply' || (plan.mode !== 'preview' && plan.mode !== 'run')
      || typeof plan.app !== 'string' || !plan.app.trim() || plan.app.length > 512 || /[\x00-\x1f\x7f]/.test(plan.app)
      || (plan.windowId !== undefined && (typeof plan.windowId !== 'string' || !plan.windowId.trim() || plan.windowId.length > 128 || /[\x00-\x1f\x7f]/.test(plan.windowId)))
      || !Array.isArray(plan.steps) || plan.steps.length < 1 || plan.steps.length > 12
      || !isObject(plan.limits) || !Number.isInteger(plan.limits.maxElements) || plan.limits.maxElements < 100 || plan.limits.maxElements > 4000
      || !Number.isInteger(plan.limits.maxDepth) || plan.limits.maxDepth < 1 || plan.limits.maxDepth > 48
      || !Array.isArray(plan.readback) || plan.readback.length > FIELD_LIMIT || !plan.readback.every((n: any) => typeof n === 'string' && n.trim() && n.length <= 256)
      || (plan.queryTerms !== undefined && (!Array.isArray(plan.queryTerms) || plan.queryTerms.length < 1 || plan.queryTerms.length > 8
        || !plan.queryTerms.every((term: any) => typeof term === 'string' && term.trim() && term.length <= 256)))) {
      failure('INVALID_PROGRAM_INPUT', 'The official program received a malformed sky_batch plan')
    }
    let fields = 0
    let invokes = 0
    let expects = 0
    for (const step of plan.steps) {
      if (!isObject(step) || typeof step.id !== 'string' || !step.id || step.id.length > 64) failure('INVALID_PROGRAM_INPUT', 'Malformed plan step id')
      if (step.op === 'setValue') {
        fields++
        if (fields > FIELD_LIMIT || !isObject(step.target) || typeof step.target.name !== 'string' || !step.target.name.trim() || step.target.name.length > 256
          || typeof step.value !== 'string' || step.value.length > VALUE_LIMIT || /[\x00-\x1f\x7f\u2028\u2029]/u.test(step.value)) {
          failure('INVALID_PROGRAM_INPUT', 'Malformed setValue step')
        }
      } else if (step.op === 'invoke') {
        invokes++
        if (invokes > 1) failure('INVALID_PROGRAM_INPUT', 'Plan has more than one invoke step')
        if (!isObject(step.target) || typeof step.target.name !== 'string' || !step.target.name.trim() || step.target.name.length > 256) {
          failure('INVALID_PROGRAM_INPUT', 'Malformed invoke step')
        }
      } else if (step.op === 'expect') {
        expects++
        if (expects > 1) failure('INVALID_PROGRAM_INPUT', 'Plan has more than one expect step')
        if (typeof step.text !== 'string' || !step.text.trim() || step.text.length > 256) failure('INVALID_PROGRAM_INPUT', 'Malformed expect step')
      } else {
        failure('INVALID_PROGRAM_INPUT', 'Unsupported plan step operation')
      }
    }
    if (fields < 1) failure('INVALID_PROGRAM_INPUT', 'Plan has no fields')
  }

  function classifyThrown(error: any): { code: string; message: string; aborted: boolean } {
    const message = (error && typeof error.message === 'string' ? error.message : String(error)).slice(0, 500)
    const match = /\b([A-Z][A-Z0-9_]{2,})\b/.exec(message)
    let code = match?.[1] ?? 'OFFICIAL_ERROR'
    const aborted = error?.name === 'AbortError' || /^(NATIVE_CANCELLED|ABORTED)$/.test(code)
    if (aborted) code = 'ABORTED'
    else if (code === 'APP_NOT_FOUND') code = 'APP_UNAVAILABLE'
    else if (code === 'APP_APPROVAL_UNAVAILABLE' || code === 'APP_ACCESS_REQUIRED') code = 'APP_ACCESS_DENIED'
    return { code, message, aborted }
  }

  async function runSkyBatch(planInput: unknown, call: SkyCuaCall, options: SkyBatchProgramTiming = {}): Promise<SkyBatchReceipt> {
    const started = Date.now()
    const now = typeof options.now === 'function' ? options.now : () => Date.now()
    const wallStart = now()
    const sleep = typeof options.sleep === 'function'
      ? options.sleep
      : (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
    const receiptTimeoutMs = Number.isFinite(options.receiptTimeoutMs)
      ? Math.min(Math.max(Number(options.receiptTimeoutMs), 1), 5000) : DEFAULT_RECEIPT_TIMEOUT
    const budgetMs = Number.isFinite(options.budgetMs) ? Math.max(Number(options.budgetMs), 1) : DEFAULT_BUDGET
    const deadline = wallStart + budgetMs
    const metrics: any = {
      reads: 0, dispatched: 0, setValues: 0, invokes: 0, polls: 0, waits: 0, steps: 0, officialCalls: 0, durationMs: 0,
    }
    const completed: SkyBatchCompletedStep[] = []
    let plan: SkyBatchPlan | undefined
    let target: { app: string; windowId: string } | null = null
    let lastView: SkyBatchProgramView | undefined
    let appHandle = ''
    let windowId = ''
    let currentSnapshotId = ''
    let confirmedFields = 0
    let activeStep: SkyBatchStepRef | undefined

    const finalMetrics = (): SkyBatchMetrics => ({
      ...metrics,
      steps: completed.length,
      durationMs: Math.max(0, Math.round(Date.now() - started)),
    })
    const checkBudget = () => { if (now() > deadline) failure('TIMEOUT', 'sky_batch exceeded its program budget') }

    const filterTerms = (): string[] => {
      if (!plan) return []
      if (Array.isArray(plan.queryTerms) && plan.queryTerms.length > 0) return [...plan.queryTerms]
      const terms: string[] = []
      for (const step of plan.steps) {
        const term = step.op === 'expect' ? step.text : step.target?.name
        if (typeof term === 'string' && term.trim() && !terms.some(existing => existing.toLowerCase() === term.toLowerCase())) terms.push(term)
      }
      return terms
    }
    const evidenceFor = (view?: SkyBatchProgramView): { lines: string[]; truncated: boolean } => {
      if (!view || !Array.isArray(view.lines)) return { lines: [], truncated: false }
      const terms = filterTerms().map(term => term.toLowerCase())
      const selected = terms.length === 0 ? [] : view.lines.filter(line => typeof line === 'string' && terms.some(term => line.toLowerCase().includes(term)))
      const lines: string[] = []
      let chars = 0
      let truncated = false
      for (const line of selected) {
        if (lines.length >= RESULT_LINES || chars + line.length > RESULT_CHARS) {
          if (lines.length === 0 && line.length > RESULT_CHARS) {
            lines.push(line.slice(0, RESULT_CHARS))
            chars = RESULT_CHARS
          }
          truncated = true
          break
        }
        lines.push(line)
        chars += line.length
      }
      return { lines, truncated }
    }
    const collectReadback = (view: SkyBatchProgramView): SkyBatchReadback[] | undefined => {
      if (!plan || plan.readback.length === 0) return undefined
      return plan.readback.map(name => {
        const element = resolveRead(view, name)
        return element === undefined ? { name, found: false } : { name, value: String(element.value ?? '') }
      })
    }
    const finish = (status: string, ok: boolean, view: SkyBatchProgramView, matched: boolean): any => {
      const readback = collectReadback(view)
      return {
        ok, status, planVersion: 1, mode: plan!.mode, matched,
        changed: confirmedFields,
        target,
        completed: [...completed],
        ...(readback === undefined ? {} : { readback }),
        evidence: evidenceFor(view),
        metrics: finalMetrics(),
      }
    }
    const stop = (code: string, message: string, step?: SkyBatchStepRef): any => {
      const error: SkyBatchError = {
        code,
        message: String(message).slice(0, 500),
        ...(step === undefined ? {} : { step }),
        dispatched: metrics.dispatched,
        mayHaveSideEffects: metrics.dispatched > 0,
        retry: 'reobserve',
      }
      return {
        ok: false, status: 'stopped', planVersion: 1, mode: plan?.mode ?? 'preview', matched: false,
        changed: confirmedFields, target, completed: [...completed], evidence: evidenceFor(lastView),
        error, metrics: finalMetrics(),
      }
    }
    const aborted = (code: string, message: string): any => {
      const error: SkyBatchError = {
        code, message: String(message).slice(0, 500), dispatched: metrics.dispatched,
        mayHaveSideEffects: metrics.dispatched > 0, retry: 'reobserve',
      }
      return {
        ok: false, status: 'aborted', planVersion: 1, mode: plan?.mode ?? 'preview', matched: false,
        changed: confirmedFields, target, completed: [...completed], evidence: evidenceFor(lastView),
        error, metrics: finalMetrics(),
      }
    }
    const stepRef = (step: any): SkyBatchStepRef => ({
      id: step.id, op: step.op, name: step.op === 'expect' ? step.text : step.target.name,
    })
    const cua = async (method: string, params: Record<string, unknown> = {}): Promise<any> => {
      metrics.officialCalls++
      checkBudget()
      return await call({ method, params })
    }

    try {
      validatePlan(planInput)
      plan = planInput
      if (typeof call !== 'function') failure('INVALID_PROGRAM_INPUT', 'Program has no official CUA dispatcher')
      const caps = await cua('getCapabilities', {})
      if (!isObject(caps) || typeof caps.sessionLocked !== 'boolean' && caps.sessionLocked !== null) {
        failure('OFFICIAL_RESPONSE_INVALID', 'getCapabilities returned an unexpected shape')
      }
      if (caps.sessionLocked !== false) return stop('SESSION_LOCKED', 'Desktop session is locked or cannot be verified')
      if (Array.isArray(caps.methods) && !['getState', 'setValue', 'invoke'].every(method => caps.methods.includes(method))) {
        return stop('UNSUPPORTED_CAPABILITY', 'Official CUA does not advertise getState/setValue/invoke on this platform')
      }
      const app = await cua('getApp', { selector: plan.app })
      if (!isObject(app) || typeof app.appHandle !== 'string' || !app.appHandle) failure('OFFICIAL_RESPONSE_INVALID', 'getApp returned no appHandle')
      appHandle = app.appHandle
      const appName = typeof app.name === 'string' && app.name ? app.name : plan.app
      windowId = plan.windowId ?? ''
      if (!windowId) {
        const wins = await cua('listWindows', { appHandle })
        if (!Array.isArray(wins)) failure('OFFICIAL_RESPONSE_INVALID', 'listWindows returned an unexpected shape')
        const visible = wins.filter((win: any) => win && typeof win === 'object' && win.isOnScreen === true)
        if (visible.length !== 1) {
          const windows: SkyBatchWindow[] = wins.slice(0, 20).map((win: any) => ({
            windowId: String(win?.windowId ?? ''),
            ...(typeof win?.title === 'string' ? { title: win.title } : {}),
            ...(typeof win?.isOnScreen === 'boolean' ? { isOnScreen: win.isOnScreen } : {}),
          })).filter((win: SkyBatchWindow) => win.windowId)
          const error: SkyBatchError = {
            code: 'NEEDS_WINDOW',
            message: visible.length === 0 ? 'No on-screen window found for this app; omit nothing and inspect windows first'
              : `${visible.length} on-screen windows found; pass the exact windowId`,
            dispatched: 0, mayHaveSideEffects: false, retry: 'reobserve',
          }
          return {
            ok: false, status: 'needs_window', planVersion: 1, mode: plan.mode, matched: false, changed: 0,
            target: null, completed: [], evidence: { lines: [], truncated: false }, windows, error, metrics: finalMetrics(),
          } as SkyBatchReceipt
        }
        if (typeof visible[0].windowId !== 'string' || !visible[0].windowId) failure('OFFICIAL_RESPONSE_INVALID', 'Selected window has no windowId')
        windowId = visible[0].windowId
      }
      target = { app: appName, windowId }

      const snapshot = async (): Promise<SkyBatchProgramView> => {
        const state = await cua('getState', {
          appHandle, windowId, maxElements: plan!.limits.maxElements, maxDepth: plan!.limits.maxDepth,
        })
        if (!isObject(state) || typeof state.tree !== 'string' || typeof state.snapshotId !== 'string' || !state.snapshotId) {
          failure('OFFICIAL_RESPONSE_INVALID', 'getState returned no tree/snapshotId')
        }
        if (state.truncated !== false || state.hasUnreadableElements === true) {
          failure('TREE_INCOMPLETE', 'UIA tree is truncated or has unreadable elements')
        }
        const elements = parseWindowsTree(state.tree)
        currentSnapshotId = state.snapshotId
        lastView = { target: { app: appName, windowId }, elements, lines: state.tree.split('\n') }
        metrics.reads++
        return lastView
      }

      let view = await snapshot()
      const expectStep = plan.steps.find(step => step.op === 'expect')
      if (expectStep?.op === 'expect' && typeof expectStep.text === 'string' && hasOutsideReceipt(view, expectStep.text)) {
        return stop('RECEIPT_ALREADY_VISIBLE', 'The requested receipt is already visible before any input; choose independent evidence or use preview')
      }

      if (plan.mode === 'preview') {
        let wouldChange = 0
        for (const step of plan.steps) {
          activeStep = stepRef(step)
          if (step.op === 'setValue') {
            const found = resolveField(view, step.target!.name)
            if (!found.ok) return stop(found.code, found.message, stepRef(step))
            const same = String(found.element.value ?? '') === step.value
            if (!same) wouldChange++
            completed.push({ id: step.id, op: step.op, name: step.target!.name, outcome: same ? 'already_equal' : 'would_set' })
          } else if (step.op === 'invoke') {
            if (wouldChange === 0) completed.push({ id: step.id, op: step.op, name: step.target!.name, outcome: 'not_needed' })
            else {
              const found = resolveSubmit(view, step.target!.name)
              if (!found.ok) return stop(found.code, found.message, stepRef(step))
              completed.push({ id: step.id, op: step.op, name: step.target!.name, outcome: 'would_invoke' })
            }
          } else {
            completed.push({ id: step.id, op: step.op, name: step.text!, outcome: wouldChange === 0 ? 'not_needed' : 'would_expect' })
          }
        }
        return finish('preview', true, view, false) as SkyBatchReceipt
      }

      for (const step of plan.steps) {
        activeStep = stepRef(step)
        checkBudget()
        if (step.op === 'setValue') {
          const name = step.target!.name
          const found = resolveField(view, name)
          if (!found.ok) return stop(found.code, found.message, stepRef(step))
          if (String(found.element.value ?? '') === step.value) {
            completed.push({ id: step.id, op: step.op, name, outcome: 'already_equal' })
            continue
          }
          const response = await cua('setValue', {
            appHandle, windowId, snapshotId: currentSnapshotId, elementId: found.element.id, value: step.value,
          })
          if (!isObject(response) || typeof response.dispatched !== 'boolean') {
            failure('OFFICIAL_RESPONSE_INVALID', 'setValue returned an unexpected shape')
          }
          if (response.dispatched !== true) return stop('NOT_DISPATCHED', `setValue was not dispatched for "${name}"`, stepRef(step))
          metrics.dispatched++
          metrics.setValues++
          view = await snapshot()
          const verified = resolveField(view, name)
          if (!verified.ok) return stop('VALUE_UNVERIFIED', `Could not resolve "${name}" after writing (${verified.code})`, stepRef(step))
          if (String(verified.element.value ?? '') !== step.value) {
            return stop('VALUE_MISMATCH', `Readback for "${name}" did not equal the requested value`, stepRef(step))
          }
          confirmedFields++
          completed.push({ id: step.id, op: step.op, name, outcome: 'set' })
        } else if (step.op === 'invoke') {
          const name = step.target!.name
          if (confirmedFields === 0) {
            completed.push({ id: step.id, op: step.op, name, outcome: 'not_needed' })
            continue
          }
          const found = resolveSubmit(view, name)
          if (!found.ok) return stop(found.code, found.message, stepRef(step))
          const response = await cua('invoke', {
            appHandle, windowId, snapshotId: currentSnapshotId, elementId: found.element.id,
          })
          if (!isObject(response) || typeof response.dispatched !== 'boolean') {
            failure('OFFICIAL_RESPONSE_INVALID', 'invoke returned an unexpected shape')
          }
          if (response.dispatched !== true) return stop('NOT_DISPATCHED', `invoke was not dispatched for "${name}"`, stepRef(step))
          metrics.dispatched++
          metrics.invokes++
          view = await snapshot()
          completed.push({ id: step.id, op: step.op, name, outcome: 'invoked' })
        } else if (step.op === 'expect') {
          const text = step.text!
          if (confirmedFields === 0) {
            completed.push({ id: step.id, op: step.op, name: text, outcome: 'not_needed' })
            continue
          }
          if (hasOutsideReceipt(view, text)) {
            completed.push({ id: step.id, op: step.op, name: text, outcome: 'matched' })
            continue
          }
          const receiptDeadline = now() + receiptTimeoutMs
          let pause = 50
          let matched = false
          for (;;) {
            checkBudget()
            const remaining = receiptDeadline - now()
            if (remaining <= 0) break
            await sleep(Math.min(pause, remaining))
            metrics.waits++
            checkBudget()
            view = await snapshot()
            metrics.polls++
            checkBudget()
            if (hasOutsideReceipt(view, text)) { matched = true; break }
            pause = Math.min(Math.ceil(pause * 1.6), 300)
          }
          if (!matched) return stop('RECEIPT_TIMEOUT', `Receipt "${text}" did not appear outside editable controls within ${receiptTimeoutMs} ms`, stepRef(step))
          completed.push({ id: step.id, op: step.op, name: text, outcome: 'matched' })
        }
      }

      if (confirmedFields === 0) return finish('noop', true, view, false) as SkyBatchReceipt
      const status = plan.steps.some(step => step.op === 'expect') ? 'matched' : 'dispatched'
      return finish(status, true, view, status === 'matched') as SkyBatchReceipt
    } catch (error) {
      if (error instanceof FlowFailure) {
        return stop(error.code, error.message, error.details?.step ?? activeStep)
      }
      const classified = classifyThrown(error)
      return classified.aborted ? aborted(classified.code, classified.message) : stop(classified.code, classified.message)
    }
  }

  return { runSkyBatch, parseWindowsTree, hasOutsideReceipt }
}

export type { SkyBatchPlan }
