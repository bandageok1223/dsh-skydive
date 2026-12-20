import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { absentVoiceModels } from '@dsh-skydive/voice/manifest'
import { normalizeCatalog } from '../src/catalog.ts'
import { ProfileStore, MAX_AVATAR_BYTES } from '../src/preferences.ts'
import { avatarMimeForFile, skydiveSupported, registerSkydiveRoutes, tokensMatch, type SkydiveControl } from '../src/routes.ts'
import { TccMonitor } from '../src/tcc.ts'
import { EMPTY_UPDATE_STATE } from '../src/update.ts'
import { WHATS_NEW_VERSION } from '../src/whats-new.ts'

const root = mkdtempSync(join(tmpdir(), 'skydive-routes-'))
after(() => { rmSync(root, { recursive: true, force: true }) })

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01])

function request(method: string, url: string, body?: Buffer | string, headers: Record<string, string> = {}): IncomingMessage {
  const payload = body === undefined ? Buffer.alloc(0) : Buffer.isBuffer(body) ? body : Buffer.from(body)
  const stream = Readable.from(payload.length === 0 ? [] : [payload])
  return Object.assign(stream, { method, url, headers }) as IncomingMessage
}

function response(): ServerResponse & { status: number; body: Buffer; headers: Record<string, unknown> } {
  const res = {
    status: 0,
    body: Buffer.alloc(0),
    headers: {} as Record<string, unknown>,
    writableEnded: false,
    writeHead(status: number, headers?: Record<string, unknown>) {
      this.status = status
      if (headers) this.headers = headers
    },
    end(chunk?: Buffer | string) {
      if (chunk) this.body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      this.writableEnded = true
    },
    on() { return this },
    off() { return this },
  }
  return res as ServerResponse & { status: number; body: Buffer; headers: Record<string, unknown> }
}

