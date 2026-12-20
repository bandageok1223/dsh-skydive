/**
 * Reusable, parameterized browser playbooks for `sky_browser`.
 *
 * A playbook is reviewed/versioned JSON data: semantic targets (name/role/type),
 * templated literal values and ordered typed operations. It is not executable
 * code and cannot introduce JavaScript/selectors/coordinates. Every mutating
 * step gets a fresh inspect + unique target resolution + typed receipt; polling
 * is limited to the read-only `expect` postcondition. Failed mutations never
 * retry automatically.
 */
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, isAbsolute, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { executeSkyBrowser, resolveSkyBrowserEndpoint, type SkyBrowserReceipt, type SkyBrowserRef } from './sky-browser.ts'

export const name = 'tool-sky-playbook'
export const inject = ['tools'] as const
export const SKY_PLAYBOOK_TOOL_NAME = 'sky_playbook'
export const SKY_PLAYBOOK_VERSION = 1 as const
export interface SkyPlaybookConfig { readonly enabled?: boolean; readonly endpoint?: string; readonly recipesDir?: string; readonly timeoutMs?: number }
interface TargetSpec { readonly name?: string; readonly role?: string; readonly type?: string }
interface ParamSpec { readonly type: 'string' | 'file'; readonly minLength?: number; readonly maxLength?: number }
type Step =
  | { readonly id: string; readonly action: 'fill'; readonly fields: readonly { readonly target: TargetSpec; readonly text: string }[] }
  | { readonly id: string; readonly action: 'click'; readonly target: TargetSpec }
  | { readonly id: string; readonly action: 'upload'; readonly target: TargetSpec; readonly file: string }
  | { readonly id: string; readonly action: 'expect'; readonly text: string; readonly timeoutMs: number }
export interface SkyPlaybook {
  readonly schemaVersion: 1; readonly name: string; readonly version: string; readonly description: string
  readonly params: Readonly<Record<string, ParamSpec>>; readonly steps: readonly Step[]
}
export interface PlaybookStepResult {
  readonly id: string; readonly action: Step['action']; readonly ok: boolean; readonly status: string
  readonly code?: string; readonly message?: string; readonly receipt?: SkyBrowserReceipt
}
export interface SkyPlaybookReceipt {
  readonly ok: boolean; readonly version: 1; readonly op: 'list' | 'show' | 'run'; readonly status: string
  readonly code?: string; readonly message?: string; readonly dispatched: number; readonly mayHaveSideEffects: boolean
  readonly name?: string; readonly recipeVersion?: string; readonly mode?: 'preview' | 'run'
  readonly recipes?: readonly { readonly name: string; readonly version: string; readonly description: string; readonly params: readonly string[] }[]
  readonly playbook?: SkyPlaybook; readonly plan?: readonly { readonly id: string; readonly action: string }[]
  readonly completed?: readonly PlaybookStepResult[]; readonly failedStep?: string
  readonly final?: { readonly url: string; readonly title: string; readonly textExcerpt: string }
  readonly diagnostics?: readonly { readonly file: string; readonly code: string; readonly message: string }[]
  readonly metrics: { readonly durationMs: number; readonly browserCalls: number }
}
class PlaybookError extends Error {
  constructor(readonly code: string, message: string, readonly dispatched = 0, readonly mayHaveSideEffects = dispatched > 0) { super(message); this.name = 'PlaybookError' }
}
const CONTROL = /[\x00-\x1f\x7f]/u
const NAME = /^[a-z][a-z0-9-]{1,47}$/
const ID = /^[a-z][a-zA-Z0-9_-]{0,47}$/
const VERSION = /^\d+\.\d+\.\d+$/
const PLACEHOLDER = /\{\{([a-zA-Z][a-zA-Z0-9_]*)\}\}/g
const MAX_RECIPE_BYTES = 65_536

