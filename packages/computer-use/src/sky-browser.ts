/**
 * Structured-first browser adapter over an operator-supplied loopback Chrome
 * DevTools Protocol endpoint. It addresses DOM controls by a fresh opaque ref,
 * uses native value setters that notify framework listeners, reads values back,
 * and attaches local files directly with DOM.setFileInputFiles (no native
 * picker, keyboard, clipboard, or coordinates). Bounded, stateless tool calls;
 * default off and never launches/attaches to a browser by itself.
 */
import { existsSync, realpathSync, statSync } from 'node:fs'
import { basename, isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'

export const name = 'tool-sky-browser'
export const inject = ['tools'] as const
export const SKY_BROWSER_TOOL_NAME = 'sky_browser'
export const SKY_BROWSER_ENDPOINT_ENV = 'DSH_SKYDIVE_SKY_BROWSER'
export const SKY_BROWSER_VERSION = 1 as const
const REF_ATTR = 'data-dsh-sky-ref'
const REF_PATTERN = /^s[1-9]\d{0,3}$/
const CONTROL = /[\x00-\x1f\x7f]/u

export interface SkyBrowserConfig {
  readonly enabled?: boolean
  /** HTTP DevTools endpoint bound to loopback, e.g. http://127.0.0.1:9222 */
  readonly endpoint?: string
  readonly timeoutMs?: number
}

export type SkyBrowserOp = 'targets' | 'inspect' | 'fill' | 'click' | 'upload'
export interface SkyBrowserTarget { readonly id: string; readonly title: string; readonly url: string }
export interface SkyBrowserRef {
  readonly ref: string; readonly tag: string; readonly role: string; readonly type?: string
  readonly name: string; readonly value?: string; readonly placeholder?: string; readonly disabled?: boolean
  readonly checked?: boolean; readonly hidden?: boolean; readonly files?: readonly string[]
}
export interface SkyBrowserReceipt {
  readonly ok: boolean; readonly version: 1; readonly op: SkyBrowserOp; readonly status: string
  readonly code?: string; readonly message?: string; readonly dispatched: number; readonly mayHaveSideEffects: boolean
  readonly target?: SkyBrowserTarget; readonly targets?: readonly SkyBrowserTarget[]
  readonly page?: { readonly url: string; readonly title: string }; readonly refs?: readonly SkyBrowserRef[]
  readonly textExcerpt?: string; readonly truncated?: boolean
  readonly fields?: readonly { readonly ref: string; readonly verified: boolean; readonly changed: boolean; readonly chars: number; readonly readback: string }[]
  readonly clicked?: { readonly tag: string; readonly role: string }
  readonly files?: readonly { readonly name: string; readonly sizeBytes: number; readonly verified: boolean }[]
  readonly metrics: { readonly durationMs: number; readonly cdpCalls: number }
}

export class BrowserInputError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = 'BrowserInputError' }
}
class CdpError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = 'CdpError' }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function resolveSkyBrowserEndpoint(config: SkyBrowserConfig = {}, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const rawEnv = env[SKY_BROWSER_ENDPOINT_ENV]?.trim()
  if (rawEnv !== undefined && ['', '0', 'false', 'off', 'no'].includes(rawEnv.toLowerCase())) return undefined
  let raw: string | undefined
  if (rawEnv !== undefined && /^https?:\/\//i.test(rawEnv)) raw = rawEnv
  else if (config.enabled === true || (rawEnv !== undefined && ['1', 'true', 'on', 'yes'].includes(rawEnv.toLowerCase()))) raw = config.endpoint?.trim()
  if (!raw) return undefined
  let url: URL
  try { url = new URL(raw) } catch { throw new Error('BROWSER_ENDPOINT_INVALID: endpoint must be an HTTP URL') }
  if (url.protocol !== 'http:' || url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) throw new Error('BROWSER_ENDPOINT_INVALID: endpoint must be a plain http loopback URL')
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw new Error('BROWSER_ENDPOINT_INVALID: only loopback CDP endpoints are allowed')
  return url.origin
}

interface NormalizedTargets { readonly op: 'targets' }
interface NormalizedInspect { readonly op: 'inspect'; readonly targetId?: string; readonly query?: string; readonly maxElements: number }
interface NormalizedFill { readonly op: 'fill'; readonly targetId?: string; readonly fields: readonly { readonly ref: string; readonly text: string }[] }
interface NormalizedClick { readonly op: 'click'; readonly targetId?: string; readonly ref: string }
interface NormalizedUpload { readonly op: 'upload'; readonly targetId?: string; readonly ref: string; readonly files: readonly string[] }
type Normalized = NormalizedTargets | NormalizedInspect | NormalizedFill | NormalizedClick | NormalizedUpload

function keysAllowed(input: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(input)) if (!allowed.includes(key)) throw new BrowserInputError('INVALID_ARGUMENT', `unknown argument: ${key}`)
}
function targetIdOf(input: Record<string, unknown>): string | undefined {
  if (input.targetId === undefined) return undefined
  if (typeof input.targetId !== 'string' || !input.targetId || input.targetId.length > 128 || CONTROL.test(input.targetId)) throw new BrowserInputError('INVALID_ARGUMENT', 'targetId must be one literal target id')
  return input.targetId
}
function refOf(value: unknown): string {
  if (typeof value !== 'string' || !REF_PATTERN.test(value)) throw new BrowserInputError('INVALID_ARGUMENT', 'ref must be an opaque sN ref from the latest inspect result')
  return value
}
const OPS: readonly SkyBrowserOp[] = ['targets', 'inspect', 'fill', 'click', 'upload']

