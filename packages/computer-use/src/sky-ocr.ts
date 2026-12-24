/**
 * Read-only OCR text localization for Skydive's `sky_ui` runtime.
 *
 * The module is deliberately self-contained: it imports neither the
 * grounding-lab benchmark code nor any OCR npm package. It launches the
 * verified RapidOCR installation through an isolated Python worker, then
 * performs its own Unicode text normalization, sequence matching, ranking,
 * and coordinate mapping in TypeScript.
 *
 * `executeSkyOcr(raw, deps)` never throws for bad arguments, missing Python
 * or isolated dependencies, capture failures, worker timeouts, non-zero
 * worker exits, malformed JSON, or malformed worker payloads. Every outcome
 * is a typed receipt with `ok`, `status`, and bounded metrics.
 *
 * Coordinates:
 *  - A candidate's `bbox` is its OCR polygon bounding box in image-relative
 *    pixels.
 *  - `center` is the center of that image-relative box.
 *  - `screenCenter` maps the relative center into the supplied screen
 *    `bounds` (supporting captured images whose pixel size differs from the
 *    logical bounds). For an `imagePath` without `bounds`, `coordinates.space`
 *    is `"image"` and `screenCenter` is in that image space with origin 0,0.
 *
 * No clicks, key presses, clipboard access, or OCR text persistence occur.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const SKY_OCR_VERSION = 1 as const
export const SKY_OCR_DEFAULT_THRESHOLD = 0.75
export const SKY_OCR_DEFAULT_TIMEOUT_MS = 20_000
export const SKY_OCR_MIN_TIMEOUT_MS = 1
export const SKY_OCR_MAX_TIMEOUT_MS = 120_000
export const SKY_OCR_DEFAULT_MAX_CANDIDATES = 8
export const SKY_OCR_MAX_CANDIDATES = 50
export const SKY_OCR_MAX_QUERY_CHARS = 512
export const SKY_OCR_MAX_CAPTURE_DIMENSION = 32_768
export const SKY_OCR_MAX_CAPTURE_PIXELS = 64_000_000
export const SKY_OCR_MAX_WORKER_DETECTIONS = 250
export const SKY_OCR_MAX_WORKER_STDOUT_BYTES = 4 * 1024 * 1024
export const SKY_OCR_MAX_WORKER_STDERR_BYTES = 128 * 1024
export const SKY_OCR_ENV_PYTHON = 'DSH_SKYDIVE_OCR_PYTHON'
export const SKY_OCR_ENV_DEPS = 'DSH_SKYDIVE_OCR_DEPS'
export const SKY_OCR_ENV_WORKER = 'DSH_SKYDIVE_OCR_WORKER'
/** Set to "one-shot" to disable the resident worker and keep the 1.6.0 spawn-per-call path. */
export const SKY_OCR_ENV_WORKER_MODE = 'DSH_SKYDIVE_OCR_WORKER_MODE'
export const SKY_OCR_WORKER_IDLE_TTL_MS = 30_000
export const SKY_OCR_WORKER_SHUTDOWN_GRACE_MS = 500
export const SKY_OCR_WORKER_MAX_IDLE_TTL_MS = 10 * 60_000

const MODULE_DIR = dirname(fileURLToPath(import.meta.url))
/** Built bundles copy the worker next to the JS in `lib/python`; source runs use `../python`. */
const BUNDLED_WORKER_PATH = resolve(MODULE_DIR, 'python', 'sky_ocr_worker.py')
const SOURCE_WORKER_PATH = resolve(MODULE_DIR, '..', 'python', 'sky_ocr_worker.py')
/** Repo scratch deps are preferred for development, then the installed-bundle runtime copy. */
const REPO_DEPS_DIR = resolve(MODULE_DIR, '..', '..', '..', 'tools', 'grounding-lab', 'scratch', 'grounding-deps')
const HOME_DEPS_DIR = join(homedir(), '.dsh', 'dsh-skydive', 'ocr-runtime', 'site')
const MAX_WORKER_STDERR_CHARS = 1_000
const MAX_WORKER_MESSAGE_CHARS = 800
const MAX_COORDINATE_ABS = 1_000_000
const PERSISTENT_PROTOCOL_VERSION = 1
const MAX_PERSISTENT_STDERR_CHARS = 8_192
const PERSISTENT_SHUTDOWN_HARD_GRACE_MS = 250

