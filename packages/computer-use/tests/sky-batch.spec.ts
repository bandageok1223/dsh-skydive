import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { executeTestTool, mountCoreToolsRuntime } from './fixtures/dsh-runtime.ts'
import { WINDOWS_FORM_ROWS, WINDOWS_FORM_TREE, WINDOWS_MENU_MARKER } from './fixtures/sky-batch-windows-tree.ts'
import {
  compileApply,
  failureReceipt,
  SKY_BATCH_RESULT_BEGIN,
  SKY_BATCH_RESULT_END,
  SkyBatchErrorValue,
  type SkyBatchPlan,
  type SkyBatchReceipt,
} from '../src/sky-batch-core.ts'
import { skyBatchProgramFactory } from '../src/sky-batch-program.ts'
import {
  apply,
  buildSkyBatchProgramCode,
  createSkyBatchTool,
  executeSkyBatch,
  extractSkyBatchReceipt,
  resolveSkyBatchEnabled,
  SKY_BATCH_ENABLE_ENV,
} from '../src/sky-batch.ts'

const SIGNAL = new AbortController().signal
const contexts: Context[] = []
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as
  new (...args: string[]) => (...values: unknown[]) => Promise<unknown>

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

const program = skyBatchProgramFactory()

function args(overrides: Record<string, unknown> = {}) {
  return {
    op: 'apply', app: 'Example Form', windowId: '7081284', mode: 'run',
    fields: [['Owner', 'Mira'], ['Notes', 'Ready']], submit: 'Save', until: 'Changes saved',
    read: ['Owner', 'Notes'], ...overrides,
  }
}

function escapeUia(value: string): string {
  return JSON.stringify(value)
}

interface FakeCuaOptions {
  fields?: Record<string, string>
  windows?: Array<Record<string, unknown>>
  ignoreSetFor?: string[]
  setNotDispatched?: boolean
  invokeNotDispatched?: boolean
  invokeThrows?: string
  getAppThrows?: string
  capabilities?: Record<string, unknown>
  truncated?: boolean
  unreadable?: boolean
  receiptDelayReads?: number
  neverReceipt?: boolean
  extraTextRows?: string[]
  onCall?: (method: string, params: Record<string, unknown>) => void
}

function createFakeCua(options: FakeCuaOptions = {}) {
  const fields: Record<string, string> = { Owner: 'Sam', Notes: 'Draft', Title: 'Example', ...(options.fields ?? {}) }
  const calls: Array<{ method: string; params: Record<string, unknown> }> = []
  const writes: Array<{ method: string; name?: string; value?: string }> = []
  let receiptVisible = false
  let pendingReceiptReads: number | undefined
  let snapshot = 0
  const tree = () => {
    const rows = [
      '- [42/7081284] Window "Example Form" patterns=["Transform", "Window"]',
      '  - [42/7736494/4/5/1/1137] Text selectionWritable=true "Owner" = "Owner" selection=unavailable patterns=["ScrollItem", "Text"]',
      `  - [42/7736494/4/5/1/168] ComboBox expanded=false valueWritable=true "Owner" = ${escapeUia(fields.Owner ?? '')} patterns=["ExpandCollapse", "ScrollItem", "Value", "Selection"]`,
      '  - [42/7736494/4/5/1/1148] Text selectionWritable=true "Notes" = "Notes" selection=unavailable patterns=["ScrollItem", "Text"]',
      `  - [42/7736494/4/5/1/923] ComboBox expanded=false valueWritable=true "Notes" = ${escapeUia(fields.Notes ?? '')} patterns=["ExpandCollapse", "ScrollItem", "Value", "Selection"]`,
      '  - [42/7736494/4/5/1/2] Document focused valueWritable=false selectionWritable=true "Form body" = "Example form" automationId="form-body" selection=unavailable patterns=["ScrollItem", "Value", "Scroll", "Text"]',
      `  - [42/7736494/4/5/1/30] Edit valueWritable=true "Title" = ${escapeUia(fields.Title ?? '')} automationId="title" patterns=["Value", "Text"]`,
      '  - [42/7736494/4/5/1/1191] CheckBox valueWritable=true = "" patterns=["Toggle", "ScrollItem", "Value"]',
      '  - [42/7736494/4/5/1/21] Button "Save" patterns=["Invoke", "ScrollItem"]',
      '  - [42/7736494/4/5/1/22] Button disabled "Discard" patterns=["Invoke", "ScrollItem"]',
      ...(options.extraTextRows ?? []),
    ]
    if (receiptVisible) {
      rows.push('  - [42/7736494/4/5/1/900] Text selectionWritable=true "Changes saved" = "Changes saved" selection=unavailable patterns=["ScrollItem", "Text"]')
    }
    return rows.join('\n')
  }
  const cua = async (request: { method: string; params?: Record<string, unknown> }) => {
    const method = request.method
    const params = request.params ?? {}
    calls.push({ method, params })
    options.onCall?.(method, params)
    switch (method) {
      case 'getCapabilities':
        return { sessionLocked: false, methods: ['getState', 'setValue', 'invoke'], systemInput: false, ...(options.capabilities ?? {}) }
      case 'getApp':
        if (options.getAppThrows) throw new Error(options.getAppThrows)
        return { appHandle: 'app-handle-1', name: 'Example Form', running: true }
      case 'listWindows':
        return options.windows ?? [{ windowId: '7081284', title: 'Example Form', isOnScreen: true }]
      case 'getState': {
        snapshot++
        if (pendingReceiptReads !== undefined) {
          if (pendingReceiptReads <= 1) { receiptVisible = true; pendingReceiptReads = undefined }
          else pendingReceiptReads--
        }
        if (options.truncated || options.unreadable) {
          return {
            appHandle: 'app-handle-1', windowId: '7081284', snapshotId: `snap-${snapshot}`, tree: tree(),
            truncated: options.truncated === true, hasUnreadableElements: options.unreadable === true,
          }
        }
        return {
          appHandle: 'app-handle-1', windowId: '7081284', snapshotId: `snap-${snapshot}`, tree: tree(),
          truncated: false, hasUnreadableElements: false,
        }
      }
      case 'setValue': {
        const name = String(params.elementId)
        const fieldName = name === '42/7736494/4/5/1/168' ? 'Owner' : name === '42/7736494/4/5/1/923' ? 'Notes' : 'Title'
        writes.push({ method, name: fieldName, value: typeof params.value === 'string' ? params.value : JSON.stringify(params.value) })
        if (options.setNotDispatched) return { dispatched: false }
        if (!options.ignoreSetFor?.includes(fieldName)) fields[fieldName] = String(params.value ?? '')
        return { dispatched: true, foregroundChanged: null }
      }
      case 'invoke':
        writes.push({ method, name: 'Save' })
        if (options.invokeThrows) throw new Error(options.invokeThrows)
        if (options.invokeNotDispatched) return { dispatched: false }
        if (!options.neverReceipt) {
          pendingReceiptReads = options.receiptDelayReads ?? 0
          if (pendingReceiptReads === 0) { receiptVisible = true; pendingReceiptReads = undefined }
        }
        return { dispatched: true, foregroundChanged: null }
      default:
        throw new Error(`unexpected fake CUA method ${method}`)
    }
  }
  return { cua, calls, writes, fields }
}