function isRecord(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value) }
function onlyKeys(value: Record<string, unknown>, allowed: readonly string[], what: string): void {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw new Error(`${what} has unknown field: ${key}`)
}
function line(value: unknown, what: string, min: number, max: number): string {
  if (typeof value !== 'string' || value.length < min || value.length > max || (CONTROL.test(value) && !value.includes('\n'))) throw new Error(`${what} must be a string of ${min}..${max} literal characters`)
  return value
}
function validateTarget(value: unknown, what: string): TargetSpec {
  if (!isRecord(value)) throw new Error(`${what} must be an object`)
  onlyKeys(value, ['name', 'role', 'type'], what)
  if (value.name === undefined && value.role === undefined && value.type === undefined) throw new Error(`${what} needs at least one of name/role/type`)
  const out: { name?: string; role?: string; type?: string } = {}
  for (const field of ['name', 'role', 'type'] as const) if (value[field] !== undefined) out[field] = line(value[field], `${what}.${field}`, 1, 96)
  return out
}
function checkTemplate(value: string, declared: ReadonlySet<string>, what: string): void {
  for (const match of value.matchAll(PLACEHOLDER)) if (!declared.has(match[1]!)) throw new Error(`${what} references undeclared parameter ${match[1]}`)
}

/** Parse and validate one untrusted playbook JSON object. Throws plain validation errors. */
export function validatePlaybook(value: unknown): SkyPlaybook {
  if (!isRecord(value)) throw new Error('playbook root must be an object')
  onlyKeys(value, ['schemaVersion', 'name', 'version', 'description', 'params', 'steps'], 'playbook')
  if (value.schemaVersion !== 1) throw new Error('schemaVersion must be 1')
  if (typeof value.name !== 'string' || !NAME.test(value.name)) throw new Error('name must match lowercase kebab-case (2..48 chars)')
  if (typeof value.version !== 'string' || !VERSION.test(value.version)) throw new Error('version must be semantic x.y.z')
  const description = line(value.description, 'description', 1, 240)
  if (!isRecord(value.params) || Object.keys(value.params).length < 1 || Object.keys(value.params).length > 12) throw new Error('params must declare 1..12 parameters')
  const params: Record<string, ParamSpec> = {}; const declared = new Set<string>()
  for (const [name, raw] of Object.entries(value.params)) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/.test(name) || !isRecord(raw)) throw new Error(`invalid parameter declaration: ${name}`)
    if (raw.type === 'string') {
      onlyKeys(raw, ['type', 'minLength', 'maxLength'], `params.${name}`)
      const min = raw.minLength === undefined ? 0 : raw.minLength; const max = raw.maxLength === undefined ? 2_000 : raw.maxLength
      if (!Number.isInteger(min) || !Number.isInteger(max) || (min as number) < 0 || (max as number) > 20_000 || (min as number) > (max as number)) throw new Error(`invalid string bounds for ${name}`)
      params[name] = { type: 'string', minLength: min as number, maxLength: max as number }
    } else if (raw.type === 'file') {
      onlyKeys(raw, ['type'], `params.${name}`); params[name] = { type: 'file' }
    } else throw new Error(`parameter ${name} type must be string or file`)
    declared.add(name); declared.add(`${name}Name`)
  }
  if (!Array.isArray(value.steps) || value.steps.length < 1 || value.steps.length > 24) throw new Error('steps must contain 1..24 typed steps')
  const ids = new Set<string>(); const steps: Step[] = []
  for (const [index, raw] of value.steps.entries()) {
    if (!isRecord(raw)) throw new Error(`steps[${index}] must be an object`)
    if (typeof raw.id !== 'string' || !ID.test(raw.id) || ids.has(raw.id)) throw new Error(`steps[${index}] id is missing, invalid, or duplicate`)
    ids.add(raw.id); const id = raw.id
    if (raw.action === 'fill') {
      onlyKeys(raw, ['id', 'action', 'fields'], `step ${id}`)
      if (!Array.isArray(raw.fields) || raw.fields.length < 1 || raw.fields.length > 8) throw new Error(`step ${id} fields must contain 1..8 entries`)
      const fields = raw.fields.map((item, fieldIndex) => {
        if (!isRecord(item)) throw new Error(`step ${id} fields[${fieldIndex}] must be an object`)
        onlyKeys(item, ['target', 'text'], `step ${id} fields[${fieldIndex}]`)
        if (typeof item.text !== 'string' || item.text.length > 20_000 || item.text.includes('\u0000')) throw new Error(`step ${id} fields[${fieldIndex}].text invalid`)
        checkTemplate(item.text, declared, `step ${id} fields[${fieldIndex}].text`)
        return { target: validateTarget(item.target, `step ${id} fields[${fieldIndex}].target`), text: item.text }
      })
      steps.push({ id, action: 'fill', fields })
    } else if (raw.action === 'click') {
      onlyKeys(raw, ['id', 'action', 'target'], `step ${id}`); steps.push({ id, action: 'click', target: validateTarget(raw.target, `step ${id}.target`) })
    } else if (raw.action === 'upload') {
      onlyKeys(raw, ['id', 'action', 'target', 'file'], `step ${id}`)
      if (typeof raw.file !== 'string') throw new Error(`step ${id}.file must be a template string`)
      checkTemplate(raw.file, declared, `step ${id}.file`); steps.push({ id, action: 'upload', target: validateTarget(raw.target, `step ${id}.target`), file: raw.file })
    } else if (raw.action === 'expect') {
      onlyKeys(raw, ['id', 'action', 'text', 'timeoutMs'], `step ${id}`)
      if (typeof raw.text !== 'string' || raw.text.length < 1 || raw.text.length > 240 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(raw.text)) throw new Error(`step ${id}.text must be 1..240 literal characters`)
      checkTemplate(raw.text, declared, `step ${id}.text`)
      const timeoutMs = raw.timeoutMs === undefined ? 5_000 : raw.timeoutMs
      if (!Number.isInteger(timeoutMs) || (timeoutMs as number) < 500 || (timeoutMs as number) > 15_000) throw new Error(`step ${id}.timeoutMs must be 500..15000`)
      steps.push({ id, action: 'expect', text: raw.text, timeoutMs: timeoutMs as number })
    } else throw new Error(`step ${id} has unsupported action`)
  }
  return { schemaVersion: 1, name: value.name, version: value.version, description, params, steps }
}