export interface SkyOcrBounds {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface SkyOcrPoint {
  readonly x: number
  readonly y: number
}

export interface SkyOcrCandidate {
  readonly text: string
  readonly normalizedText: string
  /** OCR bounding box relative to the captured/input image, in pixels. */
  readonly bbox: SkyOcrBounds
  /** Center of `bbox`, relative to the image, in pixels. */
  readonly center: SkyOcrPoint
  /**
   * Center in screen pixels when `bounds` was supplied, otherwise the
   * zero-origin image-space center. `coordinates.space` disambiguates.
   */
  readonly screenCenter: SkyOcrPoint
  /** RapidOCR recognition confidence in [0, 1]. */
  readonly score: number
  /** Independent normalized query/text sequence similarity in [0, 1]. */
  readonly similarity: number
}

export interface SkyOcrCoordinates {
  readonly space: 'screen' | 'image'
  /** Screen bounds used for mapping; zero-origin image bounds when space="image". */
  readonly bounds: SkyOcrBounds
  readonly image: { readonly width: number; readonly height: number }
  readonly scaleX: number
  readonly scaleY: number
}

export interface SkyOcrMetrics {
  /** Total wall latency of this call in milliseconds (includes worker spawn/warmup). */
  readonly durationMs: number
  readonly captureMs: number | null
  readonly ocrMs: number | null
  readonly loadMs: number | null
  /** True when OCR detections came from the in-process immutable-image cache. */
  readonly cacheHit?: boolean
}

export type SkyOcrStatus = 'ok' | 'not_found' | 'invalid' | 'unavailable' | 'timeout' | 'failed'
export type SkyOcrFailureStatus = Exclude<SkyOcrStatus, 'ok'>
export type SkyOcrSource = 'image' | 'screen'

export interface SkyOcrSuccess {
  readonly ok: true
  readonly version: typeof SKY_OCR_VERSION
  readonly status: 'ok'
  readonly query: string
  readonly threshold: number
  readonly source: SkyOcrSource
  readonly coordinates: SkyOcrCoordinates
  readonly best: SkyOcrCandidate
  readonly candidates: readonly SkyOcrCandidate[]
  readonly ocrCount: number
  readonly metrics: SkyOcrMetrics
}

export interface SkyOcrFailure {
  readonly ok: false
  readonly version: typeof SKY_OCR_VERSION
  readonly status: SkyOcrFailureStatus
  readonly code: string
  readonly message: string
  readonly query: string | null
  readonly threshold: number
  readonly source: SkyOcrSource | null
  readonly coordinates: SkyOcrCoordinates | null
  readonly best: null
  readonly candidates: readonly SkyOcrCandidate[]
  readonly ocrCount: number
  readonly metrics: SkyOcrMetrics
}

export type SkyOcrReceipt = SkyOcrSuccess | SkyOcrFailure

export interface SkyOcrWorkerRequest {
  readonly python: string
  readonly args: readonly string[]
  readonly cwd: string
  readonly env: NodeJS.ProcessEnv
  readonly timeoutMs: number
}

export interface SkyOcrWorkerResult {
  readonly stdout: string
  readonly stderr: string
  readonly code: number | null
  readonly timedOut: boolean
  readonly overflowed?: boolean
  readonly spawnError?: { readonly code: string | null; readonly message: string }
}

/** Injectable worker transport for tests or host-specific process runners. */
export type SkyOcrWorkerRunner = (request: SkyOcrWorkerRequest) => Promise<SkyOcrWorkerResult>

export interface SkyOcrDeps {
  /** Python 3.12+ interpreter (absolute path or command). Falls back to env and local install. */
  readonly python?: string
  /** Isolated `pip --target` directory containing rapidocr-onnxruntime, Pillow and numpy. */
  readonly depsDir?: string
  /** Optional override for `python/sky_ocr_worker.py`. */
  readonly workerPath?: string
  /** Environment used for runtime lookup and passed to the worker (isolated Python flags are forced). */
  readonly env?: NodeJS.ProcessEnv
  readonly cwd?: string
  readonly platform?: NodeJS.Platform
  /** Default threshold when raw.threshold is omitted; 0..1, default 0.75. */
  readonly threshold?: number
  /** Default timeout when raw.timeoutMs is omitted; positive integer ms, default 20000. */
  readonly timeoutMs?: number
  /** Default top-K candidates when raw.maxCandidates is omitted; 1..50, default 8. */
  readonly maxCandidates?: number
  /** Resident worker idle-exit TTL in ms (default 30000; tests/diagnostics may shorten it). */
  readonly workerIdleTtlMs?: number
  /** Set false to use the original spawn-per-call worker (injected runWorker always stays one-shot). */
  readonly persistentWorker?: boolean
  readonly runWorker?: SkyOcrWorkerRunner
}

interface RawDetection {
  readonly text: string
  readonly score: number
  readonly x0: number
  readonly y0: number
  readonly x1: number
  readonly y1: number
  readonly index: number
}

interface RawWorkerImage {
  readonly width: number
  readonly height: number
  readonly detections: readonly RawDetection[]
  readonly loadMs: number | null
  readonly captureMs: number | null
  readonly ocrMs: number | null
}

/**
 * Query-independent detections for an existing image file. Official CUA
 * attachment paths are content-addressed and immutable, so several grounding
 * questions about one screenshot need only one native OCR pass. Only successful
 * real-worker results are cached; screen grabs and injected test runners stay
 * uncached. Key includes path identity + size + mtime + worker script.
 */
const SKY_OCR_IMAGE_CACHE_LIMIT = 8
const skyOcrImageCache = new Map<string, { readonly signature: string; readonly image: RawWorkerImage }>()

/** Clear process-local OCR reuse (tests/diagnostics; never persisted). */
export function clearSkyOcrImageCache(): void {
  skyOcrImageCache.clear()
  // A cache clear is also a clean lifecycle boundary: retire the resident
  // Python worker immediately so the next query starts from a known state.
  void shutdownSkyOcrWorker({ graceMs: 0 })
}

interface RuntimeConfig {
  readonly python: string
  readonly depsDir: string
  readonly workerPath: string
  readonly cwd: string
  readonly env: NodeJS.ProcessEnv
}

interface FailureExtras {
  readonly query?: string | null
  readonly threshold?: number
  readonly source?: SkyOcrSource | null
  readonly coordinates?: SkyOcrCoordinates | null
  readonly candidates?: readonly SkyOcrCandidate[]
  readonly ocrCount?: number
  readonly captureMs?: number | null
  readonly ocrMs?: number | null
  readonly loadMs?: number | null
  readonly cacheHit?: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function errorCode(error: unknown): string | null {
  if (error !== null && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code
    if (typeof code === 'string') return code
  }
  return null
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000
}

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000
}

function elapsedMs(started: number): number {
  return Math.max(0, Math.round(performance.now() - started))
}

function shortWorkerText(text: string, max = MAX_WORKER_MESSAGE_CHARS): string {
  const flattened = text.replace(/[\r\n\t]+/gu, ' ').trim()
  return flattened.slice(0, max)
}

/**
 * NFKC + lowercase + keep Unicode letters/numbers. Implemented independently
 * from the grounding-lab Python helper; exported for deterministic unit tests.
 */
export function normalizeSkyOcrText(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

/**
 * Length of all recursive longest-common-contiguous matching blocks, matching
 * Python SequenceMatcher(autojunk=False) block selection for junk-free text.
 */
function matchingBlockTotal(a: string, b: string): number {
  const totalFor = (alo: number, ahi: number, blo: number, bhi: number): number => {
    if (alo >= ahi || blo >= bhi) return 0
    const bLen = bhi - blo
    let previous = new Int32Array(bLen + 1)
    let bestSize = 0
    let bestI = alo
    let bestJ = blo
    for (let i = alo; i < ahi; i++) {
      const current = new Int32Array(bLen + 1)
      const ca = a.charCodeAt(i)
      for (let j = blo; j < bhi; j++) {
        if (ca !== b.charCodeAt(j)) continue
        const index = j - blo + 1
        const size = previous[index - 1]! + 1
        current[index] = size
        const startI = i - size + 1
        const startJ = j - size + 1
        if (size > bestSize || (size === bestSize && (startI < bestI || (startI === bestI && startJ < bestJ)))) {
          bestSize = size
          bestI = startI
          bestJ = startJ
        }
      }
      previous = current
    }
    if (bestSize === 0) return 0
    return bestSize
      + totalFor(alo, bestI, blo, bestJ)
      + totalFor(bestI + bestSize, ahi, bestJ + bestSize, bhi)
  }
  return totalFor(0, a.length, 0, b.length)
}

/** Normalized-text similarity equivalent to SequenceMatcher.ratio for short UI strings. */
function normalizedSequenceRatio(a: string, b: string): number {
  if (a.length === 0 || b.length === 0) return 0
  if (a === b) return 1
  const matched = matchingBlockTotal(a, b)
  return (2 * matched) / (a.length + b.length)
}

/** Normalize both values and score their similarity in [0, 1]. */
export function skyOcrTextSimilarity(query: string, candidate: string): number {
  return normalizedSequenceRatio(normalizeSkyOcrText(query), normalizeSkyOcrText(candidate))
}

/**
 * Surface text similarity cannot distinguish a command from its negation.
 * Locate only considers labels with compatible polarity and uses exact matching
 * for short ASCII controls ("Save", "start", "open") where one prefix changes
 * the action. False negatives are safer here than returning a confident center
 * for the opposite button. The two arguments are already normalized.
 */
export function skyOcrLabelsCompatible(queryNormalized: string, candidateNormalized: string): boolean {
  if (queryNormalized === candidateNormalized) return true
  const negative = (text: string): boolean => {
    if (/[不未非无没勿别莫禁否]/u.test(text) || /(?:取消|禁止|失败|错误|禁用|关闭)/u.test(text)) return true
    if (!/^[a-z0-9]+$/u.test(text)) return false
    return /^(?:un[a-z]+|non[a-z]+|not[a-z]+|never[a-z]+|without[a-z]+|cannot|dont|doesnt|didnt|wont|disabled|inactive|invalid|unavailable|failed|error|canceled|cancelled|stopped|denied)$/u.test(text)
  }
  if (negative(queryNormalized) !== negative(candidateNormalized)) return false
  const ascii = /^[a-z0-9]+$/u
  if (ascii.test(queryNormalized) && ascii.test(candidateNormalized)
    && (queryNormalized.length <= 6 || candidateNormalized.length <= 6)) return false
  return true
}

function defaultPythonCandidates(env: NodeJS.ProcessEnv): readonly string[] {
  const candidates: string[] = []
  const local = env.LOCALAPPDATA
  if (local) {
    candidates.push(
      join(local, 'Programs', 'Python', 'Python312', 'python.exe'),
      join(local, 'Programs', 'Python', 'Python313', 'python.exe'),
      join(local, 'Programs', 'Python', 'Python311', 'python.exe'),
    )
  }
  candidates.push('C:\\Python312\\python.exe')
  return candidates
}

function resolvePath(cwd: string, value: string): string {
  return isAbsolute(value) ? value : resolve(cwd, value)
}

function resolveRuntime(
  deps: SkyOcrDeps,
  env: NodeJS.ProcessEnv,
  cwd: string,
  customRunner: boolean,
): { readonly ok: true; readonly runtime: RuntimeConfig } | { readonly ok: false; readonly code: string; readonly message: string } {
  const configuredPython = deps.python?.trim() || env[SKY_OCR_ENV_PYTHON]?.trim() || ''
  const foundPython = defaultPythonCandidates(env).find(candidate => existsSync(candidate))
  const python = configuredPython || foundPython || (customRunner ? 'python' : '')
  if (!python) {
    return {
      ok: false,
      code: 'OCR_PYTHON_NOT_FOUND',
      message: `No isolated OCR Python interpreter was configured. Set deps.python or ${SKY_OCR_ENV_PYTHON} to Python 3.12+.`,
    }
  }
  if (!customRunner && (isAbsolute(python) || python.includes('/') || python.includes('\\')) && !existsSync(python)) {
    return {
      ok: false,
      code: 'OCR_PYTHON_NOT_FOUND',
      message: `Configured OCR Python interpreter does not exist: ${python}`,
    }
  }
  const defaultWorkerPath = existsSync(BUNDLED_WORKER_PATH) ? BUNDLED_WORKER_PATH : SOURCE_WORKER_PATH
  const workerRaw = deps.workerPath?.trim() || env[SKY_OCR_ENV_WORKER]?.trim() || defaultWorkerPath
  const workerPath = resolvePath(cwd, workerRaw)
  const configuredDeps = deps.depsDir?.trim() || env[SKY_OCR_ENV_DEPS]?.trim() || ''
  let depsDir: string
  if (configuredDeps) {
    depsDir = resolvePath(cwd, configuredDeps)
  } else if (customRunner) {
    depsDir = REPO_DEPS_DIR
  } else {
    const depsCandidates = [REPO_DEPS_DIR, HOME_DEPS_DIR]
    const selectedDeps = depsCandidates.find(candidate => {
      try { return statSync(candidate).isDirectory() } catch { return false }
    })
    if (!selectedDeps) {
      return {
        ok: false,
        code: 'OCR_DEPENDENCY_MISSING',
        message: `Isolated OCR dependency directory not found. Checked ${REPO_DEPS_DIR} and ${HOME_DEPS_DIR}; install rapidocr-onnxruntime with pip --target or set deps.depsDir / ${SKY_OCR_ENV_DEPS}.`,
      }
    }
    depsDir = selectedDeps
  }
  if (!customRunner) {
    if (!existsSync(workerPath)) {
      return {
        ok: false,
        code: 'OCR_WORKER_MISSING',
        message: `OCR worker script not found at ${workerPath}; expected lib/python or ../python relative to the module, or set deps.workerPath / ${SKY_OCR_ENV_WORKER}.`,
      }
    }
    let isDirectory = false
    try { isDirectory = statSync(depsDir).isDirectory() } catch { isDirectory = false }
    if (!isDirectory) {
      return {
        ok: false,
        code: 'OCR_DEPENDENCY_MISSING',
        message: `Isolated OCR dependency directory not found at ${depsDir}; set deps.depsDir or ${SKY_OCR_ENV_DEPS} (pip --target rapidocr-onnxruntime), or use ~/.dsh/dsh-skydive/ocr-runtime/site.`,
      }
    }
  }
  const workerEnv: NodeJS.ProcessEnv = { ...env }
  delete workerEnv.PYTHONPATH
  delete workerEnv.PYTHONHOME
  delete workerEnv.PYTHONSTARTUP
  delete workerEnv.PYTHONUSERBASE
  delete workerEnv.PYTHONEXECUTABLE
  workerEnv.PYTHONUTF8 = '1'
  workerEnv.PYTHONIOENCODING = 'utf-8'
  workerEnv.PYTHONNOUSERSITE = '1'
  return {
    ok: true,
    runtime: { python, depsDir, workerPath, cwd, env: workerEnv },
  }
}

function parseBounds(value: unknown): SkyOcrBounds | null {
  if (!isRecord(value)) return null
  const { x, y, width, height } = value
  if (
    typeof x !== 'number' || !Number.isFinite(x)
    || typeof y !== 'number' || !Number.isFinite(y)
    || typeof width !== 'number' || !Number.isFinite(width)
    || typeof height !== 'number' || !Number.isFinite(height)
  ) return null
  if (Math.abs(x) > MAX_COORDINATE_ABS || Math.abs(y) > MAX_COORDINATE_ABS) return null
  if (width <= 0 || height <= 0) return null
  const bx = Math.round(x)
  const by = Math.round(y)
  const bw = Math.round(width)
  const bh = Math.round(height)
  if (bw < 1 || bh < 1) return null
  if (bw > SKY_OCR_MAX_CAPTURE_DIMENSION || bh > SKY_OCR_MAX_CAPTURE_DIMENSION) return null
  if (bw * bh > SKY_OCR_MAX_CAPTURE_PIXELS) return null
  return { x: bx, y: by, width: bw, height: bh }
}

function parseTimeout(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) return null
  if (value < SKY_OCR_MIN_TIMEOUT_MS || value > SKY_OCR_MAX_TIMEOUT_MS) return null
  return value
}

function parseThreshold(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) return null
  return value
}

