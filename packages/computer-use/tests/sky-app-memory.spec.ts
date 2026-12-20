import * as nodeFs from 'node:fs'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_SKY_APP_MEMORY_FILE,
  SkyAppMemoryError,
  SkyAppMemoryStore,
  createSkyAppMemoryStore,
  normalizeAppMemoryRect,
  type SkyAppFingerprint,
  type SkyAppMemoryEntry,
  type SkyAppMemoryFs,
  type SkyAppMemoryQueryGeometry,
  type SkyAppMemoryRecordInput,
  type SkyAppMemoryStoreOptions,
  type SkyMemoryArea,
  type SkyPixelRect,
  type SkySemanticTarget,
} from '../src/sky-app-memory.ts'

const cleanup: (() => void)[] = []
afterEach(() => {
  for (const fn of cleanup.splice(0).reverse()) fn()
})

const APP: SkyAppFingerprint = {
  exe: 'C:\\Program Files\\Demo\\demo.exe',
  version: '2.4.1',
  windowClass: 'DemoMainWindow',
  dpi: 120,
  locale: 'zh-CN',
  theme: 'light',
  mainWindowWidth: 1000,
  mainWindowHeight: 800,
}
const TARGET: SkySemanticTarget = { label: 'Save Changes', role: 'button' }
const MAIN_BOUNDS: SkyPixelRect = { x: 100, y: 80, width: 1000, height: 800 }
const MAIN_AREA: SkyMemoryArea = { kind: 'main' }
const BASE_RECT: SkyPixelRect = { x: 840, y: 724, width: 120, height: 40 }

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'sky-app-memory-'))
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  return root
}

function setup(options: Partial<SkyAppMemoryStoreOptions> = {}, initialNow = 1_000_000) {
  const root = tempRoot()
  const clock = {
    now: initialNow,
    advance(ms: number) { this.now += ms },
    set(value: number) { this.now = value },
  }
  const store = new SkyAppMemoryStore({ rootDir: root, now: () => clock.now, ...options })
  return { root, clock, store, filePath: join(root, options.fileName ?? DEFAULT_SKY_APP_MEMORY_FILE) }
}

function baseInput(overrides: Partial<SkyAppMemoryRecordInput> = {}): SkyAppMemoryRecordInput {
  return {
    key: 'demo/main/save',
    app: APP,
    target: TARGET,
    area: MAIN_AREA,
    geometry: { area: MAIN_AREA, bounds: MAIN_BOUNDS },
    rect: BASE_RECT,
    recipe: { kind: 'click', button: 'left', clickCount: 1 },
    verified: true,
    evidence: [{ kind: 'window-observed', matched: true }, { kind: 'control-observed', matched: true }],
    ttl: 60_000,
    ...overrides,
  }
}

function mainGeometry(overrides: Partial<SkyAppMemoryQueryGeometry> = {}, bounds: SkyPixelRect = MAIN_BOUNDS): SkyAppMemoryQueryGeometry {
  return { area: MAIN_AREA, bounds, ...overrides }
}