describe('settings routes', () => {
  it('normalizes the official model catalog', () => {
    assert.deepEqual(normalizeCatalog({
      groups: [
        { id: '', name: 'skip' },
        {
          id: 'deepseek-official',
          name: 'DeepSeek',
          models: [
            { id: 'plain', name: 'Plain' },
            { id: 'think', name: 'Think', reasoning: { efforts: [{ id: 'max', name: 'Max' }], defaultEffort: 'max' } },
            { id: 'bad' },
          ],
        },
        { id: 'empty', name: 'Empty', models: [] },
      ],
    }), {
      groups: [{
        id: 'deepseek-official',
        name: 'DeepSeek',
        models: [
          { id: 'plain', name: 'Plain' },
          { id: 'think', name: 'Think', reasoning: { efforts: [{ id: 'max', name: 'Max' }], defaultEffort: 'max' } },
        ],
      }],
    })
    assert.deepEqual(normalizeCatalog(null), { groups: [] })
    assert.equal(skydiveSupported('linux'), false)
    assert.equal(skydiveSupported('darwin'), true)
    assert.equal(skydiveSupported('win32'), true)
    assert.equal(tokensMatch('same-token', 'same-token'), true)
    assert.equal(tokensMatch('same-token', 'other-token'), false)
    assert.equal(tokensMatch('', ''), false)
  })

  it('maps bundled avatar files to content types by extension', () => {
    assert.equal(avatarMimeForFile('avatars/whale-deep.svg'), 'image/svg+xml')
    assert.equal(avatarMimeForFile('avatars/legacy.GIF'), 'image/gif')
    assert.equal(avatarMimeForFile('avatar.png'), 'image/png')
    assert.equal(avatarMimeForFile('avatar.webp'), 'image/webp')
    assert.equal(avatarMimeForFile('avatar.jpg'), 'image/jpeg')
    assert.equal(avatarMimeForFile('avatar.bin'), 'application/octet-stream')
  })

  it('serves the snapshot on the official port and lets the helper read only the avatar', async () => {
    const profile = join(root, 'profile')
    mkdirSync(profile, { recursive: true })
    const store = new ProfileStore(profile)
    const calls: unknown[] = []
    let autoCheck = true
    const control: SkydiveControl = {
      helperAuthorized: (token) => tokensMatch(token, 'helper-secret'),
      takeJump: () => null,
      confirmJump() {},
      noteWebVoiceSession(selection) { calls.push(selection) },
      takeSettingsOpen: () => null,
      confirmSettingsOpen() {},
      async publishChrome() { calls.push('chrome') },
      async setOverlayModel(selection) { store.setOverlay(selection); calls.push(['overlay', selection]) },
      async setBackgroundModel(selection) { store.setBackground(selection); calls.push(['background', selection]) },
      async setSelectionEnabled(enabled) { store.setSelectionEnabled(enabled) },
      async setMillifractionEnabled(enabled) { store.setMillifractionEnabled(enabled) },
      async setObservationFrameEnabled(enabled) { store.setObservationFrameEnabled(enabled) },
      async setBallEnabled(enabled) { store.setBallEnabled(enabled) },
      helperPhase: () => 'downloading',
      updateState: () => ({
        currentVersion: '0.1.0',
        installedVersion: '0.1.0',
        latestVersion: '0.2.0',
        available: true,
        checking: false,
        updating: false,
        canUpdate: true,
        autoCheck,
        checkedAt: 1700000000000,
        restartRequired: false,
        error: null,
        pendingBuilds: [],
      }),
      async checkUpdate() { calls.push('check') },
      installUpdate(builds) { calls.push(['install', builds]) },
      setAutoCheck(enabled) { autoCheck = enabled; calls.push(['auto', enabled]) },
      agentStatus: () => ({
        sessionId: 'session-live',
        provider: 'deepseek-official',
        model: 'deepseek-flash',
        reasoningEffort: 'low',
        contextTokens: 12_345,
        contextWindow: 1_000_000,
        contextSource: 'tokenMeter',
        contextThreshold: 200_000,
        effectiveContextThreshold: 200_000,
        autoRenew: true,
      }),
    }
    let handler: ((req: IncomingMessage, res: ServerResponse, peer?: { principal: { kind: string } }) => Promise<void>) | undefined
    let requestTarget: Record<string, number> | undefined
    let failThumb = false
    let fullReads = 0
    const dispose = registerSkydiveRoutes({
      ctx: {
        webServer: {
          register(route) {
            assert.equal(route.kind, 'prefix')
            assert.equal(route.path, '/.dsh-skydive')
            handler = route.handler
            return () => { handler = undefined }
          },
        },
        connection: {
          admit(req) {
            return req.headers['x-dsh-user'] === 'ok' ? { peer: { id: 'local' } } : { rejection: 401 }
          },
        },
        sessionController: {
          modelCatalog: () => ({ groups: [{ id: 'deepseek-official', name: 'DeepSeek', models: [{ id: 'deepseek-flash', name: 'Flash' }] }] }),
        },
        get(name: string) {
          if (name !== 'attachments') return undefined
          return {
            readImage: async (ref: { mediaType: string }) => {
              fullReads += 1
              return { data: png, mediaType: ref.mediaType }
            },
            readImageRequest: async (_ref: unknown, target: Record<string, number>) => {
              requestTarget = target
              if (failThumb) throw new Error('projection failed')
              return { data: png, mediaType: 'image/png' }
            },
          }
        },
      },
      store,
      tcc: new TccMonitor(),
      control,
    })
    assert.ok(handler)
    const denied = response()
    await handler(request('GET', '/.dsh-skydive/settings'), denied)
    assert.equal(denied.status, 401)

    const voiceSelection = {
      tab: '6ab994d0-6045-43c6-b089-632a3085971d',
      focusedAt: Date.now(),
      sequence: 1,
      sessionId: 'session-live',
      closed: false,
    }
    const voiceReport = (address: string, site: string) => Object.assign(
      request('POST', '/.dsh-skydive/voice-session', JSON.stringify(voiceSelection), { 'sec-fetch-site': site }),
      { socket: { remoteAddress: address } },
    )
    for (const [address, site, principal] of [
      ['192.0.2.10', 'same-origin', 'owner'],
      ['127.0.0.1', 'cross-site', 'owner'],
      ['127.0.0.1', 'same-origin', 'guest'],
    ] as const) {
      const voiceRejected = response()
      await handler(voiceReport(address, site), voiceRejected, { principal: { kind: principal } })
      assert.equal(voiceRejected.status, 403)
    }
    assert.equal(calls.length, 0)
    const voiceAccepted = response()
    await handler(voiceReport('127.0.0.1', 'same-origin'), voiceAccepted, { principal: { kind: 'owner' } })
    assert.equal(voiceAccepted.status, 200)
    assert.deepEqual(calls.pop(), voiceSelection)
    assert.equal(denied.body.length, 0)

    const helperSettings = response()
    await handler(request('GET', '/.dsh-skydive/settings', undefined, { 'x-dsh-skydive-helper': 'helper-secret' }), helperSettings)
    assert.equal(helperSettings.status, 401)

    const avatar = response()
    await handler(request('GET', '/.dsh-skydive/avatar?v=0', undefined, { 'x-dsh-skydive-helper': 'helper-secret' }), avatar)
    assert.equal(avatar.status, 200)
    // The shipped default avatar is an SVG whale; the route must label it as SVG.
    assert.equal(avatar.headers['content-type'], 'image/svg+xml')
    assert.equal(avatar.body.toString('utf8').includes('<svg'), true)

    // Durable ids are content-addressed (`sha256:<hex>`): the colon must reach the store,
    // or the chip, the transcript thumbnail, and their preview all 404.
    const attachment = response()
    const attachmentId = `sha256:${'a'.repeat(64)}`
    await handler(request(
      'GET',
      `/.dsh-skydive/attachment?id=${encodeURIComponent(attachmentId)}&mediaType=image%2Fjpeg&bytes=10&width=100&height=100&thumb=1`,
      undefined,
      { 'x-dsh-skydive-helper': 'helper-secret' },
    ), attachment)
    assert.equal(attachment.status, 200)
    assert.equal(attachment.body.subarray(0, 8).toString('hex'), png.subarray(0, 8).toString('hex'))
    assert.equal(requestTarget?.width, 360)
    assert.equal(requestTarget?.height, 240)
    assert.equal(requestTarget?.maxImageBytes, 8 * 1024 * 1024)
    assert.equal(requestTarget?.imageTargetBytes, 256 * 1024)
    assert.equal('maxBytes' in (requestTarget ?? {}), false, 'ImageRequestTarget rejects the legacy maxBytes field')

    // A failed compressed thumbnail projection still serves the durable original.
    failThumb = true
    const fallback = response()
    const fullBefore = fullReads
    await handler(request(
      'GET',
      `/.dsh-skydive/attachment?id=${encodeURIComponent(attachmentId)}&mediaType=image%2Fjpeg&bytes=10&width=100&height=100&thumb=1`,
      undefined,
      { 'x-dsh-skydive-helper': 'helper-secret' },
    ), fallback)
    assert.equal(fallback.status, 200)
    assert.equal(fullReads, fullBefore + 1)
    failThumb = false

    const wrong = response()
    await handler(request('GET', '/.dsh-skydive/avatar', undefined, { 'x-dsh-skydive-helper': 'nope' }), wrong)
    assert.equal(wrong.status, 401)

    const settings = response()
    await handler(request('GET', '/.dsh-skydive/settings', undefined, { 'x-dsh-user': 'ok' }), settings)
    const snapshot = JSON.parse(settings.body.toString('utf8')) as {
      avatarUrl: string
      ballEnabled: boolean
      helperPhase: string
      overlay: { model: string }
      supported: boolean
      permissionFallback: boolean
      indicatorSize: number
      annotationDurationMs: number
      contextAutoRenew: boolean
      contextTokenThreshold: number
      agentStatus: {
        sessionId: string | null
        provider: string | null
        model: string | null
        reasoningEffort: string | null
        contextTokens: number | null
        contextWindow: number | null
        contextSource: string
        contextThreshold: number
        effectiveContextThreshold: number | null
        autoRenew: boolean
      }
      voice: { voiceEnabled: boolean; continuous: boolean }
      voiceDownloadCancelAvailable: boolean
      update: { currentVersion: string; latestVersion: string; available: boolean; autoCheck: boolean }
    }
    assert.equal(settings.status, 200)
    assert.equal(snapshot.helperPhase, 'downloading', 'the settings page can show the runtime wait')
    assert.equal(snapshot.avatarUrl, '/.dsh-skydive/avatar?v=0')
    assert.equal(snapshot.avatarUrl.includes('token'), false)
    assert.equal(snapshot.ballEnabled, true)
    assert.equal(snapshot.overlay.model, 'deepseek-flash')
    assert.equal(snapshot.indicatorSize, 48)
    assert.equal(snapshot.annotationDurationMs, 5000)
    assert.equal(snapshot.contextAutoRenew, true)
    assert.equal(snapshot.contextTokenThreshold, 100_000)
    assert.deepEqual(snapshot.agentStatus, {
      sessionId: 'session-live',
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      reasoningEffort: 'low',
      contextTokens: 12_345,
      contextWindow: 1_000_000,
      contextSource: 'tokenMeter',
      contextThreshold: 200_000,
      effectiveContextThreshold: 200_000,
      autoRenew: true,
    })
    // A fresh profile keeps the continuous voice setting on, even before voice is enabled.
    assert.equal(snapshot.voice.voiceEnabled, false)
    assert.equal(snapshot.voice.continuous, true)
    assert.equal(snapshot.voiceDownloadCancelAvailable, false, 'no cancel hook on a host without voice download cancellation')
    assert.equal(snapshot.supported, process.platform === 'darwin' || process.platform === 'win32')
    assert.equal(snapshot.permissionFallback, false)
    assert.deepEqual(snapshot.update, {
      currentVersion: '0.1.0',
      installedVersion: '0.1.0',
      latestVersion: '0.2.0',
      available: true,
      checking: false,
      updating: false,
      canUpdate: true,
      autoCheck: true,
      checkedAt: 1700000000000,
      restartRequired: false,
      error: null,
      pendingBuilds: [],
    })

    const models = response()
    await handler(request('GET', '/.dsh-skydive/models', undefined, { 'x-dsh-user': 'ok' }), models)
    assert.equal(JSON.parse(models.body.toString('utf8')).groups[0].models[0].id, 'deepseek-flash')

    // DSH 0.3+: verify `/models` works when `sessionController.modelCatalog` is absent and `modelController` provides `catalog()`,
    // even when reading `ctx.modelController` directly throws like a Cordis Context proxy without `inject`.
    let v3Handler: ((req: IncomingMessage, res: ServerResponse) => Promise<void>) | undefined
    const v3Ctx = {
      webServer: {
        register(route: { handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> }) {
          v3Handler = route.handler
          return () => { v3Handler = undefined }
        },
      },
      connection: { admit: () => ({ peer: { id: 'local' } }) },
      sessionController: {},
      get(name: string) {
        if (name !== 'modelController') return undefined
        return {
          catalog: () => ({ groups: [{ id: 'deepseek-account', name: 'Account', models: [{ id: 'deepseek-pro', name: 'Pro' }] }] }),
        }
      },
    }
    Object.defineProperty(v3Ctx, 'modelController', {
      get() { throw new Error('cannot get property "modelController" without inject') },
    })
    const v3Dispose = registerSkydiveRoutes({
      ctx: v3Ctx as never,
      store,
      tcc: new TccMonitor(),
      control,
    })
    assert.ok(v3Handler)
    const v3Models = response()
    await v3Handler(request('GET', '/.dsh-skydive/models', undefined, { 'x-dsh-user': 'ok' }), v3Models)
    assert.equal(JSON.parse(v3Models.body.toString('utf8')).groups[0].models[0].id, 'deepseek-pro')
    v3Dispose()

    const overlay = response()
    await handler(request('POST', '/.dsh-skydive/overlay-model', JSON.stringify({
      provider: 'deepseek-official',
      model: 'deepseek-pro',
      reasoningEffort: 'high',
    }), { 'x-dsh-user': 'ok' }), overlay)
    assert.equal(JSON.parse(overlay.body.toString('utf8')).overlay.model, 'deepseek-pro')

    const background = response()
    await handler(request('POST', '/.dsh-skydive/background-model', JSON.stringify({
      provider: 'deepseek-official',
      model: 'background',
    }), { 'x-dsh-user': 'ok' }), background)
    assert.equal(JSON.parse(background.body.toString('utf8')).background.model, 'background')
    assert.equal(JSON.parse(background.body.toString('utf8')).overlay.model, 'deepseek-pro')

    const contextOff = response()
    await handler(request('POST', '/.dsh-skydive/context-policy', JSON.stringify({ autoRenew: false }), { 'x-dsh-user': 'ok' }), contextOff)
    assert.equal(contextOff.status, 200)
    assert.equal(JSON.parse(contextOff.body.toString('utf8')).contextAutoRenew, false)
    assert.equal(JSON.parse(contextOff.body.toString('utf8')).contextTokenThreshold, 100_000)
    assert.equal(store.contextAutoRenew(), false)
    const contextThreshold = response()
    await handler(request('POST', '/.dsh-skydive/context-policy', JSON.stringify({ tokenThreshold: 160_000 }), { 'x-dsh-user': 'ok' }), contextThreshold)
    assert.equal(contextThreshold.status, 200)
    assert.equal(JSON.parse(contextThreshold.body.toString('utf8')).contextTokenThreshold, 160_000)
    assert.deepEqual(JSON.parse(readFileSync(join(profile, 'skydive-context.json'), 'utf8')), { autoRenew: false, tokenThreshold: 160_000 })
    for (const invalid of [{}, { autoRenew: 'yes' }, { tokenThreshold: 15_999 }, { tokenThreshold: 200_000.5 }, { tokenThreshold: '200000' }]) {
      const rejected = response()
      await handler(request('POST', '/.dsh-skydive/context-policy', JSON.stringify(invalid), { 'x-dsh-user': 'ok' }), rejected)
      assert.equal(rejected.status, 400)
      assert.deepEqual(JSON.parse(rejected.body.toString('utf8')), { error: 'invalid-context-policy' })
    }
    assert.deepEqual(store.contextPolicy(), { autoRenew: false, tokenThreshold: 160_000 })

    const selection = response()
    await handler(request('POST', '/.dsh-skydive/selection', JSON.stringify({ enabled: false }), { 'x-dsh-user': 'ok' }), selection)
    assert.equal(JSON.parse(selection.body.toString('utf8')).selectionEnabled, false)

    const fraction = response()
    await handler(request('POST', '/.dsh-skydive/millifraction', JSON.stringify({ enabled: true }), { 'x-dsh-user': 'ok' }), fraction)
    assert.equal(JSON.parse(fraction.body.toString('utf8')).millifractionEnabled, true)
    assert.equal(store.coordinateMode(), 'millifraction')

    const frame = response()
    await handler(request('POST', '/.dsh-skydive/observation-frame', JSON.stringify({ enabled: false }), { 'x-dsh-user': 'ok' }), frame)
    assert.equal(JSON.parse(frame.body.toString('utf8')).observationFrameEnabled, false)
    assert.equal(store.observationFrameEnabled(), false)

    const indicator = response()
    await handler(request('POST', '/.dsh-skydive/indicator-size', JSON.stringify({ size: 56 }), { 'x-dsh-user': 'ok' }), indicator)
    assert.equal(indicator.status, 200)
    assert.equal(JSON.parse(indicator.body.toString('utf8')).indicatorSize, 56)
    assert.equal(store.indicatorSize(), 56)
    for (const bad of [41, '48', 64, null]) {
      const rejected = response()
      await handler(request('POST', '/.dsh-skydive/indicator-size', JSON.stringify({ size: bad }), { 'x-dsh-user': 'ok' }), rejected)
      assert.equal(rejected.status, 400)
      assert.equal(JSON.parse(rejected.body.toString('utf8')).error, 'invalid-indicator-size')
    }

    const duration = response()
    await handler(request('POST', '/.dsh-skydive/annotation-duration', JSON.stringify({ durationMs: 8000 }), { 'x-dsh-user': 'ok' }), duration)
    assert.equal(duration.status, 200)
    assert.equal(JSON.parse(duration.body.toString('utf8')).annotationDurationMs, 8000)
    assert.equal(store.annotationDurationMs(), 8000)
    for (const bad of [999, 30001, '5000', null]) {
      const rejected = response()
      await handler(request('POST', '/.dsh-skydive/annotation-duration', JSON.stringify({ durationMs: bad }), { 'x-dsh-user': 'ok' }), rejected)
      assert.equal(rejected.status, 400)
      assert.equal(JSON.parse(rejected.body.toString('utf8')).error, 'invalid-annotation-duration')
    }

    const ball = response()
    await handler(request('POST', '/.dsh-skydive/ball', JSON.stringify({ enabled: false }), { 'x-dsh-user': 'ok' }), ball)
    assert.equal(JSON.parse(ball.body.toString('utf8')).ballEnabled, false)
    assert.equal(store.ballEnabled(), false)

    const uploaded = response()
    await handler(request('POST', '/.dsh-skydive/avatar', png, { 'x-dsh-user': 'ok' }), uploaded)
    const uploadedSnapshot = JSON.parse(uploaded.body.toString('utf8')) as { avatarUrl: string }
    assert.match(uploadedSnapshot.avatarUrl, /^\/\.dsh-skydive\/avatar\?v=[1-9]/)
    const custom = response()
    await handler(request('GET', '/.dsh-skydive/avatar?v=2', undefined, { 'x-dsh-user': 'ok' }), custom)
    assert.equal(custom.body.equals(png), true)

    const invalid = response()
    await handler(request('POST', '/.dsh-skydive/avatar', Buffer.from('nope'), { 'x-dsh-user': 'ok' }), invalid)
    assert.equal(invalid.status, 400)
    assert.equal(JSON.parse(invalid.body.toString('utf8')).error, 'invalid-type')

    // The gallery the settings page links to serves GIFs up to ~2.6 MB, and the page's own
    // check uses the same number: a body at the cap is a real upload, not a rejection.
    assert.ok(MAX_AVATAR_BYTES > 2_600_000, 'the cap covers the largest gallery GIF')
    const atCap = Buffer.concat([Buffer.from('GIF89a', 'binary'), Buffer.alloc(2_600_000)])
    const accepted = response()
    await handler(request('POST', '/.dsh-skydive/avatar', atCap, { 'x-dsh-user': 'ok' }), accepted)
    assert.equal(accepted.status, 200)
    assert.deepEqual(store.avatarSelection(), { kind: 'custom', mime: 'image/gif' })

    const restored = response()
    await handler(request('POST', '/.dsh-skydive/avatar/restore', '{}', { 'x-dsh-user': 'ok' }), restored)
    assert.equal(JSON.parse(restored.body.toString('utf8')).avatarUrl, '/.dsh-skydive/avatar?v=0')
    assert.equal(calls.includes('chrome'), true)

    // Built-in avatars: the page lists them, reads their bytes, and picks one.
    const gallery = JSON.parse(settings.body.toString('utf8')) as {
      avatarPresetId: string | null
      avatarPresets: { id: string; url: string }[]
    }
    assert.equal(gallery.avatarPresetId, null)
    assert.equal(gallery.avatarPresets.length > 0, true)
    const [first] = gallery.avatarPresets
    assert.equal(first.url, `/.dsh-skydive/avatar/preset/${first.id}`)

    const presetBytes = response()
    await handler(request('GET', first.url, undefined, { 'x-dsh-user': 'ok' }), presetBytes)
    assert.equal(presetBytes.status, 200)
    // Built-in presets are SVG whales; the preset route must send image/svg+xml.
    assert.equal(presetBytes.headers['content-type'], 'image/svg+xml')
    assert.equal(presetBytes.body.toString('utf8').includes('<svg'), true)
    assert.equal(presetBytes.body.length > 500, true)

    const anonymousPreset = response()
    await handler(request('GET', first.url), anonymousPreset)
    assert.equal(anonymousPreset.status, 401)

    const unknownPreset = response()
    await handler(request('GET', `/.dsh-skydive/avatar/preset/${first.id}%2F..%2Frestore`, undefined, { 'x-dsh-user': 'ok' }), unknownPreset)
    assert.equal(unknownPreset.status, 404)

    const picked = response()
    await handler(request('POST', '/.dsh-skydive/avatar/preset', JSON.stringify({ preset: first.id }), { 'x-dsh-user': 'ok' }), picked)
    const pickedSnapshot = JSON.parse(picked.body.toString('utf8')) as { avatarUrl: string; avatarPresetId: string | null }
    assert.equal(pickedSnapshot.avatarPresetId, first.id)
    assert.match(pickedSnapshot.avatarUrl, /^\/\.dsh-skydive\/avatar\?v=[1-9]/)
    assert.equal(calls.includes('chrome'), true)

    // The ball's own route (and the settings preview) then serves the same bytes.
    const currentPreset = response()
    await handler(request('GET', pickedSnapshot.avatarUrl, undefined, { 'x-dsh-skydive-helper': 'helper-secret' }), currentPreset)
    assert.equal(currentPreset.body.equals(presetBytes.body), true)

    const wrongPreset = response()
    await handler(request('POST', '/.dsh-skydive/avatar/preset', JSON.stringify({ preset: 'gone' }), { 'x-dsh-user': 'ok' }), wrongPreset)
    assert.equal(wrongPreset.status, 400)
    assert.equal(JSON.parse(wrongPreset.body.toString('utf8')).error, 'invalid-preset')

    const missing = response()
    await handler(request('GET', '/.dsh-skydive/nope', undefined, { 'x-dsh-user': 'ok' }), missing)
    assert.equal(missing.status, 404)

    const voice = response()
    await handler(request('POST', '/.dsh-skydive/voice', JSON.stringify({
      voiceEnabled: true,
      continuous: false,
      wakeEnabled: false,
      idleMs: 45_000,
      wakeReply: '在',
      dismissPhrases: ['退下吧'],
      questionPrompt: '你来选',
      interjectKeyword: '小肥鱼',
      ttsBackend: 'qwen',
      qwenApiKey: '  sk-test  ',
      qwenVoice: 'Eldric Sage',
      qwenSpeed: 1.84,
      ttsVolume: 1.37,
    }), { 'x-dsh-user': 'ok' }), voice)
    const voiceBody = JSON.parse(voice.body.toString('utf8')) as {
      voice: { voiceEnabled: boolean, continuous: boolean, wakeEnabled: boolean, idleMs: number, wakeReply: string, questionPrompt: string, ttsBackend: string, qwenApiKey: string, qwenVoice: string, qwenSpeed: number, ttsVolume: number }
      qwenVoices: { voice: string, label: string, group: string }[]
    }
    assert.equal(voice.status, 200)
    assert.equal(voiceBody.voice.voiceEnabled, true)
    assert.equal(voiceBody.voice.continuous, false)
    assert.equal(voiceBody.voice.wakeEnabled, false)
    assert.equal(voiceBody.voice.idleMs, 45_000)
    assert.equal(voiceBody.voice.wakeReply, '在')
    assert.equal(voiceBody.voice.questionPrompt, '你来选')
    assert.equal(voiceBody.voice.ttsBackend, 'qwen')
    assert.equal(voiceBody.voice.qwenApiKey, 'sk-test')
    assert.equal(voiceBody.voice.qwenVoice, 'Eldric Sage')
    assert.equal(voiceBody.voice.qwenSpeed, 1.8)
    assert.equal(voiceBody.voice.ttsVolume, 1.37)
    assert.equal(voiceBody.qwenVoices.length, 48)
    const view = voiceBody.qwenVoices.find((item) => item.voice === 'Eldric Sage')
    assert.deepEqual(view, { voice: 'Eldric Sage', label: '沧明子 · 男 · 沉稳老者', group: 'standard' })
    assert.equal(voiceBody.qwenVoices.some((item) => item.voice === 'Jada' && item.group === 'dialect'), true)
    const savedVoice = response()
    await handler(request('GET', '/.dsh-skydive/settings', undefined, { 'x-dsh-user': 'ok' }), savedVoice)
    const savedSnapshot = JSON.parse(savedVoice.body.toString('utf8')) as { voice: { interjectKeyword: string, qwenApiKey: string } }
    assert.equal(savedVoice.status, 200)
    assert.equal(savedSnapshot.voice.interjectKeyword, '小肥鱼')
    assert.equal(savedSnapshot.voice.qwenApiKey, 'sk-test')
    const reloaded = new ProfileStore(profile)
    assert.equal(reloaded.voice().voiceEnabled, true)
    assert.equal(reloaded.voice().continuous, false)
    assert.equal(reloaded.voice().wakeEnabled, false)
    assert.equal(reloaded.voice().idleMs, 45_000)
    assert.deepEqual(reloaded.voice().dismissPhrases, ['退下吧'])
    assert.equal(reloaded.voice().interjectKeyword, '小肥鱼')
    assert.equal(reloaded.voice().ttsBackend, 'qwen')
    assert.equal(reloaded.voice().qwenVoice, 'Eldric Sage')
    assert.equal(reloaded.voice().qwenSpeed, 1.8)
    assert.equal(reloaded.voice().ttsVolume, 1.37)

    const blank = response()
    await handler(request('POST', '/.dsh-skydive/voice', JSON.stringify({
      ttsBackend: 'qwen',
      qwenApiKey: '   ',
      qwenVoice: 'Eldric Sage',
      qwenSpeed: 1.8,
    }), { 'x-dsh-user': 'ok' }), blank)
    assert.equal(JSON.parse(blank.body.toString('utf8')).voice.qwenApiKey, '')
    // Omitting `continuous` on a later save keeps the stored value; a fresh profile defaults to true.
    assert.equal(reloaded.voice().continuous, false)
    const reenabled = response()
    await handler(request('POST', '/.dsh-skydive/voice', JSON.stringify({ voiceEnabled: true, continuous: true }), { 'x-dsh-user': 'ok' }), reenabled)
    assert.equal(JSON.parse(reenabled.body.toString('utf8')).voice.continuous, true)
    dispose()
  })

  it('returns the current voice download instead of starting a second one', async () => {
    const profile = join(root, 'profile-voice-download')
    mkdirSync(profile, { recursive: true })
    const store = new ProfileStore(profile)
    let starts = 0
    let downloading = false
    const control: SkydiveControl = {
      helperAuthorized: () => false,
      takeJump: () => null,
      confirmJump() {},
      takeSettingsOpen: () => null,
      confirmSettingsOpen() {},
      async publishChrome() {},
      async setOverlayModel() {},
      async setBackgroundModel() {},
      async setSelectionEnabled() {},
      async setMillifractionEnabled() {},
      async setObservationFrameEnabled() {},
      async setBallEnabled() {},
      updateState: () => EMPTY_UPDATE_STATE,
      async checkUpdate() {},
      installUpdate() {},
      setAutoCheck() {},
      voiceModels() {
        const models = absentVoiceModels()
        return { ...models, wake: { ...models.wake, downloading, progress: downloading ? 0.5 : 0 } }
      },
      downloadVoiceModel() {
        if (downloading) return 'busy'
        downloading = true
        starts += 1
        return 'started'
      },
    }
    let handler: ((req: IncomingMessage, res: ServerResponse) => Promise<void>) | undefined
    registerSkydiveRoutes({
      ctx: {
        webServer: { register(route) { handler = route.handler; return () => {} } },
        connection: { admit: () => ({ peer: { id: 'local' } }) },
        sessionController: { modelCatalog: () => ({ groups: [] }) },
      },
      store,
      tcc: new TccMonitor(),
      control,
    })
    assert.ok(handler)
    const first = response()
    await handler(request('POST', '/.dsh-skydive/voice/download', JSON.stringify({ kind: 'wake' })), first)
    const started = JSON.parse(first.body.toString('utf8')) as { voiceModels: { wake: { downloading: boolean, progress: number } } }
    assert.equal(starts, 1)
    assert.equal(started.voiceModels.wake.downloading, true)
    assert.equal(started.voiceModels.wake.progress, 0.5)
    const second = response()
    await handler(request('POST', '/.dsh-skydive/voice/download', JSON.stringify({ kind: 'wake' })), second)
    assert.equal(starts, 1)
    assert.equal(JSON.parse(second.body.toString('utf8')).voiceModels.wake.progress, 0.5)
    const bad = response()
    await handler(request('POST', '/.dsh-skydive/voice/download', JSON.stringify({ kind: 'nope' })), bad)
    assert.equal(bad.status, 400)
  })

  it('offers voice download cancellation only when the host can cancel, and forwards the kind', async () => {
    const profile = join(root, 'profile-voice-cancel')
    mkdirSync(profile, { recursive: true })
    const store = new ProfileStore(profile)
    const cancelled: string[] = []
    let downloading = true
    const baseControl = {
      helperAuthorized: () => false,
      takeJump: () => null,
      confirmJump() {},
      takeSettingsOpen: () => null,
      confirmSettingsOpen() {},
      async publishChrome() {},
      async setOverlayModel() {},
      async setBackgroundModel() {},
      async setSelectionEnabled() {},
      async setMillifractionEnabled() {},
      async setObservationFrameEnabled() {},
      async setBallEnabled() {},
      updateState: () => EMPTY_UPDATE_STATE,
      async checkUpdate() {},
      installUpdate() {},
      setAutoCheck() {},
      voiceModels() {
        const models = absentVoiceModels()
        return { ...models, tts: { ...models.tts, downloading, progress: downloading ? 0.25 : 0 } }
      },
    } satisfies SkydiveControl

    async function mount(control: SkydiveControl): Promise<(req: IncomingMessage, res: ServerResponse) => Promise<void>> {
      let handler: ((req: IncomingMessage, res: ServerResponse) => Promise<void>) | undefined
      registerSkydiveRoutes({
        ctx: {
          webServer: { register(route) { handler = route.handler; return () => {} } },
          connection: { admit: () => ({ peer: { id: 'local' } }) },
          sessionController: { modelCatalog: () => ({ groups: [] }) },
        },
        store,
        tcc: new TccMonitor(),
        control,
      })
      assert.ok(handler)
      return handler
    }

    // Without the hook the snapshot says so and Cancel is refused, never silently accepted.
    const plain = await mount(baseControl)
    const plainSnapshot = response()
    await plain(request('GET', '/.dsh-skydive/settings'), plainSnapshot)
    assert.equal(JSON.parse(plainSnapshot.body.toString('utf8')).voiceDownloadCancelAvailable, false)
    const unavailable = response()
    await plain(request('POST', '/.dsh-skydive/voice/cancel', JSON.stringify({ kind: 'tts' })), unavailable)
    assert.equal(unavailable.status, 409)
    assert.equal(JSON.parse(unavailable.body.toString('utf8')).error, 'voice-cancel-unavailable')

    // With the hook the snapshot advertises it, the cancel reaches the host, and the returned
    // snapshot reflects whatever state the host reports afterwards.
    const cancelling: SkydiveControl = {
      ...baseControl,
      cancelVoiceDownload(kind) {
        cancelled.push(kind)
        downloading = false
      },
    }
    const handler = await mount(cancelling)
    const advertised = response()
    await handler(request('GET', '/.dsh-skydive/settings'), advertised)
    assert.equal(JSON.parse(advertised.body.toString('utf8')).voiceDownloadCancelAvailable, true)
    const done = response()
    await handler(request('POST', '/.dsh-skydive/voice/cancel', JSON.stringify({ kind: 'tts' })), done)
    assert.equal(done.status, 200)
    assert.deepEqual(cancelled, ['tts'])
    const after = JSON.parse(done.body.toString('utf8')) as { voiceModels: { tts: { downloading: boolean } } }
    assert.equal(after.voiceModels.tts.downloading, false)
    for (const bad of [{ kind: 'nope' }, {}, { kind: 3 }]) {
      const rejected = response()
      await handler(request('POST', '/.dsh-skydive/voice/cancel', JSON.stringify(bad)), rejected)
      assert.equal(rejected.status, 400)
      assert.equal(JSON.parse(rejected.body.toString('utf8')).error, 'invalid-voice-model')
    }
    assert.deepEqual(cancelled, ['tts'], 'a rejected request never reaches the host')
  })

  it('exposes the update state, the manual check, and the install request', async () => {
    const profile = join(root, 'profile-update')
    mkdirSync(profile, { recursive: true })
    const store = new ProfileStore(profile)
    const calls: unknown[] = []
    const control: SkydiveControl = {
      helperAuthorized: () => false,
      takeJump: () => null,
      confirmJump() {},
      takeSettingsOpen: () => null,
      confirmSettingsOpen() {},
      async publishChrome() {},
      async setOverlayModel() {},
      async setBackgroundModel() {},
      async setSelectionEnabled() {},
      async setMillifractionEnabled() {},
      async setObservationFrameEnabled() {},
      async setBallEnabled() {},
      updateState: () => ({ ...emptyUpdate, currentVersion: '0.1.0', installedVersion: '0.1.0' }),
      async checkUpdate() { calls.push('check') },
      installUpdate(builds) { calls.push(['install', builds]) },
      setAutoCheck(enabled) { calls.push(['auto', enabled]) },
    }
    let handler: ((req: IncomingMessage, res: ServerResponse) => Promise<void>) | undefined
    const dispose = registerSkydiveRoutes({
      ctx: {
        webServer: { register(route) { handler = route.handler; return () => { handler = undefined } } },
        connection: {
          admit(req) {
            return req.headers['x-dsh-user'] === 'ok' ? { peer: { id: 'local' } } : { rejection: 401 }
          },
        },
        sessionController: { modelCatalog: () => ({ groups: [] }) },
      },
      store,
      tcc: new TccMonitor(),
      control,
    })
    assert.ok(handler)

    const denied = response()
    await handler(request('GET', '/.dsh-skydive/update'), denied)
    assert.equal(denied.status, 401)

    const state = response()
    await handler(request('GET', '/.dsh-skydive/update', undefined, { 'x-dsh-user': 'ok' }), state)
    assert.equal(state.status, 200)
    assert.equal((JSON.parse(state.body.toString('utf8')) as { currentVersion: string }).currentVersion, '0.1.0')

    const checked = response()
    await handler(request('POST', '/.dsh-skydive/update/check', '{}', { 'x-dsh-user': 'ok' }), checked)
    assert.equal(checked.status, 200)
    assert.equal(calls.includes('check'), true)
    assert.deepEqual((JSON.parse(checked.body.toString('utf8')) as { update: { currentVersion: string } }).update.currentVersion, '0.1.0')

    // The install answers at once with a snapshot: the page polls instead of waiting it out.
    const installed = response()
    await handler(request('POST', '/.dsh-skydive/update/install', JSON.stringify({ approvedBuilds: ['koffi'] }), { 'x-dsh-user': 'ok' }), installed)
    assert.equal(installed.status, 200)
    assert.deepEqual(calls.at(-1), ['install', ['koffi']])

    const bare = response()
    await handler(request('POST', '/.dsh-skydive/update/install', '{}', { 'x-dsh-user': 'ok' }), bare)
    assert.deepEqual(calls.at(-1), ['install', undefined])

    const auto = response()
    await handler(request('POST', '/.dsh-skydive/update/auto', JSON.stringify({ enabled: false }), { 'x-dsh-user': 'ok' }), auto)
    assert.deepEqual(calls.at(-1), ['auto', false])

    const invalid = response()
    await handler(request('POST', '/.dsh-skydive/update/auto', JSON.stringify({ enabled: 'yes' }), { 'x-dsh-user': 'ok' }), invalid)
    assert.equal(invalid.status, 400)
    assert.equal(JSON.parse(invalid.body.toString('utf8')).error, 'invalid-auto-check')
    dispose()
  })

  it('offers the release note once, and remembers the dismissal on the profile', async () => {
    const profile = join(root, 'profile-whats-new')
    mkdirSync(profile, { recursive: true })
    const store = new ProfileStore(profile)
    let installed = WHATS_NEW_VERSION
    const control: SkydiveControl = {
      helperAuthorized: () => false,
      takeJump: () => null,
      confirmJump() {},
      takeSettingsOpen: () => null,
      confirmSettingsOpen() {},
      async publishChrome() {},
      async setOverlayModel() {},
      async setBackgroundModel() {},
      async setSelectionEnabled() {},
      async setMillifractionEnabled() {},
      async setObservationFrameEnabled() {},
      async setBallEnabled() {},
      updateState: () => ({ ...emptyUpdate, currentVersion: installed, installedVersion: installed }),
      async checkUpdate() {},
      installUpdate() {},
      setAutoCheck() {},
    }
    let handler: ((req: IncomingMessage, res: ServerResponse) => Promise<void>) | undefined
    const dispose = registerSkydiveRoutes({
      ctx: {
        webServer: { register(route) { handler = route.handler; return () => { handler = undefined } } },
        connection: { admit: () => ({ peer: { id: 'local' } }) },
        sessionController: { modelCatalog: () => ({ groups: [] }) },
      },
      store,
      tcc: new TccMonitor(),
      control,
    })
    assert.ok(handler)

    const first = response()
    await handler(request('GET', '/.dsh-skydive/settings'), first)
    const opened = JSON.parse(first.body.toString('utf8')) as { whatsNew: { id: string; version: string } | null }
    assert.deepEqual(opened.whatsNew, skydiveSupported() ? { id: WHATS_NEW_VERSION, version: WHATS_NEW_VERSION } : null)

    const dismissed = response()
    await handler(request('POST', '/.dsh-skydive/whats-new/dismiss', JSON.stringify({ id: WHATS_NEW_VERSION })), dismissed)
    assert.equal(dismissed.status, 200)
    assert.equal((JSON.parse(dismissed.body.toString('utf8')) as { whatsNew: unknown }).whatsNew, null)
    assert.equal(new ProfileStore(profile).whatsNewDismissed(WHATS_NEW_VERSION), true, 'the marker is on disk, not just in memory')

    const again = response()
    await handler(request('GET', '/.dsh-skydive/settings'), again)
    assert.equal((JSON.parse(again.body.toString('utf8')) as { whatsNew: unknown }).whatsNew, null)

    const invalid = response()
    await handler(request('POST', '/.dsh-skydive/whats-new/dismiss', JSON.stringify({ id: '0.1.9' })), invalid)
    assert.equal(invalid.status, 400)
    assert.equal(JSON.parse(invalid.body.toString('utf8')).error, 'invalid-whats-new')

    // A host on an older version has nothing to offer, even with the marker missing.
    installed = '0.1.9'
    const old = response()
    await handler(request('GET', '/.dsh-skydive/settings'), old)
    assert.equal((JSON.parse(old.body.toString('utf8')) as { whatsNew: unknown }).whatsNew, null)
    dispose()
  })

  it('exposes history retention, preview, cleanup, and the Agent workspace', async () => {
    const profile = join(root, 'profile-history')
    mkdirSync(profile, { recursive: true })
    const store = new ProfileStore(profile)
    const calls: unknown[] = []
    let retention = 0
    let workspace = { path: '/tmp/skydive-default', defaultPath: '/tmp/skydive-default', custom: false }
    const historyState = (): import('../src/history.ts').HistoryState => ({
      available: true,
      workspacePath: '/tmp/skydive-workspace',
      retentionDays: retention,
      cleaning: false,
      phase: '',
      error: null,
      lastCleanupAt: null,
      lastDeletedSessions: 0,
      lastMovedBytes: 0,
      warning: '',
      warningSessions: 0,
    })
    const control: SkydiveControl = {
      helperAuthorized: () => false,
      takeJump: () => null,
      confirmJump() {},
      takeSettingsOpen: () => null,
      confirmSettingsOpen() {},
      async publishChrome() {},
      async setOverlayModel() {},
      async setBackgroundModel() {},
      async setSelectionEnabled() {},
      async setMillifractionEnabled() {},
      async setObservationFrameEnabled() {},
      async setBallEnabled() {},
      updateState: () => ({ ...emptyUpdate }),
      setAutoCheck() {},
      historyState,
      setHistoryRetention(days) { retention = days; calls.push(['retention', days]) },
      async previewHistory(days) {
        calls.push(['preview', days])
        return { days, cutoff: 0, roots: 2, members: 3, images: 4, bytes: 5, oldest: null, newest: null, skipped: { active: 0, pinned: 0, archived: 0, current: 0, unchanged: 0, unreadable: 0, restored: 0 }, sessions: [{ id: 'session-a', title: 'A', updatedAt: 1 }] }
      },
      cleanHistory() { calls.push('clean') },
      workspaceState: () => workspace,
      async pickWorkspaceDirectory() { return '/tmp/picked-workspace' },
      async setWorkspaceDirectory(path) {
        calls.push(['workspace', path])
        if (path === '/not-empty') throw new Error('workspace-not-empty')
        if (path === '/running') throw new Error('workspace-running')
        workspace = { path, defaultPath: '/tmp/skydive-default', custom: path !== '/tmp/skydive-default' }
      },
    }
    let handler: ((req: IncomingMessage, res: ServerResponse) => Promise<void>) | undefined
    const dispose = registerSkydiveRoutes({
      ctx: {
        webServer: { register(route) { handler = route.handler; return () => { handler = undefined } } },
        connection: {
          admit(req) {
            return req.headers['x-dsh-user'] === 'ok' ? { peer: { id: 'local' } } : { rejection: 401 }
          },
        },
        sessionController: { modelCatalog: () => ({ groups: [] }) },
      },
      store,
      tcc: new TccMonitor(),
      control,
    })
    assert.ok(handler)
    const answer = async (method: string, url: string, body?: string): Promise<{ status: number; json: any }> => {
      const res = response()
      await handler!(request(method, url, body, { 'x-dsh-user': 'ok' }), res)
      const text = res.body.toString('utf8')
      return { status: res.status, json: text === '' ? undefined : JSON.parse(text) }
    }

    const state = await answer('GET', '/.dsh-skydive/history')
    assert.equal(state.status, 200)
    assert.equal(state.json.retentionDays, 0)
    assert.equal((await answer('POST', '/.dsh-skydive/history/retention', JSON.stringify({ days: 30 }))).status, 200)
    assert.deepEqual(calls.at(-1), ['retention', 30])
    const preview = await answer('POST', '/.dsh-skydive/history/preview', JSON.stringify({ days: 30 }))
    assert.equal(preview.status, 200)
    assert.equal(preview.json.preview.roots, 2)
    assert.equal((await answer('POST', '/.dsh-skydive/history/clean', '{}')).status, 200)
    assert.equal(calls.at(-1), 'clean')
    assert.equal((await answer('POST', '/.dsh-skydive/history/trash/empty', '{}')).status, 404)
    assert.equal((await answer('POST', '/.dsh-skydive/history/trash/restore', JSON.stringify({ batchId: 'batch-1' }))).status, 404)
    assert.equal((await answer('POST', '/.dsh-skydive/history/retention', JSON.stringify({ days: 60 }))).status, 200)
    assert.equal((await answer('POST', '/.dsh-skydive/history/retention', JSON.stringify({ days: 61 }))).status, 400)
    assert.equal((await answer('POST', '/.dsh-skydive/history/retention', JSON.stringify({ days: 2 }))).status, 400)
    assert.equal((await answer('POST', '/.dsh-skydive/history/retention', JSON.stringify({ days: 1.5 }))).status, 400)
    assert.equal((await answer('POST', '/.dsh-skydive/history/retention', JSON.stringify({ days: '30' }))).status, 400)

    const settings = await answer('GET', '/.dsh-skydive/settings')
    assert.equal(settings.json.workspace.path, '/tmp/skydive-default')
    const picked = await answer('POST', '/.dsh-skydive/workspace/pick', '{}')
    assert.equal(picked.status, 200)
    assert.equal(picked.json.path, '/tmp/picked-workspace')
    assert.equal((await answer('POST', '/.dsh-skydive/workspace', JSON.stringify({ path: '/tmp/empty-workspace' }))).status, 200)
    assert.deepEqual(calls.at(-1), ['workspace', '/tmp/empty-workspace'])
    assert.equal(workspace.path, '/tmp/empty-workspace')
    const invalid = await answer('POST', '/.dsh-skydive/workspace', JSON.stringify({ path: '/not-empty' }))
    assert.equal(invalid.status, 400)
    assert.equal(invalid.json.error, 'workspace-not-empty')
    const running = await answer('POST', '/.dsh-skydive/workspace', JSON.stringify({ path: '/running' }))
    assert.equal(running.status, 409)
    assert.equal(running.json.error, 'workspace-running')
    assert.equal((await answer('POST', '/.dsh-skydive/workspace', JSON.stringify({ path: '' }))).status, 400)
    dispose()
  })

  it('hands a bookmark jump and a settings target to the main window once', async () => {
    let armed: string | undefined = 'session-agent-9'
    let settings: number | undefined = 4242
    const control: SkydiveControl = {
      helperAuthorized: () => false,
      takeJump: () => armed === undefined ? null : { sessionId: armed, at: 1234 },
      confirmJump(sessionId) {
        if (armed === sessionId) armed = undefined
      },
      takeSettingsOpen: () => settings === undefined ? null : { at: settings },
      confirmSettingsOpen(at) {
        if (settings === at) settings = undefined
      },
      async publishChrome() {},
      async setOverlayModel() {},
      async setBackgroundModel() {},
      async setSelectionEnabled() {},
      async setMillifractionEnabled() {},
      async setObservationFrameEnabled() {},
      async setBallEnabled() {},
      updateState: () => ({ ...emptyUpdate }),
      async checkUpdate() {},
      installUpdate() {},
      setAutoCheck() {},
    }
    let handler: ((req: IncomingMessage, res: ServerResponse) => Promise<void>) | undefined
    const profile = join(root, 'profile-jump')
    mkdirSync(profile, { recursive: true })
    const dispose = registerSkydiveRoutes({
      ctx: {
        webServer: { register(route) { handler = route.handler; return () => { handler = undefined } } },
        connection: {
          admit(req) {
            return req.headers['x-dsh-user'] === 'ok' ? { peer: { id: 'local' } } : { rejection: 401 }
          },
        },
        sessionController: { modelCatalog: () => ({ groups: [] }) },
      },
      store: new ProfileStore(profile),
      tcc: new TccMonitor(),
      control,
    })
    assert.ok(handler)

    const denied = response()
    await handler(request('GET', '/.dsh-skydive/jump'), denied)
    assert.equal(denied.status, 401)

    const armed1 = response()
    await handler(request('GET', '/.dsh-skydive/jump', undefined, { 'x-dsh-user': 'ok' }), armed1)
    assert.equal(armed1.status, 200)
    assert.equal((JSON.parse(armed1.body.toString('utf8')) as { sessionId: string }).sessionId, 'session-agent-9')

    const confirmed = response()
    await handler(request('POST', '/.dsh-skydive/jump', JSON.stringify({ sessionId: 'session-agent-9' }), { 'x-dsh-user': 'ok' }), confirmed)
    assert.equal(confirmed.status, 200)

    const consumed = response()
    await handler(request('GET', '/.dsh-skydive/jump', undefined, { 'x-dsh-user': 'ok' }), consumed)
    assert.equal((JSON.parse(consumed.body.toString('utf8')) as { sessionId: string | null }).sessionId, null)

    const invalidPost = response()
    await handler(request('POST', '/.dsh-skydive/jump', '{}', { 'x-dsh-user': 'ok' }), invalidPost)
    assert.equal(invalidPost.status, 400)

    // The settings row rides the same bridge, with the arm timestamp as its identity.
    const settingsDenied = response()
    await handler(request('GET', '/.dsh-skydive/settings-open'), settingsDenied)
    assert.equal(settingsDenied.status, 401)

    const armedSettings = response()
    await handler(request('GET', '/.dsh-skydive/settings-open', undefined, { 'x-dsh-user': 'ok' }), armedSettings)
    assert.equal(armedSettings.status, 200)
    assert.equal((JSON.parse(armedSettings.body.toString('utf8')) as { at: number }).at, 4242)

    // Reading twice must not consume: the window may still be starting up.
    const reread = response()
    await handler(request('GET', '/.dsh-skydive/settings-open', undefined, { 'x-dsh-user': 'ok' }), reread)
    assert.equal((JSON.parse(reread.body.toString('utf8')) as { at: number }).at, 4242)

    const invalidSettings = response()
    await handler(request('POST', '/.dsh-skydive/settings-open', JSON.stringify({ at: 'now' }), { 'x-dsh-user': 'ok' }), invalidSettings)
    assert.equal(invalidSettings.status, 400)

    const confirmedSettings = response()
    await handler(request('POST', '/.dsh-skydive/settings-open', JSON.stringify({ at: 4242 }), { 'x-dsh-user': 'ok' }), confirmedSettings)
    assert.equal(confirmedSettings.status, 200)

    const consumedSettings = response()
    await handler(request('GET', '/.dsh-skydive/settings-open', undefined, { 'x-dsh-user': 'ok' }), consumedSettings)
    assert.equal((JSON.parse(consumedSettings.body.toString('utf8')) as { at: number | null }).at, null)
    dispose()
  })

  it('answers a malformed JSON body with 400 and an oversized avatar with 413', async () => {
    const profile = join(root, 'profile-bad-body')
    mkdirSync(profile, { recursive: true })
    const control: SkydiveControl = {
      helperAuthorized: () => false,
      takeJump: () => null,
      confirmJump() {},
      takeSettingsOpen: () => null,
      confirmSettingsOpen() {},
      async publishChrome() {},
      async setOverlayModel() {},
      async setBackgroundModel() {},
      async setSelectionEnabled() {},
      async setMillifractionEnabled() {},
      async setObservationFrameEnabled() {},
      async setBallEnabled() {},
      updateState: () => ({ ...emptyUpdate }),
      async checkUpdate() {},
      installUpdate() {},
      setAutoCheck() {},
    }
    let handler: ((req: IncomingMessage, res: ServerResponse) => Promise<void>) | undefined
    const dispose = registerSkydiveRoutes({
      ctx: {
        webServer: { register(route) { handler = route.handler; return () => { handler = undefined } } },
        connection: {
          admit(req) {
            return req.headers['x-dsh-user'] === 'ok' ? { peer: { id: 'local' } } : { rejection: 401 }
          },
        },
        sessionController: { modelCatalog: () => ({ groups: [] }) },
      },
      store: new ProfileStore(profile),
      tcc: new TccMonitor(),
      control,
    })
    assert.ok(handler)

    // A body that is not JSON used to reject the handler and hang the request.
    const bad = response()
    await handler(request('POST', '/.dsh-skydive/update/auto', '{', { 'x-dsh-user': 'ok' }), bad)
    assert.equal(bad.status, 400)
    assert.equal(JSON.parse(bad.body.toString('utf8')).error, 'invalid-json')

    const huge = response()
    await handler(request('POST', '/.dsh-skydive/avatar', Buffer.alloc(MAX_AVATAR_BYTES + 64), { 'x-dsh-user': 'ok' }), huge)
    assert.equal(huge.status, 413, 'the avatar limit keeps its own status')
    assert.equal(JSON.parse(huge.body.toString('utf8')).error, 'too-large')
    dispose()
  })

  it('restarts the runtime download on request, and says so on a host that cannot', async () => {
    const profile = join(root, 'profile-redownload')
    mkdirSync(profile, { recursive: true })
    const store = new ProfileStore(profile)
    let redownloads = 0
    let phase = ''
    let failure = 'runtime-download'
    const base: SkydiveControl = {
      helperAuthorized: () => false,
      takeJump: () => null,
      confirmJump() {},
      takeSettingsOpen: () => null,
      confirmSettingsOpen() {},
      async publishChrome() {},
      async setOverlayModel() {},
      async setBackgroundModel() {},
      async setSelectionEnabled() {},
      async setMillifractionEnabled() {},
      async setObservationFrameEnabled() {},
      async setBallEnabled() {},
      helperStatus: () => failure,
      helperPhase: () => phase,
      updateState: () => ({ ...emptyUpdate }),
      async checkUpdate() {},
      installUpdate() {},
      setAutoCheck() {},
    }
    let handler: ((req: IncomingMessage, res: ServerResponse) => Promise<void>) | undefined
    const dispose = registerSkydiveRoutes({
      ctx: {
        webServer: { register(route) { handler = route.handler; return () => { handler = undefined } } },
        connection: { admit: () => ({ peer: { id: 'local' } }) },
        sessionController: { modelCatalog: () => ({ groups: [] }) },
      },
      store,
      tcc: new TccMonitor(),
      control: {
        ...base,
        async redownloadRuntime() {
          redownloads += 1
          // Same bookkeeping as the host: the failure goes away and a fresh attempt is armed
          // before the page reads its snapshot back.
          failure = ''
          phase = 'downloading'
        },
      },
    })
    assert.ok(handler)
    const fresh = response()
    await handler(request('POST', '/.dsh-skydive/runtime/redownload', '{}'), fresh)
    assert.equal(fresh.status, 200)
    assert.equal(redownloads, 1, 'the route reaches the control')
    const body = JSON.parse(fresh.body.toString('utf8')) as { helperPhase: string; helperError: string }
    assert.equal(body.helperPhase, 'downloading', 'the snapshot the page reads back is the new attempt')
    assert.equal(body.helperError, '', 'the failure is gone the moment the redownload is armed')
    dispose()

    // An older host without the action answers 404 rather than pretending it worked.
    let oldHandler: ((req: IncomingMessage, res: ServerResponse) => Promise<void>) | undefined
    const disposeOld = registerSkydiveRoutes({
      ctx: {
        webServer: { register(route) { oldHandler = route.handler; return () => { oldHandler = undefined } } },
        connection: { admit: () => ({ peer: { id: 'local' } }) },
        sessionController: { modelCatalog: () => ({ groups: [] }) },
      },
      store,
      tcc: new TccMonitor(),
      control: { ...base },
    })
    assert.ok(oldHandler)
    const unsupported = response()
    await oldHandler(request('POST', '/.dsh-skydive/runtime/redownload', '{}'), unsupported)
    assert.equal(unsupported.status, 404)
    disposeOld()
  })

  it('supports Harness >=0.2.3-alpha.2 peer admission and helper auth policy without calling admit()', async () => {
    const profile = join(root, 'profile-023')
    mkdirSync(profile, { recursive: true })
    const store = new ProfileStore(profile)
    const base: SkydiveControl = {
      helperAuthorized: (token) => tokensMatch(token, 'helper-secret'),
      takeJump: () => null,
      confirmJump() {},
      takeSettingsOpen: () => null,
      confirmSettingsOpen() {},
      async publishChrome() {},
      async setOverlayModel() {},
      async setBackgroundModel() {},
      async setSelectionEnabled() {},
      async setMillifractionEnabled() {},
      async setObservationFrameEnabled() {},
      async setBallEnabled() {},
      updateState: () => ({ ...emptyUpdate }),
      async checkUpdate() {},
      installUpdate() {},
      setAutoCheck() {},
    }

    let registeredAuth: ((req: { headers: Headers | Record<string, string>; method?: string; url: URL }) => string) | string | undefined
    let handler: ((req: IncomingMessage, res: ServerResponse, peer?: { principal?: { kind?: string } }) => Promise<void>) | undefined
    let admitCalls = 0
    const dispose = registerSkydiveRoutes({
      ctx: {
        webServer: {
          register(route) {
            registeredAuth = route.auth
            handler = route.handler
            return () => { handler = undefined }
          },
        },
        connection: {
          admit() {
            admitCalls += 1
            throw new Error('cannot get property "connection.authentication" without inject')
          },
        },
        sessionController: { modelCatalog: () => ({ groups: [] }) },
      },
      store,
      tcc: new TccMonitor(),
      control: base,
    })

    assert.equal(typeof registeredAuth, 'function')
    assert.ok(handler)
    const auth = registeredAuth as (req: { headers: Headers | Record<string, string>; method?: string; url: URL }) => string

    // Allowlisted helper endpoints accept `x-dsh-skydive-helper` (both plain object and Fetch Headers).
    assert.equal(auth({ method: 'GET', url: new URL('http://127.0.0.1/.dsh-skydive/avatar?v=1'), headers: { 'x-dsh-skydive-helper': 'helper-secret' } }), 'anonymous')
    assert.equal(auth({ method: 'GET', url: new URL('http://127.0.0.1/.dsh-skydive/attachment?id=x'), headers: new Headers({ 'x-dsh-skydive-helper': 'helper-secret' }) }), 'anonymous')
    assert.equal(auth({ method: 'GET', url: new URL('http://127.0.0.1/.dsh-skydive/mesh/status'), headers: { 'x-dsh-skydive-helper': 'helper-secret' } }), 'anonymous')
    assert.equal(auth({ method: 'POST', url: new URL('http://127.0.0.1/.dsh-skydive/mesh/pair'), headers: { 'x-dsh-skydive-helper': 'helper-secret' } }), 'anonymous')

    // Non-allowlisted paths, wrong methods, and missing/invalid tokens stay `required`.
    assert.equal(auth({ method: 'POST', url: new URL('http://127.0.0.1/.dsh-skydive/avatar'), headers: { 'x-dsh-skydive-helper': 'helper-secret' } }), 'required')
    assert.equal(auth({ method: 'GET', url: new URL('http://127.0.0.1/.dsh-skydive/settings'), headers: { 'x-dsh-skydive-helper': 'helper-secret' } }), 'required')
    assert.equal(auth({ method: 'GET', url: new URL('http://127.0.0.1/.dsh-skydive/mesh/status'), headers: { 'x-dsh-skydive-helper': 'wrong' } }), 'required')
    assert.equal(auth({ method: 'GET', url: new URL('http://127.0.0.1/.dsh-skydive/mesh/status'), headers: {} }), 'required')

    // When `webServer` passes an owner `peer`, `admit()` is skipped so missing `connection.authentication` never fails.
    const settingsRes = response()
    await handler(request('GET', '/.dsh-skydive/settings'), settingsRes, { principal: { kind: 'owner' } })
    assert.equal(settingsRes.status, 200)
    assert.equal(admitCalls, 0)

    const meshRes = response()
    await handler(request('GET', '/.dsh-skydive/mesh/status'), meshRes, { principal: { kind: 'owner' } })
    assert.equal(meshRes.status, 200)
    assert.equal(admitCalls, 0)

    // Non-owner peers are rejected with 403.
    const viewerRes = response()
    await handler(request('GET', '/.dsh-skydive/settings'), viewerRes, { principal: { kind: 'viewer' } })
    assert.equal(viewerRes.status, 403)
    assert.equal(admitCalls, 0)

    dispose()
  })
})

/** Update state a host without a checker answers, for tests that only exercise one route. */
const emptyUpdate = {
  currentVersion: '',
  installedVersion: '',
  latestVersion: null,
  available: false,
  checking: false,
  updating: false,
  canUpdate: false,
  autoCheck: false,
  checkedAt: null,
  restartRequired: false,
  error: null,
  pendingBuilds: [],
}