function parseMaxCandidates(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) return null
  if (value < 1 || value > SKY_OCR_MAX_CANDIDATES) return null
  return value
}

function cleanLatency(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? round3(value) : null
}

function parseWorkerImage(parsed: Record<string, unknown>): RawWorkerImage | string {
  if (parsed.ok !== true) return 'worker response does not have ok=true'
  const width = parsed.width
  const height = parsed.height
  if (
    typeof width !== 'number' || !Number.isFinite(width) || width <= 0
    || typeof height !== 'number' || !Number.isFinite(height) || height <= 0
  ) return 'worker response is missing positive width/height'
  if (width > SKY_OCR_MAX_CAPTURE_DIMENSION || height > SKY_OCR_MAX_CAPTURE_DIMENSION || width * height > SKY_OCR_MAX_CAPTURE_PIXELS) {
    return 'worker image dimensions exceed bounds'
  }
  if (!Array.isArray(parsed.detections)) return 'worker response is missing detections[]'
  if (parsed.detections.length > 2_000) return 'worker returned too many detections'
  const detections: RawDetection[] = []
  for (let index = 0; index < parsed.detections.length; index++) {
    const item: unknown = parsed.detections[index]
    if (!isRecord(item)) return `detection[${index}] is not an object`
    if (typeof item.text !== 'string') return `detection[${index}].text is not a string`
    const score = item.score
    if (typeof score !== 'number' || !Number.isFinite(score)) return `detection[${index}].score is not finite`
    const bbox = item.bbox
    if (
      !Array.isArray(bbox) || bbox.length !== 4
      || !bbox.every(value => typeof value === 'number' && Number.isFinite(value))
    ) return `detection[${index}].bbox is not a finite 4-tuple`
    const [x0, y0, x1, y1] = bbox as [number, number, number, number]
    if (x1 < x0 || y1 < y0) return `detection[${index}].bbox has inverted edges`
    const cx0 = Math.min(width, Math.max(0, x0))
    const cy0 = Math.min(height, Math.max(0, y0))
    const cx1 = Math.min(width, Math.max(0, x1))
    const cy1 = Math.min(height, Math.max(0, y1))
    const text = item.text.trim()
    if (cx1 - cx0 < 0.5 || cy1 - cy0 < 0.5 || !text) continue
    detections.push({
      text,
      score: Math.min(1, Math.max(0, score)),
      x0: cx0,
      y0: cy0,
      x1: cx1,
      y1: cy1,
      index,
    })
  }
  return {
    width,
    height,
    detections,
    loadMs: cleanLatency(parsed.loadMs),
    captureMs: cleanLatency(parsed.captureMs),
    ocrMs: cleanLatency(parsed.ocrMs),
  }
}