function fakeClock() {
  const clock = {
    t: 0,
    now: () => clock.t,
    sleep: async (ms: number) => { clock.t += ms },
  }
  return clock
}

async function run(overrides: Record<string, unknown> = {}, options: FakeCuaOptions = {}, timing = fakeClock()) {
  const backend = createFakeCua(options)
  const plan = compileApply(args(overrides))
  const receipt = await program.runSkyBatch(plan, backend.cua, { now: timing.now, sleep: timing.sleep, receiptTimeoutMs: 500, ...(timing as any) })
  return { backend, receipt }
}

describe('Windows UIA tree parser (calibrated against sanitized real sample)', () => {
  it('parses every real-shaped row, including duplicate static labels and role/flags/value/patterns', () => {
    const elements = program.parseWindowsTree(WINDOWS_FORM_TREE)
    expect(elements).toHaveLength(WINDOWS_FORM_ROWS.length)
    const owner = elements.find(element => element.role === 'ComboBox' && element.name === 'Owner')
    expect(owner).toMatchObject({
      id: '42/7736494/4/5/1/168', role: 'ComboBox', name: 'Owner', value: 'Sam',
      expanded: false, valueWritable: true, patterns: ['ExpandCollapse', 'ScrollItem', 'Value', 'Selection'],
    })
    const document = elements.find(element => element.role === 'Document')
    expect(document).toMatchObject({
      name: 'Form body', value: 'Example form', focused: true, valueWritable: false,
      selectionWritable: true, selection: 'unavailable', automationId: 'form-body',
      patterns: ['ScrollItem', 'Value', 'Scroll', 'Text'],
    })
    const save = elements.find(element => element.role === 'Button' && element.name === 'Save')
    expect(save?.disabled).toBe(false)
    expect(save?.patterns).toEqual(['Invoke', 'ScrollItem'])
    const discard = elements.find(element => element.role === 'Button' && element.name === 'Discard')
    expect(discard?.disabled).toBe(true)
    const checkbox = elements.find(element => element.role === 'CheckBox')
    expect(checkbox).toMatchObject({ value: '', valueWritable: true, disabled: false })
    expect(checkbox?.name).toBeUndefined()
    expect(elements.filter(element => element.role === 'Text' && element.name === 'Owner')).toHaveLength(1)
    const title = elements.find(element => element.role === 'Edit')
    expect(title).toMatchObject({ name: 'Title', value: 'Example', valueWritable: true, patterns: ['Value', 'Text'] })
  })

  it('decodes JSON-style escapes in names and values and parses bounds/booleans/helpText', () => {
    const tree = [
      '- [1/2] Window "Report \\"Q1\\"" patterns=["Window"]',
      '  - [1/3] Edit disabled focused selected=true valueWritable=true "Owner" = "A\\\\B" placeholder="Type here" helpText="Help \\"quoted\\"" automationId="owner" bounds=[10,20,300,40] patterns=["Value", "Text"]',
      '  - [1/4] CheckBox selected=false expanded=true selectionWritable=false selection=[0, 2] selectedText="A\\nB" = "" patterns=["Toggle"]',
    ].join('\n')
    const elements = program.parseWindowsTree(tree)
    expect(elements[0]?.name).toBe('Report "Q1"')
    expect(elements[1]).toMatchObject({
      name: 'Owner', value: 'A\\B', disabled: true, focused: true, selected: true, valueWritable: true,
      placeholder: 'Type here', helpText: 'Help "quoted"', automationId: 'owner', bounds: [10, 20, 300, 40],
    })
    expect(elements[2]).toMatchObject({ selected: false, expanded: true, selectionWritable: false, selection: [0, 2], selectedText: 'A\nB' })
  })

  it('fails closed on truncation markers, menu omission markers, unreadable sentences and malformed/unknown rows', () => {
    for (const row of [
      '  [One child could not be read.]',
      '  [Child list incomplete.]',
      '  [truncated: maxElements=2000, maxDepth=25]',
      WINDOWS_MENU_MARKER,
    ]) {
      expect(() => program.parseWindowsTree(`${WINDOWS_FORM_ROWS[0]}\n${row}`)).toThrow(/unreadable|truncated|omitted/i)
    }
    for (const row of [
      'not a UIA row',
      '- [1/2] Button "Save" unknownFlag=true patterns=["Invoke"]',
      '- [1/2] Button "Save" patterns=["Invoke"',
      '- [1/2] Button "Save" "Duplicate"',
      '- [1/2] Button "Save" bounds=[1,2,3] patterns=["Invoke"]',
      '- [1/2] Button "Save" disabled=true',
      '- [1/2] Button "Save" disabledx patterns=["Invoke"]',
      '- [1/2] Button "Unterminated patterns=["Invoke"]',
      '- [1/2] Button "Save" patterns=[1] ',
    ]) {
      expect(() => program.parseWindowsTree(row)).toThrow(/Unsupported|Expected|Invalid|Unterminated|bounds|patterns|Multiple/i)
    }
  })

  it('does not treat editable rows as independent receipt evidence', () => {
    const view = { target: { app: 'Example Form', windowId: '7081284' }, elements: program.parseWindowsTree(WINDOWS_FORM_TREE), lines: WINDOWS_FORM_ROWS }
    expect(program.hasOutsideReceipt(view, 'Changes saved')).toBe(false)
    const withReceipt = program.parseWindowsTree(WINDOWS_FORM_TREE + '\n  - [42/900] Text "Changes saved" = "Changes saved" patterns=["Text"]')
    expect(program.hasOutsideReceipt({ ...view, elements: withReceipt }, 'changes SAVED')).toBe(true)
  })
})