/** Load direct *.json recipe files from one operator directory. Invalid files are skipped with bounded diagnostics. */
export function loadPlaybooks(dir: string | undefined): { recipes: SkyPlaybook[]; diagnostics: { file: string; code: string; message: string }[] } {
  if (!dir || !existsSync(dir)) return { recipes: [], diagnostics: dir ? [{ file: basename(dir), code: 'RECIPES_DIR_NOT_FOUND', message: 'Configured recipesDir does not exist' }] : [] }
  const recipes: SkyPlaybook[] = []; const diagnostics: { file: string; code: string; message: string }[] = []; const names = new Set<string>()
  for (const file of readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isFile() && entry.name.toLowerCase().endsWith('.json')).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 64)) {
    try {
      const path = join(dir, file.name); const info = statSync(path)
      if (info.size > MAX_RECIPE_BYTES) throw new Error(`recipe exceeds ${MAX_RECIPE_BYTES} bytes`)
      const recipe = validatePlaybook(JSON.parse(readFileSync(path, 'utf8')))
      if (names.has(recipe.name)) throw new Error(`duplicate playbook name: ${recipe.name}`)
      names.add(recipe.name); recipes.push(recipe)
    } catch (error) { diagnostics.push({ file: file.name, code: 'RECIPE_INVALID', message: (error instanceof Error ? error.message : String(error)).slice(0, 300) }) }
  }
  return { recipes, diagnostics }
}

function render(template: string, context: Readonly<Record<string, string>>): string {
  return template.replace(PLACEHOLDER, (_match, name: string) => {
    if (!Object.prototype.hasOwnProperty.call(context, name)) throw new PlaybookError('PARAMETER_MISSING', `Missing template parameter: ${name}`)
    return context[name]!
  })
}