function rankCandidates(
  raw: RawWorkerImage,
  queryNormalized: string,
  bounds: SkyOcrBounds,
  coordinateSpace: 'screen' | 'image',
  maxCandidates: number,
): { readonly candidates: readonly SkyOcrCandidate[]; readonly coordinates: SkyOcrCoordinates } {
  const coordinates: SkyOcrCoordinates = {
    space: coordinateSpace,
    bounds,
    image: { width: raw.width, height: raw.height },
    scaleX: bounds.width / raw.width,
    scaleY: bounds.height / raw.height,
  }
  const scored = raw.detections.map(detection => {
    const normalizedText = normalizeSkyOcrText(detection.text)
    const similarity = normalizedSequenceRatio(queryNormalized, normalizedText)
    return { detection, normalizedText, similarity }
  }).filter(item => skyOcrLabelsCompatible(queryNormalized, item.normalizedText))
  scored.sort((left, right) => (
    right.similarity - left.similarity
    || right.detection.score - left.detection.score
    || left.detection.index - right.detection.index
  ))
  const candidates = scored.slice(0, maxCandidates).map(({ detection, normalizedText, similarity }): SkyOcrCandidate => {
    const width = detection.x1 - detection.x0
    const height = detection.y1 - detection.y0
    const cx = (detection.x0 + detection.x1) / 2
    const cy = (detection.y0 + detection.y1) / 2
    const screenCenter: SkyOcrPoint = {
      x: round3(bounds.x + (cx / raw.width) * bounds.width),
      y: round3(bounds.y + (cy / raw.height) * bounds.height),
    }
    return {
      text: detection.text,
      normalizedText,
      bbox: { x: round3(detection.x0), y: round3(detection.y0), width: round3(width), height: round3(height) },
      center: { x: round3(cx), y: round3(cy) },
      screenCenter,
      score: round6(detection.score),
      similarity: round6(similarity),
    }
  })
  return { candidates, coordinates }
}

function decodeJsonLine(stdout: string): { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly message: string } {
  if (Buffer.byteLength(stdout, 'utf8') > SKY_OCR_MAX_WORKER_STDOUT_BYTES) {
    return { ok: false, message: 'OCR worker stdout exceeded the size limit' }
  }
  const trimmed = stdout.trim()
  if (!trimmed) return { ok: false, message: 'OCR worker returned empty stdout' }
  try {
    return { ok: true, value: JSON.parse(trimmed) as unknown }
  } catch (error) {
    return { ok: false, message: `OCR worker returned invalid JSON: ${errorMessage(error)}` }
  }
}

function defaultRunWorker(request: SkyOcrWorkerRequest): Promise<SkyOcrWorkerResult> {
  return new Promise(resolvePromise => {
    let child: ChildProcess
    try {
      child = spawn(request.python, [...request.args], {
        cwd: request.cwd,
        env: request.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell: false,
      })
    } catch (error) {
      resolvePromise({
        stdout: '',
        stderr: '',
        code: null,
        timedOut: false,
        overflowed: false,
        spawnError: { code: errorCode(error), message: errorMessage(error) },
      })
      return
    }
    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let stdoutBytes = 0
    let stderrBytes = 0
    let timedOut = false
    let overflowed = false
    let settled = false
    const kill = (): void => {
      try { child.kill() } catch {}
    }
    const finish = (result: SkyOcrWorkerResult): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolvePromise(result)
    }
    const timer = setTimeout(() => {
      timedOut = true
      kill()
    }, request.timeoutMs)
    child.stdout?.on('data', (chunk: Buffer) => {
      if (settled) return
      stdoutBytes += chunk.length
      if (stdoutBytes > SKY_OCR_MAX_WORKER_STDOUT_BYTES) {
        overflowed = true
        kill()
        return
      }
      stdoutChunks.push(chunk)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      if (settled) return
      if (stderrBytes >= SKY_OCR_MAX_WORKER_STDERR_BYTES) return
      const room = SKY_OCR_MAX_WORKER_STDERR_BYTES - stderrBytes
      stderrChunks.push(chunk.length > room ? chunk.subarray(0, room) : chunk)
      stderrBytes += Math.min(chunk.length, room)
    })
    child.once('error', (error: Error) => {
      finish({
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        code: null,
        timedOut,
        overflowed,
        spawnError: { code: errorCode(error), message: errorMessage(error) },
      })
    })
    child.once('close', (code: number | null) => {
      finish({
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        code,
        timedOut,
        overflowed,
      })
    })
  })
}

interface PersistentWorkerSource {
  readonly image?: string
  readonly bounds?: readonly [number, number, number, number]
  readonly maxDetections: number
}

interface PersistentTask {
  readonly id: number
  readonly requestLine: string
  readonly timeoutMs: number
  readonly deadline: number
  readonly resolve: (result: SkyOcrWorkerResult) => void
  timer: ReturnType<typeof setTimeout> | null
  state: 'queued' | 'active' | 'done'
}

const persistentClients = new Map<string, PersistentOcrClient>()
const liveWorkerChildren = new Set<ChildProcess>()
let workerExitHooksInstalled = false

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  try { (timer as unknown as { unref?: () => void }).unref?.() } catch {}
}

function delay(ms: number): Promise<void> {
  return new Promise(resolveDelay => setTimeout(resolveDelay, ms))
}

function setChildReferenced(child: ChildProcess, referenced: boolean): void {
  try {
    if (referenced) child.ref()
    else child.unref()
  } catch {}
  for (const stream of [child.stdin, child.stdout, child.stderr]) {
    if (stream === null) continue
    try {
      const handle = stream as unknown as { ref?: () => void; unref?: () => void }
      if (referenced) handle.ref?.()
      else handle.unref?.()
    } catch {}
  }
}

function cleanupPersistentWorkersOnExit(): void {
  for (const client of persistentClients.values()) client.forceKillSync()
  for (const child of [...liveWorkerChildren]) {
    try { child.kill() } catch {}
  }
}

function ensureWorkerExitHooks(): void {
  if (workerExitHooksInstalled) return
  workerExitHooksInstalled = true
  process.once('exit', cleanupPersistentWorkersOnExit)
  process.on('uncaughtExceptionMonitor', cleanupPersistentWorkersOnExit)
}

/**
 * One resident worker per runtime, with a strictly serial JS queue. Only one
 * request is ever in flight. Every request owns its deadline timer, and every
 * worker response must carry that request's exact numeric id; stale, spoofed,
 * oversized, malformed, or unsolicited stdout retires the worker immediately
 * instead of being matched to another request. The next queued/caller request
 * transparently starts a fresh worker.
 */
class PersistentOcrClient {
  private readonly queue: PersistentTask[] = []
  private readonly runtime: RuntimeConfig
  private readonly idleTtlMs: number
  private active: PersistentTask | null = null
  private child: ChildProcess | null = null
  private childReady = false
  private nextId = 1
  private stdoutBuffer = ''
  private stderrTail = ''
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private disposed = false

  constructor(runtime: RuntimeConfig, idleTtlMs: number) {
    this.runtime = runtime
    this.idleTtlMs = idleTtlMs
  }

