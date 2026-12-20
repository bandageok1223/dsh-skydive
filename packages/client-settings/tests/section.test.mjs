import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createContext, runInContext } from 'node:vm'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '../../..')
const json = (body) => ({ ok: true, status: 200, async text() { return JSON.stringify(body) } })
const fail = (status, body) => ({ ok: false, status, async text() { return JSON.stringify(body) } })

async function settle() {
  for (let index = 0; index < 10; index += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

function find(node, predicate, found = []) {
  if (!node || typeof node !== 'object') return found
  if (predicate(node)) found.push(node)
  for (const child of node.children ?? []) find(child, predicate, found)
  return found
}

/** Every string rendered under a node, joined for plain-text assertions. */
function said(node) {
  if (typeof node === 'string') return node
  if (node == null || typeof node !== 'object') return ''
  return (node.children ?? []).map(said).join('')
}

function buttonWithText(view, label) {
  return find(view, (node) => node.type === 'button' && said(node) === label)[0]
}

/** A settings card by its visible title (the h4 in its header). */
function cardByTitle(view, title) {
  return find(view, (node) => node.type === 'section'
    && String(node.props?.className).split(' ').includes('dsh-skydive-set-card')
    && find(node, (child) => child.type === 'h4' && said(child) === title).length === 1)[0]
}

function hasExactClass(node, className) {
  return String(node?.props?.className).split(' ').includes(className)
}

function readyVoiceModels() {
  const model = { present: true, downloading: false, progress: 0 }
  return { wake: { ...model }, tts: { ...model }, asr: { ...model } }
}

function loadSection(hooks = {}) {
  const calls = []
  const styles = []
  let mode = 'ready'
  let jump = null
  let settingsOpen = null
  const shellEntries = []
  const sectionEntries = []
  let workspace
  const intervals = []
  const snapshot = {
    supported: true,
    ballEnabled: true,
    helperError: '',
    helperPhase: '',
    voice: {
      voiceEnabled: true,
      continuous: true,
      commandEnabled: true,
      ttsEnabled: true,
      ttsBackend: 'local',
      ttsSpeed: 1.5,
      ttsVolume: 1,
    },
    voiceModels: readyVoiceModels(),
    voiceDownloadCancelAvailable: false,
    qwenVoices: [],
    voiceMic: null,
    overlay: { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'max' },
    background: { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'max' },
    observationFrameEnabled: true,
    indicatorSize: 48,
    annotationDurationMs: 5000,
    contextAutoRenew: true,
    contextTokenThreshold: 100000,
    agentStatus: {
      sessionId: 'session-current',
      provider: 'qwen-token-plan-cn',
      model: 'deepseek-v4.1-flash-1214',
      reasoningEffort: 'low',
      contextTokens: 123000,
      contextWindow: 1000000,
      contextSource: 'reported',
      contextThreshold: 100000,
      effectiveContextThreshold: 100000,
      autoRenew: true,
    },
    tcc: { applicable: true, appName: 'DeepSeek Harness', screen: 'missing', accessibility: 'granted' },
    workspace: {
      path: '/Users/test/.dsh/dsh_skydive',
      defaultPath: '/Users/test/.dsh/dsh_skydive',
      custom: false,
    },
    update: {
      currentVersion: '0.1.0',
      installedVersion: '0.1.0',
      latestVersion: null,
      available: false,
      checking: false,
      updating: false,
      canUpdate: true,
      autoCheck: true,
      checkedAt: null,
      restartRequired: false,
      installing: false,
      error: null,
      pendingBuilds: [],
    },
    // Retired host fields: the new page must ignore them completely.
    avatarUrl: '/.dsh-skydive/avatar?v=0',
    avatarPresetId: null,
    avatarPresets: [{ id: 'whale-deep', url: '/.dsh-skydive/avatar/preset/whale-deep' }],
    selectionEnabled: true,
    selectionAvailable: true,
    lassoSatellite: { enabled: true, skin: 'classic', position: 'bottom-right', length: 26, balance: false },
    lassoBalance: { text: '¥12.34', full: '¥12.34', state: 'ready' },
    millifractionEnabled: false,
    history: { available: true, retentionDays: 30, cleaning: false },
    whatsNew: { id: '0.3.4', version: '0.3.4' },
  }
  const catalog = {
    groups: [{
      id: 'deepseek-official',
      name: 'DeepSeek',
      models: [{
        id: 'deepseek-flash',
        name: 'Flash',
        reasoning: { efforts: [{ id: 'max', name: 'Max' }, { id: 'high', name: 'High' }], defaultEffort: 'max' },
      }, {
        id: 'deepseek-pro',
        name: 'Pro',
      }],
    }],
  }
  const stateSlots = []
  const effects = []
  const ran = new Set()
  let cursor = 0
  const React = {
    createElement(type, props, ...children) {
      const flat = children.flat(Infinity).filter((child) => child != null && child !== false && child !== true)
      if (typeof type === 'function') return type(props ?? {})
      return { type, props: props ?? {}, children: flat }
    },
    useState(initial) {
      const index = cursor++
      if (stateSlots[index] === undefined) stateSlots[index] = { current: initial }
      const slot = stateSlots[index]
      return [slot.current, (next) => {
        slot.current = typeof next === 'function' ? next(slot.current) : next
      }]
    },
    /** Same slot bookkeeping as useState, without a setter: the box survives every render. */
    useRef(initial) {
      const index = cursor++
      if (stateSlots[index] === undefined) stateSlots[index] = { current: initial }
      return stateSlots[index]
    },
    useEffect(effect) {
      effects[cursor] = effect
      cursor += 1
    },
  }
  let plugin
  let registered
  const sandbox = {
    AbortController,
    window: {},
    document: {
      documentElement: { lang: '' },
      getElementById: (id) => styles.find((node) => node.id === id) ?? null,
      head: { append(node) { styles.push(node) } },
      createElement(tag) { return { id: '', textContent: '', tag } },
    },
    navigator: { language: 'zh-CN' },
    fetch: async (path, options = {}) => {
      calls.push({ path, options })
      const custom = hooks.answer?.(path, options, snapshot)
      if (custom !== undefined) return custom
      if (String(path).includes('token') || String(path).startsWith('http')) throw new Error(`credentialed fetch ${path}`)
      if (path === '/.dsh-skydive/jump') {
        if (options.method === 'POST') return json({ ok: true })
        if (jump === null) return fail(404, { error: 'missing' })
        return json(jump)
      }
      if (path === '/.dsh-skydive/settings-open') {
        if (options.method === 'POST') {
          if (settingsOpen !== null && settingsOpen.at === JSON.parse(options.body).at) settingsOpen = null
          return json({ ok: true })
        }
        return json({
          at: settingsOpen === null ? null : settingsOpen.at,
          section: settingsOpen === null ? null : settingsOpen.section ?? null,
        })
      }
      if (path === '/.dsh-skydive/settings') {
        return json(mode === 'linux' ? { ...snapshot, supported: false, tcc: { ...snapshot.tcc, applicable: false } } : snapshot)
      }
      if (path === '/.dsh-skydive/models') return json(catalog)
      if (options.method !== 'POST') return fail(404, { error: 'missing' })
      const body = options.body ? JSON.parse(options.body) : {}
      if (path === '/.dsh-skydive/ball') snapshot.ballEnabled = body.enabled
      else if (path === '/.dsh-skydive/runtime/redownload') { snapshot.helperError = ''; snapshot.helperPhase = 'downloading' }
      else if (path === '/.dsh-skydive/observation-frame') snapshot.observationFrameEnabled = body.enabled
      else if (path === '/.dsh-skydive/indicator-size') snapshot.indicatorSize = body.size
      else if (path === '/.dsh-skydive/annotation-duration') snapshot.annotationDurationMs = body.durationMs
      else if (path === '/.dsh-skydive/context-policy') {
        if (typeof body.autoRenew === 'boolean') snapshot.contextAutoRenew = body.autoRenew
        if (Number.isInteger(body.tokenThreshold)) snapshot.contextTokenThreshold = body.tokenThreshold
      }
      else if (path === '/.dsh-skydive/overlay-model') snapshot.overlay = body
      else if (path === '/.dsh-skydive/background-model') snapshot.background = body
      else if (path === '/.dsh-skydive/update/check') snapshot.update = { ...snapshot.update, latestVersion: '0.2.0', available: true, checkedAt: 1700000000000 }
      else if (path === '/.dsh-skydive/update/install') {
        snapshot.update = body.approvedBuilds
          ? { ...snapshot.update, error: null, pendingBuilds: [], updating: true }
          : { ...snapshot.update, updating: true }
      } else if (path === '/.dsh-skydive/update/auto') snapshot.update = { ...snapshot.update, autoCheck: body.enabled }
      else if (path === '/.dsh-skydive/workspace/pick') return json({ path: '/tmp/picked-workspace' })
      else if (path === '/.dsh-skydive/workspace') {
        if (body.path === '/not-empty') return fail(400, { error: 'workspace-not-empty' })
        if (body.path === '/running') return fail(409, { error: 'workspace-running' })
        snapshot.workspace = { ...snapshot.workspace, path: body.path, custom: body.path !== snapshot.workspace.defaultPath }
      } else if (path === '/.dsh-skydive/voice') snapshot.voice = body
      else if (path === '/.dsh-skydive/voice/download') {
        const model = snapshot.voiceModels[body.kind]
        if (model.downloading) return json(snapshot)
        if (model.present) {
          snapshot.voiceModels = { ...snapshot.voiceModels, [body.kind]: { ...model, notice: 'present' } }
          return json(snapshot)
        }
        snapshot.voiceModels = { ...snapshot.voiceModels, [body.kind]: { ...model, downloading: true, progress: 0 } }
      } else if (path === '/.dsh-skydive/voice/cancel') {
        if (snapshot.voiceDownloadCancelAvailable !== true) return fail(409, { error: 'voice-cancel-unavailable' })
        const model = snapshot.voiceModels[body.kind]
        snapshot.voiceModels = { ...snapshot.voiceModels, [body.kind]: { ...model, downloading: false, progress: 0 } }
      } else if (path === '/.dsh-skydive/voice/mic' || path === '/.dsh-skydive/tcc') {
        // Recorded; the host opens the OS pane and the snapshot is unchanged here.
      } else {
        return fail(404, { error: 'missing' })
      }
      return json(snapshot)
    },
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length },
    clearInterval: () => {},
    console,
  }
  sandbox.window.__ModuleLoader__ = {
    load(spec) {
      plugin = spec.factory((id) => {
        if (id === 'react') return React
        throw new Error(id)
      })
      return plugin
    },
  }
  runInContext(readFileSync(join(here, '../client.js'), 'utf8'), createContext(sandbox))
  const ctx = {
    // This fixture doesn't provide the session navigation or layout services.
    inject() {},
    slots: {
      inject(_name, register) { register() },
      register(spec, Component) {
        const entry = { spec, Component }
        if (spec.id === 'skydive') registered = entry
        if (!sectionEntries.some((row) => row.options && row.options.id === spec.id)) {
          sectionEntries.push({ options: { id: spec.id } })
        }
      },
      entries(name) {
        if (name === 'sidebar.settings') return shellEntries
        if (name === 'settings.section') return sectionEntries
        return []
      },
    },
    get(name) {
      return name === 'uiWorkspace' ? workspace : undefined
    },
    effect(run) { return run() },
  }
  plugin.apply(ctx)

  function render() {
    cursor = 0
    const injected = typeof registered.spec.inject === 'function' ? registered.spec.inject() : {}
    return registered.Component(injected)
  }
  async function flush() {
    for (let index = 0; index < effects.length; index += 1) {
      if (effects[index] === undefined || ran.has(index)) continue
      ran.add(index)
      await effects[index]()
    }
    await settle()
  }
  return {
    calls,
    spec: registered.spec,
    snapshot,
    catalog,
    styles,
    /** A hot reload applies the plugin again over the same document. */
    reapply() { plugin.apply(ctx) },
    render,
    flush,
    /** Re-render the page, then run every registered interval once (timers persist). */
    async tick() {
      ran.clear()
      for (let index = 0; index < effects.length; index += 1) {
        if (effects[index] === undefined || ran.has(index)) continue
        ran.add(index)
        await effects[index]()
      }
      await settle()
      for (const interval of [...intervals]) await interval.fn()
      await settle()
      return intervals.length
    },
    setMode(next) { mode = next },
    setJump(next) { jump = next },
    setShell(next) {
      shellEntries.length = 0
      if (next !== undefined) shellEntries.push({ component: null, options: {}, store: next })
    },
    dropSection() { sectionEntries.length = 0 },
    setSettingsOpen(next) { settingsOpen = next },
    setWorkspace(next) { workspace = next },
    setLang(next) { sandbox.document.documentElement.lang = next },
    setUpdate(next) { snapshot.update = next === null ? undefined : { ...snapshot.update, ...next } },
    reset() {
      stateSlots.length = 0
      effects.length = 0
      ran.clear()
    },
  }
}

describe('Skydive settings section', () => {
  it('registers only the Skydive section and renders the five Skydive groups', async () => {
    const page = loadSection()
    assert.equal(page.spec.id, 'skydive')
    assert.equal(page.spec.order, 25)
    assert.equal(page.spec.name, 'settings.section')
    assert.equal(page.spec.label(), 'Skydive')
    let view = page.render()
    await page.flush()
    view = page.render()
    assert.deepEqual(page.calls.map((call) => call.path), ['/.dsh-skydive/settings', '/.dsh-skydive/models'])

    const groups = find(view, (node) => node.props?.['data-group'])
    assert.deepEqual(groups.map((group) => group.props['data-group']), ['general', 'voice', 'screen', 'agent', 'privacy'])
    assert.deepEqual(groups.map((group) => find(group, (node) => node.type === 'h3')[0].children[0]),
      ['通用', '语音对话', '屏幕与操作', 'Agent', '权限与隐私'])
    for (const group of groups) {
      assert.equal(group.props['aria-labelledby'], `dsh-skydive-set-group-${group.props['data-group']}`)
    }

    // No whale gallery, no avatars and no retired skydive widgets on screen.
    assert.equal(find(view, (node) => node.type === 'img').length, 0)
    const text = said(view)
    for (const retired of [
      'DeepSeek 鲸鱼标识', '选择图片', '恢复默认头像', '千分比坐标', '划词工具栏', '圈选截图', '小卫星球',
      '进入互联设置', '旧会话清理', '保留期限', '语音唤醒', '灵敏度', '增强分', '判定粒度', '唤醒后的回复语',
      '插话关键词', '退下口令', '退下后的回复语', '空闲后取消固定', '千问', '百炼', '提问提示语', '播报方式',
      '唤醒模型',
    ]) {
      assert.equal(text.includes(retired), false, `retired setting is gone: ${retired}`)
    }
    // The Access permission chip explanation is not the retired skydive whitelist.
    assert.equal(text.includes('Access 权限芯片'), true)
    assert.equal(text.includes('无需唤醒词'), true)

    // Retired host fields in the snapshot are ignored: no old endpoint is called on load.
    const paths = page.calls.map((call) => call.path)
    for (const old of ['/.dsh-skydive/avatar', '/.dsh-skydive/lasso-satellite', '/.dsh-skydive/millifraction', '/.dsh-skydive/selection', '/.dsh-skydive/history', '/.dsh-skydive/mesh', '/.dsh-skydive/whats-new']) {
      assert.equal(paths.some((path) => path.startsWith(old)), false, `no request to ${old}`)
    }

    const pkg = JSON.parse(readFileSync(join(here, '../package.json'), 'utf8'))
    assert.equal(pkg.name, '@dsh-skydive/client-ui-settings-skydive')
    assert.equal(pkg.exports['./client'], './client.js')
    assert.deepEqual(pkg.dsh.client.inject, ['@deepseek-ai/dsh-client-ui-settings'])
  })

  it('rewrites its stylesheet when the plugin is applied again', () => {
    const page = loadSection()
    assert.equal(page.styles.length, 1, 'one stylesheet per document')
    const node = page.styles[0]
    assert.equal(node.id, 'dsh-skydive-settings-style')
    assert.match(node.textContent, /\.dsh-skydive-set-group \{/, 'the group layout is styled')
    assert.match(node.textContent, /\.dsh-skydive-set-voice-field-range \{/, 'the speech sliders are styled')
    assert.doesNotMatch(node.textContent, /dsh-skydive-set-presets|dsh-skydive-set-lasso-layout|dsh-skydive-mesh-toggle/)
    node.textContent = 'stale rules'
    page.reapply()
    assert.equal(page.styles.length, 1, 'no second stylesheet node')
    assert.match(node.textContent, /\.dsh-skydive-set-group \{/, 'the live node is rewritten, not left stale')
  })

  it('speaks English when the main window switches <html lang>', async () => {
    const page = loadSection()
    page.setLang('en-US')
    assert.equal(page.spec.label(), 'Skydive')
    let view = page.render()
    await page.flush()
    view = page.render()
    const groups = find(view, (node) => node.props?.['data-group'])
    assert.deepEqual(groups.map((group) => find(group, (node) => node.type === 'h3')[0].children[0]),
      ['General', 'Voice', 'Screen & Control', 'Agent', 'Permissions & Privacy'])
    const text = said(view)
    for (const phrase of [
      'Enable Skydive', 'Launch shortcut', 'Version & updates', 'Skydive indicator',
      'Continuous mode', 'Voice input', 'Spoken replies',
      'Voice models', 'Speech recognition (ASR)', 'Speech synthesis (TTS)',
      'Indicator size', 'Skydive Agent', 'Background Agent', 'Agent workspace',
      'Long-session refresh', 'Refresh threshold (tokens)',
      'Default 100000 tokens, range 16000–2000000.',
      'Current session: qwen-token-plan-cn / deepseek-v4.1-flash-1214 · reasoning low · context ~123k / 1M tokens · auto-renew @ 100k',
      'Model and reasoning effort are still changed in the existing selectors',
      'Mac permissions', 'Access permission chip', 'Privacy',
    ]) {
      assert.equal(text.includes(phrase), true, `English copy is present: ${phrase}`)
    }
    const englishContext = cardByTitle(view, 'Long-session refresh')
    assert.ok(englishContext)
    assert.equal(find(englishContext, (node) => node.props?.['aria-label'] === 'Enable long-session refresh')[0].props['aria-checked'], 'true')
    assert.equal(find(englishContext, (node) => node.props?.['aria-label'] === 'Refresh threshold (tokens)')[0].props.value, '100000')
    // Every key exists in both locales.
    const client = readFileSync(join(here, '../client.js'), 'utf8')
    const zhText = client.slice(client.indexOf('    const zh = {') + '    const zh = '.length, client.indexOf('    const en = {'))
    const enText = client.slice(client.indexOf('    const en = {') + '    const en = '.length, client.indexOf('    // The main window'))
    const zh = Function(`return ${zhText.trim().replace(/,$/, '')}`)()
    const en = Function(`return ${enText.trim().replace(/,$/, '')}`)()
    assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
  })

  it('enables Skydive, explains the shortcut and reports the helper status', async () => {
    const page = loadSection()
    let view = page.render()
    await page.flush()
    view = page.render()

    const ball = find(view, (node) => node.props?.['aria-label'] === '启用 Skydive')[0]
    assert.ok(ball)
    assert.equal(ball.props['aria-checked'], 'true')
    ball.props.onClick()
    await settle()
    const ballCall = page.calls.at(-1)
    assert.equal(ballCall.path, '/.dsh-skydive/ball')
    assert.deepEqual(JSON.parse(ballCall.options.body), { enabled: false })
    view = page.render()
    assert.equal(find(view, (node) => node.props?.['aria-label'] === '启用 Skydive')[0].props['aria-checked'], 'false')
    // Turn it back on: the snapshot now reports the indicator as enabled again.
    find(view, (node) => node.props?.['aria-label'] === '启用 Skydive')[0].props.onClick()
    await settle()
    view = page.render()
    assert.equal(find(view, (node) => node.props?.['aria-label'] === '启用 Skydive')[0].props['aria-checked'], 'true')

    const keys = find(view, (node) => node.props?.['aria-label'] === 'Ctrl+Space')[0]
    assert.ok(keys, 'the launch shortcut is shown as keys')
    assert.deepEqual(find(keys, (node) => node.type === 'kbd').map((node) => said(node)), ['Ctrl', 'Space'])
    const text = said(view)
    // 0.8.0: Ctrl+Space shows/minimizes the widget; Ctrl+D switches Voice/Typing while continuous voice is on.
    assert.match(text, /显示或最小化顶部 Skydive 控件（不会暂停聆听）。连续语音开启时，Ctrl\+D 在语音与打字之间切换。/)

    const status = () => said(find(page.render(), (node) => String(node.props?.className).includes('dsh-skydive-set-status'))[0])
    assert.equal(status(), '运行中')

    page.snapshot.helperPhase = 'downloading'
    await page.tick()
    view = page.render()
    assert.equal(status(), '正在准备运行时…')
    page.snapshot.helperPhase = ''
    page.snapshot.helperError = 'helper-exited'
    await page.tick()
    view = page.render()
    assert.equal(status(), '未运行')
    page.snapshot.helperError = ''
  })

  it('shows the runtime wait and its failure as notices whose button downloads again', async () => {
    const page = loadSection()
    const notice = (view, tone) => find(view, (node) => node.props?.className === `dsh-skydive-set-notice is-${tone}`)[0]
    const actionOf = (node) => find(node, (child) => child.type === 'button' && String(child.props?.className).includes('dsh-skydive-set-notice-action'))[0]

    page.snapshot.helperPhase = 'downloading'
    let view = page.render()
    await page.flush()
    view = page.render()
    const waiting = notice(view, 'wait')
    assert.ok(waiting, 'the wait is a notice block, not a bare grey line')
    assert.match(said(waiting), /正在下载 Skydive 运行时/)
    assert.match(said(waiting), /124–150 MB/)
    const waitAction = actionOf(waiting)
    assert.ok(waitAction, 'the wait carries its own action, so an interrupted download can be restarted')
    assert.equal(said(waitAction), '重新下载')
    waitAction.props.onClick()
    await settle()
    assert.equal(page.calls.at(-1).path, '/.dsh-skydive/runtime/redownload', 'the wait action downloads again')

    page.snapshot.helperPhase = ''
    page.snapshot.helperError = 'runtime-download'
    await page.tick()
    view = page.render()
    const failed = notice(view, 'error')
    assert.ok(failed, 'the failure is a notice block')
    assert.match(said(failed), /Skydive 运行时下载失败/)
    assert.match(said(failed), /不用重启应用/)
    const action = actionOf(failed)
    assert.ok(action, 'the failure carries a download button')
    assert.equal(said(action), '重新下载')
    assert.doesNotMatch(String(action.props.className), /ghost/)
    action.props.onClick()
    await settle()
    assert.equal(page.calls.at(-1).path, '/.dsh-skydive/runtime/redownload')
    assert.equal(JSON.parse(page.calls.at(-1).options.body).enabled, undefined, 'a redownload is not a ball toggle')

    page.snapshot.helperError = 'helper-exited'
    await page.tick()
    view = page.render()
    const exited = notice(view, 'error')
    assert.match(said(exited), /Skydive 标识没能启动/)
    const retry = actionOf(exited)
    assert.equal(said(retry), '重试')
    retry.props.onClick()
    await settle()
    assert.equal(page.calls.at(-1).path, '/.dsh-skydive/ball')
    assert.deepEqual(JSON.parse(page.calls.at(-1).options.body), { enabled: true }, 'retry asks the host to start the indicator again')
    assert.equal(notice(page.render(), 'error') !== undefined, true)
    page.snapshot.helperError = ''
    page.snapshot.helperPhase = ''
  })

  it('offers the new version and installs it without leaving the page', async () => {
    const page = loadSection()
    let view = page.render()
    await page.flush()
    view = page.render()
    const texts = () => said(view)
    assert.match(texts(), /当前版本 0\.1\.0。/)
    assert.ok(find(view, (node) => node.props?.['aria-label'] === '自动检查更新')[0], 'the automatic check is switchable')
    assert.equal(buttonWithText(view, '更新'), undefined, 'no update is offered before one is known')

    const check = buttonWithText(view, '检查更新')
    assert.ok(check, 'a manual check is always available')
    check.props.onClick()
    await settle()
    view = page.render()
    assert.equal(page.calls.at(-1).path, '/.dsh-skydive/update/check')
    assert.match(said(view), /新版本 0\.2\.0 可用。/)
    const install = buttonWithText(view, '更新')
    assert.ok(install)

    install.props.onClick()
    await settle()
    const installCall = page.calls.at(-1)
    assert.equal(installCall.path, '/.dsh-skydive/update/install')
    assert.deepEqual(JSON.parse(installCall.options.body), {})
    view = page.render()
    assert.match(said(view), /正在更新到 0\.2\.0…/)
    const before = page.calls.length
    assert.ok(await page.tick() >= 1, 'the page polls while the install runs')
    assert.equal(page.calls.slice(before).some((call) => call.path === '/.dsh-skydive/update'), true)

    page.setUpdate({ updating: false, available: true, error: 'build-blocked', pendingBuilds: ['koffi'] })
    page.reset()
    view = page.render()
    await page.flush()
    view = page.render()
    assert.match(said(view), /更新失败：新版本依赖的安装脚本未获授权/)
    const allow = buttonWithText(view, '允许安装脚本并重试')
    assert.ok(allow)
    allow.props.onClick()
    await settle()
    assert.deepEqual(JSON.parse(page.calls.at(-1).options.body), { approvedBuilds: ['koffi'] })

    page.setUpdate({ updating: false, available: true, error: 'already-installed', pendingBuilds: [] })
    page.reset()
    view = page.render()
    await page.flush()
    view = page.render()
    assert.match(said(view), /更新失败：当前 Harness 不允许覆盖已安装的插件，请在插件页移除后再安装新版本。/)

    page.setUpdate({ updating: false, available: false, error: null, restartRequired: true, installedVersion: '0.2.0', latestVersion: '0.2.0' })
    page.reset()
    view = page.render()
    await page.flush()
    view = page.render()
    assert.match(said(view), /已更新到 0\.2\.0，重启 DeepSeek Harness 后生效。/)
    assert.equal(buttonWithText(view, '更新'), undefined)

    page.setUpdate({ updating: false, available: false, error: null, restartRequired: false, deferred: true, installing: false })
    page.reset()
    view = page.render()
    await page.flush()
    view = page.render()
    assert.match(said(view), /将在退出 DeepSeek Harness 后自动安装/)

    page.setUpdate({ updating: false, available: false, error: null, restartRequired: false, deferred: false, installing: true })
    page.reset()
    view = page.render()
    await page.flush()
    view = page.render()
    assert.match(said(view), /更新正在安装中，安装完成前请不要退出 DeepSeek Harness。/)
    assert.equal(buttonWithText(view, '更新'), undefined)
    const toggle = find(view, (node) => node.props?.['aria-label'] === '自动检查更新')[0]
    toggle.props.onClick()
    await settle()
    assert.deepEqual(JSON.parse(page.calls.at(-1).options.body), { enabled: false })
    assert.equal(page.calls.at(-1).path, '/.dsh-skydive/update/auto')
  })

  it('leaves the version card out where the host has no version to report', async () => {
    const page = loadSection()
    page.setUpdate(null)
    let view = page.render()
    await page.flush()
    view = page.render()
    const texts = said(view)
    assert.equal(texts.includes('版本与更新'), false)
    assert.equal(buttonWithText(view, '检查更新'), undefined)
  })

  it('gates the voice controls behind the master switch and saves the whole voice object', async () => {
    const page = loadSection()
    let view = page.render()
    await page.flush()
    view = page.render()
    assert.equal(find(view, (node) => node.props?.['data-model']).length, 2)
    const master = () => find(page.render(), (node) => node.props?.['aria-label'] === '连续语音对话')[0]
    assert.equal(master().props['aria-checked'], 'true')
    for (const label of ['连续对话模式', '语音输入', '回复播报']) {
      assert.equal(find(view, (node) => node.props?.['aria-label'] === label)[0].props['aria-checked'], 'true', `${label} starts on`)
    }
    // 0.8.0: Stop no longer pauses listening; the waveform/microphone control mutes it.
    assert.match(said(view), /持续监听，无需唤醒词；开口即可打断并说出新指令。Stop 只结束当前任务，不再暂停聆听；用波形\/麦克风圆钮或重新开启本项来静音\/恢复。/)

    master().props.onClick()
    await settle()
    let call = page.calls.at(-1)
    assert.equal(call.path, '/.dsh-skydive/voice')
    let body = JSON.parse(call.options.body)
    assert.equal(body.voiceEnabled, false)
    assert.equal(body.continuous, true, 'turning voice off keeps the stored continuous preference')
    assert.equal(body.ttsBackend, 'local')
    view = page.render()
    assert.equal(find(view, (node) => node.props?.['data-model']).length, 0, 'voice controls collapse while voice is off')
    assert.match(said(view), /语音对话已关闭。开启后可设置连续监听、语音输入和回复播报。/)
    assert.equal(find(view, (node) => node.props?.['aria-label'] === '连续对话模式').length, 0)

    master().props.onClick()
    await settle()
    view = page.render()
    assert.equal(master().props['aria-checked'], 'true')
    assert.equal(find(view, (node) => node.props?.['aria-label'] === '连续对话模式')[0].props['aria-checked'], 'true')

    // Each column switch saves the merged object with only that field changed.
    find(view, (node) => node.props?.['aria-label'] === '语音输入')[0].props.onClick()
    await settle()
    body = JSON.parse(page.calls.at(-1).options.body)
    assert.equal(body.voiceEnabled, true)
    assert.equal(body.commandEnabled, false)
    assert.equal(body.ttsEnabled, true)
    view = page.render()
    find(view, (node) => node.props?.['aria-label'] === '回复播报')[0].props.onClick()
    await settle()
    body = JSON.parse(page.calls.at(-1).options.body)
    assert.equal(body.commandEnabled, false)
    assert.equal(body.ttsEnabled, false)
    assert.equal(body.continuous, true)
    view = page.render()
    assert.equal(find(view, (node) => node.props?.['aria-label'] === '语速').length, 0, 'speech sliders fold away with spoken replies off')
  })

  it('renders Continuous mode on by default for an older snapshot and sends it back on save', async () => {
    const page = loadSection()
    page.snapshot.voice = {
      voiceEnabled: true,
      wakeEnabled: true,
      wakeWords: ['你好大肥鱼'],
      interjectKeyword: '大肥鱼',
      qwenApiKey: 'sk-retained',
      ttsBackend: 'qwen',
      ttsEnabled: true,
      commandEnabled: true,
    }
    let view = page.render()
    await page.flush()
    view = page.render()
    const continuous = () => find(page.render(), (node) => node.props?.['aria-label'] === '连续对话模式')[0]
    assert.ok(continuous(), 'the control is rendered even when the snapshot omits continuous')
    assert.equal(continuous().props['aria-checked'], 'true', 'a missing continuous field means on')

    continuous().props.onClick()
    await settle()
    const call = page.calls.at(-1)
    assert.equal(call.path, '/.dsh-skydive/voice')
    const body = JSON.parse(call.options.body)
    assert.equal(body.continuous, false)
    assert.equal(body.voiceEnabled, true)
    assert.equal(body.ttsBackend, 'local', 'the retired Qwen backend gives way to local speech')
    assert.equal(body.qwenApiKey, 'sk-retained', 'retired fields are carried through, not wiped')
    assert.deepEqual(body.wakeWords, ['你好大肥鱼'])
    assert.equal(page.snapshot.voice.continuous, false)
    assert.equal(continuous().props['aria-checked'], 'false')

    continuous().props.onClick()
    await settle()
    assert.equal(JSON.parse(page.calls.at(-1).options.body).continuous, true)
    assert.equal(continuous().props['aria-checked'], 'true')
  })

  it('saves speech speed and volume from the sliders, once per release', async () => {
    const page = loadSection()
    let view = page.render()
    await page.flush()
    view = page.render()
    let speed = find(view, (node) => node.type === 'input' && node.props?.['aria-label'] === '语速')[0]
    assert.equal(speed.props.value, '1.5')
    assert.equal(speed.props['aria-valuetext'], '1.5×')
    speed.props.onChange({ target: { value: '2' } })
    view = page.render()
    speed = find(view, (node) => node.type === 'input' && node.props?.['aria-label'] === '语速')[0]
    assert.equal(speed.props['aria-valuetext'], '2.0×', 'the draft value shows before the release saves it')
    assert.equal(page.calls.filter((call) => call.path === '/.dsh-skydive/voice').length, 0, 'dragging does not save on every tick')
    speed.props.onPointerUp({ target: { value: '2' } })
    await settle()
    let call = page.calls.filter((call) => call.path === '/.dsh-skydive/voice').at(-1)
    let body = JSON.parse(call.options.body)
    assert.equal(body.ttsSpeed, 2)
    assert.equal(body.ttsVolume, 1)
    assert.equal(body.ttsBackend, 'local')
    // The blur that follows the release must not save the same value twice.
    const saves = page.calls.filter((entry) => entry.path === '/.dsh-skydive/voice').length
    view = page.render()
    speed = find(view, (node) => node.type === 'input' && node.props?.['aria-label'] === '语速')[0]
    speed.props.onBlur({ target: { value: '2' } })
    await settle()
    assert.equal(page.calls.filter((entry) => entry.path === '/.dsh-skydive/voice').length, saves)

    let volume = find(page.render(), (node) => node.type === 'input' && node.props?.['aria-label'] === '音量')[0]
    assert.equal(volume.props.value, '100')
    assert.equal(volume.props['aria-valuetext'], '100%')
    volume.props.onChange({ target: { value: '120' } })
    view = page.render()
    volume = find(view, (node) => node.type === 'input' && node.props?.['aria-label'] === '音量')[0]
    volume.props.onPointerUp({ target: { value: '120' } })
    await settle()
    call = page.calls.filter((entry) => entry.path === '/.dsh-skydive/voice').at(-1)
    body = JSON.parse(call.options.body)
    assert.equal(body.ttsVolume, 1.2)
    assert.equal(body.ttsSpeed, 2)
    view = page.render()
    volume = find(view, (node) => node.type === 'input' && node.props?.['aria-label'] === '音量')[0]
    assert.equal(volume.props['aria-valuetext'], '120%')
  })

  it('shows ready ASR and TTS models and re-downloads TTS from the existing voice route', async () => {
    const page = loadSection()
    let view = page.render()
    await page.flush()
    view = page.render()
    const block = (kind) => find(view, (node) => node.props?.['data-model'] === kind)[0]
    const asr = block('asr')
    const tts = block('tts')
    assert.equal(said(asr).includes('语音识别（ASR）'), true)
    assert.equal(said(asr).includes('已就绪'), true)
    assert.equal(buttonWithText(asr, '下载 ASR 模型'), undefined)
    assert.equal(said(tts).includes('语音合成（TTS）'), true)
    assert.equal(said(tts).includes('已就绪'), true)
    assert.equal(find(view, (node) => node.props?.['data-model'] === 'wake').length, 0, 'the wake-word model row is gone')
    assert.equal(said(view).includes('唤醒模型'), false)

    const redownload = buttonWithText(tts, '重新下载')
    assert.ok(redownload)
    redownload.props.onClick()
    await settle()
    const call = page.calls.at(-1)
    assert.equal(call.path, '/.dsh-skydive/voice/download')
    assert.deepEqual(JSON.parse(call.options.body), { kind: 'tts' })
    view = page.render()
    const dialog = find(view, (node) => node.props?.role === 'dialog')[0]
    assert.ok(dialog)
    assert.equal(said(dialog).includes('模型已经存在，不需要重新下载。'), true)
    buttonWithText(dialog, '知道了').props.onClick()
    view = page.render()
    assert.equal(find(view, (node) => node.props?.role === 'dialog').length, 0)
  })

  it('confirms a missing TTS download, shows sources/size, then tracks progress and polling', async () => {
    const page = loadSection()
    const sources = ['https://hf-mirror.com/csukuangfj/matcha-icefall-zh-baker', 'https://hf-mirror.com/cuokuangfj/vocos']
    page.snapshot.voiceModels.tts = { present: false, downloading: false, progress: 0, sources, bytes: 206_100_276, error: '' }
    let view = page.render()
    await page.flush()
    view = page.render()
    let tts = find(view, (node) => node.props?.['data-model'] === 'tts')[0]
    assert.equal(said(tts).includes('未下载 · 约 197 MB'), true)
    const download = buttonWithText(tts, '下载 TTS 模型')
    assert.ok(download)
    assert.equal(page.calls.some((call) => call.path === '/.dsh-skydive/voice/download'), false, 'nothing downloads before confirmation')
    download.props.onClick()
    view = page.render()
    let dialog = find(view, (node) => node.props?.role === 'dialog')[0]
    assert.ok(dialog)
    assert.equal(said(dialog).includes('下载语音合成（TTS）'), true)
    for (const source of sources) assert.equal(said(dialog).includes(source), true)
    assert.equal(said(dialog).includes('大小：约 197 MB'), true)
    // Cancel closes the dialog without touching the download route.
    buttonWithText(dialog, '取消').props.onClick()
    view = page.render()
    assert.equal(find(view, (node) => node.props?.role === 'dialog').length, 0)
    assert.equal(page.calls.some((call) => call.path === '/.dsh-skydive/voice/download'), false)

    tts = find(view, (node) => node.props?.['data-model'] === 'tts')[0]
    buttonWithText(tts, '下载 TTS 模型').props.onClick()
    view = page.render()
    dialog = find(view, (node) => node.props?.role === 'dialog')[0]
    buttonWithText(dialog, '下载').props.onClick()
    await settle()
    let call = page.calls.at(-1)
    assert.equal(call.path, '/.dsh-skydive/voice/download')
    assert.deepEqual(JSON.parse(call.options.body), { kind: 'tts' })
    view = page.render()
    tts = find(view, (node) => node.props?.['data-model'] === 'tts')[0]
    let progress = find(tts, (node) => node.props?.role === 'progressbar')[0]
    assert.equal(progress.props['aria-valuenow'], 0)
    assert.equal(said(tts).includes('正在下载…'), true)
    assert.equal(buttonWithText(tts, '下载 TTS 模型'), undefined)
    assert.equal(buttonWithText(tts, '取消下载'), undefined, 'no Cancel button while the host cannot cancel')

    // Progress advances in the snapshot; the poll keeps reading it while downloading.
    page.snapshot.voiceModels.tts = { ...page.snapshot.voiceModels.tts, downloading: true, progress: 0.42 }
    const before = page.calls.length
    const intervalCount = await page.tick()
    assert.ok(intervalCount >= 1)
    assert.equal(page.calls.slice(before).some((entry) => entry.path === '/.dsh-skydive/settings'), true)
    view = page.render()
    tts = find(view, (node) => node.props?.['data-model'] === 'tts')[0]
    progress = find(tts, (node) => node.props?.role === 'progressbar')[0]
    assert.equal(progress.props['aria-valuenow'], 42)
    assert.equal(said(tts).includes('已下载 42%'), true)
  })

  it('offers Cancel while downloading only when the host exposes voiceDownloadCancelAvailable', async () => {
    const page = loadSection()
    page.snapshot.voiceDownloadCancelAvailable = true
    page.snapshot.voiceModels.tts = { present: false, downloading: true, progress: 0.3, sources: [], bytes: 206_100_276, error: '' }
    let view = page.render()
    await page.flush()
    view = page.render()
    let tts = find(view, (node) => node.props?.['data-model'] === 'tts')[0]
    const cancel = buttonWithText(tts, '取消下载')
    assert.ok(cancel)
    cancel.props.onClick()
    await settle()
    const call = page.calls.at(-1)
    assert.equal(call.path, '/.dsh-skydive/voice/cancel')
    assert.deepEqual(JSON.parse(call.options.body), { kind: 'tts' })
    view = page.render()
    tts = find(view, (node) => node.props?.['data-model'] === 'tts')[0]
    assert.equal(find(tts, (node) => node.props?.role === 'progressbar').length, 0)
    assert.equal(said(tts).includes('未下载 · 约 197 MB'), true)
    assert.ok(buttonWithText(tts, '下载 TTS 模型'))
  })

  it('downloads a missing ASR model, or explains the missing official service', async () => {
    const page = loadSection()
    page.snapshot.voiceModels.asr = { present: false, downloading: false, progress: 0, sources: ['https://huggingface.co'], bytes: 239_233_841 + 315_894 + 1_807_522, error: '', official: true }
    let view = page.render()
    await page.flush()
    view = page.render()
    let asr = find(view, (node) => node.props?.['data-model'] === 'asr')[0]
    assert.equal(said(asr).includes('未下载'), true)
    buttonWithText(asr, '下载 ASR 模型').props.onClick()
    view = page.render()
    const dialog = find(view, (node) => node.props?.role === 'dialog')[0]
    assert.ok(dialog)
    assert.equal(said(dialog).includes('下载语音识别（ASR）'), true)
    assert.equal(said(dialog).includes('源'), true)
    buttonWithText(dialog, '下载').props.onClick()
    await settle()
    const call = page.calls.at(-1)
    assert.equal(call.path, '/.dsh-skydive/voice/download')
    assert.deepEqual(JSON.parse(call.options.body), { kind: 'asr' })
    view = page.render()
    asr = find(view, (node) => node.props?.['data-model'] === 'asr')[0]
    assert.equal(find(asr, (node) => node.props?.role === 'progressbar').length, 1)

    const other = loadSection()
    other.snapshot.voiceModels.asr = { present: false, downloading: false, progress: 0, sources: ['https://huggingface.co'], bytes: 239_233_841, error: '', official: false }
    view = other.render()
    await other.flush()
    view = other.render()
    asr = find(view, (node) => node.props?.['data-model'] === 'asr')[0]
    assert.equal(said(asr).includes('当前 DeepSeek Harness 没有可用的官方语音识别服务，Skydive 不会另下一份识别模型。'), true)
    assert.equal(buttonWithText(asr, '下载 ASR 模型'), undefined, 'no download is offered without an official service')
    assert.equal(other.calls.some((entry) => entry.path === '/.dsh-skydive/voice/download'), false)
  })

  it('keeps the microphone warning and its settings shortcut when the mic did not open', async () => {
    const page = loadSection()
    page.snapshot.voiceMic = false
    let view = page.render()
    await page.flush()
    view = page.render()
    assert.equal(said(view).includes('没有拿到麦克风，语音输入和连续监听都不会生效；文字和屏幕操作照常。'), true)
    const open = buttonWithText(view, '打开「麦克风」设置')
    assert.ok(open)
    open.props.onClick()
    await settle()
    assert.equal(page.calls.at(-1).path, '/.dsh-skydive/voice/mic')
    assert.deepEqual(JSON.parse(page.calls.at(-1).options.body), {})
  })

  it('saves the indicator size, border switch and guidance annotation duration', async () => {
    const page = loadSection()
    let view = page.render()
    await page.flush()
    view = page.render()
    const sizeButtons = find(view, (node) => node.type === 'button' && String(node.props?.className).includes('dsh-skydive-set-size'))
    assert.deepEqual(sizeButtons.map((node) => said(node)), ['40px', '48px', '56px'])
    assert.equal(sizeButtons[1].props['aria-pressed'], 'true', '48px is the shipped default')
    sizeButtons[2].props.onClick()
    await settle()
    const sizeCall = page.calls.find((call) => call.path === '/.dsh-skydive/indicator-size')
    assert.deepEqual(JSON.parse(sizeCall.options.body), { size: 56 })
    view = page.render()
    const pressed = find(view, (node) => node.type === 'button' && String(node.props?.className).includes('dsh-skydive-set-size') && node.props['aria-pressed'] === 'true')
    assert.equal(pressed.length, 1)
    assert.equal(said(pressed[0]), '56px')

    // 0.9.4: the hand-drawn operation border was replaced by the official CUA animator
    // (cobalt border + visible virtual pointer, configured in the official Computer Use
    // preferences). The Skydive-only "显示操作窗口边框" switch is gone; the legacy
    // observation-frame route stays served for older clients but nothing calls it here.
    const frame = find(view, (node) => node.props?.['aria-label'] === '显示操作窗口边框')
    assert.equal(frame.length, 0, 'the Skydive-only observation-frame switch is removed')
    assert.equal(page.calls.some((call) => call.path === '/.dsh-skydive/observation-frame'), false)
    assert.equal(find(view, (node) => node.props?.['aria-label'] === '操作窗口边框').length, 0)

    view = page.render()
    const input = find(view, (node) => node.type === 'input' && node.props?.id === 'dsh-skydive-annotation-duration')[0]
    assert.equal(input.props.value, '5')
    assert.equal(buttonWithText(view, '应用').props.disabled, true, 'nothing to apply before an edit')
    input.props.onChange({ target: { value: '8' } })
    view = page.render()
    const apply = buttonWithText(view, '应用')
    assert.equal(apply.props.disabled, false)
    apply.props.onClick()
    await settle()
    const durationCall = page.calls.find((call) => call.path === '/.dsh-skydive/annotation-duration')
    assert.deepEqual(JSON.parse(durationCall.options.body), { durationMs: 8000 })
    assert.equal(page.snapshot.annotationDurationMs, 8000)
    view = page.render()
    assert.equal(find(view, (node) => node.type === 'input' && node.props?.id === 'dsh-skydive-annotation-duration')[0].props.value, '8')

    // Out-of-range input is rejected locally with a sentence and no request.
    const beforeDuration = page.calls.filter((call) => call.path === '/.dsh-skydive/annotation-duration').length
    const inputAgain = find(view, (node) => node.type === 'input' && node.props?.id === 'dsh-skydive-annotation-duration')[0]
    inputAgain.props.onChange({ target: { value: '99' } })
    view = page.render()
    buttonWithText(view, '应用').props.onClick()
    await settle()
    assert.equal(page.calls.filter((call) => call.path === '/.dsh-skydive/annotation-duration').length, beforeDuration)
    view = page.render()
    assert.equal(said(view).includes('请输入 1–30 之间的秒数。'), true)
  })

  it('shows the long-session refresh policy and the read-only session status in their groups', async () => {
    const page = loadSection()
    let view = page.render()
    await page.flush()
    view = page.render()
    const groups = find(view, (node) => node.props?.['data-group'])
    const screen = groups.find((group) => group.props['data-group'] === 'screen')
    const agent = groups.find((group) => group.props['data-group'] === 'agent')
    assert.equal(said(screen).includes('标识、引导标注与长会话自动续新。'), true)
    assert.equal(said(agent).includes('当前会话状态'), true)

    const contextCard = cardByTitle(view, '长会话自动续新')
    assert.ok(contextCard)
    assert.equal(said(contextCard).includes('旧会话与历史保留，可随时回看。'), true)
    const toggle = find(contextCard, (node) => node.props?.['aria-label'] === '启用长会话自动续新')[0]
    assert.ok(toggle)
    assert.equal(toggle.props['aria-checked'], 'true')
    const input = find(contextCard, (node) => node.type === 'input' && node.props?.id === 'dsh-skydive-context-threshold')[0]
    assert.ok(input)
    assert.equal(input.props.type, 'number')
    assert.equal(input.props.value, '100000')
    assert.equal(input.props.min, 16000)
    assert.equal(input.props.max, 2000000)
    assert.equal(input.props.step, 1)
    assert.equal(input.props.disabled, false)
    const apply = find(contextCard, (node) => node.type === 'button' && hasExactClass(node, 'dsh-skydive-set-context-apply'))[0]
    assert.equal(apply.props.disabled, true, 'nothing to apply before an edit')
    assert.equal(said(contextCard).includes('默认 100000 tokens，范围 16000–2000000。运行中、带附件或等待审批时不会轮换。'), true)
    // The card sits in Screen & Control after the indicator/guidance card; the old border
    // switch stays gone (official CUA preferences own it).
    const screenCards = find(screen, (node) => node.type === 'section' && hasExactClass(node, 'dsh-skydive-set-card'))
    assert.deepEqual(screenCards.map((node) => said(find(node, (child) => child.type === 'h4')[0])), ['标识与标注', '长会话自动续新'])
    assert.equal(find(screen, (node) => node.props?.['aria-label'] === '显示操作窗口边框').length, 0)

    const status = find(agent, (node) => hasExactClass(node, 'dsh-skydive-set-agent-status'))[0]
    assert.ok(status)
    assert.equal(status.props.role, 'status')
    assert.equal(find(status, (node) => node.props?.className === 'dsh-skydive-set-agent-status-line')[0].children[0],
      '当前会话：qwen-token-plan-cn / deepseek-v4.1-flash-1214 · 思考 low · 上下文约 12.3 万 / 100 万 tokens · 自动续新 @ 10 万')
    assert.equal(said(agent).includes('模型与思考强度仍在原有下拉里修改；继承的默认思考强度已降为 low，若要更快可选择更轻的模型或更低的思考强度。'), true)
  })

  it('toggles long-session refresh through context-policy and disables the threshold input while off', async () => {
    const page = loadSection()
    let view = page.render()
    await page.flush()
    view = page.render()
    const toggleOf = (tree) => find(cardByTitle(tree, '长会话自动续新'), (node) => node.props?.['aria-label'] === '启用长会话自动续新')[0]
    const inputOf = (tree) => find(cardByTitle(tree, '长会话自动续新'), (node) => node.props?.id === 'dsh-skydive-context-threshold')[0]
    const applyOf = (tree) => find(cardByTitle(tree, '长会话自动续新'), (node) => hasExactClass(node, 'dsh-skydive-set-context-apply'))[0]

    // An unsaved draft is discarded when the switch turns off; the stored value returns.
    inputOf(view).props.onChange({ target: { value: '300000' } })
    view = page.render()
    assert.equal(inputOf(view).props.value, '300000')
    toggleOf(view).props.onClick()
    await settle()
    let call = page.calls.at(-1)
    assert.equal(call.path, '/.dsh-skydive/context-policy')
    assert.deepEqual(JSON.parse(call.options.body), { autoRenew: false })
    assert.equal(page.snapshot.contextAutoRenew, false)
    view = page.render()
    let card = cardByTitle(view, '长会话自动续新')
    assert.equal(toggleOf(view).props['aria-checked'], 'false')
    assert.equal(said(card).includes('已关闭'), true)
    assert.equal(inputOf(view).props.disabled, true, 'threshold stops accepting edits while auto-renew is off')
    assert.equal(inputOf(view).props.value, '100000', 'the stored threshold is still shown while disabled, not the unsaved draft')
    assert.equal(applyOf(view).props.disabled, true)

    toggleOf(view).props.onClick()
    await settle()
    call = page.calls.at(-1)
    assert.equal(call.path, '/.dsh-skydive/context-policy')
    assert.deepEqual(JSON.parse(call.options.body), { autoRenew: true })
    assert.equal(page.snapshot.contextAutoRenew, true)
    view = page.render()
    assert.equal(toggleOf(view).props['aria-checked'], 'true')
    assert.equal(inputOf(view).props.disabled, false)
    assert.equal(inputOf(view).props.value, '100000')
    assert.equal(applyOf(view).props.disabled, true)
  })

  it('saves a whole-number refresh threshold and rejects invalid values locally', async () => {
    const page = loadSection()
    let view = page.render()
    await page.flush()
    view = page.render()
    const inputOf = (tree) => find(cardByTitle(tree, '长会话自动续新'), (node) => node.props?.id === 'dsh-skydive-context-threshold')[0]
    const applyOf = (tree) => find(cardByTitle(tree, '长会话自动续新'), (node) => hasExactClass(node, 'dsh-skydive-set-context-apply'))[0]
    const policyCalls = () => page.calls.filter((call) => call.path === '/.dsh-skydive/context-policy')

    inputOf(view).props.onChange({ target: { value: '300000' } })
    view = page.render()
    assert.equal(applyOf(view).props.disabled, false, 'an edit can be applied')
    applyOf(view).props.onClick()
    await settle()
    assert.equal(policyCalls().length, 1)
    assert.deepEqual(JSON.parse(policyCalls()[0].options.body), { tokenThreshold: 300000 })
    assert.equal(page.snapshot.contextTokenThreshold, 300000)
    view = page.render()
    assert.equal(inputOf(view).props.value, '300000')
    assert.equal(applyOf(view).props.disabled, true)

    // Lower boundary, submitted with Enter.
    inputOf(view).props.onChange({ target: { value: '16000' } })
    view = page.render()
    inputOf(view).props.onKeyDown({ key: 'Enter' })
    await settle()
    assert.equal(policyCalls().length, 2)
    assert.deepEqual(JSON.parse(policyCalls()[1].options.body), { tokenThreshold: 16000 })
    assert.equal(page.snapshot.contextTokenThreshold, 16000)

    // Upper boundary is accepted too.
    view = page.render()
    inputOf(view).props.onChange({ target: { value: '2000000' } })
    view = page.render()
    applyOf(view).props.onClick()
    await settle()
    assert.deepEqual(JSON.parse(policyCalls().at(-1).options.body), { tokenThreshold: 2000000 })
    assert.equal(page.snapshot.contextTokenThreshold, 2000000)

    // Invalid input never leaves the page: sentence, no request, stored value untouched.
    const posts = policyCalls().length
    for (const bad of ['', '   ', '15999', '2000001', '250000.5', '-5', '0', 'abc']) {
      view = page.render()
      inputOf(view).props.onChange({ target: { value: bad } })
      view = page.render()
      assert.equal(applyOf(view).props.disabled, false, `an invalid draft still offers Apply to report it: ${JSON.stringify(bad)}`)
      applyOf(view).props.onClick()
      await settle()
      assert.equal(policyCalls().length, posts, `no request for ${JSON.stringify(bad)}`)
      view = page.render()
      assert.equal(said(cardByTitle(view, '长会话自动续新')).includes('请输入 16000–2000000 之间的整数 tokens。'), true, `error is shown for ${JSON.stringify(bad)}`)
      assert.equal(page.snapshot.contextTokenThreshold, 2000000)
    }
    // Correcting the draft clears the error and saves again.
    inputOf(page.render()).props.onChange({ target: { value: '250000' } })
    view = page.render()
    assert.equal(said(cardByTitle(view, '长会话自动续新')).includes('请输入 16000–2000000 之间的整数 tokens。'), false)
    applyOf(view).props.onClick()
    await settle()
    assert.equal(policyCalls().length, posts + 1)
    assert.deepEqual(JSON.parse(policyCalls().at(-1).options.body), { tokenThreshold: 250000 })
    assert.equal(page.snapshot.contextTokenThreshold, 250000)
  })

  it('defaults long-session refresh on at 100000 tokens and hides the agent status for an older snapshot', async () => {
    const page = loadSection()
    delete page.snapshot.contextAutoRenew
    delete page.snapshot.contextTokenThreshold
    delete page.snapshot.agentStatus
    let view = page.render()
    await page.flush()
    view = page.render()
    let card = cardByTitle(view, '长会话自动续新')
    assert.ok(card)
    assert.equal(find(card, (node) => node.props?.['aria-label'] === '启用长会话自动续新')[0].props['aria-checked'], 'true')
    let input = find(card, (node) => node.props?.id === 'dsh-skydive-context-threshold')[0]
    assert.equal(input.props.value, '100000')
    assert.equal(input.props.disabled, false)
    assert.equal(find(view, (node) => hasExactClass(node, 'dsh-skydive-set-agent-status')).length, 0, 'no agentStatus row without agentStatus')
    assert.equal(said(view).includes('undefined'), false)
    assert.equal(said(view).includes('NaN'), false)

    // Malformed policy fields fall back the same way instead of leaking into the controls.
    page.snapshot.contextAutoRenew = 'yes'
    page.snapshot.contextTokenThreshold = 500
    page.snapshot.agentStatus = null
    page.reset()
    view = page.render()
    await page.flush()
    view = page.render()
    card = cardByTitle(view, '长会话自动续新')
    assert.equal(find(card, (node) => node.props?.['aria-label'] === '启用长会话自动续新')[0].props['aria-checked'], 'true')
    input = find(card, (node) => node.props?.id === 'dsh-skydive-context-threshold')[0]
    assert.equal(input.props.value, '100000')
    assert.equal(find(view, (node) => hasExactClass(node, 'dsh-skydive-set-agent-status')).length, 0)
  })

  it('renders only the available read-only agentStatus fields and hides an empty status', async () => {
    const cases = [
      [{ provider: '', model: 'local-model', reasoningEffort: '', contextTokens: 8500, autoRenew: false, effectiveContextThreshold: 51200 }, '当前会话：local-model · 上下文约 8500 tokens · 自动续新已关闭'],
      [{ provider: 'p', model: 'm', reasoningEffort: 'high', contextTokens: 123000, autoRenew: true }, '当前会话：p / m · 思考 high · 上下文约 12.3 万 tokens · 自动续新 @ 10 万'],
      // effectiveContextThreshold (min of configured threshold and 80% of the window) wins over contextThreshold.
      [{ contextTokens: 90000, contextWindow: 128000, autoRenew: true, contextThreshold: 100000, effectiveContextThreshold: 102400 }, '上下文约 9 万 / 12.8 万 tokens · 自动续新 @ 10.2 万'],
      // A missing or invalid effective threshold falls back to contextThreshold, then to the snapshot threshold.
      [{ provider: 'p', model: 'm', reasoningEffort: 'high', contextTokens: 123000, autoRenew: true, contextThreshold: 180000, effectiveContextThreshold: null }, '当前会话：p / m · 思考 high · 上下文约 12.3 万 tokens · 自动续新 @ 18 万'],
      [{ provider: 'p', model: 'm', reasoningEffort: 'high', contextTokens: 123000, autoRenew: true, contextThreshold: 180000, effectiveContextThreshold: 0 }, '当前会话：p / m · 思考 high · 上下文约 12.3 万 tokens · 自动续新 @ 18 万'],
      [{ provider: 'only-provider' }, '当前会话：only-provider'],
      // No session information: the status row stays hidden even if policy fields or a window size are present.
      [{ contextWindow: 128000, autoRenew: true, contextThreshold: 100000 }, null],
      [{ autoRenew: true, contextThreshold: 100000 }, null],
      [{ autoRenew: false }, null],
      [{ sessionId: null, provider: null, model: null, reasoningEffort: null, contextTokens: null, contextWindow: null, contextSource: 'none', contextThreshold: 100000, effectiveContextThreshold: null, autoRenew: true }, null],
      [{}, null],
      [null, null],
    ]
    for (const [agentStatus, expected] of cases) {
      const page = loadSection()
      page.snapshot.agentStatus = agentStatus
      let view = page.render()
      await page.flush()
      view = page.render()
      const status = find(view, (node) => hasExactClass(node, 'dsh-skydive-set-agent-status'))[0]
      if (expected === null) {
        assert.equal(status, undefined, `no status row for ${JSON.stringify(agentStatus)}`)
      } else {
        assert.ok(status, `status row for ${JSON.stringify(agentStatus)}`)
        assert.equal(said(status), expected)
        assert.equal(said(view).includes('undefined'), false)
        assert.equal(said(view).includes('NaN'), false)
      }
      // The guidance stays visible even when there is no status row to show.
      assert.equal(said(view).includes('继承的默认思考强度已降为 low'), true)
    }
  })

  it('uses effectiveContextThreshold for the English status line and hides the English empty status', async () => {
    const page = loadSection()
    page.setLang('en-US')
    page.snapshot.agentStatus = {
      sessionId: 'session-english',
      provider: 'p',
      model: 'm',
      reasoningEffort: 'low',
      contextTokens: 50000,
      contextWindow: 128000,
      contextSource: 'tokenMeter',
      contextThreshold: 100000,
      effectiveContextThreshold: 102400,
      autoRenew: true,
    }
    let view = page.render()
    await page.flush()
    view = page.render()
    let status = find(view, (node) => hasExactClass(node, 'dsh-skydive-set-agent-status'))[0]
    assert.ok(status)
    assert.equal(said(status), 'Current session: p / m · reasoning low · context ~50k / 128k tokens · auto-renew @ 102.4k')
    // An all-null host status (autoRenew/threshold only) renders no status row in English either.
    page.snapshot.agentStatus = {
      sessionId: null, provider: null, model: null, reasoningEffort: null,
      contextTokens: null, contextWindow: null, contextSource: 'none',
      contextThreshold: 100000, effectiveContextThreshold: null, autoRenew: true,
    }
    page.reset()
    view = page.render()
    await page.flush()
    view = page.render()
    status = find(view, (node) => hasExactClass(node, 'dsh-skydive-set-agent-status'))[0]
    assert.equal(status, undefined)
  })

  it('picks both Agent models with reasoning effort and saves each to its own route', async () => {
    const page = loadSection()
    let view = page.render()
    await page.flush()
    view = page.render()
    const text = said(view)
    assert.equal(text.includes('Skydive Agent'), true)
    assert.equal(text.includes('后台 Agent'), true)
    assert.equal(text.includes('与 Skydive 对话、看屏幕和操作电脑时使用的模型与思考强度。'), true)

    const background = find(view, (node) => node.type === 'select' && node.props?.['aria-label'] === '后台 Agent')[0]
    assert.ok(background)
    background.props.onChange({ target: { value: 'deepseek-official\u001fdeepseek-pro' } })
    await settle()
    let call = page.calls.at(-1)
    assert.equal(call.path, '/.dsh-skydive/background-model')
    assert.deepEqual(JSON.parse(call.options.body), { provider: 'deepseek-official', model: 'deepseek-pro' })
    view = page.render()
    assert.equal(find(view, (node) => node.type === 'select' && node.props?.['aria-label'] === '后台 Agent')[0].props.value, 'deepseek-official\u001fdeepseek-pro')

    // Pro has no reasoning options, so only Skydive Agent still offers an effort selector.
    const efforts = find(view, (node) => node.type === 'select' && node.props?.['aria-label'] === '思考强度')
    assert.equal(efforts.length, 1)
    efforts[0].props.onChange({ target: { value: 'high' } })
    await settle()
    call = page.calls.at(-1)
    assert.equal(call.path, '/.dsh-skydive/overlay-model')
    assert.deepEqual(JSON.parse(call.options.body), { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'high' })
    view = page.render()
    assert.equal(find(view, (node) => node.type === 'select' && node.props?.['aria-label'] === '思考强度')[0].props.value, 'high')
  })

  it('changes the Agent workspace only after an explicit confirmation', async () => {
    const page = loadSection()
    let view = page.render()
    await page.flush()
    view = page.render()
    const text = said(view)
    assert.equal(text.includes('Agent 工作区'), true)
    assert.equal(text.includes('当前工作区：/Users/test/.dsh/dsh_skydive（默认）'), true)
    const defaultButton = buttonWithText(view, '恢复默认工作区')
    assert.equal(defaultButton.props.disabled, true)
    const pathButton = find(view, (node) => node.type === 'button' && node.props?.className === 'dsh-skydive-set-path')[0]
    assert.equal(said(pathButton), '/Users/test/.dsh/dsh_skydive')
    pathButton.props.onClick()
    await settle()
    view = page.render()
    let dialog = find(view, (node) => node.props?.role === 'dialog')[0]
    assert.ok(dialog)
    assert.equal(said(dialog).includes('工作区将从 /Users/test/.dsh/dsh_skydive 改为 /tmp/picked-workspace。'), true)
    assert.equal(said(dialog).includes('旧工作区中的会话和文件会保持不变，不会被移动或删除。'), true)
    assert.ok(!page.calls.some((call) => call.path === '/.dsh-skydive/workspace'))
    buttonWithText(dialog, '取消').props.onClick()
    await settle()
    assert.ok(!page.calls.some((call) => call.path === '/.dsh-skydive/workspace'))
    assert.equal(page.snapshot.workspace.path, '/Users/test/.dsh/dsh_skydive')

    view = page.render()
    find(view, (node) => node.type === 'button' && node.props?.['aria-label'] === '选择…')[0].props.onClick()
    await settle()
    view = page.render()
    dialog = find(view, (node) => node.props?.role === 'dialog')[0]
    buttonWithText(dialog, '确定').props.onClick()
    await settle()
    assert.equal(page.snapshot.workspace.path, '/tmp/picked-workspace')
    view = page.render()
    assert.equal(said(view).includes('当前工作区：/tmp/picked-workspace（自定义）'), true)
    assert.equal(said(view).includes('工作区已切换。'), true)
    let restore = buttonWithText(view, '恢复默认工作区')
    assert.equal(restore.props.disabled, false)

    restore.props.onClick()
    view = page.render()
    dialog = find(view, (node) => node.props?.role === 'dialog')[0]
    assert.ok(dialog)
    assert.equal(said(dialog).includes('工作区将从 /tmp/picked-workspace 改为 /Users/test/.dsh/dsh_skydive。'), true)
    buttonWithText(dialog, '确定').props.onClick()
    await settle()
    view = page.render()
    assert.equal(page.snapshot.workspace.path, '/Users/test/.dsh/dsh_skydive')
    assert.equal(said(view).includes('当前工作区：/Users/test/.dsh/dsh_skydive（默认）'), true)
    assert.equal(buttonWithText(view, '恢复默认工作区').props.disabled, true)
  })

  it('keeps macOS TCC guidance, explains Access, and states privacy truthfully', async () => {
    const page = loadSection()
    let view = page.render()
    await page.flush()
    view = page.render()
    const text = said(view)
    for (const phrase of [
      'Mac 权限', '屏幕录制', '辅助功能', '在列表里打开 DeepSeek Harness。',
      'Access 权限芯片', '仅可查看', '工作区内修改', '完全权限',
      '屏幕截图与键鼠操作由本机的 Skydive Helper 执行；语音识别（ASR）与本地 TTS 模型都在本机运行。',
      '会发送给你在 DeepSeek Harness 中配置的模型服务',
      '检查更新只向 npm 镜像查询版本号，不发送设备标识。',
    ]) {
      assert.equal(text.includes(phrase), true, `permission/privacy copy is present: ${phrase}`)
    }
    assert.equal(text.includes('不上传任何数据'), false, 'no absolute no-upload claim that the model context contradicts')
    const screen = buttonWithText(view, '打开「屏幕录制」设置')
    assert.equal(screen.props.disabled, false)
    screen.props.onClick()
    await settle()
    assert.equal(page.calls.at(-1).path, '/.dsh-skydive/tcc')
    assert.deepEqual(JSON.parse(page.calls.at(-1).options.body), { right: 'screen' })
    view = page.render()
    assert.equal(buttonWithText(view, '打开「辅助功能」设置').props.disabled, true, 'a granted permission needs no button')

    // Windows and other platforms without TCC: no Mac pane, but Access and privacy remain.
    page.snapshot.tcc = { applicable: false, appName: 'DeepSeek Harness', screen: 'missing', accessibility: 'granted' }
    page.snapshot.permissionFallback = true
    page.reset()
    view = page.render()
    await page.flush()
    view = page.render()
    const other = said(view)
    assert.equal(other.includes('Mac 权限'), false)
    assert.equal(other.includes('打开「屏幕录制」设置'), false)
    assert.equal(other.includes('Access 权限芯片'), true)
    assert.equal(other.includes('隐私') && other.includes('数据处理方式'), true)
    assert.equal(other.includes('权限设置无法读取，已改为工作区内修改。'), true)
  })

  it('shows the Linux banner and disables the fields without crashing', async () => {
    const page = loadSection()
    page.setMode('linux')
    let view = page.render()
    await page.flush()
    view = page.render()
    const text = said(view)
    assert.equal(text.includes('Skydive 在 Linux 上不可用。'), true)
    const fieldsets = find(view, (node) => node.type === 'fieldset')
    assert.ok(fieldsets.length >= 1)
    assert.equal(fieldsets.every((node) => node.props.disabled === true), true)
    assert.equal(find(view, (node) => node.props?.['data-group']).length, 5)
  })

  it('lets the save win when a slower settings reload answers after it', async () => {
    const held = Promise.withResolvers()
    let armed = false
    const page = loadSection({
      answer: (path, _options, snapshot) => {
        if (!armed || path !== '/.dsh-skydive/settings') return undefined
        armed = false
        // What the page showed before the save: this reload arrives late.
        const stale = JSON.stringify({ ...snapshot, ballEnabled: true })
        return { ok: true, status: 200, async text() { await held.promise; return stale } }
      },
    })
    await page.flush()
    const check = () => find(page.render(), (node) => node.props?.['aria-label'] === '启用 Skydive')[0]

    // The helper-runtime poll is armed, and the next settings load is held back.
    page.snapshot.helperPhase = 'downloading'
    page.render()
    await page.flush()
    page.render()
    armed = true
    const ticking = page.tick()
    await settle()
    assert.equal(armed, false, 'a settings load asked and is now in flight')

    // The user saves in the meantime: Skydive goes off.
    check().props.onClick()
    await settle()
    assert.equal(check().props['aria-checked'], 'false')

    held.resolve()
    await ticking
    await settle()
    // The late reload must not put the pre-save snapshot back on screen.
    assert.equal(check().props['aria-checked'], 'false')
    page.snapshot.helperPhase = ''
  })

  it('drops a settings reload that was sent before the save landed', async () => {
    const saved = Promise.withResolvers()
    const reloaded = Promise.withResolvers()
    let holdReload = false
    const page = loadSection({
      answer: (path, options, snapshot) => {
        if (options.method === 'POST' && path === '/.dsh-skydive/ball') {
          snapshot.ballEnabled = JSON.parse(options.body).enabled
          return { ok: true, status: 200, async text() { await saved.promise; return JSON.stringify(snapshot) } }
        }
        if (!holdReload || path !== '/.dsh-skydive/settings') return undefined
        holdReload = false
        // Captured while the save was still in flight: this reload cannot know about it.
        const stale = JSON.stringify({ ...snapshot, ballEnabled: true })
        return { ok: true, status: 200, async text() { await reloaded.promise; return stale } }
      },
    })
    await page.flush()
    const check = () => find(page.render(), (node) => node.props?.['aria-label'] === '启用 Skydive')[0]

    // The update poll is armed by `installing` too, and the save is held open.
    page.setUpdate({ installing: true })
    page.render()
    await page.flush()
    const view = page.render()
    find(view, (node) => node.props?.['aria-label'] === '启用 Skydive')[0].props.onClick()
    await settle()

    // A poll fires while that save is in flight; its answer is pre-save state.
    holdReload = true
    const ticking = page.tick()
    await settle()
    assert.equal(holdReload, false, 'the poll asked and is now in flight')

    saved.resolve()
    await settle()
    assert.equal(check().props['aria-checked'], 'false', 'the save is on screen')

    reloaded.resolve()
    const intervals = await ticking
    await settle()
    assert.equal(check().props['aria-checked'], 'false', 'a reload sent before the save must not undo it')
    assert.ok(intervals >= 1, 'an install in progress arms the update poll')
    page.setUpdate({ installing: false })
  })

  it('re-enables the page when a save superseded by a newer one finally answers', async () => {
    const held = Promise.withResolvers()
    let hold = false
    const page = loadSection({
      answer: (path, options, snapshot) => {
        if (!hold || options.method !== 'POST' || path !== '/.dsh-skydive/ball') return undefined
        hold = false
        snapshot.ballEnabled = JSON.parse(options.body).enabled
        return { ok: true, status: 200, async text() { await held.promise; return JSON.stringify(snapshot) } }
      },
    })
    let view = page.render()
    await page.flush()
    view = page.render()
    const fieldset = () => find(page.render(), (node) => node.type === 'fieldset')[0]
    hold = true
    find(view, (node) => node.props?.['aria-label'] === '启用 Skydive')[0].props.onClick()
    await settle()
    assert.equal(fieldset().props.disabled, true, 'a save in flight disables the fields')

    // A second save outranks the held one; its own answer lands immediately.
    view = page.render()
    find(view, (node) => node.props?.['aria-label'] === '自动检查更新')[0].props.onClick()
    await settle()

    held.resolve()
    await settle()
    assert.equal(fieldset().props.disabled, false, 'the dropped answer must still release the fields')
  })

  it('opens the armed jump target once and confirms it without re-opening', async () => {
    const page = loadSection()
    const opened = []
    page.setWorkspace({ openSession(id) { opened.push(id) } })
    page.setJump({ sessionId: 'session-agent-9', at: 7 })
    await page.tick()
    assert.deepEqual(opened, ['session-agent-9'])
    const posts = () => page.calls.filter((call) => call.path === '/.dsh-skydive/jump' && call.options.method === 'POST')
    assert.equal(posts().length, 1, 'the confirmed target is consumed with a POST')
    assert.deepEqual(JSON.parse(posts()[0].options.body), { sessionId: 'session-agent-9' })

    page.setJump({ sessionId: 'session-agent-9', at: 7 })
    await page.tick()
    assert.deepEqual(opened, ['session-agent-9'])
    assert.equal(posts().length, 2)

    page.setJump({ sessionId: 'session-agent-9', at: 99 })
    await page.tick()
    assert.deepEqual(opened, ['session-agent-9', 'session-agent-9'])
    assert.equal(posts().length, 3)
  })

  it('opens Skydive settings from the ball, falling back to it for the retired mesh section id', async () => {
    const page = loadSection()
    const opened = []
    const instance = { actions: { openSection(id) { opened.push(id) } } }
    const handle = { create: () => instance }
    const posts = () => page.calls.filter((call) => call.path === '/.dsh-skydive/settings-open' && call.options.method === 'POST')

    // The window was still composing its plugins: the target survives and nothing is confirmed early.
    page.setSettingsOpen({ at: 11 })
    await page.tick()
    assert.deepEqual(opened, [])
    assert.equal(posts().length, 0)

    page.setShell(handle)
    await page.tick()
    assert.deepEqual(opened, ['skydive'])
    assert.equal(posts().length, 1, 'the opened target is consumed with a POST')
    assert.deepEqual(JSON.parse(posts()[0].options.body), { at: 11, section: 'skydive' })

    // A lost confirm re-confirms on the next poll; the panel must not be re-opened.
    page.setSettingsOpen({ at: 11 })
    await page.tick()
    assert.deepEqual(opened, ['skydive'])
    assert.equal(posts().length, 2)

    // A fresh click carries a new arm timestamp and switches the panel again.
    page.setSettingsOpen({ at: 12 })
    await page.tick()
    assert.deepEqual(opened, ['skydive', 'skydive'])
    assert.equal(posts().length, 3)

    // An older helper still asks for the retired skydive-mesh section: it lands on Skydive instead
    // of on an empty panel, and the armed target is still consumed.
    page.setSettingsOpen({ at: 13, section: 'skydive-mesh' })
    await page.tick()
    assert.deepEqual(opened, ['skydive', 'skydive', 'skydive'])
    assert.equal(posts().length, 4)

    // A bare store handle (create() mints a fresh store) is not a mounted shell: the
    // click stays armed rather than reporting an open nobody can see.
    page.setShell({ create: () => ({ actions: { openSection(id) { opened.push(id) } } }) })
    page.setSettingsOpen({ at: 14 })
    await page.tick()
    assert.deepEqual(opened, ['skydive', 'skydive', 'skydive'])
    assert.equal(posts().length, 4)

    // Without this page's own row on the section ledger there is nothing to show.
    page.setShell(handle)
    page.dropSection()
    page.setSettingsOpen({ at: 15 })
    await page.tick()
    assert.deepEqual(opened, ['skydive', 'skydive', 'skydive'])
    assert.equal(posts().length, 4)
    page.setSettingsOpen(null)
  })
})