function validateParams(recipe: SkyPlaybook, raw: unknown): { context: Record<string, string>; summary: Record<string, string | { type: 'file'; name: string }> } {
  if (!isRecord(raw)) throw new PlaybookError('INVALID_PARAMETERS', 'params must be an object')
  const context: Record<string, string> = {}; const summary: Record<string, string | { type: 'file'; name: string }> = {}
  for (const key of Object.keys(raw)) if (!Object.prototype.hasOwnProperty.call(recipe.params, key)) throw new PlaybookError('UNKNOWN_PARAMETER', `Recipe has no parameter named ${key}`)
  for (const [name, spec] of Object.entries(recipe.params)) {
    const value = raw[name]
    if (spec.type === 'string') {
      if (typeof value !== 'string' || value.length < (spec.minLength ?? 0) || value.length > (spec.maxLength ?? 2_000) || value.includes('\u0000')) throw new PlaybookError('INVALID_PARAMETER', `Parameter ${name} must be a string within its declared bounds`)
      context[name] = value
    } else {
      if (typeof value !== 'string' || !value || value.length > 32_767 || CONTROL.test(value) || value.includes('"') || !isAbsolute(value) || !existsSync(value)) throw new PlaybookError('INVALID_FILE_PARAMETER', `Parameter ${name} must be an existing absolute local file`)
      const real = realpathSync.native(value); const info = statSync(real)
      if (!info.isFile() || info.size <= 0) throw new PlaybookError('INVALID_FILE_PARAMETER', `Parameter ${name} must identify one non-empty regular file`)
      context[name] = real; context[`${name}Name`] = basename(real); summary[name] = { type: 'file', name: basename(real) }
    }
    if (spec.type === 'string') summary[name] = value as string
  }
  return { context, summary }
}

function matches(ref: SkyBrowserRef, target: TargetSpec): boolean {
  return (target.name === undefined || ref.name === target.name) && (target.role === undefined || ref.role === target.role) && (target.type === undefined || ref.type === target.type)
}
function oneRef(refs: readonly SkyBrowserRef[] | undefined, target: TargetSpec, stepId: string): SkyBrowserRef {
  const matches_ = (refs ?? []).filter(ref => matches(ref, target)); const label = JSON.stringify(target)
  if (matches_.length === 0) throw new PlaybookError('TARGET_NOT_FOUND', `Step ${stepId}: no interactive ref matches ${label}`)
  if (matches_.length > 1) throw new PlaybookError('TARGET_NOT_UNIQUE', `Step ${stepId}: ${matches_.length} refs match ${label}`)
  return matches_[0]!
}

/**
 * Execute list/show/run. `browser` is injectable for deterministic tests; the
 * default is the real typed sky_browser executor. Preview never opens a socket.
 */
