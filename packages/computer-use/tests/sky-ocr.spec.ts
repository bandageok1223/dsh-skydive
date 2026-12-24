import { afterEach, describe, expect, it } from 'vitest'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  clearSkyOcrImageCache,
  executeSkyOcr,
  normalizeSkyOcrText,
  shutdownSkyOcrWorker,
  SKY_OCR_DEFAULT_MAX_CANDIDATES,
  SKY_OCR_DEFAULT_THRESHOLD,
  SKY_OCR_ENV_DEPS,
  SKY_OCR_ENV_PYTHON,
  SKY_OCR_ENV_WORKER,
  SKY_OCR_ENV_WORKER_MODE,
  SKY_OCR_VERSION,
  skyOcrLabelsCompatible,
  skyOcrTextSimilarity,
  type SkyOcrWorkerRequest,
  type SkyOcrWorkerResult,
  type SkyOcrWorkerRunner,
} from '../src/sky-ocr.ts'

const cleanup: (() => void)[] = []
afterEach(async () => {
  clearSkyOcrImageCache()
  await shutdownSkyOcrWorker()
  for (const fn of cleanup.splice(0).reverse()) {
    try { fn() } catch {}
  }
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sky-ocr-test-'))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function fakeResult(payload: unknown, overrides: Partial<SkyOcrWorkerResult> = {}): SkyOcrWorkerResult {
  return {
    stdout: typeof payload === 'string' ? payload : JSON.stringify(payload),
    stderr: '',
    code: 0,
    timedOut: false,
    ...overrides,
  }
}

function fakeRunner(
  payload: unknown,
  inspect?: (request: SkyOcrWorkerRequest) => void,
  overrides: Partial<SkyOcrWorkerResult> = {},
): SkyOcrWorkerRunner {
  return async request => {
    inspect?.(request)
    return fakeResult(payload, overrides)
  }
}

const workerPayload = (detections: unknown[], width = 1000, height = 500) => ({
  ok: true, width, height, origin: 'image', detections, loadMs: 120.5, captureMs: null, ocrMs: 250.25,
})

const fakeDeps = {
  python: 'fake-python',
  depsDir: 'fake-deps',
  workerPath: 'fake-worker.py',
  cwd: process.cwd(),
  env: {} as NodeJS.ProcessEnv,
}

describe('independent text normalization and similarity', () => {
  it('normalizes Unicode text and removes spaces/punctuation consistently', () => {
    expect(normalizeSkyOcrText(' Save  changes! ')).toBe('savechanges')
    expect(normalizeSkyOcrText('保存 更改。')).toBe('保存更改')
    expect(normalizeSkyOcrText('ＦｌｏｗＢｏａｒｄ · 任务看板')).toBe('flowboard任务看板')
    expect(normalizeSkyOcrText('···')).toBe('')
  })

  it('matches SequenceMatcher ratios for similar pairs and exact OCR spacing variants', () => {
    expect(SKY_OCR_DEFAULT_THRESHOLD).toBe(0.75)
    expect(skyOcrTextSimilarity('Save changes', 'Savechanges')).toBe(1)
    expect(skyOcrTextSimilarity('保存更改', '保存 更改。')).toBe(1)
    // Values verified against Python difflib.SequenceMatcher(autojunk=False).
    expect(skyOcrTextSimilarity('Finish design review', 'Finish design audit')).toBeCloseTo(0.742857, 5)
    expect(skyOcrTextSimilarity('View all', 'View details')).toBeCloseTo(0.666667, 5)
    expect(skyOcrTextSimilarity('Save changes', 'Save draft')).toBeCloseTo(0.5, 5)
    expect(skyOcrTextSimilarity('完成设计评审', '完成设计走查')).toBeCloseTo(0.666667, 5)
    expect(skyOcrTextSimilarity('新建任务', '新建项目')).toBeCloseTo(0.5, 5)
    expect(skyOcrTextSimilarity('Finish design review', 'Finish design revew')).toBeGreaterThan(0.90)
    expect(skyOcrTextSimilarity('', 'anything')).toBe(0)
  })

  it('rejects negated, opposite-state and short-prefix labels despite high text similarity', () => {
    for (const [query, candidate] of [
      ['完成', '未完成'], ['成功', '不成功'], ['保存', '不保存'], ['Saved', 'Unsaved'],
      ['要断章取义', '不要断章取义'], ['继续', '不继续'], ['start', 'restart'], ['Save', 'Save as'],
    ]) {
      expect(skyOcrTextSimilarity(query, candidate), `${query} / ${candidate}`).toBeGreaterThanOrEqual(0.75)
      expect(skyOcrLabelsCompatible(normalizeSkyOcrText(query), normalizeSkyOcrText(candidate)), `${query} / ${candidate}`).toBe(false)
    }
    // These were already below the default threshold; keep them rejected even if a caller lowers it.
    for (const [query, candidate] of [
      ['保存', '保存失败'], ['Save', 'Not saved'], ['Enabled', 'Disabled'],
    ]) {
      expect(skyOcrLabelsCompatible(normalizeSkyOcrText(query), normalizeSkyOcrText(candidate)), `${query} / ${candidate}`).toBe(false)
    }
    // Exact labels, same-polarity negatives, and long OCR typos remain usable.
    expect(skyOcrLabelsCompatible('未完成', '未完成')).toBe(true)
    expect(skyOcrLabelsCompatible('未保存', '没有保存')).toBe(true)
    expect(skyOcrLabelsCompatible('finishdesignreview', 'finishdesignrevew')).toBe(true)
  })
})

describe('successful localization and coordinate mapping', () => {
  it('uses an existing PNG path and returns only best + ranked candidate coordinates', async () => {
    const dir = tempDir()
    const imagePath = join(dir, 'screen.png')
    writeFileSync(imagePath, Buffer.from('fake png fixture for injected worker'))
    let seen: SkyOcrWorkerRequest | undefined
    const runner = fakeRunner(workerPayload([
      { text: 'Save draft', score: 0.97, bbox: [200, 100, 300, 140] },
      { text: 'Save change', score: 0.91, bbox: [110, 101, 210, 141] },
      { text: 'Save changes', score: 0.95, bbox: [100, 100, 200, 140] },
      { text: 'View all', score: 0.99, bbox: [800, 400, 880, 430] },
    ]), request => { seen = request })
    const result = await executeSkyOcr(
      { query: 'Save changes', imagePath: 'screen.png', maxCandidates: 2 },
      { ...fakeDeps, cwd: dir, runWorker: runner },
    )
    expect(seen).toBeDefined()
    expect(seen?.python).toBe('fake-python')
    expect(seen?.args).toContain('-I')
    expect(seen?.args).toContain('--image')
    expect(seen?.args[seen.args.indexOf('--image') + 1]).toBe(imagePath)
    expect(seen?.args).not.toContain('--bounds')
    expect(seen?.args).toContain('--deps')
    expect(seen?.args[seen.args.indexOf('--deps') + 1]).toBe(resolve(dir, 'fake-deps'))
    expect(seen?.args).toContain('--max-detections')
    expect(seen?.env.PYTHONUTF8).toBe('1')
    expect(seen?.env.PYTHONIOENCODING).toBe('utf-8')
    expect(seen?.env.PYTHONPATH).toBeUndefined()
    expect(seen?.cwd).toBe(dir)

    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('expected success')
    expect(result.version).toBe(SKY_OCR_VERSION)
    expect(result.status).toBe('ok')
    expect(result.source).toBe('image')
    expect(result.threshold).toBe(0.75)
    expect(result.ocrCount).toBe(4)
    expect(result.candidates).toHaveLength(2)
    expect(result.best).toBe(result.candidates[0])
    expect(result.best).toMatchObject({
      text: 'Save changes',
      normalizedText: 'savechanges',
      bbox: { x: 100, y: 100, width: 100, height: 40 },
      center: { x: 150, y: 120 },
      screenCenter: { x: 150, y: 120 },
      score: 0.95,
      similarity: 1,
    })
    expect(result.candidates[1]).toMatchObject({
      text: 'Save change', normalizedText: 'savechange',
      center: { x: 160, y: 121 },
    })
    expect(result.candidates[1]!.similarity).toBeGreaterThan(0.9)
    expect(result.coordinates).toEqual({
      space: 'image',
      bounds: { x: 0, y: 0, width: 1000, height: 500 },
      image: { width: 1000, height: 500 },
      scaleX: 1,
      scaleY: 1,
    })
    expect(result.metrics.loadMs).toBe(120.5)
    expect(result.metrics.ocrMs).toBe(250.25)
    expect(result.metrics.captureMs).toBeNull()
    expect(result.metrics.durationMs).toBeGreaterThanOrEqual(0)
  })

  it('maps an existing image into supplied bounds when pixel size differs', async () => {
    const runner = fakeRunner(workerPayload([
      { text: 'Save changes', score: 0.96, bbox: [100, 100, 200, 140] },
    ]))
    const result = await executeSkyOcr(
      { query: 'Save changes', imagePath: join(tempDir(), 'capture.png'), bounds: { x: 200, y: 100, width: 2000, height: 1000 } },
      { ...fakeDeps, runWorker: runner },
    )
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('expected success')
    expect(result.source).toBe('image')
    expect(result.coordinates).toEqual({
      space: 'screen',
      bounds: { x: 200, y: 100, width: 2000, height: 1000 },
      image: { width: 1000, height: 500 },
      scaleX: 2,
      scaleY: 2,
    })
    expect(result.best.bbox).toEqual({ x: 100, y: 100, width: 100, height: 40 })
    expect(result.best.center).toEqual({ x: 150, y: 120 })
    expect(result.best.screenCenter).toEqual({ x: 500, y: 340 })
  })

  it('captures screen bounds, ranks by similarity over OCR confidence, and maps screen center', async () => {
    let seen: SkyOcrWorkerRequest | undefined
    const payload = workerPayload([
      { text: '保存更改', score: 0.995, bbox: [0, 0, 80, 40] },
      { text: '保存草稿', score: 0.88, bbox: [100, 200, 300, 260] },
    ], 1280, 960)
    const runner = fakeRunner(payload, request => { seen = request })
    const result = await executeSkyOcr(
      { query: ' 保存草稿 ', bounds: { x: -10, y: 20, width: 640, height: 480 } },
      { ...fakeDeps, runWorker: runner },
    )
    expect(seen?.args).toContain('--bounds')
    expect(seen?.args[seen.args.indexOf('--bounds') + 1]).toBe('-10,20,640,480')
    expect(seen?.args).not.toContain('--image')
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('expected success')
    expect(result.source).toBe('screen')
    expect(result.query).toBe('保存草稿')
    expect(result.best.text).toBe('保存草稿')
    expect(result.best.similarity).toBe(1)
    expect(result.best.score).toBe(0.88)
    expect(result.best.bbox).toEqual({ x: 100, y: 200, width: 200, height: 60 })
    expect(result.best.center).toEqual({ x: 200, y: 230 })
    // x = -10 + (200 / 1280) * 640 = 90; y = 20 + (230 / 960) * 480 = 135
    expect(result.best.screenCenter).toEqual({ x: 90, y: 135 })
    expect(result.coordinates).toEqual({
      space: 'screen',
      bounds: { x: -10, y: 20, width: 640, height: 480 },
      image: { width: 1280, height: 960 },
      scaleX: 0.5,
      scaleY: 0.5,
    })
    expect(result.candidates.map(candidate => candidate.text)).toEqual(['保存草稿', '保存更改'])
  })

  it('keeps top-K candidates, reports ocrCount, and honors configurable threshold', async () => {
    const runner = fakeRunner(workerPayload([
      { text: 'Save draft', score: 0.99, bbox: [10, 10, 60, 30] },
      { text: 'Finish design audit', score: 0.96, bbox: [100, 100, 220, 130] },
      { text: 'Finish design review', score: 0.94, bbox: [10, 100, 130, 130] },
      { text: 'View all', score: 0.93, bbox: [30, 200, 80, 220] },
      { text: 'View details', score: 0.92, bbox: [100, 200, 170, 220] },
    ]))
    const base = { query: 'Finish design review', imagePath: 'x.png' }
    const below = await executeSkyOcr({ ...base, maxCandidates: 3 }, { ...fakeDeps, runWorker: runner })
    expect(below.ok).toBe(true)
    if (!below.ok) throw new Error('expected success')
    expect(below.best.text).toBe('Finish design review')
    expect(below.best.similarity).toBe(1)
    expect(below.candidates).toHaveLength(3)
    expect(below.ocrCount).toBe(5)
    expect(below.candidates[1]!.text).toBe('Finish design audit')
    expect(below.candidates[1]!.similarity).toBeCloseTo(0.742857, 5)

    // deps.threshold is a default; raw.threshold overrides it.
    const viaDeps = await executeSkyOcr(base, { ...fakeDeps, threshold: 0.90, maxCandidates: 4, runWorker: runner })
    expect(viaDeps.ok).toBe(true)
    if (!viaDeps.ok) throw new Error('expected success')
    expect(viaDeps.threshold).toBe(0.90)
    expect(viaDeps.candidates).toHaveLength(4)
    const override = await executeSkyOcr({ ...base, threshold: 0.95 }, { ...fakeDeps, threshold: 0.90, runWorker: runner })
    expect(override.ok).toBe(true)
    if (override.ok) expect(override.threshold).toBe(0.95)
    expect(SKY_OCR_DEFAULT_MAX_CANDIDATES).toBe(8)
  })

  it('returns typed not_found with sorted near candidates when no candidate clears threshold', async () => {
    const runner = fakeRunner(workerPayload([
      { text: 'Finish design audit', score: 0.99, bbox: [100, 100, 220, 130] },
      { text: 'Save draft', score: 0.98, bbox: [10, 10, 60, 30] },
    ]))
    const result = await executeSkyOcr(
      { query: 'Finish design review', imagePath: 'x.png', threshold: 0.75 },
      { ...fakeDeps, runWorker: runner },
    )
    expect(result).toMatchObject({
      ok: false, version: SKY_OCR_VERSION, status: 'not_found', code: 'OCR_NO_MATCH',
      query: 'Finish design review', threshold: 0.75, best: null, ocrCount: 2,
    })
    expect(result.candidates).toHaveLength(2)
    expect(result.candidates[0]).toMatchObject({ text: 'Finish design audit' })
    expect(result.candidates[0]!.similarity).toBeCloseTo(0.742857, 5)
    expect(result.candidates[1]!.similarity).toBeLessThan(result.candidates[0]!.similarity)
    expect(result.source).toBe('image')
    expect(result.coordinates?.space).toBe('image')
    expect(result.metrics.ocrMs).toBe(250.25)
    // Lowering the threshold makes the same near candidate the best match.
    const relaxed = await executeSkyOcr(
      { query: 'Finish design review', imagePath: 'x.png', threshold: 0.70 },
      { ...fakeDeps, runWorker: runner },
    )
    expect(relaxed.ok).toBe(true)
    if (relaxed.ok) expect(relaxed.best.text).toBe('Finish design audit')
  })

  it('never returns a negated OCR label as best and prefers the exact affirmative control', async () => {
    const runner = fakeRunner(workerPayload([
      { text: '未完成', score: 0.999, bbox: [10, 10, 100, 50] },
      { text: '完成', score: 0.94, bbox: [200, 10, 280, 50] },
    ]))
    const result = await executeSkyOcr(
      { query: '完成', imagePath: 'x.png', threshold: 0.75 },
      { ...fakeDeps, runWorker: runner },
    )
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('expected exact affirmative label')
    expect(result.best.text).toBe('完成')
    expect(result.best.similarity).toBe(1)
    expect(result.ocrCount).toBe(2)
    expect(result.candidates.map(candidate => candidate.text)).toEqual(['完成'])

    const onlyOpposite = await executeSkyOcr(
      { query: 'Saved', imagePath: 'x.png', threshold: 0.1 },
      { ...fakeDeps, runWorker: fakeRunner(workerPayload([
        { text: 'Unsaved', score: 0.999, bbox: [10, 10, 100, 50] },
      ])) },
    )
    expect(onlyOpposite).toMatchObject({ ok: false, status: 'not_found', code: 'OCR_NO_MATCH', best: null, ocrCount: 1 })
    if (!onlyOpposite.ok) expect(onlyOpposite.candidates).toEqual([])
  })

  it('handles no OCR detections as not_found', async () => {
    const result = await executeSkyOcr(
      { query: 'Save changes', imagePath: 'blank.png' },
      { ...fakeDeps, runWorker: fakeRunner(workerPayload([])) },
    )
    expect(result).toMatchObject({ ok: false, status: 'not_found', code: 'OCR_NO_MATCH', best: null, candidates: [], ocrCount: 0 })
  })
})

describe('input validation and closed failures', () => {
  it('rejects malformed query/source/options with typed invalid receipts', async () => {
    const cases: readonly [unknown, string][] = [
      [null, 'INVALID_OCR_QUERY'],
      [[], 'INVALID_OCR_QUERY'],
      [{ imagePath: 'x.png' }, 'INVALID_OCR_QUERY'],
      [{ query: '   ', imagePath: 'x.png' }, 'INVALID_OCR_QUERY'],
      [{ query: '···', imagePath: 'x.png' }, 'INVALID_OCR_QUERY'],
      [{ query: 'x'.repeat(513), imagePath: 'x.png' }, 'INVALID_OCR_QUERY'],
      [{ query: 'Save changes' }, 'OCR_SOURCE_REQUIRED'],
      [{ query: 'Save changes', imagePath: '  ' }, 'INVALID_OCR_IMAGE_PATH'],
      [{ query: 'Save changes', imagePath: 42 }, 'INVALID_OCR_IMAGE_PATH'],
      [{ query: 'Save changes', bounds: { x: 0, y: 0, width: 0, height: 20 } }, 'INVALID_OCR_BOUNDS'],
      [{ query: 'Save changes', bounds: { x: 0, y: 0, width: 100, height: Number.NaN } }, 'INVALID_OCR_BOUNDS'],
      [{ query: 'Save changes', bounds: { x: 0, y: 0, width: 100 } }, 'INVALID_OCR_BOUNDS'],
      [{ query: 'Save changes', bounds: { x: 0, y: 0, width: 40000, height: 20 } }, 'INVALID_OCR_BOUNDS'],
      [{ query: 'Save changes', bounds: { x: 0, y: 0, width: 100, height: 100 }, threshold: 1.1 }, 'INVALID_OCR_THRESHOLD'],
      [{ query: 'Save changes', bounds: { x: 0, y: 0, width: 100, height: 100 }, threshold: Number.NaN }, 'INVALID_OCR_THRESHOLD'],
      [{ query: 'Save changes', bounds: { x: 0, y: 0, width: 100, height: 100 }, timeoutMs: 0 }, 'INVALID_OCR_TIMEOUT'],
      [{ query: 'Save changes', bounds: { x: 0, y: 0, width: 100, height: 100 }, timeoutMs: 1.5 }, 'INVALID_OCR_TIMEOUT'],
      [{ query: 'Save changes', bounds: { x: 0, y: 0, width: 100, height: 100 }, maxCandidates: 0 }, 'INVALID_OCR_CANDIDATES'],
      [{ query: 'Save changes', bounds: { x: 0, y: 0, width: 100, height: 100 }, maxCandidates: 51 }, 'INVALID_OCR_CANDIDATES'],
    ]
    let called = 0
    const runner: SkyOcrWorkerRunner = async () => {
      called++
      return fakeResult(workerPayload([]))
    }
    for (const [input, code] of cases) {
      const result = await executeSkyOcr(input, { ...fakeDeps, runWorker: runner })
      expect(result).toMatchObject({ ok: false, status: 'invalid', code, best: null, candidates: [] })
      expect(result.version).toBe(SKY_OCR_VERSION)
      expect(result.metrics.durationMs).toBeGreaterThanOrEqual(0)
    }
    expect(called).toBe(0)
  })

  it('closes missing Python, worker, dependencies, and image paths before spawning', async () => {
    const dir = tempDir()
    const depsDir = join(dir, 'deps')
    mkdirSync(depsDir)
    const workerPath = join(dir, 'worker.py')
    writeFileSync(workerPath, '# stub\n')
    const missingPython = await executeSkyOcr(
      { query: 'x', bounds: { x: 0, y: 0, width: 20, height: 20 } },
      { python: join(dir, 'python-missing.exe'), depsDir, workerPath },
    )
    expect(missingPython).toMatchObject({ ok: false, status: 'unavailable', code: 'OCR_PYTHON_NOT_FOUND', best: null, candidates: [] })

    const missingWorker = await executeSkyOcr(
      { query: 'x', bounds: { x: 0, y: 0, width: 20, height: 20 } },
      { python: process.execPath, depsDir, workerPath: join(dir, 'worker-missing.py') },
    )
    expect(missingWorker).toMatchObject({ ok: false, status: 'unavailable', code: 'OCR_WORKER_MISSING' })

    const missingDeps = await executeSkyOcr(
      { query: 'x', bounds: { x: 0, y: 0, width: 20, height: 20 } },
      { python: process.execPath, depsDir: join(dir, 'deps-missing'), workerPath },
    )
    expect(missingDeps).toMatchObject({ ok: false, status: 'unavailable', code: 'OCR_DEPENDENCY_MISSING' })

    const missingImage = await executeSkyOcr(
      { query: 'x', imagePath: join(dir, 'missing.png') },
      { python: process.execPath, depsDir, workerPath, cwd: dir },
    )
    expect(missingImage).toMatchObject({ ok: false, status: 'invalid', code: 'OCR_IMAGE_NOT_FOUND' })
  })

  it('resolves python and deps from environment variables, with explicit deps taking precedence', async () => {
    const dir = tempDir()
    let seen: SkyOcrWorkerRequest | undefined
    const env: NodeJS.ProcessEnv = {
      [SKY_OCR_ENV_PYTHON]: join(dir, 'env-python.exe'),
      [SKY_OCR_ENV_DEPS]: join(dir, 'env-deps'),
      [SKY_OCR_ENV_WORKER]: join(dir, 'env-worker.py'),
      PYTHONPATH: 'polluted-path',
      PYTHONHOME: 'polluted-home',
    }
    const result = await executeSkyOcr(
      { query: 'Save changes', imagePath: 'a.png', timeoutMs: 1234 },
      { env, cwd: dir, runWorker: async request => { seen = request; return fakeResult(workerPayload([])) } },
    )
    expect(result.ok).toBe(false)
    expect(seen?.python).toBe(join(dir, 'env-python.exe'))
    expect(seen?.args[4]).toBe(join(dir, 'env-worker.py'))
    expect(seen?.args[seen.args.indexOf('--deps') + 1]).toBe(join(dir, 'env-deps'))
    expect(seen?.env.PYTHONPATH).toBeUndefined()
    expect(seen?.env.PYTHONHOME).toBeUndefined()
    expect(seen?.timeoutMs).toBe(1234)

    let explicit: SkyOcrWorkerRequest | undefined
    await executeSkyOcr(
      { query: 'Save changes', imagePath: 'a.png' },
      {
        python: 'explicit-python', depsDir: 'explicit-deps', workerPath: 'explicit-worker.py', cwd: dir,
        env, runWorker: async request => { explicit = request; return fakeResult(workerPayload([])) },
      },
    )
    expect(explicit?.python).toBe('explicit-python')
    expect(explicit?.args[4]).toBe(resolve(dir, 'explicit-worker.py'))
    expect(explicit?.args[explicit.args.indexOf('--deps') + 1]).toBe(resolve(dir, 'explicit-deps'))
  })

  it('closes worker-reported dependency, image, capture, and inference failures', async () => {
    const run = (payload: unknown, overrides: Partial<SkyOcrWorkerResult> = {}) => executeSkyOcr(
      { query: 'Save changes', bounds: { x: 0, y: 0, width: 100, height: 100 } },
      { ...fakeDeps, runWorker: fakeRunner(payload, undefined, overrides) },
    )
    expect(await run({ ok: false, code: 'OCR_DEPENDENCY_MISSING', message: 'no rapidocr' }))
      .toMatchObject({ ok: false, status: 'unavailable', code: 'OCR_DEPENDENCY_MISSING', best: null })
    expect(await run({ ok: false, code: 'OCR_IMAGE_UNREADABLE', message: 'bad PNG' }))
      .toMatchObject({ ok: false, status: 'invalid', code: 'OCR_IMAGE_UNREADABLE' })
    expect(await run({ ok: false, code: 'OCR_CAPTURE_FAILED', message: 'desktop locked' }))
      .toMatchObject({ ok: false, status: 'failed', code: 'OCR_CAPTURE_FAILED' })
    expect(await run({ ok: false, code: 'OCR_INFERENCE_FAILED', message: 'onnx error' }))
      .toMatchObject({ ok: false, status: 'failed', code: 'OCR_INFERENCE_FAILED' })
  })

  it('closes timeout, spawn errors, overflow, non-zero exits, and malformed JSON/payloads', async () => {
    const base = { query: 'Save changes', bounds: { x: 0, y: 0, width: 100, height: 100 } }
    const call = (runner: SkyOcrWorkerRunner) => executeSkyOcr(base, { ...fakeDeps, runWorker: runner })
    expect(await call(fakeRunner('', undefined, { timedOut: true })))
      .toMatchObject({ ok: false, status: 'timeout', code: 'OCR_TIMEOUT', best: null, candidates: [] })
    const boundedStart = performance.now()
    const boundedTimeout = await executeSkyOcr(
      { ...base, timeoutMs: 25 },
      { ...fakeDeps, runWorker: async () => new Promise<SkyOcrWorkerResult>(() => {}) },
    )
    expect(boundedTimeout)
      .toMatchObject({ ok: false, status: 'timeout', code: 'OCR_TIMEOUT' })
    expect(performance.now() - boundedStart).toBeLessThan(1000)
    expect(await call(fakeRunner('', undefined, { spawnError: { code: 'ENOENT', message: 'python missing' } })))
      .toMatchObject({ ok: false, status: 'unavailable', code: 'OCR_PYTHON_NOT_FOUND' })
    expect(await call(fakeRunner('', undefined, { spawnError: { code: 'EACCES', message: 'denied' } })))
      .toMatchObject({ ok: false, status: 'failed', code: 'OCR_WORKER_START_FAILED' })
    expect(await call(async () => { throw new Error('runner exploded') }))
      .toMatchObject({ ok: false, status: 'failed', code: 'OCR_WORKER_START_FAILED' })
    expect(await call(fakeRunner(workerPayload([]), undefined, { overflowed: true })))
      .toMatchObject({ ok: false, status: 'failed', code: 'OCR_OUTPUT_LIMIT' })
    expect(await call(fakeRunner('{bad json')))
      .toMatchObject({ ok: false, status: 'failed', code: 'OCR_PROTOCOL_ERROR' })
    expect(await call(fakeRunner('[]')))
      .toMatchObject({ ok: false, status: 'failed', code: 'OCR_PROTOCOL_ERROR' })
    expect(await call(fakeRunner({ ok: true, width: 100, height: 100 })))
      .toMatchObject({ ok: false, status: 'failed', code: 'OCR_PROTOCOL_ERROR' })
    expect(await call(fakeRunner(workerPayload([{ text: 'x', score: 0.9, bbox: [1, 2, 3] }]))))
      .toMatchObject({ ok: false, status: 'failed', code: 'OCR_PROTOCOL_ERROR' })
    expect(await call(fakeRunner(workerPayload([{ text: 'x', score: 'bad', bbox: [1, 2, 3, 4] }]))))
      .toMatchObject({ ok: false, status: 'failed', code: 'OCR_PROTOCOL_ERROR' })
    expect(await call(fakeRunner('', undefined, { stderr: 'python traceback', code: 1 })))
      .toMatchObject({ ok: false, status: 'failed', code: 'OCR_WORKER_EXIT' })
    expect(await call(fakeRunner(workerPayload([]), undefined, { code: 1 })))
      .toMatchObject({ ok: false, status: 'failed', code: 'OCR_WORKER_EXIT' })
    expect(await call(async () => ({ stdout: 'x'.repeat(200), stderr: '', code: 0, timedOut: false } as SkyOcrWorkerResult)))
      .toMatchObject({ ok: false, status: 'failed', code: 'OCR_PROTOCOL_ERROR' })
  })
})

// Real isolated-worker check. It runs on this machine where the verified
// Python 3.12 + scratch/grounding-deps and lab fixture are present; elsewhere
// it is explicitly skipped rather than mocked into a passing claim.
const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..', '..')
const REAL_WORKER = resolve(HERE, '..', 'python', 'sky_ocr_worker.py')
const REAL_DEPS = join(REPO_ROOT, 'tools', 'grounding-lab', 'scratch', 'grounding-deps')
const REAL_PYTHON = process.env.LOCALAPPDATA
  ? join(process.env.LOCALAPPDATA, 'Programs', 'Python', 'Python312', 'python.exe')
  : ''
const REAL_IMAGE_ID = 'eval_light_150_en_clean_20'
const REAL_IMAGE = join(REPO_ROOT, 'tools', 'grounding-lab', 'out', 'dataset', 'images', `${REAL_IMAGE_ID}.png`)
const REAL_MANIFEST = join(REPO_ROOT, 'tools', 'grounding-lab', 'out', 'dataset', 'manifest.json')
const HAS_REAL_OCR = Boolean(REAL_PYTHON && existsSync(REAL_PYTHON) && existsSync(REAL_DEPS) && existsSync(REAL_WORKER) && existsSync(REAL_IMAGE) && existsSync(REAL_MANIFEST))

describe('real isolated RapidOCR runtime validation', () => {
  it.skipIf(!HAS_REAL_OCR)('locates Save changes in one synthetic lab screenshot and maps its screen center', async () => {
    const manifest = JSON.parse(readFileSync(REAL_MANIFEST, 'utf8')) as {
      screenshots: { id: string; targets: { id: string; bbox_xyxy: number[] }[] }[]
    }
    const scene = manifest.screenshots.find(item => item.id === REAL_IMAGE_ID)
    const target = scene?.targets.find(item => item.id === 'text:save_changes')
    if (!scene || !target) throw new Error('lab ground truth fixture missing')
    const [gx0, gy0, gx1, gy1] = target.bbox_xyxy
    const [x0, y0, x1, y1] = [gx0!, gy0!, gx1!, gy1!]
    const bounds = { x: 40, y: 25, width: 1500, height: 990 }
    const result = await executeSkyOcr(
      { query: 'Save changes', imagePath: REAL_IMAGE, bounds, maxCandidates: 4 },
      { python: REAL_PYTHON, depsDir: REAL_DEPS, workerPath: REAL_WORKER, timeoutMs: 20_000 },
    )
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error(`real OCR failed: ${result.status}/${result.code}: ${result.message}`)
    expect(result.source).toBe('image')
    expect(result.best.text).toBe('Save changes')
    expect(result.best.similarity).toBe(1)
    expect(result.best.score).toBeGreaterThan(0.9)
    expect(result.ocrCount).toBeGreaterThan(15)
    expect(result.coordinates).toMatchObject({ space: 'screen', bounds, image: { width: 1500, height: 990 }, scaleX: 1, scaleY: 1 })
    const expected = { x: bounds.x + (x0 + x1) / 2, y: bounds.y + (y0 + y1) / 2 }
    expect(Math.abs(result.best.screenCenter.x - expected.x)).toBeLessThanOrEqual(6)
    expect(Math.abs(result.best.screenCenter.y - expected.y)).toBeLessThanOrEqual(6)
    expect(result.metrics.durationMs).toBeGreaterThan(100)
    expect(result.metrics.ocrMs).toBeGreaterThan(10)
    expect(result.metrics.loadMs).toBeGreaterThanOrEqual(0)
    expect(result.metrics.captureMs).toBeNull()
  }, 30_000)

  it.skipIf(!HAS_REAL_OCR)('reuses query-independent detections for another grounding question on the same immutable image', async () => {
    clearSkyOcrImageCache()
    const deps = { python: REAL_PYTHON, depsDir: REAL_DEPS, workerPath: REAL_WORKER, timeoutMs: 20_000 }
    const first = await executeSkyOcr({ query: 'Save changes', imagePath: REAL_IMAGE }, deps)
    expect(first.ok).toBe(true)
    if (!first.ok) throw new Error(`cold OCR failed: ${first.code}`)
    expect(first.metrics.cacheHit).toBeUndefined()
    expect(first.metrics.durationMs).toBeGreaterThan(100)

    const second = await executeSkyOcr({ query: 'Save draft', imagePath: REAL_IMAGE }, deps)
    expect(second.ok).toBe(true)
    if (!second.ok) throw new Error(`cached OCR lookup failed: ${second.code}`)
    expect(second.best.text).toBe('Save draft')
    expect(second.metrics).toMatchObject({ cacheHit: true, ocrMs: 0, loadMs: 0, captureMs: null })
    expect(second.ocrCount).toBe(first.ocrCount)
    expect(second.metrics.durationMs).toBeLessThan(first.metrics.durationMs / 3)

    // A missing phrase is also query-independent: reuse detections but keep
    // the strict not_found receipt, with no fabricated best box.
    const missing = await executeSkyOcr({ query: '不存在的按钮', imagePath: REAL_IMAGE }, deps)
    expect(missing).toMatchObject({ ok: false, status: 'not_found', code: 'OCR_NO_MATCH', best: null, metrics: { cacheHit: true } })
  }, 30_000)
})

const FAKE_WORKER_SOURCE = String.raw`
import json, os, pathlib, sys, time

pid_file = os.environ.get("SKY_OCR_FAKE_PID_FILE", "")
if pid_file:
    pathlib.Path(pid_file).write_text(str(os.getpid()), encoding="utf-8")

def emit(obj):
    sys.stdout.write(json.dumps(obj, separators=(",", ":")) + "\n")
    sys.stdout.flush()

def ok(rid):
    return {
        "id": rid, "ok": True, "width": 100, "height": 80, "origin": "image",
        "detections": [{"text": "Save changes", "score": 0.99, "bbox": [1, 2, 50, 20]}],
        "loadMs": 0.0, "captureMs": None, "ocrMs": 1.5, "workerMs": 2.0,
    }

emit({"ok": True, "ready": True, "protocol": 1, "pid": os.getpid(), "loadMs": 12.5})
for raw in sys.stdin:
    line = raw.strip()
    if not line:
        continue
    try:
        req = json.loads(line)
    except Exception:
        emit({"id": None, "ok": False, "code": "OCR_INVALID_REQUEST", "message": "bad request"})
        continue
    rid = req.get("id")
    image = str(req.get("image", ""))
    if "slow" in image:
        time.sleep(4.0)
        continue
    if "crash" in image:
        os._exit(7)
    if "badjson" in image:
        sys.stdout.write("{definitely-broken\n")
        sys.stdout.flush()
        continue
    if "wrongid" in image:
        emit(ok(rid + 1))
        continue
    if "huge" in image:
        try:
            sys.stdout.write("x" * (4 * 1024 * 1024 + 4096) + "\n")
            sys.stdout.flush()
        except Exception:
            pass
        continue
    if "delay250" in image:
        time.sleep(0.25)
    emit(ok(rid))
`.trimStart()

function fakePersistentRuntime() {
  const dir = tempDir()
  const depsDir = join(dir, 'deps')
  mkdirSync(depsDir)
  const workerPath = join(dir, 'fake_ocr_worker.py')
  writeFileSync(workerPath, FAKE_WORKER_SOURCE)
  const pidFile = join(dir, 'fake.pid')
  for (const token of ['good', 'good0', 'good1', 'good2', 'good3', 'good_q', 'slow', 'delay250', 'delay250b', 'crash', 'badjson', 'wrongid', 'huge']) {
    writeFileSync(join(dir, `${token}.png`), '')
  }
  const env: NodeJS.ProcessEnv = { ...process.env, SKY_OCR_FAKE_PID_FILE: pidFile }
  return {
    dir,
    pidFile,
    file: (token: string) => join(dir, `${token}.png`),
    deps: {
      python: REAL_PYTHON, depsDir, workerPath, env, timeoutMs: 3_000,
    },
  }
}

async function waitForCondition(predicate: () => boolean, timeoutMs = 3_000): Promise<boolean> {
  const deadline = performance.now() + timeoutMs
  while (performance.now() < deadline) {
    if (predicate()) return true
    await new Promise(resolveDelay => setTimeout(resolveDelay, 20))
  }
  return predicate()
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

async function waitForPid(pidFile: string): Promise<number> {
  let pid = 0
  const found = await waitForCondition(() => {
    try {
      const value = Number.parseInt(readFileSync(pidFile, 'utf8').trim(), 10)
      if (Number.isInteger(value) && value > 0) {
        pid = value
        return true
      }
    } catch {}
    return false
  })
  if (!found || pid <= 0) throw new Error(`fake worker pid file not populated: ${pidFile}`)
  return pid
}

async function waitForPidDead(pid: number, timeoutMs = 3_000): Promise<boolean> {
  return waitForCondition(() => !isPidAlive(pid), timeoutMs)
}

describe('persistent worker lifecycle and protocol recovery', () => {
  it('rejects an invalid resident idle TTL with a typed invalid receipt', async () => {
    const runner = fakeRunner(workerPayload([]))
    const result = await executeSkyOcr(
      { query: 'Save changes', imagePath: 'x.png' },
      { ...fakeDeps, workerIdleTtlMs: 0, runWorker: runner },
    )
    expect(result).toMatchObject({ ok: false, status: 'invalid', code: 'INVALID_OCR_WORKER_TTL', best: null })
  })

  it('never accepts a response with another request id and recovers on the next query', async () => {
    if (!HAS_REAL_OCR) return
    clearSkyOcrImageCache()
    await shutdownSkyOcrWorker()
    const rt = fakePersistentRuntime()
    const wrong = await executeSkyOcr({ query: 'Save changes', imagePath: rt.file('wrongid') }, rt.deps)
    expect(wrong).toMatchObject({ ok: false, status: 'failed', code: 'OCR_PROTOCOL_ERROR', best: null, candidates: [] })
    expect(wrong.message).toMatch(/id mismatch|protocol/i)

    const good = await executeSkyOcr({ query: 'Save changes', imagePath: rt.file('good') }, rt.deps)
    expect(good.ok).toBe(true)
    if (!good.ok) throw new Error(`restart after id mismatch failed: ${good.code}/${good.message}`)
    expect(good.best).toMatchObject({
      text: 'Save changes', similarity: 1, score: 0.99,
      bbox: { x: 1, y: 2, width: 49, height: 18 },
      center: { x: 25.5, y: 11 },
      screenCenter: { x: 25.5, y: 11 },
    })
    expect(good.metrics.cacheHit).toBeUndefined()
    expect(good.metrics.ocrMs).toBe(1.5)
    const pid = await waitForPid(rt.pidFile)
    expect(isPidAlive(pid)).toBe(true)
  })

  it('retires the worker on malformed JSON, crashes, and oversized output; next request succeeds', async () => {
    if (!HAS_REAL_OCR) return
    clearSkyOcrImageCache()
    await shutdownSkyOcrWorker()
    const rt = fakePersistentRuntime()
    const failures: readonly (readonly [string, string])[] = [
      ['badjson', 'OCR_PROTOCOL_ERROR'],
      ['crash', 'OCR_WORKER_EXIT'],
      ['huge', 'OCR_OUTPUT_LIMIT'],
    ]
    let goodIndex = 0
    for (const [badToken, expectedCode] of failures) {
      const bad = await executeSkyOcr({ query: 'Save changes', imagePath: rt.file(badToken), timeoutMs: 2_000 }, rt.deps)
      expect(bad).toMatchObject({ ok: false, status: 'failed', code: expectedCode, best: null, candidates: [] })
      const good = await executeSkyOcr({ query: 'Save changes', imagePath: rt.file(`good${goodIndex++}`), timeoutMs: 2_000 }, rt.deps)
      expect(good.ok).toBe(true, `good request after ${badToken} should start a fresh worker`)
    }
  })

  it('keeps per-request deadlines independent: timed-out request kills worker, queued request restarts', async () => {
    if (!HAS_REAL_OCR) return
    clearSkyOcrImageCache()
    await shutdownSkyOcrWorker()
    const rt = fakePersistentRuntime()
    const slowStarted = performance.now()
    const slowPromise = executeSkyOcr({ query: 'Save changes', imagePath: rt.file('slow'), timeoutMs: 140 }, rt.deps)
    const queuedGoodPromise = executeSkyOcr({ query: 'Save changes', imagePath: rt.file('delay250'), timeoutMs: 3_000 }, rt.deps)
    const slow = await slowPromise
    expect(slow).toMatchObject({ ok: false, status: 'timeout', code: 'OCR_TIMEOUT', best: null, candidates: [] })
    expect(performance.now() - slowStarted).toBeLessThan(1_500)
    const queuedGood = await queuedGoodPromise
    expect(queuedGood.ok).toBe(true, 'queued request should run on a fresh worker after the timeout kill')

    // A queued request has its own deadline even while another request is active.
    const activePromise = executeSkyOcr({ query: 'Save changes', imagePath: rt.file('delay250b'), timeoutMs: 3_000 }, rt.deps)
    const queuedStarted = performance.now()
    const queuedTimeout = await executeSkyOcr({ query: 'Save changes', imagePath: rt.file('good_q'), timeoutMs: 60 }, rt.deps)
    expect(queuedTimeout).toMatchObject({ ok: false, status: 'timeout', code: 'OCR_TIMEOUT', best: null })
    expect(performance.now() - queuedStarted).toBeLessThan(1_000)
    const active = await activePromise
    expect(active.ok).toBe(true, 'expiry of a queued request must not disturb the active request')
  })

  it('clear cache and shutdown retire/kill workers promptly so no Python child remains', async () => {
    if (!HAS_REAL_OCR) return
    clearSkyOcrImageCache()
    await shutdownSkyOcrWorker()
    const rt = fakePersistentRuntime()
    const first = await executeSkyOcr({ query: 'Save changes', imagePath: rt.file('good0') }, rt.deps)
    expect(first.ok).toBe(true)
    const pid1 = await waitForPid(rt.pidFile)
    expect(isPidAlive(pid1)).toBe(true)

    clearSkyOcrImageCache()
    expect(await waitForPidDead(pid1)).toBe(true)

    const second = await executeSkyOcr({ query: 'Save changes', imagePath: rt.file('good1') }, rt.deps)
    expect(second.ok).toBe(true)
    const pid2 = await waitForPid(rt.pidFile)
    expect(pid2).not.toBe(pid1)
    expect(isPidAlive(pid2)).toBe(true)

    const started = performance.now()
    await shutdownSkyOcrWorker()
    expect(performance.now() - started).toBeLessThan(1_500)
    expect(await waitForPidDead(pid2)).toBe(true)
  })

  it('idle TTL retires the resident worker and a later request spawns a new process', async () => {
    if (!HAS_REAL_OCR) return
    clearSkyOcrImageCache()
    await shutdownSkyOcrWorker()
    const rt = fakePersistentRuntime()
    const deps = { ...rt.deps, workerIdleTtlMs: 140 }
    const first = await executeSkyOcr({ query: 'Save changes', imagePath: rt.file('good0') }, deps)
    expect(first.ok).toBe(true)
    const pid1 = await waitForPid(rt.pidFile)
    expect(isPidAlive(pid1)).toBe(true)
    expect(await waitForPidDead(pid1, 2_500)).toBe(true)

    const second = await executeSkyOcr({ query: 'Save changes', imagePath: rt.file('good1') }, deps)
    expect(second.ok).toBe(true)
    const pid2 = await waitForPid(rt.pidFile)
    expect(pid2).not.toBe(pid1)
    expect(isPidAlive(pid2)).toBe(true)
  })
})

describe('resident worker real-image performance and cache-state regression', () => {
  const REAL_MULTI_IDS = ['eval_light_150_en_clean_20', 'eval_light_150_en_low_contrast_21', 'eval_light_150_en_noisy_blur_22']
  const REAL_MULTI = REAL_MULTI_IDS.map(id => join(REPO_ROOT, 'tools', 'grounding-lab', 'out', 'dataset', 'images', `${id}.png`))
  const REAL_ZH_IMAGE = join(REPO_ROOT, 'tools', 'grounding-lab', 'out', 'dataset', 'images', 'eval_light_100_zh_clean_00.png')
  const HAS_MULTI = HAS_REAL_OCR && REAL_MULTI.every(path => existsSync(path))
  const HAS_STATE = HAS_REAL_OCR && existsSync(REAL_ZH_IMAGE)

  it.skipIf(!HAS_MULTI)('warms one worker across three distinct new images: second/third are much faster, not same-image cache hits', async () => {
    clearSkyOcrImageCache()
    await shutdownSkyOcrWorker()
    const deps = { python: REAL_PYTHON, depsDir: REAL_DEPS, workerPath: REAL_WORKER, timeoutMs: 20_000 }
    const results = []
    for (const imagePath of REAL_MULTI) {
      const result = await executeSkyOcr({ query: 'Save changes', imagePath, maxCandidates: 2 }, deps)
      expect(result.ok).toBe(true)
      if (!result.ok) throw new Error(`multi-image resident OCR failed: ${result.code}/${result.message}`)
      expect(result.best.text).toBe('Save changes')
      expect(result.best.similarity).toBe(1)
      expect(result.metrics.cacheHit).toBeUndefined()
      expect(result.ocrCount).toBeGreaterThan(15)
      results.push(result)
    }
    const [cold, warmSecond, warmThird] = results
    expect(cold!.metrics.loadMs).toBeGreaterThan(10)
    expect(warmSecond!.metrics.loadMs).toBe(0)
    expect(warmThird!.metrics.loadMs).toBe(0)
    expect(warmSecond!.ocrCount).not.toBe(cold!.ocrCount)
    expect(warmSecond!.metrics.durationMs).toBeLessThan(cold!.metrics.durationMs * 0.82)
    expect(warmThird!.metrics.durationMs).toBeLessThan(cold!.metrics.durationMs * 0.82)
    expect(warmSecond!.metrics.ocrMs).toBeGreaterThan(10)
    expect(warmThird!.metrics.ocrMs).toBeGreaterThan(10)
  }, 30_000)

  it.skipIf(!HAS_STATE)('does not reuse stale detections when the same image path changes content', async () => {
    clearSkyOcrImageCache()
    await shutdownSkyOcrWorker()
    const dir = tempDir()
    const mutablePath = join(dir, 'capture.png')
    copyFileSync(REAL_IMAGE, mutablePath)
    const deps = { python: REAL_PYTHON, depsDir: REAL_DEPS, workerPath: REAL_WORKER, timeoutMs: 20_000 }
    const first = await executeSkyOcr({ query: 'Save changes', imagePath: mutablePath }, deps)
    expect(first.ok).toBe(true)
    if (!first.ok) throw new Error(`initial mutable image OCR failed: ${first.code}`)
    expect(first.metrics.cacheHit).toBeUndefined()

    // Replace the file at the same path with a different-size Chinese screenshot.
    copyFileSync(REAL_ZH_IMAGE, mutablePath)
    const stale = await executeSkyOcr({ query: 'Save changes', imagePath: mutablePath }, deps)
    expect(stale).toMatchObject({ ok: false, status: 'not_found', code: 'OCR_NO_MATCH', best: null })
    expect(stale.metrics.cacheHit).toBeUndefined()
    expect(stale.ocrCount).not.toBe(first.ocrCount)
    const fresh = await executeSkyOcr({ query: '保存更改', imagePath: mutablePath }, deps)
    expect(fresh.ok).toBe(true)
    if (!fresh.ok) throw new Error(`fresh Chinese query failed: ${fresh.code}`)
    expect(fresh.best.text).toBe('保存更改')
    expect(fresh.metrics.cacheHit).toBe(true)
  }, 30_000)

  it.skipIf(!HAS_REAL_OCR)('real startup timeout kills the resident worker and the next query recovers', async () => {
    clearSkyOcrImageCache()
    await shutdownSkyOcrWorker()
    const deps = { python: REAL_PYTHON, depsDir: REAL_DEPS, workerPath: REAL_WORKER }
    const timedOut = await executeSkyOcr({ query: 'Save changes', imagePath: REAL_IMAGE, timeoutMs: 5 }, deps)
    expect(timedOut).toMatchObject({ ok: false, status: 'timeout', code: 'OCR_TIMEOUT', best: null, candidates: [] })
    const recovered = await executeSkyOcr({ query: 'Save changes', imagePath: REAL_IMAGE, timeoutMs: 20_000 }, deps)
    expect(recovered.ok).toBe(true)
    if (recovered.ok) expect(recovered.best.text).toBe('Save changes')
  }, 30_000)

  it.skipIf(!HAS_REAL_OCR)('keeps the 1.6.0 one-shot fallback working for real worker and env mode', async () => {
    clearSkyOcrImageCache()
    await shutdownSkyOcrWorker()
    const oneShot = await executeSkyOcr(
      { query: 'Save changes', imagePath: REAL_IMAGE },
      { python: REAL_PYTHON, depsDir: REAL_DEPS, workerPath: REAL_WORKER, persistentWorker: false, timeoutMs: 20_000 },
    )
    expect(oneShot.ok).toBe(true)
    if (!oneShot.ok) throw new Error(`one-shot fallback failed: ${oneShot.code}/${oneShot.message}`)
    expect(oneShot.best.text).toBe('Save changes')
    expect(oneShot.metrics.loadMs).toBeGreaterThan(10)
    expect(oneShot.metrics.cacheHit).toBeUndefined()

    clearSkyOcrImageCache()
    const envMode = await executeSkyOcr(
      { query: 'Save changes', imagePath: REAL_IMAGE, timeoutMs: 20_000 },
      {
        python: REAL_PYTHON, depsDir: REAL_DEPS, workerPath: REAL_WORKER,
        env: { ...process.env, [SKY_OCR_ENV_WORKER_MODE]: 'one-shot' },
      },
    )
    expect(envMode.ok).toBe(true)
    if (envMode.ok) expect(envMode.metrics.loadMs).toBeGreaterThan(10)
  }, 30_000)
})