  submit(source: PersistentWorkerSource, timeoutMs: number): Promise<SkyOcrWorkerResult> {
    if (this.disposed) {
      return Promise.resolve({
        stdout: '', stderr: 'OCR worker client is shut down', code: 0, timedOut: false,
      })
    }
    return new Promise<SkyOcrWorkerResult>(resolveTask => {
      const id = this.nextId++
      const payload = source.image !== undefined
        ? { id, image: source.image, maxDetections: source.maxDetections }
        : { id, bounds: [...(source.bounds ?? [0, 0, 0, 0])], maxDetections: source.maxDetections }
      const task: PersistentTask = {
        id,
        requestLine: JSON.stringify(payload) + '\n',
        timeoutMs,
        deadline: performance.now() + timeoutMs,
        resolve: resolveTask,
        timer: null,
        state: 'queued',
      }
      const timer = setTimeout(() => this.handleTaskTimeout(task), timeoutMs)
      unrefTimer(timer)
      task.timer = timer
      this.clearIdleTimer()
      this.queue.push(task)
      this.pump()
    })
  }

  private finishTask(task: PersistentTask, result: SkyOcrWorkerResult): void {
    if (task.state === 'done') return
    task.state = 'done'
    if (task.timer !== null) {
      clearTimeout(task.timer)
      task.timer = null
    }
    task.resolve(result)
  }

  private removeQueued(task: PersistentTask): boolean {
    const index = this.queue.indexOf(task)
    if (index < 0) return false
    this.queue.splice(index, 1)
    return true
  }

  private timeoutResult(): SkyOcrWorkerResult {
    return { stdout: '', stderr: '', code: null, timedOut: true }
  }

  private handleTaskTimeout(task: PersistentTask): void {
    if (task.state === 'done') return
    if (task.state === 'queued') {
      this.removeQueued(task)
      this.finishTask(task, this.timeoutResult())
      return
    }
    if (this.active !== task) return
    this.discardChild(true)
    this.active = null
    this.finishTask(task, this.timeoutResult())
    this.pump()
  }

  private clearIdleTimer(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
  }

  private scheduleIdle(): void {
    this.clearIdleTimer()
    if (this.disposed || this.child === null || !this.childReady || this.active !== null || this.queue.length > 0) return
    const child = this.child
    setChildReferenced(child, false)
    const timer = setTimeout(() => {
      this.idleTimer = null
      if (this.child !== child || !this.childReady || this.active !== null || this.queue.length > 0) return
      this.retireIdleChild(child)
    }, this.idleTtlMs)
    unrefTimer(timer)
    this.idleTimer = timer
  }

  private retireIdleChild(child: ChildProcess): void {
    if (this.child !== child) return
    this.clearIdleTimer()
    this.child = null
    this.childReady = false
    this.stdoutBuffer = ''
    setChildReferenced(child, false)
    try { child.stdin?.end() } catch {}
    const killTimer = setTimeout(() => {
      try { child.kill() } catch {}
    }, PERSISTENT_SHUTDOWN_HARD_GRACE_MS)
    unrefTimer(killTimer)
    child.once('close', () => clearTimeout(killTimer))
  }

  private discardChild(kill: boolean): void {
    const child = this.child
    this.child = null
    this.childReady = false
    this.stdoutBuffer = ''
    if (child === null) return
    if (kill) {
      try { child.stdin?.end() } catch {}
      try { child.kill() } catch {}
    }
  }

  private startChild(): void {
    if (this.disposed || this.child !== null) return
    this.clearIdleTimer()
    this.stdoutBuffer = ''
    this.stderrTail = ''
    this.childReady = false
    let child: ChildProcess
    try {
      child = spawn(
        this.runtime.python,
        ['-I', '-X', 'utf8', '-u', this.runtime.workerPath, '--deps', this.runtime.depsDir, '--server'],
        {
          cwd: this.runtime.cwd,
          env: this.runtime.env,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
          shell: false,
        },
      )
    } catch (error) {
      this.failActive({
        stdout: '', stderr: '', code: null, timedOut: false, overflowed: false,
        spawnError: { code: errorCode(error), message: errorMessage(error) },
      })
      return
    }
    this.child = child
    liveWorkerChildren.add(child)
    ensureWorkerExitHooks()
    setChildReferenced(child, true)
    child.stdin?.on('error', () => {})
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      if (this.child !== child) return
      this.onStdoutData(child, chunk)
    })
    child.stderr?.on('data', (chunk: string) => {
      if (this.child !== child) return
      this.stderrTail = (this.stderrTail + chunk).slice(-MAX_PERSISTENT_STDERR_CHARS)
    })
    child.once('error', (error: Error) => {
      if (this.child !== child) return
      const stderr = this.stderrTail
      this.child = null
      this.childReady = false
      this.stdoutBuffer = ''
      this.failActive({
        stdout: '', stderr, code: null, timedOut: false, overflowed: false,
        spawnError: { code: errorCode(error), message: errorMessage(error) },
      })
    })
    child.once('close', (code: number | null) => {
      liveWorkerChildren.delete(child)
      if (this.child !== child) return
      const stderr = this.stderrTail
      this.child = null
      this.childReady = false
      this.stdoutBuffer = ''
      this.failActive({ stdout: '', stderr, code, timedOut: false })
    })
  }

  private failActive(result: SkyOcrWorkerResult): void {
    const task = this.active
    this.active = null
    if (task !== null) this.finishTask(task, result)
    this.pump()
  }

  private protocolFailure(message: string): void {
    const task = this.active
    this.active = null
    const detail = this.stderrTail.trim()
    const stderr = detail ? `${message}; worker stderr: ${detail}` : message
    this.discardChild(true)
    if (task !== null) this.finishTask(task, { stdout: '', stderr, code: 0, timedOut: false })
    this.pump()
  }

  private overflowFailure(): void {
    const task = this.active
    this.active = null
    this.discardChild(true)
    if (task !== null) this.finishTask(task, { stdout: '', stderr: '', code: null, timedOut: false, overflowed: true })
    this.pump()
  }

  private sendTask(task: PersistentTask): void {
    const child = this.child
    if (child === null || !this.childReady || child.stdin === null) {
      this.protocolFailure('OCR worker became unavailable before dispatch')
      return
    }
    this.clearIdleTimer()
    setChildReferenced(child, true)
    this.stderrTail = ''
    try {
      child.stdin.write(task.requestLine)
    } catch (error) {
      this.protocolFailure(`OCR worker request write failed: ${errorMessage(error)}`)
    }
  }

  private onStdoutData(child: ChildProcess, chunk: string): void {
    this.stdoutBuffer += chunk
    if (Buffer.byteLength(this.stdoutBuffer, 'utf8') > SKY_OCR_MAX_WORKER_STDOUT_BYTES) {
      this.overflowFailure()
      return
    }
    for (;;) {
      if (this.child !== child) return
      const newline = this.stdoutBuffer.indexOf('\n')
      if (newline < 0) return
      const line = this.stdoutBuffer.slice(0, newline).replace(/\r$/u, '')
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1)
      if (Buffer.byteLength(line, 'utf8') > SKY_OCR_MAX_WORKER_STDOUT_BYTES) {
        this.overflowFailure()
        return
      }
      if (!line.trim()) continue
      this.onStdoutLine(child, line)
    }
  }

  private onStdoutLine(child: ChildProcess, line: string): void {
    if (this.child !== child) return
    let parsed: unknown
    try {
      parsed = JSON.parse(line) as unknown
    } catch (error) {
      this.protocolFailure(`OCR worker emitted invalid JSON: ${errorMessage(error)}`)
      return
    }
    if (!isRecord(parsed)) {
      this.protocolFailure('OCR worker emitted a non-object protocol line')
      return
    }
    if (!this.childReady) {
      if (parsed.ready === true && parsed.ok === true && parsed.protocol === PERSISTENT_PROTOCOL_VERSION) {
        this.childReady = true
        if (this.active === null) {
          this.protocolFailure('OCR worker became ready without an active request')
          return
        }
        this.sendTask(this.active)
        return
      }
      const task = this.active
      this.active = null
      const stderr = this.stderrTail.trim()
      this.discardChild(true)
      if (task !== null) {
        if (parsed.ok === false && typeof parsed.code === 'string' && parsed.code.trim()) {
          const message = typeof parsed.message === 'string' && parsed.message.trim()
            ? parsed.message.trim()
            : 'OCR worker failed before becoming ready'
          const code = parsed.code.trim().slice(0, 80)
          this.finishTask(task, {
            stdout: JSON.stringify({ ok: false, code, message }),
            stderr, code: 0, timedOut: false,
          })
        } else {
          this.finishTask(task, {
            stdout: '', stderr: `OCR worker sent an invalid ready handshake: ${line.slice(0, 200)}${stderr ? `; stderr: ${stderr}` : ''}`,
            code: 0, timedOut: false,
          })
        }
      }
      this.pump()
      return
    }
    const task = this.active
    if (task === null) {
      // Unsolicited output while idle: retire this worker instead of letting
      // a stray line be considered for a future request.
      this.discardChild(true)
      return
    }
    if (parsed.id !== task.id) {
      this.protocolFailure(`OCR worker protocol id mismatch: expected ${task.id}, got ${String(parsed.id)}`)
      return
    }
    if (parsed.ok === false) {
      this.active = null
      this.finishTask(task, { stdout: line, stderr: '', code: 0, timedOut: false })
      this.pump()
      return
    }
    if (parsed.ok !== true) {
      this.protocolFailure('OCR worker response is missing boolean ok')
      return
    }
    if (typeof parseWorkerImage(parsed) === 'string') {
      this.active = null
      this.discardChild(true)
      // Hand the offending line to the normal strict parser so the caller
      // receives the existing OCR_PROTOCOL_ERROR receipt, then restart next.
      this.finishTask(task, { stdout: line, stderr: '', code: 0, timedOut: false })
      this.pump()
      return
    }
    this.active = null
    this.finishTask(task, { stdout: line, stderr: '', code: 0, timedOut: false })
    this.pump()
  }

  private pump(): void {
    if (this.disposed) return
    if (this.active !== null) return
    if (this.queue.length === 0) {
      this.scheduleIdle()
      return
    }
    this.clearIdleTimer()
    if (this.child !== null && this.childReady) {
      const task = this.queue.shift()!
      if (performance.now() >= task.deadline) {
        this.finishTask(task, this.timeoutResult())
        this.pump()
        return
      }
      this.active = task
      task.state = 'active'
      this.sendTask(task)
      return
    }
    if (this.child !== null) return // Starting; the active task's own timer bounds startup.
    const task = this.queue.shift()!
    if (performance.now() >= task.deadline) {
      this.finishTask(task, this.timeoutResult())
      this.pump()
      return
    }
    this.active = task
    task.state = 'active'
    this.startChild()
  }

  forceKillSync(): void {
    this.disposed = true
    this.clearIdleTimer()
    const queued = this.queue.splice(0)
    const active = this.active
    this.active = null
    for (const task of [...queued, ...(active === null ? [] : [active])]) {
      task.state = 'done'
      if (task.timer !== null) clearTimeout(task.timer)
      task.timer = null
    }
    const child = this.child
    this.child = null
    this.childReady = false
    this.stdoutBuffer = ''
    if (child !== null) {
      try { child.kill() } catch {}
    }
  }

  async shutdown(graceMs: number): Promise<void> {
    this.disposed = true
    this.clearIdleTimer()
    const queued = this.queue.splice(0)
    const active = this.active
    this.active = null
    for (const task of [...queued, ...(active === null ? [] : [active])]) {
      this.finishTask(task, { stdout: '', stderr: 'OCR worker client is shut down', code: 0, timedOut: false })
    }
    const child = this.child
    this.child = null
    this.childReady = false
    this.stdoutBuffer = ''
    if (child === null) return
    setChildReferenced(child, false)
    // Use referenced timers while awaiting shutdown: the child and its pipes
    // were unref'ed for idle lifetime, so an unref'ed fallback could let Node
    // leave an awaited top-level shutdown unsettled. Both timers are bounded
    // and cleared on 'close'; shutdown always resolves promptly.
    await new Promise<void>(resolveClose => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolveClose()
        return
      }
      let done = false
      const finish = (): void => {
        if (done) return
        done = true
        clearTimeout(killTimer)
        clearTimeout(limitTimer)
        resolveClose()
      }
      child.once('close', finish)
      try { child.stdin?.end() } catch {}
      if (graceMs <= 0) {
        try { child.kill() } catch {}
      }
      const killTimer = setTimeout(() => { try { child.kill() } catch {} }, Math.max(0, graceMs))
      const limitTimer = setTimeout(finish, Math.min(1_000, Math.max(100, graceMs + 100)))
    })
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill() } catch {}
    }
  }
}

