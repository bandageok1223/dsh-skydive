import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSkyUiTool, executeSkyUi, inject, name, resolveSkyUiEnabled, SKY_UI_ENABLE_ENV } from '../src/sky-ui.ts'
import { createSkyAppMemoryStore, type SkyAppFingerprint } from '../src/sky-app-memory.ts'
import type { SkyNativeWindowsExecutor, SkyNativeWindowsSuccess, SkyNativeWindow } from '../src/sky-native-windows.ts'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
function tempDir(): string { const dir = mkdtempSync(join(tmpdir(), 'sky-ui-test-')); dirs.push(dir); return dir }
const screen = (x: number, y: number, width: number, height: number) => ({ screen: { x, y, width, height }, client: { x: x + 5, y: y + 31, width: width - 10, height: height - 36 } })
const fakeWindow = (hwnd: string, title: string, ownerHwnd: string | null): SkyNativeWindow => ({
  hwnd, className: 'Qt51514QWindowToolSaveBits', title, processId: 4242, processName: 'Weixin', bounds: screen(1139, 331, 514, 514),
  ownerHwnd, rootOwnerHwnd: ownerHwnd ?? hwnd, isForeground: false, isTopLevel: ownerHwnd === null, isPopup: ownerHwnd !== null,
  isToolWindow: true, isMinimized: false, dpi: 96, scale: 1, zOrder: 1,
})