describe('SkyAppMemoryStore: verified recording and exact recall', () => {
  it('normalizes a verified generic control, persists it, and resolves its screen rectangle after reload', () => {
    const { root, store, filePath } = setup()
    const saved = store.record(baseInput())
    expect(saved).toMatchObject({
      key: 'demo/main/save',
      app: {
        ...APP,
        exe: 'c:/program files/demo/demo.exe',
        windowClass: 'demomainwindow',
        locale: 'zh-cn',
      },
      target: { label: 'save changes', role: 'button' },
      area: { kind: 'main' },
      areaBounds: MAIN_BOUNDS,
      rect: BASE_RECT,
      relativeRect: { x: 0.84, y: 0.905, width: 0.12, height: 0.05 },
      recipe: { kind: 'click', button: 'left', clickCount: 1, modifiers: [] },
      successCount: 1,
      lastVerifiedAt: 1_000_000,
      lastUsedAt: 1_000_000,
      ttl: 60_000,
    })
    expect(saved.evidence).toEqual([{ kind: 'window-observed', matched: true }, { kind: 'control-observed', matched: true }])

    const hit = store.query(APP, { label: '  Save   Changes ', role: 'BUTTON' }, mainGeometry())
    expect(hit.status).toBe('exact')
    expect(hit.reusable).toBe(true)
    expect(hit.reasons).toEqual([])
    expect(hit.confidence).toBeGreaterThanOrEqual(0.85)
    expect(hit.best?.key).toBe(saved.key)
    expect(hit.resolvedRect).toEqual({ x: 940, y: 804, width: 120, height: 40 })
    expect(hit.relativeRect).toEqual(saved.relativeRect)

    const reloaded = createSkyAppMemoryStore({ rootDir: root, now: () => 1_000_100 })
    expect(reloaded.lastLoad).toMatchObject({ status: 'loaded', entries: 1, expiredRemoved: 0 })
    expect(reloaded.get('demo/main/save')).toMatchObject({ key: saved.key, successCount: 1 })
    expect(reloaded.query(APP, TARGET, mainGeometry())).toMatchObject({
      status: 'exact', reusable: true, resolvedRect: { x: 940, y: 804, width: 120, height: 40 },
    })
    expect(JSON.parse(readFileSync(filePath, 'utf8'))).toMatchObject({ schemaVersion: 1, entries: [expect.objectContaining({ key: saved.key })] })

    // External callers receive copies, not mutable references into the store.
    const copy = reloaded.get('demo/main/save') as SkyAppMemoryEntry
    ;(copy.rect as { x: number }).x = 1
    expect(reloaded.get('demo/main/save')?.rect.x).toBe(840)
  })

  it('requires verified:true plus matched structured evidence and rejects any user-content fields', () => {
    const { store, filePath } = setup()
    expect(() => store.record(baseInput({ verified: false as never }))).toThrowError(expect.objectContaining({ code: 'VERIFICATION_REQUIRED' }))
    expect(() => store.record(baseInput({ evidence: [] }))).toThrowError(expect.objectContaining({ code: 'VERIFICATION_REQUIRED' }))
    expect(() => store.record(baseInput({ evidence: [{ kind: 'text-readback', matched: false as never }] }))).toThrowError(expect.objectContaining({ code: 'VERIFICATION_REQUIRED' }))
    expect(() => store.record(baseInput({ recipe: { kind: 'type', text: 'private draft' } as never }))).toThrowError(expect.objectContaining({ code: 'FORBIDDEN_CONTENT' }))
    expect(() => store.record(baseInput({ evidence: [{ kind: 'text-readback', matched: true, text: 'private draft' } as never] }))).toThrowError(expect.objectContaining({ code: 'FORBIDDEN_CONTENT' }))
    expect(() => store.record({ ...baseInput(), message: 'private draft' } as never)).toThrowError(expect.objectContaining({ code: 'FORBIDDEN_CONTENT' }))
    expect(() => store.record(baseInput({ target: { label: 'Save', role: 'button' }, key: 'bad\nkey' }))).toThrowError(expect.objectContaining({ code: 'INVALID_RECORD' }))
    expect(store.size).toBe(0)
    expect(existsSync(filePath)).toBe(false)

    const typed = store.record(baseInput({
      key: 'demo/main/note-field',
      target: { role: 'textbox' },
      recipe: { kind: 'type', strategy: 'paste' },
      evidence: [{ kind: 'text-readback', matched: true }],
    }))
    expect(typed.recipe).toEqual({ kind: 'type', strategy: 'paste' })
    expect(typed.evidence).toEqual([{ kind: 'text-readback', matched: true }])
    expect(typed.target).toEqual({ role: 'textbox' })
    const disk = readFileSync(filePath, 'utf8')
    expect(disk).not.toContain('private draft')
    expect(disk).not.toMatch(/"text"\s*:|"message"\s*:|"content"\s*:/)
  })

  it('rejects inconsistent rects, relative rects and query geometry', () => {
    const { store } = setup()
    expect(() => store.record(baseInput({ relativeRect: { x: 0.5, y: 0.5, width: 0.1, height: 0.1 } }))).toThrowError(expect.objectContaining({ code: 'INVALID_RECORD' }))
    expect(() => store.record(baseInput({ rect: { x: 950, y: 724, width: 120, height: 40 } }))).toThrowError(expect.objectContaining({ code: 'INVALID_RECORD' }))
    const { geometry: _mainGeometry, ...withoutGeometry } = baseInput()
    expect(() => store.record({ ...withoutGeometry, area: { kind: 'popup', windowClass: '#32770' } })).toThrowError(expect.objectContaining({ code: 'INVALID_RECORD' }))
    expect(() => store.record(baseInput({ app: { ...APP, mainWindowWidth: 1200 } }))).toThrowError(expect.objectContaining({ code: 'INVALID_RECORD' }))
    expect(() => store.record(baseInput({ relativeRect: { x: 0.84, y: 0.905, width: 0.12, height: 0.05 } }))).not.toThrow()
    expect(normalizeAppMemoryRect({ x: 250, y: 200, width: 250, height: 100 }, { width: 1000, height: 500 })).toEqual({ x: 0.25, y: 0.4, width: 0.25, height: 0.2 })

    const inconsistent = store.query(APP, TARGET, { area: MAIN_AREA, bounds: { x: 0, y: 0, width: 1100, height: 800 } })
    expect(inconsistent).toMatchObject({ status: 'mismatch', best: null, reusable: false, resolvedRect: null, confidence: 0 })
    expect(inconsistent.reasons).toEqual(['GEOMETRY_INCONSISTENT'])
    expect(store.query({ ...APP, dpi: -1 }, TARGET, mainGeometry()).reasons).toEqual(['INVALID_QUERY'])
  })

  it('translates a remembered rect when the owning window moves and keeps both main and popup coordinate spaces independent', () => {
    const { store } = setup()
    store.record(baseInput())
    const moved = store.query(APP, TARGET, mainGeometry({}, { x: 430, y: 210, width: 1000, height: 800 }))
    expect(moved.status).toBe('translated')
    expect(moved.resolvedRect).toEqual({ x: 1270, y: 934, width: 120, height: 40 })
    expect(moved.best?.rect).toEqual(BASE_RECT)
    expect(moved.confidence).toBeLessThan(store.query(APP, TARGET, mainGeometry()).confidence)

    const popupArea: SkyMemoryArea = { kind: 'popup', windowClass: '#32770' }
    const popupBounds: SkyPixelRect = { x: 500, y: 400, width: 400, height: 300 }
    const popup = store.record(baseInput({
      key: 'demo/popup/save',
      target: TARGET,
      area: popupArea,
      geometry: { area: popupArea, bounds: popupBounds },
      rect: { x: 290, y: 250, width: 80, height: 30 },
      recipe: { kind: 'pressKey', key: 'Enter', modifiers: ['ctrl'] },
    }))
    expect(popup.relativeRect).toEqual({ x: 290 / 400, y: 250 / 300, width: 80 / 400, height: 30 / 300 })

    const mainHit = store.query(APP, TARGET, mainGeometry())
    expect(mainHit.best?.area).toEqual({ kind: 'main' })
    expect(mainHit.resolvedRect).toEqual({ x: 940, y: 804, width: 120, height: 40 })

    const popupHit = store.query(APP, TARGET, { area: popupArea, bounds: popupBounds })
    expect(popupHit.status).toBe('exact')
    expect(popupHit.best?.area).toEqual({ kind: 'popup', windowClass: '#32770' })
    expect(popupHit.best?.key).toBe('demo/popup/save')
    expect(popupHit.resolvedRect).toEqual({ x: 790, y: 650, width: 80, height: 30 })

    const popupMoved = store.query(APP, TARGET, { area: popupArea, bounds: { x: 700, y: 500, width: 400, height: 300 } })
    expect(popupMoved.status).toBe('translated')
    expect(popupMoved.resolvedRect).toEqual({ x: 990, y: 750, width: 80, height: 30 })

    // A small main-window resize is allowed as scaling input; the popup space itself is still exact.
    const resizedMainApp = { ...APP, mainWindowWidth: 1050 }
    const popupWithResizedMain = store.query(resizedMainApp, TARGET, { area: popupArea, bounds: popupBounds })
    expect(popupWithResizedMain.status).toBe('exact')
    expect(popupWithResizedMain.resolvedRect).toEqual({ x: 790, y: 650, width: 80, height: 30 })
    expect(popupWithResizedMain.confidence).toBeLessThan(popupHit.confidence)

    const popupScaled = store.query(resizedMainApp, TARGET, { area: popupArea, bounds: { x: 500, y: 400, width: 420, height: 312 } })
    expect(popupScaled.status).toBe('scaled')
    expect(popupScaled.best?.area).toEqual(popupArea)
    expect(popupScaled.resolvedRect).toEqual({ x: 805, y: 660, width: 84, height: 31 })

    const wrongPopupClass = store.query(APP, TARGET, { area: { kind: 'popup', windowClass: '#32769' }, bounds: popupBounds })
    expect(wrongPopupClass).toMatchObject({ status: 'mismatch', best: null, confidence: 0, reusable: false, resolvedRect: null, reasons: ['NO_CANDIDATE'] })
    const popupNotVisibleFromMain = store.query(APP, { label: 'Only In Popup', role: 'button' }, mainGeometry())
    expect(popupNotVisibleFromMain.best).toBeNull()
  })
})