export function normalizeSkyBrowserInput(input: unknown): Normalized {
  if (!isRecord(input)) throw new BrowserInputError('INVALID_ARGUMENT', 'arguments must be an object')
  if (typeof input.op !== 'string' || !OPS.includes(input.op as SkyBrowserOp)) throw new BrowserInputError('INVALID_ARGUMENT', 'op must be targets, inspect, fill, click or upload')
  const op = input.op as SkyBrowserOp
  if (op === 'targets') { keysAllowed(input, ['op']); return { op } }
  if (op === 'inspect') {
    keysAllowed(input, ['op', 'targetId', 'query', 'maxElements'])
    if (input.query !== undefined && (typeof input.query !== 'string' || input.query.length > 128 || CONTROL.test(input.query))) throw new BrowserInputError('INVALID_ARGUMENT', 'query must be one line of at most 128 characters')
    if (input.maxElements !== undefined && (!Number.isInteger(input.maxElements) || (input.maxElements as number) < 1 || (input.maxElements as number) > 200)) throw new BrowserInputError('INVALID_ARGUMENT', 'maxElements must be an integer in 1..200')
    const targetId = targetIdOf(input)
    return { op, ...(targetId === undefined ? {} : { targetId }), ...(input.query ? { query: input.query.trim().toLowerCase() } : {}), maxElements: (input.maxElements as number | undefined) ?? 80 }
  }
  if (op === 'fill') {
    keysAllowed(input, ['op', 'targetId', 'fields'])
    if (!Array.isArray(input.fields) || input.fields.length < 1 || input.fields.length > 8) throw new BrowserInputError('INVALID_ARGUMENT', 'fields must contain 1..8 {ref,text} items')
    const seen = new Set<string>(); const fields: { ref: string; text: string }[] = []
    for (const item of input.fields) {
      if (!isRecord(item)) throw new BrowserInputError('INVALID_ARGUMENT', 'each field must be {ref,text}')
      keysAllowed(item, ['ref', 'text'])
      const ref = refOf(item.ref)
      if (typeof item.text !== 'string' || item.text.length > 20_000 || item.text.includes('\u0000')) throw new BrowserInputError('INVALID_ARGUMENT', 'text must be a string of at most 20000 characters without NUL')
      if (seen.has(ref)) throw new BrowserInputError('INVALID_ARGUMENT', `duplicate ref in one fill call: ${ref}`)
      seen.add(ref); fields.push({ ref, text: item.text })
    }
    const targetId = targetIdOf(input)
    return { op, ...(targetId === undefined ? {} : { targetId }), fields }
  }
  if (op === 'click') {
    keysAllowed(input, ['op', 'targetId', 'ref'])
    const ref = refOf(input.ref); const targetId = targetIdOf(input)
    return { op, ...(targetId === undefined ? {} : { targetId }), ref }
  }
  keysAllowed(input, ['op', 'targetId', 'ref', 'files'])
  const ref = refOf(input.ref); const targetId = targetIdOf(input)
  if (!Array.isArray(input.files) || input.files.length < 1 || input.files.length > 4) throw new BrowserInputError('INVALID_ARGUMENT', 'files must contain 1..4 existing absolute local file paths')
  const files: string[] = []
  for (const item of input.files) {
    if (typeof item !== 'string' || !item || item.length > 32_767 || CONTROL.test(item) || item.includes('"') || !isAbsolute(item)) throw new BrowserInputError('INVALID_ARGUMENT', 'each file must be one literal absolute path')
    if (!existsSync(item)) throw new BrowserInputError('FILE_NOT_FOUND', `file does not exist: ${basename(item)}`)
    const real = realpathSync.native(item); const info = statSync(real)
    if (!info.isFile() || info.size <= 0) throw new BrowserInputError('NOT_A_NONEMPTY_FILE', `not a non-empty regular file: ${basename(item)}`)
    files.push(real)
  }
  return { op, ...(targetId === undefined ? {} : { targetId }), ref, files }
}