export async function executeSkyPlaybook(input: unknown, deps: { readonly endpoint?: string; readonly recipesDir?: string; readonly timeoutMs?: number; readonly browser?: typeof executeSkyBrowser } = {}): Promise<SkyPlaybookReceipt> {
  const started = performance.now(); let browserCalls = 0; let dispatched = 0
  let op: 'list' | 'show' | 'run' = isRecord(input) && ['list', 'show', 'run'].includes(String(input.op)) ? input.op as any : 'list'
  const receipt = (ok: boolean, status: string, extra: Partial<SkyPlaybookReceipt> = {}): SkyPlaybookReceipt => ({ ok, version: 1, op, status, dispatched, mayHaveSideEffects: extra.mayHaveSideEffects ?? dispatched > 0, ...extra, metrics: { durationMs: Math.max(0, Math.round(performance.now() - started)), browserCalls } })
  let recipe: SkyPlaybook | undefined
  let mode: 'preview' | 'run' = 'preview'
  try {
    if (!isRecord(input) || typeof input.op !== 'string') throw new PlaybookError('INVALID_ARGUMENT', 'arguments must be an object with op list/show/run')
    onlyKeys(input, ['op', 'name', 'params', 'targetId', 'mode'], 'arguments'); op = input.op as any
    const loaded = loadPlaybooks(deps.recipesDir)
    if (op === 'list') {
      if (input.name !== undefined || input.params !== undefined || input.mode !== undefined || input.targetId !== undefined) throw new PlaybookError('INVALID_ARGUMENT', 'list takes no other arguments')
      return receipt(true, 'completed', { recipes: loaded.recipes.map(r => ({ name: r.name, version: r.version, description: r.description, params: Object.keys(r.params) })), diagnostics: loaded.diagnostics })
    }
    if (typeof input.name !== 'string' || !NAME.test(input.name)) throw new PlaybookError('INVALID_ARGUMENT', 'name must be a declared playbook name')
    recipe = loaded.recipes.find(item => item.name === input.name)
    if (!recipe) throw new PlaybookError('PLAYBOOK_NOT_FOUND', `No valid playbook named ${input.name}`)
    if (op === 'show') {
      if (input.params !== undefined || input.mode !== undefined || input.targetId !== undefined) throw new PlaybookError('INVALID_ARGUMENT', 'show takes no params/mode/targetId')
      return receipt(true, 'completed', { name: recipe.name, recipeVersion: recipe.version, playbook: recipe })
    }
    mode = input.mode === 'run' ? 'run' : 'preview'
    if (input.mode !== undefined && input.mode !== 'run' && input.mode !== 'preview') throw new PlaybookError('INVALID_ARGUMENT', 'mode must be preview or run')
    if (input.targetId !== undefined && (typeof input.targetId !== 'string' || !input.targetId || CONTROL.test(input.targetId))) throw new PlaybookError('INVALID_ARGUMENT', 'targetId invalid')
    const { context, summary } = validateParams(recipe, input.params)
    const plan = recipe.steps.map(step => ({ id: step.id, action: step.action }))
    const view = { name: recipe.name, recipeVersion: recipe.version, mode, plan, completed: [] as PlaybookStepResult[] }
    if (mode === 'preview') return receipt(true, 'preview', { ...view, message: 'Validated playbook and parameters; no browser opened or action dispatched' })
    const endpoint = deps.endpoint ? resolveSkyBrowserEndpoint({ enabled: true, endpoint: deps.endpoint }) : undefined
    if (!endpoint) throw new PlaybookError('BROWSER_NOT_CONFIGURED', 'No loopback browser endpoint is configured')
    const browser = deps.browser ?? executeSkyBrowser; const targetId = input.targetId as string | undefined; const completed: PlaybookStepResult[] = []
    const call = async (args: unknown): Promise<SkyBrowserReceipt> => { browserCalls++; return browser(args, { endpoint, ...(deps.timeoutMs === undefined ? {} : { timeoutMs: deps.timeoutMs }) }) }
    const inspectFresh = async (): Promise<SkyBrowserReceipt> => {
      const r = await call({ op: 'inspect', ...(targetId === undefined ? {} : { targetId }), maxElements: 200 })
      if (!r.ok) throw new PlaybookError(r.code ?? 'INSPECT_FAILED', r.message ?? 'inspect failed', dispatched)
      return r
    }
    for (const step of recipe.steps) {
      let result: PlaybookStepResult
      if (step.action === 'fill') {
        const snapshot = await inspectFresh(); const fields = step.fields.map(field => ({ ref: oneRef(snapshot.refs, field.target, step.id).ref, text: render(field.text, context) }))
        const r = await call({ op: 'fill', ...(targetId === undefined ? {} : { targetId }), fields }); dispatched += r.dispatched
        result = { id: step.id, action: step.action, ok: r.ok, status: r.status, ...(r.code ? { code: r.code } : {}), ...(r.message ? { message: r.message } : {}), receipt: r }
      } else if (step.action === 'click') {
        const snapshot = await inspectFresh(); const ref = oneRef(snapshot.refs, step.target, step.id).ref
        const r = await call({ op: 'click', ...(targetId === undefined ? {} : { targetId }), ref }); dispatched += r.dispatched
        result = { id: step.id, action: step.action, ok: r.ok, status: r.status, ...(r.code ? { code: r.code } : {}), ...(r.message ? { message: r.message } : {}), receipt: r }
      } else if (step.action === 'upload') {
        const snapshot = await inspectFresh(); const ref = oneRef(snapshot.refs, step.target, step.id).ref; const file = render(step.file, context)
        if (!isAbsolute(file)) throw new PlaybookError('INVALID_FILE_PARAMETER', `Step ${step.id}: upload template did not render a file parameter`)
        const r = await call({ op: 'upload', ...(targetId === undefined ? {} : { targetId }), ref, files: [file] }); dispatched += r.dispatched
        result = { id: step.id, action: step.action, ok: r.ok, status: r.status, ...(r.code ? { code: r.code } : {}), ...(r.message ? { message: r.message } : {}), receipt: r }
      } else {
        const expected = render(step.text, context); const deadline = performance.now() + step.timeoutMs; let snapshot: SkyBrowserReceipt | undefined
        do {
          snapshot = await inspectFresh()
          if ((snapshot.textExcerpt ?? '').includes(expected)) break
          if (performance.now() >= deadline) { snapshot = undefined; break }
          await new Promise(resolve => setTimeout(resolve, 120))
        } while (true)
        result = snapshot ? { id: step.id, action: step.action, ok: true, status: 'completed', message: `Observed expected text`, receipt: snapshot } : { id: step.id, action: step.action, ok: false, status: 'failed', code: 'EXPECT_TIMEOUT', message: `Expected text did not appear within ${step.timeoutMs} ms` }
      }
      completed.push(result)
      if (!result.ok) return receipt(false, 'failed', { ...view, completed, failedStep: step.id, code: result.code ?? 'STEP_FAILED', message: result.message ?? `Step ${step.id} failed` })
    }
    return receipt(true, 'completed', { ...view, completed, final: { url: completed.at(-1)?.receipt?.page?.url ?? completed.at(-1)?.receipt?.target?.url ?? '', title: completed.at(-1)?.receipt?.page?.title ?? completed.at(-1)?.receipt?.target?.title ?? '', textExcerpt: completed.at(-1)?.receipt?.textExcerpt ?? '' } })
  } catch (error) {
    const e = error instanceof PlaybookError ? error : new PlaybookError('PLAYBOOK_ERROR', error instanceof Error ? error.message : String(error))
    if (e.dispatched > dispatched) dispatched = e.dispatched
    return receipt(false, e.code === 'BROWSER_UNAVAILABLE' ? 'unavailable' : 'failed', { ...(recipe ? { name: recipe.name, recipeVersion: recipe.version, mode } : {}), code: e.code, message: e.message.slice(0, 800), ...(e.mayHaveSideEffects ? { mayHaveSideEffects: true } : {}) })
  }
}

