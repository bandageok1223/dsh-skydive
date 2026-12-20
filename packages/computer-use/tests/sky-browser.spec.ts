import { afterEach, describe, expect, it } from 'vitest'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { executeTestTool, mountCoreToolsRuntime } from './fixtures/dsh-runtime.ts'
import {
  apply, createSkyBrowserTool, executeSkyBrowser, normalizeSkyBrowserInput, resolveSkyBrowserEndpoint,
  SKY_BROWSER_ENDPOINT_ENV, SKY_BROWSER_TOOL_NAME,
} from '../src/sky-browser.ts'
import { executeSkyPlaybook } from '../src/sky-playbook.ts'

const cleanup: (() => Promise<void> | void)[] = []
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn() })

function testFile() {
  const dir = mkdtempSync(join(tmpdir(), 'sky-browser-'))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, '示例 稿件.mp4')
  writeFileSync(file, Buffer.alloc(4096, 7))
  return { dir, file }
}

describe('configuration, validation and privacy boundaries', () => {
  it('only resolves explicitly enabled plain loopback HTTP endpoints', () => {
    expect(resolveSkyBrowserEndpoint({}, {})).toBeUndefined()
    expect(resolveSkyBrowserEndpoint({ enabled: false, endpoint: 'http://127.0.0.1:9222' }, {})).toBeUndefined()
    expect(resolveSkyBrowserEndpoint({ enabled: true, endpoint: 'http://127.0.0.1:9222/' }, {})).toBe('http://127.0.0.1:9222')
    expect(resolveSkyBrowserEndpoint({}, { [SKY_BROWSER_ENDPOINT_ENV]: 'http://localhost:9333' })).toBe('http://localhost:9333')
    expect(resolveSkyBrowserEndpoint({ enabled: true, endpoint: 'http://127.0.0.1:9222' }, { [SKY_BROWSER_ENDPOINT_ENV]: '0' })).toBeUndefined()
    for (const bad of ['http://example.com:9222', 'https://127.0.0.1:9222', 'http://u:p@127.0.0.1:9222', 'http://127.0.0.1:9222/json', 'ws://127.0.0.1:9222']) {
      expect(() => resolveSkyBrowserEndpoint({ enabled: true, endpoint: bad }, {})).toThrow(/BROWSER_ENDPOINT_INVALID/)
    }
  })

  it('strictly normalizes each typed operation and rejects unknown/nonliteral inputs', () => {
    expect(normalizeSkyBrowserInput({ op: 'targets' })).toEqual({ op: 'targets' })
    expect(normalizeSkyBrowserInput({ op: 'inspect', query: '  标题 ', maxElements: 12 })).toMatchObject({ op: 'inspect', query: '标题', maxElements: 12 })
    expect(normalizeSkyBrowserInput({ op: 'fill', fields: [{ ref: 's1', text: 'hello\nworld' }] })).toMatchObject({ op: 'fill', fields: [{ ref: 's1', text: 'hello\nworld' }] })
    for (const bad of [
      null, {}, { op: 'evaluate', expression: 'alert(1)' }, { op: 'inspect', javascript: '1' }, { op: 'inspect', maxElements: 201 },
      { op: 'fill', fields: [] }, { op: 'fill', fields: [{ ref: 's1', text: 'a' }, { ref: 's1', text: 'b' }] },
      { op: 'fill', fields: [{ ref: 'css:body', text: 'a' }] }, { op: 'fill', fields: [{ ref: 's1', text: 'bad\u0000' }] },
      { op: 'click', ref: 's0' }, { op: 'click', ref: 's1', x: 10 }, { op: 'upload', ref: 's1', files: [] },
    ]) expect(() => normalizeSkyBrowserInput(bad)).toThrow()
  })

  it('canonicalizes only existing non-empty regular files and stays unavailable without configuration', async () => {
    const { dir, file } = testFile()
    const normalized = normalizeSkyBrowserInput({ op: 'upload', ref: 's9', files: [file] }) as any
    expect(normalized.files).toHaveLength(1)
    expect(basename(normalized.files[0])).toBe('示例 稿件.mp4')
    for (const bad of ['relative.mp4', join(dir, 'missing.mp4'), dir]) {
      expect(() => normalizeSkyBrowserInput({ op: 'upload', ref: 's9', files: [bad] })).toThrow()
    }
    const unavailable = await executeSkyBrowser({ op: 'inspect' }, {})
    expect(unavailable).toMatchObject({ ok: false, status: 'unavailable', code: 'BROWSER_NOT_CONFIGURED', dispatched: 0, mayHaveSideEffects: false })
    const invalid = await executeSkyBrowser({ op: 'click', ref: 'bad' }, { endpoint: 'http://127.0.0.1:9' })
    expect(invalid).toMatchObject({ ok: false, status: 'invalid', dispatched: 0 })
  })
})