class CdpSession {
  private id = 0
  private readonly pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>()
  calls = 0
  private constructor(private readonly ws: WebSocket, private readonly timeoutMs: number) {
    ws.addEventListener('message', (event: MessageEvent) => {
      let message: any
      try { message = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data)) } catch { return }
      if (typeof message.id !== 'number') return
      const pending = this.pending.get(message.id); if (!pending) return
      this.pending.delete(message.id); clearTimeout(pending.timer)
      if (message.error) pending.reject(new CdpError(String(message.error.code ?? 'CDP_ERROR'), String(message.error.message ?? 'CDP request failed')))
      else pending.resolve(message.result)
    })
    ws.addEventListener('close', () => {
      for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new CdpError('CDP_CLOSED', 'DevTools connection closed before the response')) }
      this.pending.clear()
    })
  }
  static async connect(url: string, timeoutMs: number): Promise<CdpSession> {
    let ws: WebSocket
    try { ws = new WebSocket(url) } catch (error) { throw new CdpError('CDP_CONNECT_FAILED', error instanceof Error ? error.message : String(error)) }
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new CdpError('CDP_CONNECT_TIMEOUT', 'Timed out connecting to the page WebSocket')), timeoutMs)
      ws.addEventListener('open', () => { clearTimeout(timer); resolve() }, { once: true })
      ws.addEventListener('error', () => { clearTimeout(timer); reject(new CdpError('CDP_CONNECT_FAILED', 'Could not connect to the page WebSocket')) }, { once: true })
    }).catch(error => { try { ws.close() } catch {} ; throw error })
    return new CdpSession(ws, timeoutMs)
  }
  send(method: string, params: Record<string, unknown> = {}): Promise<any> {
    this.calls++
    const id = ++this.id
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new CdpError('CDP_TIMEOUT', `CDP ${method} timed out`)) }, this.timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      try { this.ws.send(JSON.stringify({ id, method, params })) } catch (error) { clearTimeout(timer); this.pending.delete(id); reject(new CdpError('CDP_SEND_FAILED', error instanceof Error ? error.message : String(error))) }
    })
  }
  close(): void { try { this.ws.close() } catch {} }
}

async function listPages(endpoint: string, timeoutMs: number): Promise<SkyBrowserTarget[]> {
  let response: Response
  try { response = await fetch(`${endpoint}/json/list`, { signal: AbortSignal.timeout(timeoutMs) }) } catch (error) { throw new CdpError('BROWSER_UNAVAILABLE', `Cannot reach the configured CDP endpoint: ${error instanceof Error ? error.message : String(error)}`) }
  if (!response.ok) throw new CdpError('BROWSER_UNAVAILABLE', `CDP target list returned HTTP ${response.status}`)
  let json: unknown
  try { json = await response.json() } catch { throw new CdpError('CDP_PROTOCOL_ERROR', 'CDP target list was not JSON') }
  if (!Array.isArray(json)) throw new CdpError('CDP_PROTOCOL_ERROR', 'CDP target list was not an array')
  return json.filter((item: any) => item && item.type === 'page' && typeof item.id === 'string' && typeof item.webSocketDebuggerUrl === 'string')
    .map((item: any) => ({ id: item.id, title: typeof item.title === 'string' ? item.title.slice(0, 300) : '', url: typeof item.url === 'string' ? item.url.slice(0, 2_000) : '' }))
}