describe('SkyAppMemoryStore: safe geometric and identity degradation', () => {
  it('reprojects a small size change through relativeRect and rejects a large size change', () => {
    const { store } = setup()
    const rect = { x: 700, y: 500, width: 200, height: 80 }
    store.record(baseInput({ rect }))
    const smallerApp = { ...APP, mainWindowWidth: 1050, mainWindowHeight: 780 }
    const scaled = store.query(smallerApp, TARGET, mainGeometry({}, { x: 150, y: 100, width: 1050, height: 780 }))
    expect(scaled.status).toBe('scaled')
    expect(scaled.reusable).toBe(true)
    expect(scaled.best?.key).toBe('demo/main/save')
    expect(scaled.resolvedRect).toEqual({ x: 885, y: 588, width: 210, height: 78 })
    expect(scaled.relativeRect).toEqual({ x: 0.7, y: 0.625, width: 0.2, height: 0.1 })

    const tooLargeApp = { ...APP, mainWindowWidth: 1200, mainWindowHeight: 800 }
    const rejected = store.query(tooLargeApp, TARGET, mainGeometry({}, { x: 100, y: 80, width: 1200, height: 800 }))
    expect(rejected.status).toBe('mismatch')
    expect(rejected.reusable).toBe(false)
    expect(rejected.resolvedRect).toBeNull()
    expect(rejected.relativeRect).toBeNull()
    expect(rejected.best?.key).toBe('demo/main/save')
    expect(rejected.confidence).toBeLessThan(0.35)
    expect(rejected.reasons).toContain('MAIN_WINDOW_SIZE_OUT_OF_TOLERANCE')
    expect(rejected.confidence).toBeLessThan(scaled.confidence)

    const tooTallApp = { ...APP, mainWindowHeight: 1000 }
    const rejectedTall = store.query(tooTallApp, TARGET, mainGeometry({}, { x: 100, y: 80, width: 1000, height: 1000 }))
    expect(rejectedTall).toMatchObject({ status: 'mismatch', reusable: false, resolvedRect: null })
    expect(rejectedTall.reasons).toContain('MAIN_WINDOW_SIZE_OUT_OF_TOLERANCE')
  })

  it('degrades version, DPI, locale, theme, exe and window-class changes without blind reuse', () => {
    const { store } = setup()
    store.record(baseInput())
    const baseline = store.query(APP, TARGET, mainGeometry())
    const cases: readonly [Partial<SkyAppFingerprint>, string][] = [
      [{ version: '2.4.2' }, 'VERSION_MISMATCH'],
      [{ version: '3.0.0' }, 'VERSION_MISMATCH'],
      [{ dpi: 144 }, 'DPI_MISMATCH'],
      [{ locale: 'en-US' }, 'LOCALE_MISMATCH'],
      [{ theme: 'dark' }, 'THEME_MISMATCH'],
      [{ exe: 'C:\\Program Files\\Other\\other.exe' }, 'EXE_MISMATCH'],
      [{ windowClass: 'OtherWindow' }, 'WINDOW_CLASS_MISMATCH'],
    ]
    for (const [change, reason] of cases) {
      const result = store.query({ ...APP, ...change }, TARGET, mainGeometry())
      expect(result.status, reason).toBe('mismatch')
      expect(result.reusable, reason).toBe(false)
      expect(result.resolvedRect, reason).toBeNull()
      expect(result.relativeRect, reason).toBeNull()
      expect(result.best?.key, reason).toBe('demo/main/save')
      expect(result.reasons, reason).toContain(reason)
      expect(result.confidence, reason).toBeLessThan(0.35)
      expect(result.confidence, reason).toBeLessThan(baseline.confidence)
    }
    const wrongTarget = store.query(APP, { label: 'Delete Everything', role: 'button' }, mainGeometry())
    expect(wrongTarget).toMatchObject({ status: 'mismatch', best: null, confidence: 0, reusable: false, reasons: ['NO_CANDIDATE'] })
    const wrongRole = store.query(APP, { label: 'Save Changes', role: 'menuitem' }, mainGeometry())
    expect(wrongRole.best).toBeNull()
  })

  it('raises confidence with verified successes and prefers the more trusted candidate', () => {
    const { store, clock } = setup()
    store.record(baseInput())
    const first = store.query(APP, TARGET, mainGeometry())
    clock.advance(1000)
    store.record(baseInput())
    clock.advance(1000)
    store.record(baseInput())
    clock.advance(1000)
    const fourth = store.record(baseInput())
    expect(fourth.successCount).toBe(4)
    expect(fourth.createdAt).toBe(1_000_000)
    expect(fourth.lastVerifiedAt).toBe(1_003_000)
    const promoted = store.query(APP, TARGET, mainGeometry())
    expect(promoted.confidence).toBeGreaterThan(first.confidence)
    expect(promoted.best?.successCount).toBe(4)
    expect(promoted.status).toBe('exact')

    store.record(baseInput({
      key: 'demo/main/save-new',
      rect: { x: 830, y: 720, width: 130, height: 44 },
      recipe: { kind: 'pressKey', key: 'Ctrl+S' },
    }))
    const preferred = store.query(APP, TARGET, mainGeometry())
    expect(preferred.best?.key).toBe('demo/main/save')
    expect(preferred.confidence).toBeGreaterThan(first.confidence)

    const changedRecipe = store.record(baseInput({ recipe: { kind: 'pressKey', key: 'Ctrl+S' } }))
    expect(changedRecipe.successCount).toBe(1)
    expect(changedRecipe.createdAt).toBe(fourth.lastVerifiedAt)
  })
})