export function createSkyPlaybookTool(deps: { readonly endpoint?: string; readonly recipesDir?: string; readonly timeoutMs?: number }): ToolDefinition {
  const tool = defineTool({
    name: SKY_PLAYBOOK_TOOL_NAME,
    description: 'Run a reviewed, versioned, parameterized semantic browser playbook from the operator-configured recipes directory. list shows available names/params; show returns the declarative JSON; run defaults to preview (validate only). Set mode="run" only when the user authorized this exact submission/action. A run uses fresh typed inspect refs, exact unique name/role/type targets, templated literal values, direct file upload and bounded read-only expect polling. It never executes recipe code, CSS or JavaScript, never retries failed mutations, and stops on first failure with receipts. A completed playbook proves its declared browser postconditions only, not unseen server-side outcomes.',
    parameters: {
      op: { type: 'string', required: true, enum: ['list', 'show', 'run'] },
      name: { type: 'string', description: 'Playbook name for show/run.' },
      params: { type: 'object', additionalProperties: true, description: 'Literal parameter values for run; file params are existing absolute paths.' },
      targetId: { type: 'string', description: 'Exact page target id; optional only for a single-page browser.' },
      mode: { type: 'string', enum: ['preview', 'run'], description: 'run defaults to preview.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    timeoutMs: 120_000,
    isConcurrencySafe: () => false,
    presentCall: args => ({ card: 'generic', title: 'Sky playbook', kind: 'execute', rawInput: args }),
    async execute(args) { return await executeSkyPlaybook(args, deps) as never },
  })
  return { ...tool, parameters: {
    type: 'object', additionalProperties: false, required: ['op'],
    properties: { op: { type: 'string', enum: ['list', 'show', 'run'] }, name: { type: 'string' }, params: { type: 'object', additionalProperties: true }, targetId: { type: 'string' }, mode: { type: 'string', enum: ['preview', 'run'] } },
  } as Record<string, unknown> }
}

export function apply(ctx: Context, config: SkyPlaybookConfig = {}): void {
  if (config.enabled !== true || !config.recipesDir) return
  const endpoint = resolveSkyBrowserEndpoint({ enabled: true, ...(config.endpoint ? { endpoint: config.endpoint } : {}) })
  if (!endpoint) return
  ctx.tools.register(createSkyPlaybookTool({ endpoint, recipesDir: config.recipesDir, ...(config.timeoutMs === undefined ? {} : { timeoutMs: config.timeoutMs }) }))
}