async function evaluate(session: CdpSession, expression: string, returnByValue = true): Promise<any> {
  const response = await session.send('Runtime.evaluate', { expression, returnByValue, awaitPromise: true, userGesture: false })
  if (response?.exceptionDetails) throw new CdpError('PAGE_EVALUATION_FAILED', String(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text ?? 'Page evaluation failed').slice(0, 500))
  return response?.result?.value
}

function snapshotExpression(query: string | undefined, maxElements: number): string {
  const q = JSON.stringify(query ?? ''); const attr = JSON.stringify(REF_ATTR); const max = JSON.stringify(maxElements)
  return `(() => {
    const attr=${attr}, q=${q}, max=${max};
    for (const old of document.querySelectorAll('['+attr+']')) old.removeAttribute(attr);
    const norm = v => String(v ?? '').replace(/\\s+/g,' ').trim();
    const nodes = Array.from(document.querySelectorAll('a[href],button,input,textarea,select,[role],[contenteditable="true"],[tabindex]'));
    const refs=[];
    for (const el of nodes) {
      const tag=el.tagName.toLowerCase(), type=(el.getAttribute('type')||'').toLowerCase();
      if (tag==='input' && (type==='hidden'||type==='password')) continue;
      const rect=el.getBoundingClientRect(), style=getComputedStyle(el), isFile=tag==='input'&&type==='file';
      const hidden=!(rect.width>0&&rect.height>0)||style.visibility==='hidden'||style.display==='none';
      if(hidden&&!isFile) continue;
      let name=norm(el.getAttribute('aria-label'));
      if(!name){const ids=norm(el.getAttribute('aria-labelledby')).split(' ').filter(Boolean); name=norm(ids.map(id=>document.getElementById(id)?.innerText||'').join(' '));}
      if(!name&&el.labels&&el.labels.length) name=norm(el.labels[0].innerText);
      if(!name) name=norm(el.getAttribute('placeholder'));
      if(!name&&['button','submit','reset'].includes(type)) name=norm(el.value);
      if(!name&&tag!=='input'&&tag!=='textarea'&&tag!=='select') name=norm(el.innerText||el.textContent);
      if(!name&&el.querySelector&&el.querySelector('img[alt]')) name=norm(el.querySelector('img[alt]').alt);
      let role=norm(el.getAttribute('role'));
      if(!role) role=tag==='a'?'link':tag==='button'?'button':tag==='select'?'combobox':(tag==='textarea'||tag==='input')?'textbox':norm(el.getAttribute('contenteditable'))==='true'?'textbox':tag;
      const item={tag,role,...(type?{type}:{}),name:name.slice(0,120)};
      const ph=norm(el.getAttribute('placeholder')); if(ph)item.placeholder=ph.slice(0,120);
      if(el.disabled||el.getAttribute('aria-disabled')==='true')item.disabled=true;
      if(type==='checkbox'||type==='radio')item.checked=!!el.checked;
      else if(isFile)item.files=Array.from(el.files||[]).slice(0,8).map(f=>f.name);
      else if(tag==='input'||tag==='select')item.value=String(el.value??'').slice(0,240);
      else if(tag==='textarea')item.value=String(el.value??'').slice(0,240);
      else if(role==='textbox')item.value=norm(el.textContent).slice(0,240);
      if(hidden)item.hidden=true;
      if(q&&!JSON.stringify(item).toLowerCase().includes(q))continue;
      if(refs.length>=max){break;}
      const ref='s'+(refs.length+1); el.setAttribute(attr,ref); refs.push({ref,...item});
    }
    return {url:String(location.href),title:String(document.title),text:norm(document.body?.innerText).slice(0,6000),refs};
  })()`
}