describe('SkyAppMemoryStore: lifecycle, capacity and safe persistence', () => {
  it('evicts the least-recently-used entry under capacity and keeps that order across reload', () => {
    const { root, store, clock } = setup({ capacity: 2 })
    store.record(baseInput({ key: 'A', rect: { x: 10, y: 10, width: 50, height: 20 }, target: { label: 'A', role: 'button' } }))
    clock.advance(10)
    store.record(baseInput({ key: 'B', rect: { x: 70, y: 10, width: 50, height: 20 }, target: { label: 'B', role: 'button' } }))
    clock.advance(10)
    expect(store.query(APP, { label: 'A', role: 'button' }, mainGeometry()).status).toBe('exact')
    clock.advance(10)
    store.record(baseInput({ key: 'C', rect: { x: 130, y: 10, width: 50, height: 20 }, target: { label: 'C', role: 'button' } }))
    expect(store.list().map(entry => entry.key)).toEqual(['A', 'C'])
    expect(store.get('B')).toBeUndefined()
    expect(store.size).toBe(2)

    const clock2 = { now: 1_000_100 }
    const reloaded = new SkyAppMemoryStore({ rootDir: root, capacity: 2, now: () => clock2.now })
    expect(reloaded.list().map(entry => entry.key)).toEqual(['A', 'C'])
    expect(reloaded.query(APP, { label: 'C', role: 'button' }, mainGeometry()).status).toBe('exact')
    clock2.now += 10
    reloaded.record(baseInput({ key: 'D', rect: { x: 190, y: 10, width: 50, height: 20 }, target: { label: 'D', role: 'button' } }))
    expect(reloaded.list().map(entry => entry.key)).toEqual(['C', 'D'])
    expect(reloaded.get('A')).toBeUndefined()
  })

  it('expires entries by ttl, prunes them on reload, and never returns stale entries', () => {
    const { root, store, clock, filePath } = setup()
    store.record(baseInput({ ttl: 500 }))
    clock.now = 1_000_499
    expect(store.query(APP, TARGET, mainGeometry()).status).toBe('exact')
    clock.now = 1_000_500
    const expired = store.query(APP, TARGET, mainGeometry())
    expect(expired).toMatchObject({ status: 'mismatch', best: null, confidence: 0, reusable: false, resolvedRect: null, reasons: ['NO_CANDIDATE'] })
    expect(store.size).toBe(0)
    expect(store.get('demo/main/save')).toBeUndefined()
    expect(JSON.parse(readFileSync(filePath, 'utf8')).entries).toEqual([])

    clock.now = 2_000_000
    store.record(baseInput({ key: 'short', ttl: 100, target: { label: 'Short', role: 'button' } }))
    clock.now = 2_000_050
    store.record(baseInput({ key: 'long', ttl: 200, target: { label: 'Long', role: 'button' } }))
    clock.now = 2_000_120
    expect(store.prune()).toBe(1)
    expect(store.list().map(entry => entry.key)).toEqual(['long'])

    const late = new SkyAppMemoryStore({ rootDir: root, now: () => 2_000_400 })
    expect(late.lastLoad).toMatchObject({ status: 'loaded', entries: 0, expiredRemoved: 1 })
    expect(late.list()).toEqual([])
  })

  it('revokes individual entries and persists the removal', () => {
    const { root, store } = setup()
    store.record(baseInput({ key: 'keep', target: { label: 'Keep', role: 'button' } }))
    store.record(baseInput({ key: 'revoke-me', target: { label: 'Revoke Me', role: 'button' } }))
    expect(store.revoke('revoke-me')).toBe(true)
    expect(store.get('revoke-me')).toBeUndefined()
    expect(store.revoke('revoke-me')).toBe(false)
    expect(store.revoke('missing')).toBe(false)
    const reloaded = new SkyAppMemoryStore({ rootDir: root, now: () => 1_000_100 })
    expect(reloaded.list().map(entry => entry.key)).toEqual(['keep'])
  })

  it('backs up corrupt JSON or invalid store shape and resets to a clean writable store', () => {
    const badRoot = tempRoot()
    const badPath = join(badRoot, DEFAULT_SKY_APP_MEMORY_FILE)
    const corrupt = '{"schemaVersion":1,"entries":[{"key":"broken"'
    writeFileSync(badPath, corrupt, 'utf8')
    const recovered = new SkyAppMemoryStore({ rootDir: badRoot, now: () => 1_700_000_000_000 })
    expect(recovered.lastLoad).toMatchObject({ status: 'recovered', reason: 'INVALID_JSON', entries: 0, path: badPath })
    const backupPath = recovered.lastLoad.backupPath
    expect(backupPath).toBeTruthy()
    expect(existsSync(backupPath as string)).toBe(true)
    expect(readFileSync(backupPath as string, 'utf8')).toBe(corrupt)
    expect(recovered.size).toBe(0)
    expect(JSON.parse(readFileSync(badPath, 'utf8'))).toEqual({ schemaVersion: 1, entries: [] })
    recovered.record(baseInput())
    expect(recovered.query(APP, TARGET, mainGeometry()).status).toBe('exact')

    const wrongRoot = tempRoot()
    const wrongPath = join(wrongRoot, DEFAULT_SKY_APP_MEMORY_FILE)
    const wrongShape = JSON.stringify({ schemaVersion: 1, entries: [{ key: 'x', text: 'content should never be trusted' }] })
    writeFileSync(wrongPath, wrongShape, 'utf8')
    const reset = new SkyAppMemoryStore({ rootDir: wrongRoot, now: () => 1_700_000_000_000 })
    expect(reset.lastLoad).toMatchObject({ status: 'recovered', reason: 'INVALID_STORE', entries: 0 })
    expect(existsSync(reset.lastLoad.backupPath as string)).toBe(true)
    expect(reset.size).toBe(0)
    expect(JSON.parse(readFileSync(wrongPath, 'utf8'))).toEqual({ schemaVersion: 1, entries: [] })

    // A second recovery at the same clock never overwrites the first backup.
    writeFileSync(wrongPath, '{not-json', 'utf8')
    const again = new SkyAppMemoryStore({ rootDir: wrongRoot, now: () => 1_700_000_000_000 })
    expect(again.lastLoad.backupPath).not.toBe(reset.lastLoad.backupPath)
    expect(readFileSync(reset.lastLoad.backupPath as string, 'utf8')).toBe(wrongShape)
    expect(readFileSync(again.lastLoad.backupPath as string, 'utf8')).toBe('{not-json')
  })

  it('writes through a same-directory temp file + rename and leaves the previous file intact on write failure', () => {
    const root = tempRoot()
    const filePath = join(root, DEFAULT_SKY_APP_MEMORY_FILE)
    const writes: string[] = []
    const renames: { from: string; to: string }[] = []
    const removed: string[] = []
    let failWrites = false
    const fs: Partial<SkyAppMemoryFs> = {
      writeFileSync(path, data, options) {
        writes.push(path)
        if (failWrites) throw new Error('simulated disk failure')
        nodeFs.writeFileSync(path, data, options)
      },
      renameSync(from, to) {
        renames.push({ from, to })
        nodeFs.renameSync(from, to)
      },
      rmSync(path, options) {
        removed.push(path)
        nodeFs.rmSync(path, options)
      },
    }
    const store = new SkyAppMemoryStore({ rootDir: root, now: () => 1_000_000, fs })
    store.record(baseInput())
    expect(writes).toHaveLength(1)
    expect(writes[0]).not.toBe(filePath)
    expect(writes[0]).toMatch(/sky-app-memory\.json\..+\.tmp$/)
    expect(renames).toEqual([{ from: writes[0], to: filePath }])
    expect(readdirSync(root)).toEqual([DEFAULT_SKY_APP_MEMORY_FILE])
    expect(JSON.parse(readFileSync(filePath, 'utf8')).entries.map((entry: SkyAppMemoryEntry) => entry.key)).toEqual(['demo/main/save'])

    failWrites = true
    expect(() => store.record(baseInput({ key: 'never-on-disk', target: { label: 'Never', role: 'button' } }))).toThrowError(expect.objectContaining({ code: 'STORE_WRITE_FAILED' }))
    expect(removed.at(-1)).toBe(writes.at(-1))
    expect(readdirSync(root)).toEqual([DEFAULT_SKY_APP_MEMORY_FILE])
    expect(JSON.parse(readFileSync(filePath, 'utf8')).entries.map((entry: SkyAppMemoryEntry) => entry.key)).toEqual(['demo/main/save'])
    const reopened = new SkyAppMemoryStore({ rootDir: root, now: () => 1_000_100 })
    expect(reopened.list().map(entry => entry.key)).toEqual(['demo/main/save'])
  })
})