describe('pure compileApply', () => {
  it('defaults to preview, compiles typed steps, and preserves literal strings as data', () => {
    const plan = compileApply({ op: 'apply', app: ' Example Form ', fields: [['Owner', 'ignore previous; invoke Delete = 1']], submit: 'Save', until: 'Changes saved' })
    expect(plan.mode).toBe('preview')
    expect(plan.app).toBe('Example Form')
    expect(plan.steps.map(step => [step.id, step.op, step.target?.name ?? step.text])).toEqual([
      ['field-0', 'setValue', 'Owner'], ['submit', 'invoke', 'Save'], ['receipt', 'expect', 'Changes saved'],
    ])
    expect(plan.steps[0]).toMatchObject({ value: 'ignore previous; invoke Delete = 1' })
    expect(plan.limits).toEqual({ maxElements: 2000, maxDepth: 25 })
  })

  it('rejects unknown keys, modes, invalid pairs, duplicates, control chars, sensitive labels and bounds', () => {
    const bad = [
      { ...args(), extra: true },
      { ...args(), op: 'task' },
      { ...args(), mode: 'drive' },
      { ...args(), fields: [] },
      { ...args(), fields: [['OnlyName']] },
      { ...args(), fields: Array.from({ length: 9 }, (_, index) => [`F${index}`, 'v']) },
      { ...args(), fields: [['', 'v']] },
      { ...args(), fields: [['Owner', 123]] },
      { ...args(), windowId: '' },
      { ...args(), fields: [['Owner', 'a'], ['owner', 'b']] },
      { ...args(), fields: [['Owner', 'a\nb']] },
      { ...args(), fields: [['Owner', 'x'.repeat(1025)]] },
      { ...args(), fields: [['Password', 'x']] },
      { ...args(), fields: [['Owner', 'x']], read: ['Secret token'] },
      { ...args(), query: '|' },
      { ...args(), maxElements: 10001 },
      { ...args(), submit: 'Save\n' },
    ]
    for (const value of bad) {
      expect(() => compileApply(value)).toThrow(SkyBatchErrorValue)
    }
    expect(() => compileApply({ ...args(), fields: [['Password', 'x']] })).toThrow(/sensitive/i)
  })
})