function fillExpression(fields: readonly { ref: string; text: string }[]): string {
  const data = JSON.stringify(fields); const attr = JSON.stringify(REF_ATTR)
  return `(() => {
    const attr=${attr}, items=${data}, norm=v=>String(v??'').replace(/\\s+/g,' ').trim();
    const prepared=[];
    for(const {ref,text} of items){
      const el=document.querySelector('['+attr+'="'+ref+'"]');
      if(!el)return {error:'STALE_REF',ref,message:'Ref is missing; take a fresh inspect before retrying'};
      const tag=el.tagName.toLowerCase(), type=(el.getAttribute('type')||'').toLowerCase();
      const isText=tag==='input'&&['text','search','email','url','tel','number'].includes(type), isArea=tag==='textarea', isEditable=el.getAttribute('contenteditable')==='true';
      if(!isText&&!isArea&&!isEditable)return {error:'NOT_FILLABLE',ref,message:'Only text-like inputs, textareas and contenteditable textboxes can be filled'};
      const r=el.getBoundingClientRect(), s=getComputedStyle(el); if(!(r.width>0&&r.height>0)||s.visibility==='hidden'||s.display==='none')return {error:'NOT_VISIBLE',ref};
      if(el.disabled||el.readOnly||el.getAttribute('aria-disabled')==='true')return {error:'READ_ONLY',ref};
      prepared.push({ref,text,el});
    }
    const out=[];
    for(const {ref,text,el} of prepared){
      const tag=el.tagName.toLowerCase();
      const before=tag==='input'||tag==='textarea'?String(el.value):norm(el.textContent);
      el.focus({preventScroll:true});
      if(tag==='input'){const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;setter.call(el,text);}
      else if(tag==='textarea'){const setter=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set;setter.call(el,text);}
      else el.textContent=text;
      el.dispatchEvent(new InputEvent('input',{bubbles:true,composed:true,inputType:'insertText',data:text}));
      el.dispatchEvent(new Event('change',{bubbles:true}));
      const after=tag==='input'||tag==='textarea'?String(el.value):norm(el.textContent);
      const expected=tag==='input'||tag==='textarea'?text:norm(text);
      out.push({ref,verified:after===expected,changed:after!==before,chars:after.length,readback:after.slice(0,160)});
    }
    return {ok:true,fields:out};
  })()`
}

async function pageFor(session:CdpSession):Promise<{url:string;title:string}>{
  return await evaluate(session, `({url:String(location.href),title:String(document.title)})`) as {url:string;title:string}
}

/** Create a ToolDefinition; exported for dependency injection tests. */
export function createSkyBrowserTool(deps: { readonly endpoint?: string; readonly timeoutMs?: number } = {}): ToolDefinition {
  const timeoutMs = Math.min(Math.max(Number.isInteger(deps.timeoutMs) ? deps.timeoutMs as number : 8_000, 500), 30_000)
  const tool = defineTool({
    name: SKY_BROWSER_TOOL_NAME,
    description: 'Structured controls for one Chromium page reachable through the operator-configured loopback CDP endpoint. Use targets first when more than one page is open; pass the exact targetId. inspect returns bounded interactive refs; fill writes up to 8 text-like controls and reads each back; click activates one normal DOM control; upload attaches 1..4 existing local files directly to a file input without a native picker. Refs expire on every inspect or page change. Never use click on a file input: use upload. File attachment is verified, but business state such as upload progress or publication must still be verified on the page before claiming success.',
    parameters: {
      op: { type: 'string', required: true, enum: OPS, description: 'Operation.' },
      targetId: { type: 'string', description: 'Exact page target id from targets when needed.' },
      query: { type: 'string', description: 'For inspect: case-insensitive literal filter over returned ref descriptors.' },
      maxElements: { type: 'integer', description: 'For inspect: maximum refs, 1..200, default 80.' },
      fields: { type: 'array', description: 'For fill: 1..8 {ref,text} with distinct fresh refs.', items: { type: 'object', additionalProperties: false, properties: { ref: { type: 'string', required: true }, text: { type: 'string', required: true } } } },
      ref: { type: 'string', description: 'For click/upload: ref from the latest inspect.' },
      files: { type: 'array', description: 'For upload: 1..4 canonical absolute existing local file paths.', items: { type: 'string' } },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: {
        ok:{type:'boolean',required:true},version:{type:'integer',const:1,required:true},op:{type:'string',required:true,enum:OPS},status:{type:'string',required:true},
        code:{type:'string'},message:{type:'string'},dispatched:{type:'integer',required:true},mayHaveSideEffects:{type:'boolean',required:true},
        target:{type:'object',additionalProperties:false,properties:{id:{type:'string',required:true},title:{type:'string',required:true},url:{type:'string',required:true}}},
        targets:{type:'array',items:{type:'object',additionalProperties:false,properties:{id:{type:'string',required:true},title:{type:'string',required:true},url:{type:'string',required:true}}}},
        page:{type:'object',additionalProperties:false,properties:{url:{type:'string',required:true},title:{type:'string',required:true}}},
        refs:{type:'array',items:{type:'object',additionalProperties:false,properties:{ref:{type:'string',required:true},tag:{type:'string',required:true},role:{type:'string',required:true},type:{type:'string'},name:{type:'string',required:true},value:{type:'string'},placeholder:{type:'string'},disabled:{type:'boolean'},checked:{type:'boolean'},hidden:{type:'boolean'},files:{type:'array',items:{type:'string'}}}}},
        textExcerpt:{type:'string'},truncated:{type:'boolean'},
        fields:{type:'array',items:{type:'object',additionalProperties:false,properties:{ref:{type:'string',required:true},verified:{type:'boolean',required:true},changed:{type:'boolean',required:true},chars:{type:'integer',required:true},readback:{type:'string',required:true}}}},
        clicked:{type:'object',additionalProperties:false,properties:{tag:{type:'string',required:true},role:{type:'string',required:true}}},
        files:{type:'array',items:{type:'object',additionalProperties:false,properties:{name:{type:'string',required:true},sizeBytes:{type:'integer',required:true},verified:{type:'boolean',required:true}}}},
        metrics:{type:'object',required:true,additionalProperties:false,properties:{durationMs:{type:'number',required:true},cdpCalls:{type:'integer',required:true}}},
      } },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    timeoutMs: 35_000,
    isConcurrencySafe: () => false,
    presentCall: args => ({ card: 'generic', title: 'Sky browser', kind: 'execute', rawInput: args }),
    async execute(args) { return await executeSkyBrowser(args, deps) as never },
  })
  return { ...tool, parameters: {
    type:'object',additionalProperties:false,
    properties:{
      op:{type:'string',enum:[...OPS]},targetId:{type:'string'},query:{type:'string'},maxElements:{type:'integer',minimum:1,maximum:200},
      fields:{type:'array',minItems:1,maxItems:8,items:{type:'object',additionalProperties:false,properties:{ref:{type:'string'},text:{type:'string'}},required:['ref','text']}},
      ref:{type:'string'},files:{type:'array',minItems:1,maxItems:4,items:{type:'string'}},
    },required:['op'],
  } as Record<string, unknown> }
}