const CHROME = [
  process.env.SKY_TEST_CHROME,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((candidate): candidate is string => typeof candidate === 'string' && existsSync(candidate))

const FIXTURE_HTML = [
  '<!doctype html><html><head><meta charset="utf-8"><title>Sky Browser Fixture</title></head><body>',
  '<h1>本地投稿表单夹具</h1>',
  '<label for="title">标题</label><input id="title" type="text" placeholder="请输入标题">',
  '<label for="desc">简介</label><textarea id="desc"></textarea>',
  '<label for="media">视频文件</label><input id="media" type="file" accept="video/*" style="display:none">',
  '<button id="prepare" type="button" onclick="document.getElementById(\'status\').textContent=\'表单已准备\'">准备投稿</button>',
  '<output id="status" aria-live="polite">等待选择文件</output>',
  '<script>window.__mediaEvents={input:0,change:0};media.addEventListener("input",()=>window.__mediaEvents.input++);media.addEventListener("change",()=>{window.__mediaEvents.change++;const f=media.files[0];document.getElementById("status").textContent=f?"已接收 "+f.name+" ("+f.size+") events="+window.__mediaEvents.input+"/"+window.__mediaEvents.change:"未选择"})</script>',
  '</body></html>',
].join('')

async function startFixture(): Promise<{ endpoint: string; rootUrl: string; targetId: string }> {
  const server: Server = createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(FIXTURE_HTML) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  cleanup.push(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections?.() }))
  const address = server.address() as any
  const rootUrl = `http://127.0.0.1:${address.port}/upload-fixture`
  const profile = mkdtempSync(join(tmpdir(), 'sky-browser-profile-'))
  const child: ChildProcess = spawn(CHROME!, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', `--user-data-dir=${profile}`, rootUrl], { stdio: 'ignore', windowsHide: true })
  cleanup.push(async () => {
    if (child.pid && process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    else child.kill('SIGKILL')
    for (let attempt = 0; attempt < 20; attempt++) {
      try { rmSync(profile, { recursive: true, force: true }); return } catch { await new Promise(resolve => setTimeout(resolve, 100)) }
    }
  })
  const portFile = join(profile, 'DevToolsActivePort')
  const started = Date.now()
  while (!existsSync(portFile) || readFileSync(portFile, 'utf8').split(/\r?\n/).length < 2) {
    if (Date.now() - started > 15_000) throw new Error('Chrome did not expose DevToolsActivePort')
    await new Promise(resolve => setTimeout(resolve, 80))
  }
  const [port, path] = readFileSync(portFile, 'utf8').trim().split(/\r?\n/)
  const endpoint = `http://127.0.0.1:${Number(port)}`
  // Browser-level path in the file is not the page target. Resolve one fixture page from /json/list.
  expect(path).toMatch(/^\/devtools\/browser\//)
  let targetId: string | undefined
  const deadline = Date.now() + 8_000
  while (Date.now() < deadline) {
    const targets = await (await fetch(`${endpoint}/json/list`)).json() as any[]
    const page = targets.find(item => item.type === 'page' && item.url.startsWith(rootUrl))
    if (page) { targetId = page.id; break }
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  if (!targetId) throw new Error('Fixture page target did not appear')
  // The target can exist while its document is still committing/fetching.
  // Wait for the actual fixture DOM before handing it to a test.
  let ready = false
  const readyDeadline = Date.now() + 8_000
  while (Date.now() < readyDeadline) {
    const probe = await executeSkyBrowser({ op: 'inspect', targetId }, { endpoint })
    if (probe.ok && probe.page?.title === 'Sky Browser Fixture' && (probe.refs?.length ?? 0) >= 4) { ready = true; break }
    await new Promise(resolve => setTimeout(resolve, 75))
  }
  if (!ready) throw new Error('Fixture document did not become interactive in time')
  return { endpoint, rootUrl, targetId }
}

describe.skipIf(!CHROME)('real headless Chromium structured controls (isolated temp profile)', () => {
  it('fills framework-notifying text controls, clicks, and attaches a local file directly with readback', async () => {
    const { endpoint, targetId, rootUrl } = await startFixture()
    const { file } = testFile()
    const listed = await executeSkyBrowser({ op: 'targets' }, { endpoint })
    expect(listed).toMatchObject({ ok: true, status: 'completed', op: 'targets' })
    expect(listed.targets?.some(target => target.id === targetId && target.url.startsWith(rootUrl))).toBe(true)

    const first = await executeSkyBrowser({ op: 'inspect', targetId }, { endpoint })
    expect(first.ok).toBe(true)
    expect(first.page?.title).toBe('Sky Browser Fixture')
    const titleRef = first.refs?.find(ref => ref.name === '标题')?.ref
    const descRef = first.refs?.find(ref => ref.name === '简介')?.ref
    const fileRef = first.refs?.find(ref => ref.type === 'file')?.ref
    expect(titleRef).toBeTruthy(); expect(descRef).toBeTruthy(); expect(fileRef).toBeTruthy()
    expect(first.refs?.find(ref => ref.type === 'file')).toMatchObject({ hidden: true, role: 'textbox' })
    expect(JSON.stringify(first.refs)).not.toContain('password')

    const title = '一句话，电脑自己把活干完？"draft"'
    const desc = '第一行\n第二行 with \\ backslash & <literal>'
    const filled = await executeSkyBrowser({ op: 'fill', targetId, fields: [{ ref: titleRef!, text: title }, { ref: descRef!, text: desc }] }, { endpoint })
    expect(filled).toMatchObject({ ok: true, status: 'completed', dispatched: 2 })
    expect(filled.fields).toHaveLength(2)
    expect(filled.fields?.every(field => field.verified)).toBe(true)

    const second = await executeSkyBrowser({ op: 'inspect', targetId }, { endpoint })
    expect(second.refs?.find(ref => ref.name === '标题')?.value).toBe(title)
    expect(second.refs?.find(ref => ref.name === '简介')?.value).toBe(desc)
    const freshFileRef = second.refs?.find(ref => ref.type === 'file')?.ref
    const buttonRef = second.refs?.find(ref => ref.name === '准备投稿')?.ref
    expect(buttonRef).toBeTruthy()

    const clicked = await executeSkyBrowser({ op: 'click', targetId, ref: buttonRef! }, { endpoint })
    expect(clicked).toMatchObject({ ok: true, status: 'completed', dispatched: 1, clicked: { tag: 'button', role: 'button' } })

    const uploaded = await executeSkyBrowser({ op: 'upload', targetId, ref: freshFileRef!, files: [file] }, { endpoint })
    expect(uploaded).toMatchObject({ ok: true, status: 'completed', dispatched: 1 })
    expect(uploaded.files).toEqual([{ name: '示例 稿件.mp4', sizeBytes: 4096, verified: true }])

    const verified = await executeSkyBrowser({ op: 'inspect', targetId }, { endpoint })
    expect(verified.refs?.find(ref => ref.type === 'file')?.files).toEqual(['示例 稿件.mp4'])
    expect(verified.textExcerpt).toContain('已接收 示例 稿件.mp4 (4096)')
    expect(verified.textExcerpt).toContain('events=1/1')
    console.log('SKY_BROWSER_SMOKE', JSON.stringify({ inspectMs: first.metrics.durationMs, fillMs: filled.metrics.durationMs, clickMs: clicked.metrics.durationMs, uploadMs: uploaded.metrics.durationMs, verifyMs: verified.metrics.durationMs }))
  }, 30_000)

  it('fails closed on stale refs, wrongly-targeted controls, and ambiguous pages without claiming success', async () => {
    const { endpoint, targetId } = await startFixture()
    const { file } = testFile()
    const first = await executeSkyBrowser({ op: 'inspect', targetId }, { endpoint })
    const titleRef = first.refs?.find(ref => ref.name === '标题')!.ref
    const fileRef = first.refs?.find(ref => ref.type === 'file')!.ref
    const pages = await executeSkyBrowser({ op: 'targets' }, { endpoint })
    if ((pages.targets?.length ?? 0) > 1) {
      const ambiguous = await executeSkyBrowser({ op: 'inspect' }, { endpoint })
      expect(ambiguous).toMatchObject({ ok: false, status: 'ambiguous', code: 'TARGET_AMBIGUOUS', dispatched: 0 })
    } else {
      // With one page the explicit id is optional; it remains valid to pass it on every action.
      expect(await executeSkyBrowser({ op: 'inspect' }, { endpoint })).toMatchObject({ ok: true, status: 'completed' })
    }
    // Headless Chrome may expose additional internal pages; explicitly pass the fixture id for every data action above.
    const wrongType = await executeSkyBrowser({ op: 'upload', targetId, ref: titleRef, files: [file] }, { endpoint })
    expect(wrongType).toMatchObject({ ok: false, code: 'NOT_A_FILE_INPUT', dispatched: 0, mayHaveSideEffects: false })
    const wrongClick = await executeSkyBrowser({ op: 'click', targetId, ref: fileRef }, { endpoint })
    expect(wrongClick).toMatchObject({ ok: false, code: 'USE_UPLOAD', dispatched: 0 })
    await executeSkyBrowser({ op: 'inspect', targetId, query: '不存在的控件' }, { endpoint })
    const stale = await executeSkyBrowser({ op: 'fill', targetId, fields: [{ ref: titleRef, text: 'must not write' }] }, { endpoint })
    expect(stale).toMatchObject({ ok: false, code: 'STALE_REF', dispatched: 0, mayHaveSideEffects: false })
  }, 30_000)

  it('replays one versioned parameterized playbook twice with different values through the real browser', async () => {
    const { endpoint, targetId } = await startFixture()
    const { dir, file } = testFile()
    const secondFile = join(dir, '第二轮视频.mp4')
    writeFileSync(secondFile, Buffer.alloc(8192, 9))
    const recipe = {
      schemaVersion: 1, name: 'local-upload-form', version: '1.0.0', description: 'Upload a local file on the fixture form.',
      params: { title: { type: 'string', minLength: 1, maxLength: 200 }, desc: { type: 'string', minLength: 0, maxLength: 2000 }, video: { type: 'file' } },
      steps: [
        { id: 'details', action: 'fill', fields: [{ target: { name: '标题', role: 'textbox', type: 'text' }, text: '{{title}}' }, { target: { name: '简介', role: 'textbox' }, text: '{{desc}}' }] },
        { id: 'prepare', action: 'click', target: { name: '准备投稿', role: 'button' } },
        { id: 'attach', action: 'upload', target: { type: 'file' }, file: '{{video}}' },
        { id: 'accepted', action: 'expect', text: '已接收 {{videoName}}', timeoutMs: 3000 },
      ],
    }
    writeFileSync(join(dir, 'local-upload-form.json'), JSON.stringify(recipe))
    expect(await executeSkyPlaybook({ op: 'list' }, { recipesDir: dir })).toMatchObject({ ok: true, recipes: [{ name: 'local-upload-form', params: ['title', 'desc', 'video'] }] })
    const previewParams = { title: '不会派发的预览标题', desc: '不会写入', video: file }
    const preview = await executeSkyPlaybook({ op: 'run', name: 'local-upload-form', params: previewParams }, { recipesDir: dir })
    expect(preview).toMatchObject({ ok: true, status: 'preview', metrics: { browserCalls: 0 } })
    expect((await executeSkyBrowser({ op: 'inspect', targetId }, { endpoint })).refs?.find(ref => ref.name === '标题')?.value).toBe('')

    const first = await executeSkyPlaybook({ op: 'run', name: 'local-upload-form', mode: 'run', targetId, params: { title: '第一轮参数标题', desc: '第一轮简介\n第二行', video: file } }, { recipesDir: dir, endpoint })
    expect(first).toMatchObject({ ok: true, status: 'completed', name: 'local-upload-form', recipeVersion: '1.0.0', dispatched: 4, mayHaveSideEffects: true })
    expect(first.completed?.map(step => [step.id, step.ok])).toEqual([['details', true], ['prepare', true], ['attach', true], ['accepted', true]])
    expect(first.final?.textExcerpt).toContain('已接收 示例 稿件.mp4 (4096) events=1/1')

    const second = await executeSkyPlaybook({ op: 'run', name: 'local-upload-form', mode: 'run', targetId, params: { title: '第二轮复用标题', desc: '同一配方，不同参数', video: secondFile } }, { recipesDir: dir, endpoint })
    expect(second).toMatchObject({ ok: true, status: 'completed', name: 'local-upload-form', dispatched: 4 })
    expect(second.final?.textExcerpt).toContain('已接收 第二轮视频.mp4 (8192) events=2/2')
    const finalSnapshot = await executeSkyBrowser({ op: 'inspect', targetId }, { endpoint })
    expect(finalSnapshot.refs?.find(ref => ref.name === '标题')?.value).toBe('第二轮复用标题')
    expect(finalSnapshot.refs?.find(ref => ref.name === '简介')?.value).toBe('同一配方，不同参数')
    expect(finalSnapshot.refs?.find(ref => ref.type === 'file')?.files).toEqual(['第二轮视频.mp4'])
  }, 30_000)
})

describe('Cordis registration', () => {
  it('registers a closed typed schema only with an explicit loopback endpoint', async () => {
    const ctx = new Context(); cleanup.push(() => ctx.fiber.dispose())
    await mountCoreToolsRuntime(ctx)
    apply(ctx, {})
    expect(ctx.tools.get(SKY_BROWSER_TOOL_NAME)).toBeUndefined()
    apply(ctx, { enabled: true, endpoint: 'http://127.0.0.1:9' })
    const tool = ctx.tools.get(SKY_BROWSER_TOOL_NAME)
    expect(tool?.name).toBe('sky_browser')
    expect(tool?.parameters).toMatchObject({ type: 'object', required: ['op'], additionalProperties: false })
    expect((tool?.parameters as any).properties.op.enum).toEqual(['targets', 'inspect', 'fill', 'click', 'upload'])
    expect(JSON.stringify(tool?.parameters)).not.toContain('expression')
    const result = await executeTestTool(ctx, { signal: new AbortController().signal, callId: ToolCallId('sky-browser-invalid'), name: SKY_BROWSER_TOOL_NAME, arguments: { op: 'inspect', javascript: 'blocked' } })
    expect(result.isError).toBe(false)
    expect((result as any).value).toMatchObject({ ok: false, status: 'invalid', dispatched: 0 })
  })
})