function parseWorkerIdleTtl(value: unknown): number | null {
  if (value === undefined) return SKY_OCR_WORKER_IDLE_TTL_MS
  if (typeof value !== 'number' || !Number.isInteger(value)) return null
  if (value < 1 || value > SKY_OCR_WORKER_MAX_IDLE_TTL_MS) return null
  return value
}

function submitPersistentWorker(
  runtime: RuntimeConfig,
  source: PersistentWorkerSource,
  timeoutMs: number,
  idleTtlMs: number,
): Promise<SkyOcrWorkerResult> {
  const key = `${runtime.python}\0${runtime.depsDir}\0${runtime.workerPath}\0${runtime.cwd}\0${idleTtlMs}`
  let client = persistentClients.get(key)
  if (client === undefined) {
    client = new PersistentOcrClient(runtime, idleTtlMs)
    persistentClients.set(key, client)
  }
  return client.submit(source, timeoutMs)
}

export interface SkyOcrWorkerShutdownOptions {
  /** Grace period to let stdin EOF stop the worker before kill; default 500 ms. */
  readonly graceMs?: number
}

/**
 * Stop every resident OCR worker owned by this module. Safe to call when no
 * worker exists. Tests and diagnostics should await this before exit; the
 * module also registers exit/uncaughtExceptionMonitor cleanup hooks.
 */
export async function shutdownSkyOcrWorker(options: SkyOcrWorkerShutdownOptions = {}): Promise<void> {
  const rawGrace = options.graceMs
  const graceMs = typeof rawGrace === 'number' && Number.isFinite(rawGrace)
    ? Math.max(0, Math.min(5_000, Math.round(rawGrace)))
    : SKY_OCR_WORKER_SHUTDOWN_GRACE_MS
  const clients = [...persistentClients.values()]
  persistentClients.clear()
  // Snapshot only the children owned by the clients being retired. A new
  // request may legitimately start a fresh worker while this shutdown awaits
  // old process close; that new child must never be killed by this call.
  const retiringChildren = [...liveWorkerChildren]
  await Promise.all(clients.map(client => client.shutdown(graceMs)))
  // Detached children from timeouts/idle retirement may still be closing.
  const deadline = performance.now() + Math.min(300, Math.max(80, graceMs + 80))
  const stillRetiring = (): ChildProcess[] => retiringChildren.filter(child => liveWorkerChildren.has(child))
  while (stillRetiring().length > 0 && performance.now() < deadline) {
    await delay(20)
  }
  const leftover = stillRetiring()
  if (leftover.length > 0) {
    for (const child of leftover) {
      try { child.kill() } catch {}
    }
    await delay(40)
  }
}