/**
 * Execute one bounded structured browser operation. No arbitrary JavaScript is
 * accepted from the caller. Windows-only is NOT required here; local path
 * canonicalisation uses the host platform on which this plugin runs.
 */
export async function executeSkyBrowser(rawInput: unknown, deps: { readonly endpoint?: string; readonly timeoutMs?: number } = {}): Promise<SkyBrowserReceipt> {
  const started = performance.now()
  let calls = 0
  let op: SkyBrowserOp = isRecord(rawInput) && OPS.includes(rawInput.op as SkyBrowserOp) ? rawInput.op as SkyBrowserOp : 'inspect'
  const result = (ok: boolean, status: string, dispatched: number, extra: Omit<Partial<SkyBrowserReceipt>, 'target'> & { readonly target?: SkyBrowserTarget | undefined; readonly mayHaveSideEffects?: boolean } = {}): SkyBrowserReceipt => {
    const { target, mayHaveSideEffects, ...rest } = extra
    return {
      ok, version: SKY_BROWSER_VERSION, op, status, dispatched, mayHaveSideEffects: mayHaveSideEffects ?? dispatched > 0,
      ...(target === undefined ? {} : { target }), ...rest, metrics: { durationMs: Math.max(0, Math.round(performance.now() - started)), cdpCalls: calls },
    }
  }
  let input: Normalized
  try { input = normalizeSkyBrowserInput(rawInput); op = input.op }
  catch (error) { const e = error as BrowserInputError; return result(false, 'invalid', 0, { code: e.code ?? 'INVALID_ARGUMENT', message: (error instanceof Error ? error.message : String(error)).slice(0, 800) }) }
  let endpoint: string | undefined
  try { endpoint = deps.endpoint ? resolveSkyBrowserEndpoint({ enabled: true, endpoint: deps.endpoint }) : undefined }
  catch (error) { return result(false, 'invalid', 0, { code: 'BROWSER_ENDPOINT_INVALID', message: error instanceof Error ? error.message : String(error) }) }
  if (!endpoint) return result(false, 'unavailable', 0, { code: 'BROWSER_NOT_CONFIGURED', message: 'No loopback CDP endpoint is configured for sky_browser' })
  const timeoutMs = Math.min(Math.max(Number.isInteger(deps.timeoutMs) ? deps.timeoutMs as number : 8_000, 500), 30_000)
  let pages: SkyBrowserTarget[]; let selected: SkyBrowserTarget | undefined; let session: CdpSession | undefined
  try {
    pages = await listPages(endpoint, timeoutMs); calls++
    if (input.op === 'targets') return result(true, 'completed', 0, { targets: pages.slice(0, 30) })
    if (input.targetId !== undefined) {
      selected = pages.find(page => page.id === input.targetId)
      if (!selected) return result(false, 'not_found', 0, { code: 'TARGET_NOT_FOUND', message: 'No page target has that exact id; call targets again', targets: pages.slice(0, 30) })
    } else {
      if (pages.length === 0) return result(false, 'unavailable', 0, { code: 'NO_PAGE_TARGETS', message: 'The configured browser has no page target' })
      if (pages.length > 1) return result(false, 'ambiguous', 0, { code: 'TARGET_AMBIGUOUS', message: 'More than one page is open; pass the exact targetId', targets: pages.slice(0, 30) })
      selected = pages[0]
    }
    // Re-list to obtain the unexposed websocket URL by id from a fresh local mapping.
    const listing = await (await fetch(`${endpoint}/json/list`, { signal: AbortSignal.timeout(timeoutMs) })).json() as any[]
    const raw = listing.find(item => item && item.type === 'page' && item.id === selected!.id)
    if (!raw || typeof raw.webSocketDebuggerUrl !== 'string') return result(false, 'unavailable', 0, { code: 'TARGET_DISAPPEARED', message: 'Selected page disappeared before attach', target: selected })
    // Chromium may report ws://localhost; both are local. Never accept a non-loopback ws origin from the endpoint response.
    const wsUrl = new URL(raw.webSocketDebuggerUrl)
    if (!['ws:', 'wss:'].includes(wsUrl.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(wsUrl.hostname)) return result(false, 'unavailable', 0, { code: 'CDP_TARGET_UNSAFE', message: 'Target WebSocket URL is not loopback', target: selected })
    session = await CdpSession.connect(raw.webSocketDebuggerUrl, timeoutMs)
    if (input.op === 'inspect') {
      const page = await evaluate(session, snapshotExpression(input.query, input.maxElements)); calls += 2
      return result(true, 'completed', 0, { target: selected, page: { url: String(page.url), title: String(page.title) }, refs: page.refs, textExcerpt: page.text, truncated: page.text.length >= 6000 })
    }
    if (input.op === 'fill') {
      const response = await evaluate(session, fillExpression(input.fields)); calls++
      if (response?.error) return result(false, 'failed', 0, { code: String(response.error), message: String(response.message ?? 'Fill preflight failed'), target: selected })
      const fields = Array.isArray(response.fields) ? response.fields : []
      if (fields.length !== input.fields.length || fields.some((item: any) => item?.verified !== true)) return result(false, 'failed', fields.length, { code: 'READBACK_MISMATCH', message: 'At least one field did not read back the requested text', target: selected, fields, mayHaveSideEffects: true })
      return result(true, 'completed', fields.length, { target: selected, fields })
    }
    if (input.op === 'click') {
      const clicked = await evaluate(session, `(() => { const attr=${JSON.stringify(REF_ATTR)},ref=${JSON.stringify(input.ref)}; const el=document.querySelector('['+attr+'="'+ref+'"]'); if(!el)return {error:'STALE_REF'}; const tag=el.tagName.toLowerCase(),type=(el.getAttribute('type')||'').toLowerCase(); if(tag==='input'&&type==='file')return {error:'USE_UPLOAD'}; const r=el.getBoundingClientRect(),s=getComputedStyle(el); if(!(r.width>0&&r.height>0)||s.visibility==='hidden'||s.display==='none')return {error:'NOT_VISIBLE'}; if(el.disabled||el.getAttribute('aria-disabled')==='true')return {error:'DISABLED'}; let role=el.getAttribute('role')||(tag==='a'?'link':tag==='button'?'button':tag); el.focus({preventScroll:true}); el.click(); return {tag,role}; })()`); calls++
      if (clicked?.error) return result(false, 'failed', 0, { code: String(clicked.error), message: String(clicked.error === 'STALE_REF' ? 'Take a fresh inspect' : clicked.error === 'USE_UPLOAD' ? 'Use upload for file inputs' : 'Control is not actionable'), target: selected })
      return result(true, 'completed', 1, { target: selected, clicked: { tag: String(clicked.tag), role: String(clicked.role) } })
    }
    // upload: preflight exact file input, attach through CDP, then independently read FileList.
    const pre = await evaluate(session, `(() => { const el=document.querySelector('['+${JSON.stringify(REF_ATTR)}+'="${input.ref}"]'); if(!el)return 'STALE_REF'; if(el.tagName.toLowerCase()!=='input'||el.type!=='file')return 'NOT_A_FILE_INPUT'; if(el.disabled)return 'DISABLED'; return 'OK'; })()`); calls++
    if (pre !== 'OK') return result(false, 'failed', 0, { code: String(pre), message: pre === 'STALE_REF' ? 'Take a fresh inspect' : 'Ref is not an enabled file input', target: selected })
    await session.send('DOM.enable'); calls++
    const object = await session.send('Runtime.evaluate', { expression: `document.querySelector('['+${JSON.stringify(REF_ATTR)}+'="${input.ref}"]')`, returnByValue: false, objectGroup: 'sky-upload' }); calls++
    if (object?.exceptionDetails) return result(false, 'failed', 0, { code: 'FILE_INPUT_UNRESOLVED', message: 'Could not evaluate the file input reference', target: selected })
    const objectId = object?.result?.objectId
    if (typeof objectId !== 'string') return result(false, 'failed', 0, { code: 'FILE_INPUT_UNRESOLVED', message: 'Could not obtain a remote object for the file input', target: selected })
    try { await session.send('DOM.setFileInputFiles', { files: input.files, objectId }); calls++ } finally { await session.send('Runtime.releaseObject', { objectId }).catch(() => {}) ; calls++ }
    const actual = await evaluate(session, `(() => { const el=document.querySelector('['+${JSON.stringify(REF_ATTR)}+'="${input.ref}"]'); return el ? Array.from(el.files||[]).map(f=>({name:f.name,size:f.size})) : null; })()`); calls++
    if (!Array.isArray(actual)) return result(false, 'unverified', input.files.length, { code: 'FILE_LIST_UNREADABLE', message: 'The file input disappeared after attachment; verify the page before any retry', target: selected, mayHaveSideEffects: true })
    const files = input.files.map((file, index) => { const info = statSync(file); const observed = actual[index]; return { name: basename(file), sizeBytes: info.size, verified: !!observed && observed.name === basename(file) && observed.size === info.size } })
    if (actual.length !== files.length || files.some(file => !file.verified)) return result(false, 'unverified', files.length, { code: 'FILE_READBACK_MISMATCH', message: 'The file input FileList did not match the requested local files', target: selected, files, mayHaveSideEffects: true })
    // Real Chromium emits one native input and one native change event from
    // DOM.setFileInputFiles. Do not synthesize duplicates: applications that
    // start work in those handlers would otherwise receive the same files twice.
    return result(true, 'completed', files.length, { target: selected, files })
  } catch (error) {
    if (error instanceof CdpError) return result(false, error.code === 'BROWSER_UNAVAILABLE' || error.code.startsWith('CDP_CONNECT') ? 'unavailable' : 'failed', 0, { code: error.code, message: error.message.slice(0, 800), ...(selected ? { target: selected } : {}) })
    return result(false, 'failed', 0, { code: 'BROWSER_UNEXPECTED_ERROR', message: (error instanceof Error ? error.message : String(error)).slice(0, 800), ...(selected ? { target: selected } : {}) })
  } finally { session?.close() }
}

/** Cordis entry. Requires explicit enable + loopback endpoint; otherwise no tool is registered. */
export function apply(ctx: Context, config: SkyBrowserConfig = {}): void {
  const endpoint = resolveSkyBrowserEndpoint(config)
  if (!endpoint) return
  ctx.tools.register(createSkyBrowserTool({ endpoint, ...(config.timeoutMs === undefined ? {} : { timeoutMs: config.timeoutMs }) }))
}