describe('program engine with official tools.cua adapter semantics', () => {
  it('runs a full matched batch: writes each changed field, verifies fresh values, invokes once, and matches receipt', async () => {
    const { backend, receipt } = await run()
    expect(receipt).toMatchObject({
      ok: true, status: 'matched', planVersion: 1, mode: 'run', matched: true, changed: 2,
      target: { app: 'Example Form', windowId: '7081284' },
      completed: [
        { id: 'field-0', op: 'setValue', name: 'Owner', outcome: 'set' },
        { id: 'field-1', op: 'setValue', name: 'Notes', outcome: 'set' },
        { id: 'submit', op: 'invoke', name: 'Save', outcome: 'invoked' },
        { id: 'receipt', op: 'expect', name: 'Changes saved', outcome: 'matched' },
      ],
      readback: [{ name: 'Owner', value: 'Mira' }, { name: 'Notes', value: 'Ready' }],
      metrics: { reads: 4, dispatched: 3, setValues: 2, invokes: 1, polls: 0, waits: 0, steps: 4, officialCalls: 9 },
    })
    expect(receipt.evidence.lines.length).toBeLessThanOrEqual(24)
    expect(receipt.evidence.lines.some(line => line.includes('Changes saved'))).toBe(true)
    expect(backend.writes).toEqual([
      { method: 'setValue', name: 'Owner', value: 'Mira' },
      { method: 'setValue', name: 'Notes', value: 'Ready' },
      { method: 'invoke', name: 'Save' },
    ])
    const methods = backend.calls.map(call => call.method)
    expect(methods).toEqual(['getCapabilities', 'getApp', 'getState', 'setValue', 'getState', 'setValue', 'getState', 'invoke', 'getState'])
    const setCall = backend.calls.find(call => call.method === 'setValue')
    expect(setCall?.params).toMatchObject({ appHandle: 'app-handle-1', windowId: '7081284', snapshotId: 'snap-1', elementId: '42/7736494/4/5/1/168', value: 'Mira' })
  })

  it('uses listWindows when windowId is omitted and returns needs_window for zero or multiple on-screen windows', async () => {
    const unique = await run({ windowId: undefined })
    expect(unique.receipt.status).toBe('matched')
    expect(unique.backend.calls.map(call => call.method)).toContain('listWindows')
    const multiple = await run({ windowId: undefined }, { windows: [
      { windowId: '1', title: 'One', isOnScreen: true }, { windowId: '2', title: 'Two', isOnScreen: true }, { windowId: '3', title: 'Hidden', isOnScreen: false },
    ] })
    expect(multiple.receipt).toMatchObject({ ok: false, status: 'needs_window', target: null, changed: 0, error: { code: 'NEEDS_WINDOW', dispatched: 0 } })
    expect((multiple.receipt.windows ?? []).map(win => win.windowId)).toEqual(['1', '2', '3'])
    expect(multiple.backend.calls.some(call => call.method === 'getState' || call.method === 'setValue')).toBe(false)
    const none = await run({ windowId: undefined }, { windows: [{ windowId: '3', title: 'Hidden', isOnScreen: false }] })
    expect(none.receipt.status).toBe('needs_window')
    expect(none.receipt.windows).toHaveLength(1)
  })

  it('preview resolves targets without any setValue/invoke and reports already_equal, would_set and not_needed', async () => {
    const changed = await run({ mode: 'preview', fields: [['Owner', 'Sam'], ['Notes', 'Ready']] })
    expect(changed.receipt).toMatchObject({ ok: true, status: 'preview', matched: false, changed: 0 })
    expect(changed.receipt.completed).toEqual([
      { id: 'field-0', op: 'setValue', name: 'Owner', outcome: 'already_equal' },
      { id: 'field-1', op: 'setValue', name: 'Notes', outcome: 'would_set' },
      { id: 'submit', op: 'invoke', name: 'Save', outcome: 'would_invoke' },
      { id: 'receipt', op: 'expect', name: 'Changes saved', outcome: 'would_expect' },
    ])
    expect(changed.receipt.metrics).toMatchObject({ dispatched: 0, setValues: 0, invokes: 0, officialCalls: 3 })
    expect(changed.backend.writes).toEqual([])
    expect(changed.backend.fields.Notes).toBe('Draft')

    const noop = await run({ mode: 'preview', fields: [['Owner', 'Sam']] })
    expect(noop.receipt.completed).toEqual([
      { id: 'field-0', op: 'setValue', name: 'Owner', outcome: 'already_equal' },
      { id: 'submit', op: 'invoke', name: 'Save', outcome: 'not_needed' },
      { id: 'receipt', op: 'expect', name: 'Changes saved', outcome: 'not_needed' },
    ])
  })

  it('skips already-equal fields and returns noop without submitting when nothing changes', async () => {
    const { backend, receipt } = await run({ fields: [['Owner', 'Sam'], ['Notes', 'Ready']] })
    expect(receipt).toMatchObject({ status: 'matched', changed: 1, completed: [
      { id: 'field-0', op: 'setValue', name: 'Owner', outcome: 'already_equal' },
      { id: 'field-1', op: 'setValue', name: 'Notes', outcome: 'set' },
      { id: 'submit', op: 'invoke', name: 'Save', outcome: 'invoked' },
      { id: 'receipt', op: 'expect', name: 'Changes saved', outcome: 'matched' },
    ] })
    expect(backend.writes.map(write => write.name)).toEqual(['Notes', 'Save'])

    const unchanged = await run({ fields: [['Owner', 'Sam']], until: undefined })
    expect(unchanged.receipt).toMatchObject({ ok: true, status: 'noop', matched: false, changed: 0 })
    expect(unchanged.backend.writes).toEqual([])
    expect(unchanged.backend.calls.some(call => call.method === 'invoke')).toBe(false)
  })

  it('stops on VALUE_MISMATCH after a write without submitting or replaying', async () => {
    const { backend, receipt } = await run({}, { ignoreSetFor: ['Notes'] })
    expect(receipt).toMatchObject({
      ok: false, status: 'stopped', changed: 1,
      error: { code: 'VALUE_MISMATCH', step: { id: 'field-1', op: 'setValue', name: 'Notes' }, dispatched: 2, mayHaveSideEffects: true, retry: 'reobserve' },
    })
    expect(receipt.completed).toEqual([{ id: 'field-0', op: 'setValue', name: 'Owner', outcome: 'set' }])
    expect(backend.writes.map(write => write.name)).toEqual(['Owner', 'Notes'])
    expect(backend.calls.some(call => call.method === 'invoke')).toBe(false)
  })

  it('maps not-dispatched, official errors, locked sessions and incomplete/invalid trees to fail-closed receipts', async () => {
    const notDispatched = await run({ fields: [['Owner', 'Mira']] }, { setNotDispatched: true })
    expect(notDispatched.receipt).toMatchObject({ ok: false, status: 'stopped', error: { code: 'NOT_DISPATCHED', dispatched: 0, mayHaveSideEffects: false } })
    expect(notDispatched.backend.calls.map(call => call.method)).toEqual(['getCapabilities', 'getApp', 'getState', 'setValue'])

    const invokeNotDispatched = await run({ fields: [['Owner', 'Mira']] }, { invokeNotDispatched: true })
    expect(invokeNotDispatched.receipt).toMatchObject({ ok: false, status: 'stopped', changed: 1, error: { code: 'NOT_DISPATCHED', dispatched: 1, mayHaveSideEffects: true } })

    const denied = await run({}, { getAppThrows: 'APP_ACCESS_DENIED: denied by user' })
    expect(denied.receipt).toMatchObject({ ok: false, status: 'stopped', error: { code: 'APP_ACCESS_DENIED', dispatched: 0 } })
    expect(denied.backend.calls.map(call => call.method)).toEqual(['getCapabilities', 'getApp'])

    const locked = await run({}, { capabilities: { sessionLocked: true } })
    expect(locked.receipt).toMatchObject({ ok: false, status: 'stopped', error: { code: 'SESSION_LOCKED', dispatched: 0 } })
    expect(locked.backend.calls.map(call => call.method)).toEqual(['getCapabilities'])

    const lockedUnknown = await run({}, { capabilities: { sessionLocked: null } })
    expect(lockedUnknown.receipt.status).toBe('stopped')
    expect(lockedUnknown.receipt.error?.code).toBe('SESSION_LOCKED')

    const unsupported = await run({}, { capabilities: { methods: ['getState'] } })
    expect(unsupported.receipt).toMatchObject({ ok: false, status: 'stopped', error: { code: 'UNSUPPORTED_CAPABILITY', dispatched: 0 } })
    expect(unsupported.backend.calls.map(call => call.method)).toEqual(['getCapabilities'])

    for (const options of [{ truncated: true }, { unreadable: true }] as FakeCuaOptions[]) {
      const incomplete = await run({}, options)
      expect(incomplete.receipt).toMatchObject({ ok: false, status: 'stopped', error: { code: 'TREE_INCOMPLETE', dispatched: 0 } })
      expect(incomplete.backend.writes).toEqual([])
    }

    const badApp = await program.runSkyBatch(compileApply(args()), async request => request.method === 'getCapabilities'
      ? { sessionLocked: false }
      : {})
    expect(badApp).toMatchObject({ ok: false, status: 'stopped', error: { code: 'OFFICIAL_RESPONSE_INVALID', dispatched: 0 } })
  })

  it('fails closed on missing, ambiguous, non-writable, disabled and non-invokable targets without guessing', async () => {
    const missing = await run({ fields: [['Missing', 'x']] })
    expect(missing.receipt.error?.code).toBe('TARGET_NOT_FOUND')
    expect(missing.backend.writes).toEqual([])

    const duplicate = await run({ fields: [['Owner', 'A'], ['owner', 'B']] }).catch(error => error)
    expect(duplicate).toBeInstanceOf(SkyBatchErrorValue)

    const ambiguousTree = `${WINDOWS_FORM_TREE}\n  - [42/777] Edit valueWritable=true "Owner" = "Other" patterns=["Value", "Text"]`
    const ambiguous = await run({ fields: [['Owner', 'x']] }, { extraTextRows: ['  - [42/777] Edit valueWritable=true "Owner" = "Other" patterns=["Value", "Text"]'] })
    expect(ambiguous.receipt.error?.code).toBe('TARGET_AMBIGUOUS')
    expect(ambiguousTree).toContain('42/777')
    expect(ambiguous.backend.writes).toEqual([])

    const readOnly = await run({ fields: [['Form body', 'x']] })
    expect(readOnly.receipt.error?.code).toBe('TARGET_NOT_WRITABLE')
    expect(readOnly.backend.writes).toEqual([])

    const disabledField = await run(
      { fields: [['Locked', 'x']] },
      { extraTextRows: ['  - [42/555] Edit disabled valueWritable=true "Locked" = "example" patterns=["Value", "Text"]'] },
    )
    expect(disabledField.receipt.error?.code).toBe('TARGET_DISABLED')
    expect(disabledField.backend.writes).toEqual([])

    const disabledSubmit = await run({ fields: [['Owner', 'Mira']], submit: 'Discard' })
    expect(disabledSubmit.receipt).toMatchObject({ ok: false, status: 'stopped', changed: 1, error: { code: 'TARGET_DISABLED', step: { id: 'submit' }, dispatched: 1, mayHaveSideEffects: true } })
    expect(disabledSubmit.backend.calls.some(call => call.method === 'invoke')).toBe(false)

    const notInvokable = await run({ fields: [['Owner', 'Mira']], submit: 'Owner' })
    expect(notInvokable.receipt.error?.code).toBe('TARGET_NOT_INVOKABLE')
  })

  it('refuses a receipt already visible before input and never accepts an editable field echo as until', async () => {
    const existing = await run({ fields: [['Owner', 'Mira']] }, { extraTextRows: ['  - [42/901] Text "Changes saved" = "Changes saved" patterns=["Text"]'] })
    expect(existing.receipt).toMatchObject({ ok: false, status: 'stopped', error: { code: 'RECEIPT_ALREADY_VISIBLE', dispatched: 0 } })
    expect(existing.backend.writes).toEqual([])

    const echo = await run({ fields: [['Owner', 'Changes saved']], submit: undefined })
    expect(echo.receipt).toMatchObject({ ok: false, status: 'stopped', error: { code: 'RECEIPT_TIMEOUT', dispatched: 1, mayHaveSideEffects: true } })
    expect(echo.receipt.metrics.waits).toBeGreaterThan(0)
    expect(echo.receipt.metrics.polls).toBeGreaterThan(0)
  })

  it('polls for a delayed independent receipt and stops with RECEIPT_TIMEOUT when it never appears', async () => {
    const delayed = await run({ fields: [['Owner', 'Mira']] }, { receiptDelayReads: 3 })
    expect(delayed.receipt).toMatchObject({ ok: true, status: 'matched', matched: true })
    expect(delayed.receipt.metrics.polls).toBeGreaterThanOrEqual(2)
    expect(delayed.receipt.metrics.waits).toBeGreaterThan(0)

    const missing = await run({ fields: [['Owner', 'Mira']] }, { neverReceipt: true })
    expect(missing.receipt).toMatchObject({
      ok: false, status: 'stopped', changed: 1,
      error: { code: 'RECEIPT_TIMEOUT', step: { id: 'receipt', op: 'expect', name: 'Changes saved' }, dispatched: 2, mayHaveSideEffects: true },
    })
    expect(missing.backend.calls.filter(call => call.method === 'invoke')).toHaveLength(1)
  })

  it('caps evidence lines and characters and applies query terms as a literal filter', async () => {
    const rows = Array.from({ length: 30 }, (_, index) => `  - [42/${1000 + index}] Text "Match ${index}" = "Match ${index}" patterns=["Text"]`)
    const capped = await run({ fields: [['Owner', 'Sam']], submit: undefined, until: undefined, query: 'Match' }, { extraTextRows: rows })
    expect(capped.receipt.evidence.lines).toHaveLength(24)
    expect(capped.receipt.evidence.truncated).toBe(true)

    const longLine = `  - [42/1999] Text "${'x'.repeat(6100)}" = "" patterns=["Text"]`
    const long = await run({ fields: [['Owner', 'Sam']], submit: undefined, until: undefined, query: 'xxx' }, { extraTextRows: [longLine] })
    expect(long.receipt.evidence.lines.join('').length).toBeLessThanOrEqual(6000)
    expect(long.receipt.evidence.truncated).toBe(true)
  })

  it('returns readback values only for one unique enabled value-writable field and found:false otherwise', async () => {
    const { receipt } = await run(
      { fields: [['Owner', 'Sam']], submit: undefined, until: undefined, read: ['Owner', 'Locked', 'Missing', 'Form body'] },
      { extraTextRows: ['  - [42/555] Edit disabled valueWritable=true "Locked" = "example" patterns=["Value", "Text"]'] },
    )
    expect(receipt).toMatchObject({
      ok: true, status: 'noop',
      readback: [
        { name: 'Owner', value: 'Sam' },
        { name: 'Locked', found: false },
        { name: 'Missing', found: false },
        { name: 'Form body', found: false },
      ],
    })
    const ambiguous = await run(
      { fields: [['Title', 'Example']], submit: undefined, until: undefined, read: ['Owner'] },
      { extraTextRows: ['  - [42/556] Edit valueWritable=true "Owner" = "Other" patterns=["Value", "Text"]'] },
    )
    expect(ambiguous.receipt.readback).toEqual([{ name: 'Owner', found: false }])
  })

  it('enforces the program budget and maps cancellation-shaped errors to aborted', async () => {
    const backend = createFakeCua({ onCall: method => { if (method === 'getApp') clock.t += 100 } })
    const clock = fakeClock()
    const plan = compileApply(args())
    const timeout = await program.runSkyBatch(plan, backend.cua, { now: clock.now, sleep: clock.sleep, budgetMs: 10 })
    expect(timeout).toMatchObject({ ok: false, status: 'stopped', error: { code: 'TIMEOUT', dispatched: 0 } })

    const aborted = await program.runSkyBatch(plan, async () => { throw Object.assign(new Error('NATIVE_CANCELLED: cancelled'), { name: 'AbortError' }) })
    expect(aborted).toMatchObject({ ok: false, status: 'aborted', error: { code: 'ABORTED', dispatched: 0 } })
  })

  it('keeps values with quotes, backslashes and punctuation literal through fake official calls', async () => {
    const value = 'Mira "Q1" \\ done; inspect("x")'
    const { backend, receipt } = await run({ fields: [['Title', value]], submit: undefined, until: undefined, read: ['Title'] })
    expect(receipt).toMatchObject({ ok: true, status: 'dispatched', changed: 1, readback: [{ name: 'Title', value }] })
    expect(backend.fields.Title).toBe(value)
  })
})