describe('sky_ui native perception and verified memory', () => {
  it('is an opt-out read-only registration with Cordis tools injection', () => {
    expect(name).toBe('tool-sky-ui'); expect(inject).toEqual(['tools'])
    expect(resolveSkyUiEnabled({}, {})).toBe(true)
    expect(resolveSkyUiEnabled({}, { [SKY_UI_ENABLE_ENV]: 'off' })).toBe(false)
    expect(resolveSkyUiEnabled({ enabled: false }, {})).toBe(false)
    expect(createSkyUiTool().name).toBe('sky_ui')
  })

  it('returns owned popup HWNDs and real rectangles alongside the main window', async () => {
    const main = fakeWindow('0x0000000000460608', '微信', null)
    const popup = { ...fakeWindow('0x0000000000105040', 'Weixin', main.hwnd), className: 'Qt51514QWindowToolSaveBits', isPopup: true }
    const response: SkyNativeWindowsSuccess = { ok: true, version: 1, status: 'ok', windows: [main, popup], count: 2, total: 2, truncated: false, foregroundHwnd: null, metrics: { durationMs: 4 } }
    let observed = 0
    const native: SkyNativeWindowsExecutor = { observe: async () => { observed++; return response } }
    const result = await executeSkyUi({ op: 'windows', maxWindows: 7 }, { native })
    expect(observed).toBe(1)
    expect(result).toMatchObject({ ok: true, op: 'windows', status: 'ok', count: 2, foregroundHwnd: null })
    if (result.op === 'windows' && result.ok) {
      expect(result.windows[1]).toMatchObject({ hwnd: '0x0000000000105040', ownerHwnd: main.hwnd, isPopup: true, bounds: { screen: { x: 1139, y: 331 } } })
    }
  })

  it('propagates a bounded native failure without throwing or fabricating windows', async () => {
    const native: SkyNativeWindowsExecutor = { observe: async () => ({ ok: false, version: 1, status: 'timeout', code: 'ENUM_TIMEOUT', message: 'bounded helper timeout', metrics: { durationMs: 5000 } }) }
    const result = await executeSkyUi({ op: 'windows' }, { native })
    expect(result).toMatchObject({ ok: false, op: 'windows', status: 'timeout', code: 'ENUM_TIMEOUT' })
  })

  it('routes locate to isolated OCR and returns a real screen-space center mapped from the owning bounds', async () => {
    const dir = tempDir(); const imagePath = join(dir, 'fixture.png'); writeFileSync(imagePath, 'injected fixture')
    let called = 0
    const result = await executeSkyUi({ op: 'locate', query: '保存更改', imagePath, bounds: { x: 100, y: 50, width: 1000, height: 500 }, maxCandidates: 2 }, {
      ocr: {
        python: 'fake-python', depsDir: 'fake-deps', workerPath: 'fake.py', cwd: dir, env: {},
        runWorker: async request => {
          called++
          expect(request.args).toContain('--image')
          return { stdout: JSON.stringify({ ok: true, width: 1000, height: 500, origin: 'image', loadMs: 100, captureMs: null, ocrMs: 250, detections: [
            { text: '保存草稿', score: 0.98, bbox: [180, 100, 280, 140] },
            { text: '保存更改', score: 0.97, bbox: [100, 100, 200, 140] },
          ] }), stderr: '', code: 0, timedOut: false }
        },
      },
    })
    expect(called).toBe(1)
    expect(result).toMatchObject({ ok: true, op: 'locate', version: 1, status: 'ok', best: { text: '保存更改', similarity: 1, screenCenter: { x: 250, y: 170 } } })
  })

  it('returns a typed not_found rather than a made-up coordinate when OCR sees only other labels', async () => {
    const dir = tempDir(); const imagePath = join(dir, 'fixture.png'); writeFileSync(imagePath, 'injected fixture')
    const result = await executeSkyUi({ op: 'locate', query: '收藏表情', imagePath }, {
      ocr: { python: 'fake-python', depsDir: 'fake-deps', workerPath: 'fake.py', cwd: dir, env: {}, runWorker: async () => ({
        stdout: JSON.stringify({ ok: true, width: 1000, height: 500, origin: 'image', loadMs: 100, captureMs: null, ocrMs: 250, detections: [
          { text: '发送', score: 0.99, bbox: [100, 100, 160, 130] }, { text: '聊天', score: 0.99, bbox: [200, 100, 260, 130] },
        ] }), stderr: '', code: 0, timedOut: false,
      }) },
    })
    expect(result).toMatchObject({ ok: false, op: 'locate', version: 1, status: 'not_found', code: 'OCR_NO_MATCH', best: null })
  })

  it('persists only evidence-backed generic geometry and resolves it in a fresh store instance', async () => {
    const root = tempDir(); const store = createSkyAppMemoryStore({ rootDir: root })
    const app: SkyAppFingerprint = { exe: 'D:\\Weixin\\Weixin.exe', version: '4.0', windowClass: 'Qt51514QWindow', dpi: 96, locale: 'zh-CN', theme: 'light', mainWindowWidth: 718, mainWindowHeight: 693 }
    const base = { op: 'remember' as const, app, target: { label: '收藏表情按钮', role: 'icon' }, bounds: { x: 1065, y: 181, width: 718, height: 693 }, rect: { x: 320, y: 642, width: 28, height: 28 }, recipe: { kind: 'click' as const, button: 'left' as const } }
    const missingEvidence = await executeSkyUi(base, { store })
    expect(missingEvidence).toMatchObject({ ok: false, status: 'unverified', code: 'OBSERVED_EVIDENCE_REQUIRED' })
    const remembered = await executeSkyUi({ ...base, target: { label: '收藏表情按钮', role: 'icon' }, evidence: [{ kind: 'window-observed', matched: true }] }, { store })
    expect(remembered).toMatchObject({ ok: true, op: 'remember', status: 'remembered', entry: { successCount: 1 } })
    if (!remembered.key) throw new Error('missing key')
    const recalled = await executeSkyUi({ op: 'recall', app, target: { label: '收藏表情按钮' }, bounds: { x: 1265, y: 281, width: 718, height: 693 } }, { store: createSkyAppMemoryStore({ rootDir: root }) })
    expect(recalled).toMatchObject({ ok: true, op: 'recall', status: 'translated', reusable: true, resolvedRect: { x: 1585, y: 923, width: 28, height: 28 }, recipe: { kind: 'click', button: 'left' } })
    expect(JSON.stringify(remembered)).not.toContain('消息内容')
  })

  it('refuses reuse after app version change and supports inspection/revocation', async () => {
    const root = tempDir(); const store = createSkyAppMemoryStore({ rootDir: root })
    const app: SkyAppFingerprint = { exe: 'D:\\Weixin\\Weixin.exe', version: '4.0', windowClass: 'Qt51514QWindow', dpi: 96, locale: 'zh-CN', theme: 'light', mainWindowWidth: 718, mainWindowHeight: 693 }
    const remembered = await executeSkyUi({ op: 'remember', app, target: { label: '表情面板' }, bounds: { x: 0, y: 0, width: 718, height: 693 }, rect: { x: 320, y: 642, width: 28, height: 28 }, recipe: { kind: 'click' }, evidence: [{ kind: 'action-effect-observed', matched: true }] }, { store })
    if (!remembered.key) throw new Error('missing key')
    const mismatch = await executeSkyUi({ op: 'recall', app: { ...app, version: '4.1' }, target: { label: '表情面板' }, bounds: { x: 0, y: 0, width: 718, height: 693 } }, { store })
    expect(mismatch).toMatchObject({ ok: false, op: 'recall', status: 'mismatch', reusable: false, resolvedRect: null })
    expect(await executeSkyUi({ op: 'list' }, { store })).toMatchObject({ ok: true, count: 1 })
    expect(await executeSkyUi({ op: 'forget', key: remembered.key }, { store })).toMatchObject({ ok: true, status: 'forgotten' })
    expect(await executeSkyUi({ op: 'list' }, { store })).toMatchObject({ count: 0 })
  })

  it('rejects invalid operations and incomplete memory queries with typed receipts', async () => {
    expect(await executeSkyUi({ op: 'click' })).toMatchObject({ ok: false, status: 'invalid', code: 'INVALID_OPERATION' })
    expect(await executeSkyUi({ op: 'recall', app: {}, target: { label: 'x' } })).toMatchObject({ ok: false, code: 'INVALID_MEMORY_QUERY' })
  })
})