async function runWorkerBounded(
  runner: SkyOcrWorkerRunner,
  request: SkyOcrWorkerRequest,
): Promise<{ readonly kind: 'result'; readonly result: SkyOcrWorkerResult } | { readonly kind: 'timeout' } | { readonly kind: 'error'; readonly error: unknown }> {
  let timer: ReturnType<typeof setTimeout> | undefined
  type RaceOutcome =
    | { readonly kind: 'result'; readonly result: SkyOcrWorkerResult }
    | { readonly kind: 'timeout' }
    | { readonly kind: 'error'; readonly error: unknown }
  const timeout = new Promise<RaceOutcome>(resolveTimeout => {
    timer = setTimeout(() => resolveTimeout({ kind: 'timeout' }), request.timeoutMs)
  })
  const operation: Promise<RaceOutcome> = Promise.resolve()
    .then(() => runner(request))
    .then(
      result => ({ kind: 'result' as const, result }),
      error => ({ kind: 'error' as const, error }),
    )
  try {
    return await Promise.race([operation, timeout])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/**
 * Locate the best OCR text candidate for a query in an existing PNG or a
 * freshly captured screen rectangle. Always resolves to a typed receipt.
 */
export async function executeSkyOcr(
  raw: unknown,
  deps: SkyOcrDeps = {},
): Promise<SkyOcrReceipt> {
  const started = performance.now()
  const env = deps.env ?? process.env
  const cwd = deps.cwd ?? process.cwd()
  const defaultThreshold = parseThreshold(deps.threshold ?? SKY_OCR_DEFAULT_THRESHOLD) ?? SKY_OCR_DEFAULT_THRESHOLD
  let activeThreshold = defaultThreshold
  let activeQuery: string | null = null
  let activeSource: SkyOcrSource | null = null
  let activeCoordinates: SkyOcrCoordinates | null = null

  const fail = (
    status: SkyOcrFailureStatus,
    code: string,
    message: string,
    extras: FailureExtras = {},
  ): SkyOcrFailure => ({
    ok: false,
    version: SKY_OCR_VERSION,
    status,
    code,
    message: shortWorkerText(message),
    query: extras.query !== undefined ? extras.query : activeQuery,
    threshold: extras.threshold !== undefined ? extras.threshold : activeThreshold,
    source: extras.source !== undefined ? extras.source : activeSource,
    coordinates: extras.coordinates !== undefined ? extras.coordinates : activeCoordinates,
    best: null,
    candidates: extras.candidates ?? [],
    ocrCount: extras.ocrCount ?? 0,
    metrics: {
      durationMs: elapsedMs(started),
      captureMs: extras.captureMs ?? null,
      ocrMs: extras.ocrMs ?? null,
      loadMs: extras.loadMs ?? null,
      ...(extras.cacheHit === true ? { cacheHit: true } : {}),
    },
  })

  try {
    if (!isRecord(raw)) {
      return fail('invalid', 'INVALID_OCR_QUERY', 'OCR input must be an object with a non-empty query string')
    }
    const queryInput = raw.query
    if (typeof queryInput !== 'string') {
      return fail('invalid', 'INVALID_OCR_QUERY', 'query must be a non-empty string')
    }
    const query = queryInput.trim()
    activeQuery = query || null
    if (!query || [...query].length > SKY_OCR_MAX_QUERY_CHARS) {
      return fail('invalid', 'INVALID_OCR_QUERY', `query must be 1..${SKY_OCR_MAX_QUERY_CHARS} characters`)
    }
    const queryNormalized = normalizeSkyOcrText(query)
    if (!queryNormalized) {
      return fail('invalid', 'INVALID_OCR_QUERY', 'query must contain at least one Unicode letter or digit')
    }

    const thresholdRaw = raw.threshold !== undefined ? raw.threshold : deps.threshold
    if (thresholdRaw !== undefined) {
      const parsedThreshold = parseThreshold(thresholdRaw)
      if (parsedThreshold === null) {
        return fail('invalid', 'INVALID_OCR_THRESHOLD', 'threshold must be a finite number in 0..1')
      }
      activeThreshold = parsedThreshold
    }
    const timeoutRaw = raw.timeoutMs !== undefined ? raw.timeoutMs : deps.timeoutMs
    const timeoutMs = timeoutRaw === undefined ? SKY_OCR_DEFAULT_TIMEOUT_MS : parseTimeout(timeoutRaw)
    if (timeoutMs === null) {
      return fail('invalid', 'INVALID_OCR_TIMEOUT', `timeoutMs must be an integer in ${SKY_OCR_MIN_TIMEOUT_MS}..${SKY_OCR_MAX_TIMEOUT_MS}`)
    }
    const candidatesRaw = raw.maxCandidates !== undefined ? raw.maxCandidates : deps.maxCandidates
    const maxCandidates = candidatesRaw === undefined ? SKY_OCR_DEFAULT_MAX_CANDIDATES : parseMaxCandidates(candidatesRaw)
    if (maxCandidates === null) {
      return fail('invalid', 'INVALID_OCR_CANDIDATES', `maxCandidates must be an integer in 1..${SKY_OCR_MAX_CANDIDATES}`)
    }
    const workerIdleTtlMs = parseWorkerIdleTtl(deps.workerIdleTtlMs)
    if (workerIdleTtlMs === null) {
      return fail('invalid', 'INVALID_OCR_WORKER_TTL', `workerIdleTtlMs must be an integer in 1..${SKY_OCR_WORKER_MAX_IDLE_TTL_MS}`)
    }

    let bounds: SkyOcrBounds | null = null
    if (raw.bounds !== undefined) {
      bounds = parseBounds(raw.bounds)
      if (bounds === null) {
        return fail('invalid', 'INVALID_OCR_BOUNDS', 'bounds must be {x,y,width,height} with finite coordinates, positive integer width/height, and a bounded capture area')
      }
    }
    let imagePath: string | null = null
    if (raw.imagePath !== undefined) {
      if (typeof raw.imagePath !== 'string' || !raw.imagePath.trim()) {
        return fail('invalid', 'INVALID_OCR_IMAGE_PATH', 'imagePath must be a non-empty string when supplied')
      }
      imagePath = resolvePath(cwd, raw.imagePath.trim())
    }
    if (imagePath === null && bounds === null) {
      return fail('invalid', 'OCR_SOURCE_REQUIRED', 'provide either imagePath or bounds {x,y,width,height} for a screen capture')
    }
    const source: SkyOcrSource = imagePath !== null ? 'image' : 'screen'
    activeSource = source

    const customRunner = deps.runWorker !== undefined
    const runtime = resolveRuntime(deps, env, cwd, customRunner)
    if (!runtime.ok) {
      return fail('unavailable', runtime.code, runtime.message, { source })
    }
    if (!customRunner) {
      let cwdIsDirectory = false
      try { cwdIsDirectory = statSync(cwd).isDirectory() } catch { cwdIsDirectory = false }
      if (!cwdIsDirectory) {
        return fail('invalid', 'OCR_WORKING_DIRECTORY_MISSING', `Working directory does not exist: ${cwd}`, { source })
      }
    }
    if (imagePath !== null && !customRunner) {
      let isFile = false
      try { isFile = statSync(imagePath).isFile() } catch { isFile = false }
      if (!isFile) {
        return fail('invalid', 'OCR_IMAGE_NOT_FOUND', `OCR image does not exist or is not a regular file: ${imagePath}`, { source, threshold: activeThreshold })
      }
    }

    let cacheKey: string | null = null
    let cacheSignature: string | null = null
    if (!customRunner && imagePath !== null) {
      try {
        const file = statSync(imagePath)
        if (file.isFile()) {
          cacheKey = `${runtime.runtime.python}\0${runtime.runtime.depsDir}\0${runtime.runtime.workerPath}\0${imagePath}`
          cacheSignature = `${file.size}:${file.mtimeMs}:${file.ctimeMs}`
          const cached = skyOcrImageCache.get(cacheKey)
          if (cached !== undefined && cached.signature === cacheSignature) {
            // Refresh LRU position without storing any new OCR data.
            skyOcrImageCache.delete(cacheKey)
            skyOcrImageCache.set(cacheKey, cached)
          }
        }
      } catch { /* normal file validation below reports the typed error */ }
    }
    let rawImage: RawWorkerImage | null = cacheKey !== null && skyOcrImageCache.get(cacheKey)?.signature === cacheSignature
      ? skyOcrImageCache.get(cacheKey)!.image
      : null
    const cacheHit = rawImage !== null
    if (rawImage === null) {
    const args: string[] = [
      '-I', '-X', 'utf8', '-u',
      runtime.runtime.workerPath,
      '--deps', runtime.runtime.depsDir,
    ]
    if (imagePath !== null) args.push('--image', imagePath)
    else if (bounds !== null) args.push('--bounds', `${bounds.x},${bounds.y},${bounds.width},${bounds.height}`)
    args.push('--max-detections', String(SKY_OCR_MAX_WORKER_DETECTIONS))
    const request: SkyOcrWorkerRequest = {
      python: runtime.runtime.python,
      args,
      cwd: runtime.runtime.cwd,
      env: runtime.runtime.env,
      timeoutMs,
    }
    const persistentEnabled = !customRunner
      && deps.persistentWorker !== false
      && env[SKY_OCR_ENV_WORKER_MODE]?.trim().toLowerCase() !== 'one-shot'
    let result: SkyOcrWorkerResult
    if (persistentEnabled) {
      const persistentSource: PersistentWorkerSource = imagePath !== null
        ? { image: imagePath, maxDetections: SKY_OCR_MAX_WORKER_DETECTIONS }
        : {
            bounds: [bounds!.x, bounds!.y, bounds!.width, bounds!.height],
            maxDetections: SKY_OCR_MAX_WORKER_DETECTIONS,
          }
      result = await submitPersistentWorker(runtime.runtime, persistentSource, timeoutMs, workerIdleTtlMs)
    } else {
      const runner = deps.runWorker ?? defaultRunWorker
      const outcome = await runWorkerBounded(runner, request)
      if (outcome.kind === 'timeout') {
        return fail('timeout', 'OCR_TIMEOUT', `OCR worker exceeded its ${timeoutMs} ms deadline`, { source })
      }
      if (outcome.kind === 'error') {
        return fail('failed', 'OCR_WORKER_START_FAILED', `OCR worker runner failed: ${errorMessage(outcome.error)}`, { source })
      }
      result = outcome.result
    }
    if (!isRecord(result) || typeof result.stdout !== 'string' || typeof result.stderr !== 'string' || typeof result.timedOut !== 'boolean') {
      return fail('failed', 'OCR_PROTOCOL_ERROR', 'OCR worker runner returned a malformed transport result', { source })
    }
    if (result.overflowed === true) {
      return fail('failed', 'OCR_OUTPUT_LIMIT', 'OCR worker output exceeded the size limit', { source })
    }
    if (result.spawnError !== undefined) {
      const code = result.spawnError.code
      if (code === 'ENOENT' || code === 'ENOTFOUND') {
        return fail('unavailable', 'OCR_PYTHON_NOT_FOUND', `OCR Python could not be started: ${result.spawnError.message}`, { source })
      }
      return fail('failed', 'OCR_WORKER_START_FAILED', `OCR worker could not be started: ${result.spawnError.message}`, { source })
    }
    if (result.timedOut) {
      return fail('timeout', 'OCR_TIMEOUT', `OCR worker exceeded its ${timeoutMs} ms deadline`, { source })
    }
    const decoded = decodeJsonLine(result.stdout)
    if (!decoded.ok) {
      const empty = !result.stdout.trim()
      const detail = empty && result.stderr.trim() ? shortWorkerText(result.stderr) : decoded.message
      const code = result.code !== null && result.code !== 0 ? 'OCR_WORKER_EXIT' : 'OCR_PROTOCOL_ERROR'
      return fail('failed', code, empty ? `OCR worker produced no JSON${result.code !== null ? ` (exit ${result.code})` : ''}: ${detail}` : decoded.message, { source })
    }
    const parsed = decoded.value
    if (!isRecord(parsed)) {
      return fail('failed', 'OCR_PROTOCOL_ERROR', 'OCR worker returned a non-object JSON payload', { source })
    }
    if (parsed.ok === false) {
      const workerCode = typeof parsed.code === 'string' && parsed.code.trim() ? parsed.code.trim().slice(0, 80) : 'OCR_WORKER_ERROR'
      const workerMessage = typeof parsed.message === 'string' && parsed.message.trim()
        ? parsed.message.trim()
        : 'OCR worker reported an unspecified failure'
      if (workerCode === 'OCR_DEPENDENCY_MISSING' || workerCode === 'OCR_PYTHON_NOT_FOUND') {
        return fail('unavailable', workerCode, workerMessage, { source })
      }
      if (workerCode === 'OCR_TIMEOUT') {
        return fail('timeout', workerCode, workerMessage, { source })
      }
      if (workerCode === 'OCR_IMAGE_UNREADABLE' || workerCode === 'OCR_INVALID_REQUEST') {
        return fail('invalid', workerCode, workerMessage, { source })
      }
      return fail('failed', workerCode, workerMessage, { source })
    }
    if (result.code !== 0) {
      return fail('failed', 'OCR_WORKER_EXIT', `OCR worker exited with code ${String(result.code)}${result.stderr.trim() ? `: ${shortWorkerText(result.stderr)}` : ''}`, { source })
    }
    const parsedImage = parseWorkerImage(parsed)
    if (typeof parsedImage === 'string') {
      return fail('failed', 'OCR_PROTOCOL_ERROR', `OCR worker payload is malformed: ${parsedImage}`, { source })
    }
    rawImage = parsedImage
    if (cacheKey !== null && cacheSignature !== null) {
      skyOcrImageCache.delete(cacheKey)
      skyOcrImageCache.set(cacheKey, { signature: cacheSignature, image: rawImage })
      while (skyOcrImageCache.size > SKY_OCR_IMAGE_CACHE_LIMIT) {
        const oldest = skyOcrImageCache.keys().next().value
        if (oldest === undefined) break
        skyOcrImageCache.delete(oldest)
      }
    }
    }
    const coordinateBounds: SkyOcrBounds = bounds ?? {
      x: 0, y: 0, width: rawImage.width, height: rawImage.height,
    }
    const coordinateSpace: 'screen' | 'image' = bounds !== null ? 'screen' : 'image'
    const { candidates, coordinates } = rankCandidates(
      rawImage, queryNormalized, coordinateBounds, coordinateSpace, maxCandidates,
    )
    activeCoordinates = coordinates
    const metricsBase: FailureExtras = {
      source, coordinates, ocrCount: rawImage.detections.length,
      captureMs: cacheHit ? null : rawImage.captureMs, ocrMs: cacheHit ? 0 : rawImage.ocrMs, loadMs: cacheHit ? 0 : rawImage.loadMs,
      ...(cacheHit ? { cacheHit: true } : {}),
    }
    const top = candidates[0]
    if (top === undefined || top.similarity < activeThreshold) {
      return fail(
        'not_found',
        'OCR_NO_MATCH',
        `No OCR text matched the query at similarity >= ${activeThreshold}`,
        { ...metricsBase, candidates },
      )
    }
    return {
      ok: true,
      version: SKY_OCR_VERSION,
      status: 'ok',
      query,
      threshold: activeThreshold,
      source,
      coordinates,
      best: top,
      candidates,
      ocrCount: rawImage.detections.length,
      metrics: {
        durationMs: elapsedMs(started),
        captureMs: cacheHit ? null : rawImage.captureMs,
        ocrMs: cacheHit ? 0 : rawImage.ocrMs,
        loadMs: cacheHit ? 0 : rawImage.loadMs,
        ...(cacheHit ? { cacheHit: true } : {}),
      },
    }
  } catch (error) {
    return fail('failed', 'OCR_INTERNAL_ERROR', `OCR localization failed unexpectedly: ${errorMessage(error)}`)
  }
}