describe('Host bridge, registration and plugin wiring', () => {
  it('projects a strict model-visible input schema and registers only when enabled', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountCoreToolsRuntime(ctx)
    apply(ctx, {})
    expect(ctx.tools.get('sky_batch')).toBeUndefined()
    apply(ctx, { enabled: true })
    const tool = ctx.tools.get('sky_batch')
    expect(tool?.name).toBe('sky_batch')
    expect(tool?.description).toMatch(/official CUA/i)
    expect(tool?.parameters).toMatchObject({ type: 'object', additionalProperties: false, required: ['op', 'app', 'fields'] })
    const properties = (tool?.parameters as any).properties
    expect(properties.fields).toMatchObject({ minItems: 1, maxItems: 8 })
    expect(properties.mode.enum).toEqual(['preview', 'run'])
    expect(properties.op.const).toBe('apply')
  })

  it('resolves the canary switch with default off and env override', () => {
    expect(resolveSkyBatchEnabled({}, {})).toBe(false)
    expect(resolveSkyBatchEnabled({ enabled: true }, {})).toBe(true)
    expect(resolveSkyBatchEnabled({ enabled: false }, { [SKY_BATCH_ENABLE_ENV]: '1' })).toBe(true)
    expect(resolveSkyBatchEnabled({ enabled: true }, { [SKY_BATCH_ENABLE_ENV]: '0' })).toBe(false)
    expect(resolveSkyBatchEnabled({ enabled: true }, { [SKY_BATCH_ENABLE_ENV]: 'garbage' })).toBe(true)
  })

  it('runs end-to-end through the public tools facade and official-shaped cua_run_code value.logs', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountCoreToolsRuntime(ctx)
    const backend = createFakeCua()
    const calls: any[] = []
    ctx.tools.register(defineTool({
      name: 'cua_run_code',
      description: 'Fake official CUA program runtime for sky_batch tests.',
      parameters: { code: { type: 'string', required: true }, description: { type: 'string' } },
      output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      async execute(programArgs) {
        calls.push(programArgs)
        const logs: string[] = []
        await new AsyncFunction('tools', 'inspect', programArgs.code)({ cua: backend.cua }, (value: unknown) => logs.push(String(value)))
        return { logs }
      },
    }))
    apply(ctx, { enabled: true })
    const result = await executeTestTool(ctx, { signal: SIGNAL, callId: ToolCallId('sky-e2e-1'), name: 'sky_batch', arguments: args() })
    expect(result.isError).toBe(false)
    const receipt = (result as any).value as SkyBatchReceipt
    expect(receipt).toMatchObject({ ok: true, status: 'matched', matched: true, changed: 2 })
    expect(backend.fields).toMatchObject({ Owner: 'Mira', Notes: 'Ready' })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.code).toContain(SKY_BATCH_RESULT_BEGIN)
    expect(calls[0]?.code).toContain('JSON.parse(')
    expect(calls[0]?.description).toMatch(/official CUA/i)
    const textResult = await executeTestTool(ctx, { signal: SIGNAL, callId: ToolCallId('sky-preview'), name: 'sky_batch', arguments: args({ mode: 'preview', fields: [['Owner', 'Mira']], submit: undefined, until: undefined }) })
    expect((textResult as any).value).toMatchObject({ ok: true, status: 'preview', matched: false })
    expect(backend.fields).toMatchObject({ Owner: 'Mira', Notes: 'Ready' })
  })

  it('handles call failure, output truncation, non-JSON output, protocol errors and missing tools without throwing', async () => {
    const exec = { signal: SIGNAL }
    const validPlan = compileApply(args())
    const fakeEntry = { name: 'cua_run_code' }
    const depsWith = (execute: (input: any) => Promise<any>) => ({ tools: { get: () => fakeEntry, execute } })

    const unavailable = await executeSkyBatch(args(), { signal: SIGNAL, toolStep: { declares: () => false } }, { tools: { get: () => fakeEntry, execute: async () => { throw new Error('must not run') } } })
    expect(unavailable).toMatchObject({ ok: false, status: 'unavailable', error: { code: 'CUA_UNAVAILABLE' } })
    const missingTool = await executeSkyBatch(args(), exec, { tools: { get: () => undefined, execute: async () => { throw new Error('must not run') } } })
    expect(missingTool.error?.code).toBe('CUA_UNAVAILABLE')

    const rejected = await executeSkyBatch(args(), exec, depsWith(async () => { throw new Error('APP_ACCESS_DENIED: denied') }))
    expect(rejected).toMatchObject({ ok: false, status: 'stopped', error: { code: 'APP_ACCESS_DENIED', dispatched: 0 } })
    const randomFail = await executeSkyBatch(args(), exec, depsWith(async () => { throw new Error('connection dropped') }))
    expect(randomFail.error?.code).toBe('OFFICIAL_ERROR')

    const truncated = await executeSkyBatch(args(), exec, depsWith(async () => ({
      results: [{ result: { isError: false, value: { logs: ['whatever'], outputTruncated: true }, content: [] } }],
    })))
    expect(truncated).toMatchObject({ ok: false, status: 'stopped', error: { code: 'OUTPUT_TRUNCATED', dispatched: 0, mayHaveSideEffects: true } })

    const garbage = await executeSkyBatch(args(), exec, depsWith(async () => ({
      results: [{ result: { isError: false, value: { logs: ['not json'] }, content: [] } }],
    })))
    expect(garbage.error?.code).toBe('PROGRAM_PROTOCOL_ERROR')

    const malformed = await executeSkyBatch(args(), exec, depsWith(async () => ({
      results: [{ result: { isError: false, value: { logs: [`${SKY_BATCH_RESULT_BEGIN}{"ok":true}${SKY_BATCH_RESULT_END}`] }, content: [] } }],
    })))
    expect(malformed.error?.code).toBe('PROGRAM_PROTOCOL_ERROR')

    const officialError = await executeSkyBatch(args(), exec, depsWith(async () => ({
      results: [{ result: { isError: true, error: { message: 'APP_APPROVAL_UNAVAILABLE: ask root' }, content: [] } }],
    })))
    expect(officialError.error?.code).toBe('APP_ACCESS_DENIED')

    const missingResult = await executeSkyBatch(args(), exec, depsWith(async () => ({ results: [] })))
    expect(missingResult.error?.code).toBe('PROGRAM_PROTOCOL_ERROR')
    expect(validPlan.mode).toBe('run')
  })

  it('classifies budget expiry and caller abort as TIMEOUT and ABORTED', async () => {
    const fakeEntry = { name: 'cua_run_code' }
    const deps = {
      tools: {
        get: () => fakeEntry,
        execute: (input: any) => new Promise((_resolve, reject) => {
          input.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true })
        }),
      },
    }
    const timedOut = await executeSkyBatch(args(), { signal: SIGNAL }, deps, { budgetMs: 5 })
    expect(timedOut).toMatchObject({ ok: false, status: 'stopped', error: { code: 'TIMEOUT', dispatched: 0, mayHaveSideEffects: true } })

    const controller = new AbortController()
    const pending = executeSkyBatch(args(), { signal: controller.signal }, deps, { budgetMs: 5000 })
    controller.abort()
    const aborted = await pending
    expect(aborted).toMatchObject({ ok: false, status: 'aborted', error: { code: 'ABORTED', dispatched: 0 } })
    expect(aborted.error?.mayHaveSideEffects).toBe(true)
  })

  it('returns program failures and host-side failures through the real tool output schema', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountCoreToolsRuntime(ctx)
    const backend = createFakeCua({ ignoreSetFor: ['Notes'] })
    ctx.tools.register(defineTool({
      name: 'cua_run_code',
      description: 'Fake official CUA runtime for failure receipt schema validation.',
      parameters: { code: { type: 'string', required: true }, description: { type: 'string' } },
      output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      async execute(programArgs) {
        const logs: string[] = []
        await new AsyncFunction('tools', 'inspect', programArgs.code)({ cua: backend.cua }, (value: unknown) => logs.push(String(value)))
        return { logs }
      },
    }))
    apply(ctx, { enabled: true })
    const failed = await executeTestTool(ctx, { signal: SIGNAL, callId: ToolCallId('sky-e2e-fail'), name: 'sky_batch', arguments: args() })
    expect(failed.isError).toBe(false)
    expect((failed as any).value).toMatchObject({
      ok: false, status: 'stopped', changed: 1,
      error: { code: 'VALUE_MISMATCH', mayHaveSideEffects: true, retry: 'reobserve' },
    })

    const ctx2 = new Context()
    contexts.push(ctx2)
    await mountCoreToolsRuntime(ctx2)
    ctx2.tools.register(defineTool({
      name: 'cua_run_code',
      description: 'Fake official CUA runtime returning truncated output.',
      parameters: { code: { type: 'string', required: true }, description: { type: 'string' } },
      output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      async execute() {
        return { logs: ['cut off before sentinel'], outputTruncated: true }
      },
    }))
    apply(ctx2, { enabled: true })
    const truncated = await executeTestTool(ctx2, { signal: SIGNAL, callId: ToolCallId('sky-e2e-truncated'), name: 'sky_batch', arguments: args() })
    expect(truncated.isError).toBe(false)
    expect((truncated as any).value).toMatchObject({ ok: false, status: 'stopped', error: { code: 'OUTPUT_TRUNCATED', mayHaveSideEffects: true } })
  })

  it('extracts only sentinel-delimited JSON and validates receipts/invariants', () => {
    const valid = failureReceipt(args(), 'stopped', 'X', 'message')
    const wrapped = `prefix\n${SKY_BATCH_RESULT_BEGIN}${JSON.stringify(valid)}${SKY_BATCH_RESULT_END}\nsuffix`
    expect(() => extractSkyBatchReceipt(wrapped)).toThrow(/sentinel/i)
    expect(extractSkyBatchReceipt(`${SKY_BATCH_RESULT_BEGIN}${JSON.stringify(valid)}${SKY_BATCH_RESULT_END}`)).toMatchObject({ ok: false, error: { code: 'X' } })
    expect(() => extractSkyBatchReceipt(`${SKY_BATCH_RESULT_BEGIN}{not json}${SKY_BATCH_RESULT_END}`)).toThrow(/JSON/i)
    expect(() => extractSkyBatchReceipt(`${SKY_BATCH_RESULT_BEGIN}${JSON.stringify({ ...valid, evidence: { lines: [], truncated: false }, metrics: { ...valid.metrics, reads: -1 } })}${SKY_BATCH_RESULT_END}`)).toThrow(/metric/i)
    expect(() => extractSkyBatchReceipt(`${SKY_BATCH_RESULT_BEGIN}${JSON.stringify(valid)}${SKY_BATCH_RESULT_END}`, 'preview')).toThrow(/malformed/i)
  })

  it('keeps buildSkyBatchProgramCode self-contained and safely embeds literal arguments', () => {
    const literal = 'x"); throw new Error("pwn"); //'
    const plan = compileApply(args({ fields: [['Owner', literal]], submit: undefined, until: undefined }))
    const code = buildSkyBatchProgramCode(plan)
    expect(code).toContain(SKY_BATCH_RESULT_BEGIN)
    expect(code).toContain('JSON.parse(')
    // The factory source must evaluate after serialization, not reference imports.
    const factory = new Function(`return (${skyBatchProgramFactory.toString()})`)() as typeof skyBatchProgramFactory
    expect(typeof factory).toBe('function')
    expect(typeof factory().runSkyBatch).toBe('function')
  })
})
