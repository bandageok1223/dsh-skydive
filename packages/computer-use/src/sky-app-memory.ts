/**
 * Cross-session memory for verified UI control locations and their safe,
 * semantic action recipes.
 *
 * Design invariants:
 *  - A record is only persisted after an explicit `verified: true` and at
 *    least one structured, matched verification evidence item.
 *  - Only generic control semantics are stored. Text the user typed, message
 *    bodies, clipboard payloads and free-form evidence notes are never part of
 *    the schema and are rejected at runtime.
 *  - Rectangles are pixel rectangles local to the main window or to one popup
 *    class. `areaBounds` records that coordinate space's screen origin and
 *    dimensions; `relativeRect` is normalized independently for main and popup.
 *  - Version, executable, window class, DPI, locale, theme and area kind/class
 *    are hard identity checks. Small window-size changes may be projected via
 *    `relativeRect`, within a configurable tolerance, and are reported as
 *    `scaled`. Larger changes and hard identity changes return `mismatch` with
 *    no resolved rectangle.
 *  - Persistence is synchronous, JSON only, and atomic (same-directory temp
 *    file + rename). Corrupt files are copied to a `.corrupt-*` backup before a
 *    clean store replaces them.
 */
import * as nodeFs from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

export const SKY_APP_MEMORY_SCHEMA_VERSION = 1 as const
export const DEFAULT_SKY_APP_MEMORY_FILE = 'sky-app-memory.json'
export const DEFAULT_SKY_APP_MEMORY_CAPACITY = 256
export const DEFAULT_SKY_APP_MEMORY_TTL = 30 * 24 * 60 * 60 * 1000
export const DEFAULT_SKY_APP_MEMORY_MAX_TTL = 365 * 24 * 60 * 60 * 1000
export const DEFAULT_SKY_APP_MEMORY_MAX_FILE_BYTES = 4 * 1024 * 1024
/** Maximum per-axis relative size change that may still be projected. */
export const DEFAULT_SKY_APP_MEMORY_SIZE_TOLERANCE = 0.15

const RELATIVE_RECT_EPSILON = 0.0015
const NUMBER_EPSILON = 1e-12

const FORBIDDEN_CONTENT_KEYS = new Set([
  'text', 'texts', 'content', 'contents', 'message', 'messages', 'usermessage', 'usermessages',
  'usertext', 'typedtext', 'body', 'transcript', 'value', 'values', 'input', 'payload', 'secret',
  'secrets', 'password', 'passwords', 'clipboard', 'rawtext', 'readback', 'note', 'notes',
])

export type SkyKeyModifier = 'ctrl' | 'alt' | 'shift' | 'win' | 'meta'
export type SkyMouseButton = 'left' | 'right' | 'middle'
const KEY_MODIFIERS: readonly SkyKeyModifier[] = ['ctrl', 'alt', 'shift', 'win', 'meta']
const MOUSE_BUTTONS: readonly SkyMouseButton[] = ['left', 'right', 'middle']

export interface SkyClickRecipe {
  readonly kind: 'click'
  readonly button?: SkyMouseButton
  readonly clickCount?: number
  readonly modifiers?: readonly SkyKeyModifier[]
}

export interface SkyPressKeyRecipe {
  readonly kind: 'pressKey'
  /** A single key or key chord name such as `Enter` or `Ctrl+S`. Never user text. */
  readonly key: string
  readonly modifiers?: readonly SkyKeyModifier[]
}

export interface SkyTypeRecipe {
  readonly kind: 'type'
  /**
   * How to inject the caller's ephemeral input. The input itself is supplied
   * at execution time and deliberately has no field in a remembered recipe.
   */
  readonly strategy?: 'type' | 'paste'
}

export type SkyActionRecipe = SkyClickRecipe | SkyPressKeyRecipe | SkyTypeRecipe

export type SkyVerificationEvidenceKind =
  | 'window-observed'
  | 'control-observed'
  | 'text-readback'
  | 'action-effect-observed'

/** Structured proof only; no observed text or free-form notes are accepted. */
export interface SkyVerificationEvidence {
  readonly kind: SkyVerificationEvidenceKind
  readonly matched: true
}

const EVIDENCE_KINDS: readonly SkyVerificationEvidenceKind[] = [
  'window-observed', 'control-observed', 'text-readback', 'action-effect-observed',
]

export interface SkyAppFingerprint {
  readonly exe: string
  readonly version: string
  readonly windowClass: string
  /** Effective screen DPI (for example 96, 120, 144). */
  readonly dpi: number
  readonly locale: string
  readonly theme: string
  readonly mainWindowWidth: number
  readonly mainWindowHeight: number
}

/** Generic UI semantics, never a document title, user message or typed value. */
export interface SkySemanticTarget {
  readonly label?: string
  readonly role?: string
}

export type SkyMemoryArea =
  | { readonly kind: 'main' }
  | { readonly kind: 'popup'; readonly windowClass: string }

export interface SkyPixelRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface SkyRelativeRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface SkyMemoryGeometry {
  /** Optional area tag; when supplied it must match the record/query area. */
  readonly area?: SkyMemoryArea
  /** Screen-pixel bounds of the owning coordinate space (main window or popup). */
  readonly bounds: SkyPixelRect
}

export interface SkyAppMemoryEntry {
  readonly key: string
  readonly app: SkyAppFingerprint
  readonly target: SkySemanticTarget
  readonly area: SkyMemoryArea
  /** Owning coordinate space in screen pixels when last verified. */
  readonly areaBounds: SkyPixelRect
  /** Verified pixel rectangle in the owning area's local coordinates. */
  readonly rect: SkyPixelRect
  /** `rect` normalized by `areaBounds.width` / `areaBounds.height`. */
  readonly relativeRect: SkyRelativeRect
  readonly recipe: SkyActionRecipe
  readonly evidence: readonly SkyVerificationEvidence[]
  readonly successCount: number
  readonly createdAt: number
  readonly lastVerifiedAt: number
  readonly lastUsedAt: number
  /** Time-to-live in milliseconds, measured from `lastVerifiedAt`. */
  readonly ttl: number
}

export interface SkyAppMemoryRecordInput {
  readonly key: string
  readonly app: SkyAppFingerprint
  readonly target: SkySemanticTarget
  readonly area: SkyMemoryArea
  /** Required for popup areas. For a main area it defaults to origin 0,0 and fingerprint size. */
  readonly geometry?: SkyMemoryGeometry
  readonly rect: SkyPixelRect
  /** Optional; when omitted it is computed. If supplied it must agree with `rect` and bounds. */
  readonly relativeRect?: SkyRelativeRect
  readonly recipe: SkyActionRecipe
  readonly verified: true
  readonly evidence: readonly SkyVerificationEvidence[]
  /** Milliseconds. Defaults to the store's `defaultTtl`; bounded by `maxTtl`. */
  readonly ttl?: number
}

export interface SkyAppMemoryQueryGeometry {
  /** Omitted means the main coordinate space. */
  readonly area?: SkyMemoryArea
  readonly bounds: SkyPixelRect
}

export type SkyAppMemoryMatchStatus = 'exact' | 'translated' | 'scaled' | 'mismatch'

export type SkyAppMemoryReason =
  | 'INVALID_QUERY'
  | 'NO_CANDIDATE'
  | 'EXE_MISMATCH'
  | 'VERSION_MISMATCH'
  | 'WINDOW_CLASS_MISMATCH'
  | 'DPI_MISMATCH'
  | 'LOCALE_MISMATCH'
  | 'THEME_MISMATCH'
  | 'MAIN_WINDOW_SIZE_OUT_OF_TOLERANCE'
  | 'POPUP_SIZE_OUT_OF_TOLERANCE'
  | 'GEOMETRY_INCONSISTENT'

export interface SkyAppMemoryQueryResult {
  readonly status: SkyAppMemoryMatchStatus
  /** Closest semantic/area candidate; a degraded candidate on `mismatch` has no resolved pixels. */
  readonly best: SkyAppMemoryEntry | null
  readonly confidence: number
  /** Screen-pixel rectangle in the query's current coordinate space; null on mismatch. */
  readonly resolvedRect: SkyPixelRect | null
  /** Normalized rectangle for manual inspection; null on mismatch. */
  readonly relativeRect: SkyRelativeRect | null
  readonly reusable: boolean
  readonly reasons: readonly SkyAppMemoryReason[]
}

export type SkyAppMemoryLoadStatus = 'missing' | 'loaded' | 'recovered'

export interface SkyAppMemoryLoadReport {
  readonly status: SkyAppMemoryLoadStatus
  readonly path: string
  readonly entries: number
  readonly expiredRemoved: number
  readonly evictedForCapacity: number
  readonly backupPath?: string
  readonly reason?: string
}

/** Minimal synchronous filesystem surface; injectable for tests or alternate hosts. */
export interface SkyAppMemoryFs {
  mkdirSync(path: string, options: { recursive: true }): void
  readFileSync(path: string, encoding: 'utf8'): string
  writeFileSync(path: string, data: string, options: { encoding: 'utf8'; mode?: number }): void
  renameSync(oldPath: string, newPath: string): void
  copyFileSync(source: string, destination: string): void
  rmSync(path: string, options: { force: true }): void
  existsSync(path: string): boolean
}

export interface SkyAppMemoryStoreOptions {
  /** Directory containing the JSON store. Defaults to DSH_SKYDIVE_APP_MEMORY_DIR or ~/.dsh/dsh-skydive/app-memory. */
  readonly rootDir?: string
  readonly fileName?: string
  readonly fs?: Partial<SkyAppMemoryFs>
  readonly now?: () => number
  /** Maximum number of live entries; least-recently-used entries are evicted first. */
  readonly capacity?: number
  readonly defaultTtl?: number
  readonly maxTtl?: number
  /** Per-axis relative width/height tolerance for `scaled` matches. Defaults to 0.15. */
  readonly sizeToleranceRatio?: number
  readonly maxFileBytes?: number
}

export type SkyAppMemoryErrorCode =
  | 'INVALID_OPTIONS'
  | 'INVALID_RECORD'
  | 'VERIFICATION_REQUIRED'
  | 'FORBIDDEN_CONTENT'
  | 'STORE_READ_FAILED'
  | 'STORE_WRITE_FAILED'
  | 'CORRUPT_BACKUP_FAILED'

export class SkyAppMemoryError extends Error {
  readonly code: SkyAppMemoryErrorCode

  constructor(code: SkyAppMemoryErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'SkyAppMemoryError'
    this.code = code
  }
}

const DEFAULT_FS: SkyAppMemoryFs = {
  mkdirSync: (path, options) => { nodeFs.mkdirSync(path, options) },
  readFileSync: (path, encoding) => nodeFs.readFileSync(path, encoding),
  writeFileSync: (path, data, options) => { nodeFs.writeFileSync(path, data, options) },
  renameSync: (oldPath, newPath) => { nodeFs.renameSync(oldPath, newPath) },
  copyFileSync: (source, destination) => { nodeFs.copyFileSync(source, destination) },
  rmSync: (path, options) => { nodeFs.rmSync(path, options) },
  existsSync: path => nodeFs.existsSync(path),
}

const RECORD_INPUT_KEYS = new Set([
  'key', 'app', 'target', 'area', 'geometry', 'rect', 'relativeRect', 'recipe', 'verified', 'evidence', 'ttl',
])
const FINGERPRINT_KEYS = new Set([
  'exe', 'version', 'windowClass', 'dpi', 'locale', 'theme', 'mainWindowWidth', 'mainWindowHeight',
])
const TARGET_KEYS = new Set(['label', 'role'])
const PIXEL_RECT_KEYS = new Set(['x', 'y', 'width', 'height'])
const RELATIVE_RECT_KEYS = new Set(['x', 'y', 'width', 'height'])
const GEOMETRY_KEYS = new Set(['area', 'bounds'])
const ENTRY_KEYS = new Set([
  'key', 'app', 'target', 'area', 'areaBounds', 'rect', 'relativeRect', 'recipe', 'evidence',
  'successCount', 'createdAt', 'lastVerifiedAt', 'lastUsedAt', 'ttl',
])
const CLICK_RECIPE_KEYS = new Set(['kind', 'button', 'clickCount', 'modifiers'])
const PRESS_KEY_RECIPE_KEYS = new Set(['kind', 'key', 'modifiers'])
const TYPE_RECIPE_KEYS = new Set(['kind', 'strategy'])
const EVIDENCE_KEYS = new Set(['kind', 'matched'])

function fail(code: SkyAppMemoryErrorCode, message: string): never {
  throw new SkyAppMemoryError(code, message)
}

function invalid(message: string): never {
  return fail('INVALID_RECORD', message)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function objectAt(value: unknown, what: string): Record<string, unknown> {
  if (!isPlainObject(value)) invalid(`${what} must be an object`)
  return value
}

function checkForbiddenKeys(object: Record<string, unknown>, what: string): void {
  for (const key of Object.keys(object)) {
    if (FORBIDDEN_CONTENT_KEYS.has(key.toLowerCase())) {
      fail('FORBIDDEN_CONTENT', `${what}.${key} is not allowed: remembered controls never contain user text or message content`)
    }
  }
}

function assertKeys(object: Record<string, unknown>, allowed: ReadonlySet<string>, what: string): void {
  checkForbiddenKeys(object, what)
  for (const key of Object.keys(object)) {
    if (!allowed.has(key)) invalid(`${what} has unknown field ${JSON.stringify(key)}`)
  }
}

function requiredString(value: unknown, what: string, maxLength: number): string {
  if (typeof value !== 'string') invalid(`${what} must be a string`)
  const trimmed = value.trim()
  if (trimmed.length === 0) invalid(`${what} must not be empty`)
  if (trimmed.length > maxLength) invalid(`${what} exceeds ${maxLength} characters`)
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) invalid(`${what} contains control characters`)
  return trimmed
}

function finiteNumber(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) invalid(`${what} must be a finite number`)
  return value
}

function positiveInteger(value: unknown, what: string, max = 10_000_000): number {
  const number = finiteNumber(value, what)
  if (!Number.isInteger(number) || number < 1 || number > max) invalid(`${what} must be an integer from 1 to ${max}`)
  return number
}

function nonNegativeInteger(value: unknown, what: string): number {
  const number = finiteNumber(value, what)
  if (!Number.isInteger(number) || number < 0 || number > Number.MAX_SAFE_INTEGER) {
    invalid(`${what} must be a non-negative safe integer`)
  }
  return number
}

function normalizeKey(value: unknown): string {
  const key = requiredString(value, 'key', 240)
  if (/\s/.test(key) && key.trim() !== key) invalid('key must be trimmed')
  return key
}

function normalizeFingerprint(value: unknown): SkyAppFingerprint {
  const object = objectAt(value, 'app')
  assertKeys(object, FINGERPRINT_KEYS, 'app')
  const exe = requiredString(object.exe, 'app.exe', 512)
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .toLowerCase()
  const version = requiredString(object.version, 'app.version', 128)
  const windowClass = requiredString(object.windowClass, 'app.windowClass', 160).toLowerCase()
  const dpi = finiteNumber(object.dpi, 'app.dpi')
  if (dpi <= 0 || dpi > 10_000) invalid('app.dpi must be greater than 0 and at most 10000')
  const locale = requiredString(object.locale, 'app.locale', 64).replace(/_/g, '-').toLowerCase()
  const theme = requiredString(object.theme, 'app.theme', 64).toLowerCase()
  return {
    exe,
    version,
    windowClass,
    dpi,
    locale,
    theme,
    mainWindowWidth: positiveInteger(object.mainWindowWidth, 'app.mainWindowWidth'),
    mainWindowHeight: positiveInteger(object.mainWindowHeight, 'app.mainWindowHeight'),
  }
}

function normalizeTarget(value: unknown): SkySemanticTarget {
  const object = objectAt(value, 'target')
  assertKeys(object, TARGET_KEYS, 'target')
  let label: string | undefined
  let role: string | undefined
  if (object.label !== undefined) {
    label = requiredString(object.label, 'target.label', 120).replace(/\s+/g, ' ').toLowerCase()
  }
  if (object.role !== undefined) {
    role = requiredString(object.role, 'target.role', 64).toLowerCase()
  }
  if (label === undefined && role === undefined) invalid('target requires a generic label, role, or both')
  const target: { label?: string; role?: string } = {}
  if (label !== undefined) target.label = label
  if (role !== undefined) target.role = role
  return target
}

function normalizeArea(value: unknown): SkyMemoryArea {
  const object = objectAt(value, 'area')
  if (object.kind === 'main') {
    assertKeys(object, new Set(['kind']), 'area')
    return { kind: 'main' }
  }
  if (object.kind === 'popup') {
    assertKeys(object, new Set(['kind', 'windowClass']), 'area')
    return { kind: 'popup', windowClass: requiredString(object.windowClass, 'area.windowClass', 160).toLowerCase() }
  }
  invalid('area.kind must be "main" or "popup"')
}

function sameArea(left: SkyMemoryArea, right: SkyMemoryArea): boolean {
  if (left.kind !== right.kind) return false
  return left.kind === 'main' || (right.kind === 'popup' && left.windowClass === right.windowClass)
}

function normalizePixelRect(value: unknown, what: string, local: boolean): SkyPixelRect {
  const object = objectAt(value, what)
  assertKeys(object, PIXEL_RECT_KEYS, what)
  const x = finiteNumber(object.x, `${what}.x`)
  const y = finiteNumber(object.y, `${what}.y`)
  const width = positiveInteger(object.width, `${what}.width`)
  const height = positiveInteger(object.height, `${what}.height`)
  if (!Number.isInteger(x) || !Number.isInteger(y)) invalid(`${what}.x and ${what}.y must be integer pixels`)
  if (local && (x < 0 || y < 0)) invalid(`${what} local origin must be non-negative`)
  if (Math.abs(x) > 10_000_000 || Math.abs(y) > 10_000_000) invalid(`${what} origin is out of range`)
  return { x, y, width, height }
}

function normalizeRelativeRect(value: unknown): SkyRelativeRect {
  const object = objectAt(value, 'relativeRect')
  assertKeys(object, RELATIVE_RECT_KEYS, 'relativeRect')
  const x = finiteNumber(object.x, 'relativeRect.x')
  const y = finiteNumber(object.y, 'relativeRect.y')
  const width = finiteNumber(object.width, 'relativeRect.width')
  const height = finiteNumber(object.height, 'relativeRect.height')
  if (x < 0 || y < 0 || width <= 0 || height <= 0) invalid('relativeRect must have non-negative origin and positive size')
  if (x > 1 || y > 1 || width > 1 || height > 1) invalid('relativeRect values must be at most 1')
  if (x + width > 1 + 1e-9 || y + height > 1 + 1e-9) {
    invalid('relativeRect must fit inside the owning area')
  }
  return { x, y, width, height }
}

function sameRelativeRect(left: SkyRelativeRect, right: SkyRelativeRect): boolean {
  return Math.abs(left.x - right.x) <= RELATIVE_RECT_EPSILON
    && Math.abs(left.y - right.y) <= RELATIVE_RECT_EPSILON
    && Math.abs(left.width - right.width) <= RELATIVE_RECT_EPSILON
    && Math.abs(left.height - right.height) <= RELATIVE_RECT_EPSILON
}

function rectInsideBounds(rect: SkyPixelRect, bounds: SkyPixelRect): boolean {
  return rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= bounds.width && rect.y + rect.height <= bounds.height
}

function makeRelativeRect(rect: SkyPixelRect, bounds: SkyPixelRect): SkyRelativeRect {
  return { x: rect.x / bounds.width, y: rect.y / bounds.height, width: rect.width / bounds.width, height: rect.height / bounds.height }
}

function normalizeModifiers(value: unknown, what: string): SkyKeyModifier[] {
  if (!Array.isArray(value)) invalid(`${what} must be an array`)
  if (value.length > KEY_MODIFIERS.length) invalid(`${what} has too many modifiers`)
  const present = new Set<SkyKeyModifier>()
  for (const item of value) {
    if (typeof item !== 'string' || !KEY_MODIFIERS.includes(item as SkyKeyModifier)) invalid(`${what} contains an unsupported modifier`)
    present.add(item as SkyKeyModifier)
  }
  return KEY_MODIFIERS.filter(modifier => present.has(modifier))
}

function normalizeRecipe(value: unknown): SkyActionRecipe {
  const object = objectAt(value, 'recipe')
  checkForbiddenKeys(object, 'recipe')
  if (object.kind === 'click') {
    assertKeys(object, CLICK_RECIPE_KEYS, 'recipe')
    const button = object.button ?? 'left'
    if (typeof button !== 'string' || !MOUSE_BUTTONS.includes(button as SkyMouseButton)) invalid('recipe.button must be left, right, or middle')
    const clickCount = object.clickCount ?? 1
    if (typeof clickCount !== 'number' || !Number.isInteger(clickCount) || clickCount < 1 || clickCount > 3) invalid('recipe.clickCount must be 1, 2, or 3')
    const modifiers = object.modifiers === undefined ? [] : normalizeModifiers(object.modifiers, 'recipe.modifiers')
    return { kind: 'click', button: button as SkyMouseButton, clickCount, modifiers }
  }
  if (object.kind === 'pressKey') {
    assertKeys(object, PRESS_KEY_RECIPE_KEYS, 'recipe')
    const key = requiredString(object.key, 'recipe.key', 64)
    if (/\s/.test(key)) invalid('recipe.key must be a single key/chord token without whitespace')
    const modifiers = object.modifiers === undefined ? [] : normalizeModifiers(object.modifiers, 'recipe.modifiers')
    return { kind: 'pressKey', key, modifiers }
  }
  if (object.kind === 'type') {
    assertKeys(object, TYPE_RECIPE_KEYS, 'recipe')
    const strategy = object.strategy ?? 'type'
    if (strategy !== 'type' && strategy !== 'paste') invalid('recipe.strategy must be "type" or "paste"')
    return { kind: 'type', strategy }
  }
  invalid('recipe.kind must be "pressKey", "click", or "type"')
}

function recipeIdentity(recipe: SkyActionRecipe): string {
  if (recipe.kind === 'click') return JSON.stringify(['click', recipe.button ?? 'left', recipe.clickCount ?? 1, recipe.modifiers ?? []])
  if (recipe.kind === 'pressKey') return JSON.stringify(['pressKey', recipe.key, recipe.modifiers ?? []])
  return JSON.stringify(['type', recipe.strategy ?? 'type'])
}

function normalizeEvidence(value: unknown): SkyVerificationEvidence[] {
  if (!Array.isArray(value)) invalid('evidence must be an array')
  if (value.length === 0) fail('VERIFICATION_REQUIRED', 'record requires at least one matched verification evidence item')
  if (value.length > 16) invalid('evidence has too many items')
  const seen = new Set<SkyVerificationEvidenceKind>()
  const out: SkyVerificationEvidence[] = []
  for (const item of value) {
    const object = objectAt(item, 'evidence item')
    assertKeys(object, EVIDENCE_KEYS, 'evidence item')
    if (typeof object.kind !== 'string' || !EVIDENCE_KINDS.includes(object.kind as SkyVerificationEvidenceKind)) invalid('evidence kind is unsupported')
    if (object.matched !== true) fail('VERIFICATION_REQUIRED', 'verification evidence must be explicitly matched')
    const kind = object.kind as SkyVerificationEvidenceKind
    if (!seen.has(kind)) {
      seen.add(kind)
      out.push({ kind, matched: true })
    }
  }
  return out
}

function normalizeGeometryForRecord(value: unknown, area: SkyMemoryArea, app: SkyAppFingerprint): { bounds: SkyPixelRect } {
  if (value === undefined) {
    if (area.kind === 'popup') invalid('popup records require geometry.bounds for their independent coordinate space')
    return { bounds: { x: 0, y: 0, width: app.mainWindowWidth, height: app.mainWindowHeight } }
  }
  const object = objectAt(value, 'geometry')
  assertKeys(object, GEOMETRY_KEYS, 'geometry')
  if (object.area !== undefined) {
    const geometryArea = normalizeArea(object.area)
    if (!sameArea(geometryArea, area)) invalid('geometry.area must match area')
  }
  const bounds = normalizePixelRect(object.bounds, 'geometry.bounds', false)
  if (area.kind === 'main' && (bounds.width !== app.mainWindowWidth || bounds.height !== app.mainWindowHeight)) {
    invalid('main geometry.bounds size must equal app.mainWindowWidth/mainWindowHeight')
  }
  return { bounds }
}

function normalizeQueryGeometry(value: unknown): { area: SkyMemoryArea; bounds: SkyPixelRect } {
  const object = objectAt(value, 'geometry')
  assertKeys(object, GEOMETRY_KEYS, 'geometry')
  const area = object.area === undefined ? { kind: 'main' as const } : normalizeArea(object.area)
  const bounds = normalizePixelRect(object.bounds, 'geometry.bounds', false)
  return { area, bounds }
}

function sameCountingIdentity(left: SkyAppMemoryEntry, right: SkyAppMemoryEntry): boolean {
  return left.app.exe === right.app.exe
    && left.app.version === right.app.version
    && left.app.windowClass === right.app.windowClass
    && left.app.dpi === right.app.dpi
    && left.app.locale === right.app.locale
    && left.app.theme === right.app.theme
    && left.area.kind === right.area.kind
    && (left.area.kind === 'main' || (right.area.kind === 'popup' && left.area.windowClass === right.area.windowClass))
    && JSON.stringify(left.target) === JSON.stringify(right.target)
    && recipeIdentity(left.recipe) === recipeIdentity(right.recipe)
}

function cloneEntry(entry: SkyAppMemoryEntry): SkyAppMemoryEntry {
  return structuredClone(entry)
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function relativeDelta(from: number, to: number): number {
  return Math.abs(to - from) / from
}

function targetMatches(stored: SkySemanticTarget, query: SkySemanticTarget): boolean {
  if (query.label !== undefined && stored.label !== query.label) return false
  if (query.role !== undefined && stored.role !== query.role) return false
  return true
}

function targetSpecificity(stored: SkySemanticTarget, query: SkySemanticTarget): number {
  const queryFields = Number(query.label !== undefined) + Number(query.role !== undefined)
  const storedFields = Number(stored.label !== undefined) + Number(stored.role !== undefined)
  if (queryFields === 2) return 1
  return storedFields > queryFields ? 0.94 : 0.98
}

function projectRect(entry: SkyAppMemoryEntry, bounds: SkyPixelRect): SkyPixelRect {
  const relative = entry.relativeRect
  const left = clamp(Math.round(relative.x * bounds.width), 0, bounds.width - 1)
  const top = clamp(Math.round(relative.y * bounds.height), 0, bounds.height - 1)
  const width = clamp(Math.round(relative.width * bounds.width), 1, bounds.width - left)
  const height = clamp(Math.round(relative.height * bounds.height), 1, bounds.height - top)
  return { x: bounds.x + left, y: bounds.y + top, width, height }
}

function reportStatus(result: SkyAppMemoryQueryResult): SkyAppMemoryQueryResult {
  return result
}

function invalidQuery(reason: SkyAppMemoryReason = 'INVALID_QUERY'): SkyAppMemoryQueryResult {
  return reportStatus({
    status: 'mismatch', best: null, confidence: 0, resolvedRect: null, relativeRect: null, reusable: false, reasons: [reason],
  })
}

function evidenceForRecord(value: unknown): SkyVerificationEvidence[] {
  return normalizeEvidence(value)
}

function normalizePersistedEntry(value: unknown): SkyAppMemoryEntry {
  const object = objectAt(value, 'persisted entry')
  assertKeys(object, ENTRY_KEYS, 'persisted entry')
  const key = normalizeKey(object.key)
  const app = normalizeFingerprint(object.app)
  const target = normalizeTarget(object.target)
  const area = normalizeArea(object.area)
  const areaBounds = normalizePixelRect(object.areaBounds, 'areaBounds', false)
  if (area.kind === 'main' && (areaBounds.width !== app.mainWindowWidth || areaBounds.height !== app.mainWindowHeight)) {
    invalid('persisted main areaBounds size must match app main window size')
  }
  const rect = normalizePixelRect(object.rect, 'rect', true)
  if (!rectInsideBounds(rect, areaBounds)) invalid('persisted rect lies outside its owning area')
  const relativeRect = normalizeRelativeRect(object.relativeRect)
  if (!sameRelativeRect(relativeRect, makeRelativeRect(rect, areaBounds))) invalid('persisted relativeRect disagrees with rect and areaBounds')
  const recipe = normalizeRecipe(object.recipe)
  const evidence = normalizeEvidence(object.evidence)
  const successCount = positiveInteger(object.successCount, 'successCount', Number.MAX_SAFE_INTEGER)
  const createdAt = nonNegativeInteger(object.createdAt, 'createdAt')
  const lastVerifiedAt = nonNegativeInteger(object.lastVerifiedAt, 'lastVerifiedAt')
  const lastUsedAt = nonNegativeInteger(object.lastUsedAt, 'lastUsedAt')
  const ttl = nonNegativeInteger(object.ttl, 'ttl')
  if (ttl === 0) invalid('ttl must be positive')
  if (lastUsedAt < lastVerifiedAt) invalid('persisted timestamps are inconsistent')
  return { key, app, target, area, areaBounds, rect, relativeRect, recipe, evidence, successCount, createdAt, lastVerifiedAt, lastUsedAt, ttl }
}

interface Evaluation {
  readonly entry: SkyAppMemoryEntry
  readonly status: SkyAppMemoryMatchStatus
  readonly confidence: number
  readonly resolvedRect: SkyPixelRect | null
  readonly reasons: readonly SkyAppMemoryReason[]
}

export class SkyAppMemoryStore {
  readonly rootDir: string
  readonly filePath: string
  readonly capacity: number
  readonly defaultTtl: number
  readonly maxTtl: number
  readonly sizeToleranceRatio: number
  readonly maxFileBytes: number

  private readonly fs: SkyAppMemoryFs
  private readonly now: () => number
  private entries = new Map<string, SkyAppMemoryEntry>()
  private loadReport: SkyAppMemoryLoadReport
  private tempSequence = 0

  constructor(options: SkyAppMemoryStoreOptions = {}) {
    if (options === null || typeof options !== 'object' || Array.isArray(options)) fail('INVALID_OPTIONS', 'options must be an object')
    const envDir = process.env.DSH_SKYDIVE_APP_MEMORY_DIR?.trim()
    const rootDirOption = options.rootDir ?? (envDir ? envDir : join(homedir(), '.dsh', 'dsh-skydive', 'app-memory'))
    if (typeof rootDirOption !== 'string' || rootDirOption.trim().length === 0) fail('INVALID_OPTIONS', 'rootDir must be a non-empty path')
    const fileName = options.fileName ?? DEFAULT_SKY_APP_MEMORY_FILE
    if (typeof fileName !== 'string' || fileName.length === 0 || fileName === '.' || fileName === '..' || /[\\/]/.test(fileName)) {
      fail('INVALID_OPTIONS', 'fileName must be a plain file name without path separators')
    }
    const capacity = options.capacity ?? DEFAULT_SKY_APP_MEMORY_CAPACITY
    if (!Number.isInteger(capacity) || capacity < 1) fail('INVALID_OPTIONS', 'capacity must be an integer of at least 1')
    const maxTtl = options.maxTtl ?? DEFAULT_SKY_APP_MEMORY_MAX_TTL
    if (!Number.isSafeInteger(maxTtl) || maxTtl < 1) fail('INVALID_OPTIONS', 'maxTtl must be a positive integer in milliseconds')
    const defaultTtl = options.defaultTtl ?? Math.min(DEFAULT_SKY_APP_MEMORY_TTL, maxTtl)
    if (!Number.isSafeInteger(defaultTtl) || defaultTtl < 1 || defaultTtl > maxTtl) {
      fail('INVALID_OPTIONS', 'defaultTtl must be a positive integer no greater than maxTtl')
    }
    const tolerance = options.sizeToleranceRatio ?? DEFAULT_SKY_APP_MEMORY_SIZE_TOLERANCE
    if (typeof tolerance !== 'number' || !Number.isFinite(tolerance) || tolerance < 0 || tolerance >= 1) {
      fail('INVALID_OPTIONS', 'sizeToleranceRatio must be a finite number from 0 (inclusive) to 1 (exclusive)')
    }
    const maxFileBytes = options.maxFileBytes ?? DEFAULT_SKY_APP_MEMORY_MAX_FILE_BYTES
    if (!Number.isInteger(maxFileBytes) || maxFileBytes < 1024) fail('INVALID_OPTIONS', 'maxFileBytes must be an integer of at least 1024')
    if (options.now !== undefined && typeof options.now !== 'function') fail('INVALID_OPTIONS', 'now must be a function')
    this.fs = { ...DEFAULT_FS, ...(options.fs ?? {}) }
    this.now = options.now ?? (() => Date.now())
    this.rootDir = resolve(rootDirOption)
    this.filePath = join(this.rootDir, fileName)
    this.capacity = capacity
    this.defaultTtl = defaultTtl
    this.maxTtl = maxTtl
    this.sizeToleranceRatio = tolerance
    this.maxFileBytes = maxFileBytes
    this.loadReport = { status: 'missing', path: this.filePath, entries: 0, expiredRemoved: 0, evictedForCapacity: 0 }
    this.loadReport = this.loadFromDisk()
  }

  get size(): number {
    return this.entries.size
  }

  get lastLoad(): SkyAppMemoryLoadReport {
    return this.loadReport
  }

  reload(): SkyAppMemoryLoadReport {
    this.loadReport = this.loadFromDisk()
    return this.loadReport
  }

  record(input: SkyAppMemoryRecordInput): SkyAppMemoryEntry {
    const raw = objectAt(input, 'record input')
    assertKeys(raw, RECORD_INPUT_KEYS, 'record input')
    if (raw.verified !== true) fail('VERIFICATION_REQUIRED', 'record requires verified: true')
    const evidence = evidenceForRecord(raw.evidence)
    const key = normalizeKey(raw.key)
    const app = normalizeFingerprint(raw.app)
    const target = normalizeTarget(raw.target)
    const area = normalizeArea(raw.area)
    const { bounds } = normalizeGeometryForRecord(raw.geometry, area, app)
    const rect = normalizePixelRect(raw.rect, 'rect', true)
    if (!rectInsideBounds(rect, bounds)) invalid('rect must lie inside its main window or popup coordinate space')
    const computedRelative = makeRelativeRect(rect, bounds)
    let relativeRect = computedRelative
    if (raw.relativeRect !== undefined) {
      const supplied = normalizeRelativeRect(raw.relativeRect)
      if (!sameRelativeRect(supplied, computedRelative)) invalid('relativeRect does not agree with rect and the owning area bounds')
      relativeRect = computedRelative
    }
    const recipe = normalizeRecipe(raw.recipe)
    const ttl = raw.ttl === undefined ? this.defaultTtl : raw.ttl
    if (typeof ttl !== 'number' || !Number.isSafeInteger(ttl) || ttl < 1 || ttl > this.maxTtl) {
      invalid(`ttl must be a positive integer no greater than ${this.maxTtl} ms`)
    }
    const currentTime = this.readClock()
    const expired = this.removeExpiredInternal(currentTime)
    if (expired > 0) this.writeState()
    const existing = this.entries.get(key)
    const identitySeed: SkyAppMemoryEntry = {
      key, app, target, area, areaBounds: bounds, rect, relativeRect, recipe, evidence,
      successCount: 1, createdAt: currentTime, lastVerifiedAt: currentTime, lastUsedAt: currentTime, ttl,
    }
    const sameIdentity = existing !== undefined && sameCountingIdentity(existing, identitySeed)
    const successCount = sameIdentity
      ? Math.min(Number.MAX_SAFE_INTEGER, existing.successCount + 1)
      : 1
    const createdAt = sameIdentity ? existing.createdAt : currentTime
    const lastUsedAt = Math.max(currentTime, this.latestUseTime())
    const entry: SkyAppMemoryEntry = {
      key, app, target, area, areaBounds: bounds, rect, relativeRect, recipe, evidence,
      successCount, createdAt, lastVerifiedAt: currentTime, lastUsedAt, ttl,
    }
    this.entries.delete(key)
    this.entries.set(key, entry)
    this.enforceCapacityInternal()
    this.writeState()
    return cloneEntry(entry)
  }

  query(
    appInput: SkyAppFingerprint,
    targetInput: SkySemanticTarget,
    geometryInput: SkyAppMemoryQueryGeometry,
  ): SkyAppMemoryQueryResult {
    let app: SkyAppFingerprint
    let target: SkySemanticTarget
    let geometry: { area: SkyMemoryArea; bounds: SkyPixelRect }
    try {
      app = normalizeFingerprint(appInput)
      target = normalizeTarget(targetInput)
      geometry = normalizeQueryGeometry(geometryInput)
    } catch {
      return invalidQuery('INVALID_QUERY')
    }
    if (geometry.area.kind === 'main'
      && (geometry.bounds.width !== app.mainWindowWidth || geometry.bounds.height !== app.mainWindowHeight)) {
      return invalidQuery('GEOMETRY_INCONSISTENT')
    }
    const currentTime = this.readClock()
    if (this.removeExpiredInternal(currentTime) > 0) this.writeState()
    const semanticCandidates: SkyAppMemoryEntry[] = []
    for (const entry of this.entries.values()) {
      if (!sameArea(entry.area, geometry.area)) continue
      if (!targetMatches(entry.target, target)) continue
      semanticCandidates.push(entry)
    }
    if (semanticCandidates.length === 0) {
      return {
        status: 'mismatch', best: null, confidence: 0, resolvedRect: null, relativeRect: null, reusable: false, reasons: ['NO_CANDIDATE'],
      }
    }
    const evaluations = semanticCandidates.map(entry => this.evaluate(entry, app, target, geometry, currentTime))
    evaluations.sort((left, right) => compareEvaluations(left, right))
    const bestEvaluation = evaluations[0]
    if (bestEvaluation === undefined) {
      return { status: 'mismatch', best: null, confidence: 0, resolvedRect: null, relativeRect: null, reusable: false, reasons: ['NO_CANDIDATE'] }
    }
    const bestEntry = this.entries.get(bestEvaluation.entry.key)
    if (bestEvaluation.status === 'mismatch' || bestEntry === undefined) {
      return {
        status: 'mismatch',
        best: cloneEntry(bestEvaluation.entry),
        confidence: bestEvaluation.confidence,
        resolvedRect: null,
        relativeRect: null,
        reusable: false,
        reasons: bestEvaluation.reasons,
      }
    }
    const touched: SkyAppMemoryEntry = {
      ...bestEntry,
      lastUsedAt: Math.max(currentTime, this.latestUseTime()),
    }
    this.entries.delete(touched.key)
    this.entries.set(touched.key, touched)
    this.writeState()
    return {
      status: bestEvaluation.status,
      best: cloneEntry(touched),
      confidence: bestEvaluation.confidence,
      resolvedRect: bestEvaluation.resolvedRect === null ? null : { ...bestEvaluation.resolvedRect },
      relativeRect: { ...touched.relativeRect },
      reusable: true,
      reasons: [],
    }
  }

  get(key: string): SkyAppMemoryEntry | undefined {
    const normalizedKey = normalizeKey(key)
    const currentTime = this.readClock()
    if (this.removeExpiredInternal(currentTime) > 0) this.writeState()
    const entry = this.entries.get(normalizedKey)
    return entry === undefined ? undefined : cloneEntry(entry)
  }

  /** Active entries in least-recently-used to most-recently-used order. */
  list(): SkyAppMemoryEntry[] {
    const currentTime = this.readClock()
    if (this.removeExpiredInternal(currentTime) > 0) this.writeState()
    return [...this.entries.values()].map(cloneEntry)
  }

  revoke(key: string): boolean {
    const normalizedKey = normalizeKey(key)
    const currentTime = this.readClock()
    let changed = this.removeExpiredInternal(currentTime) > 0
    const existed = this.entries.delete(normalizedKey)
    if (existed) changed = true
    if (changed) this.writeState()
    return existed
  }

  /** Remove expired entries; returns how many were deleted. */
  prune(): number {
    const removed = this.removeExpiredInternal(this.readClock())
    if (removed > 0) this.writeState()
    return removed
  }

  clear(): void {
    this.entries.clear()
    this.writeState()
  }

  private readClock(): number {
    const value = this.now()
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) {
      fail('INVALID_OPTIONS', 'now() must return a finite non-negative safe integer timestamp')
    }
    return Math.floor(value)
  }

  private latestUseTime(): number {
    let latest = 0
    for (const entry of this.entries.values()) latest = Math.max(latest, entry.lastUsedAt)
    return latest
  }

  private removeExpiredInternal(currentTime: number): number {
    let removed = 0
    for (const [key, entry] of this.entries) {
      if (currentTime - entry.lastVerifiedAt >= entry.ttl) {
        this.entries.delete(key)
        removed++
      }
    }
    return removed
  }

  private enforceCapacityInternal(): number {
    let evicted = 0
    while (this.entries.size > this.capacity) {
      let victimKey: string | undefined
      let victimTime = Number.POSITIVE_INFINITY
      for (const [key, entry] of this.entries) {
        if (entry.lastUsedAt < victimTime) {
          victimTime = entry.lastUsedAt
          victimKey = key
        }
      }
      if (victimKey === undefined) break
      this.entries.delete(victimKey)
      evicted++
    }
    return evicted
  }

  private evaluate(
    entry: SkyAppMemoryEntry,
    app: SkyAppFingerprint,
    queryTarget: SkySemanticTarget,
    geometry: { area: SkyMemoryArea; bounds: SkyPixelRect },
    _currentTime: number,
  ): Evaluation {
    const reasons: SkyAppMemoryReason[] = []
    if (entry.app.exe !== app.exe) reasons.push('EXE_MISMATCH')
    if (entry.app.version !== app.version) reasons.push('VERSION_MISMATCH')
    if (entry.app.windowClass !== app.windowClass) reasons.push('WINDOW_CLASS_MISMATCH')
    if (entry.app.dpi !== app.dpi) reasons.push('DPI_MISMATCH')
    if (entry.app.locale !== app.locale) reasons.push('LOCALE_MISMATCH')
    if (entry.app.theme !== app.theme) reasons.push('THEME_MISMATCH')
    const mainDelta = Math.max(
      relativeDelta(entry.app.mainWindowWidth, app.mainWindowWidth),
      relativeDelta(entry.app.mainWindowHeight, app.mainWindowHeight),
    )
    if (mainDelta > this.sizeToleranceRatio + NUMBER_EPSILON) reasons.push('MAIN_WINDOW_SIZE_OUT_OF_TOLERANCE')
    let areaDelta = mainDelta
    if (geometry.area.kind === 'popup') {
      areaDelta = Math.max(
        relativeDelta(entry.areaBounds.width, geometry.bounds.width),
        relativeDelta(entry.areaBounds.height, geometry.bounds.height),
      )
      if (areaDelta > this.sizeToleranceRatio + NUMBER_EPSILON) reasons.push('POPUP_SIZE_OUT_OF_TOLERANCE')
    }
    const specificity = targetSpecificity(entry.target, queryTarget)
    if (reasons.length > 0) {
      const fit = Math.max(0, 1 - Math.min(1, Math.max(areaDelta, 0)))
      const confidence = roundConfidence(clamp(
        0.08 + Math.min(0.10, 0.025 * Math.log2(entry.successCount + 1)) + 0.06 * fit,
        0, 0.32,
      ))
      return { entry, status: 'mismatch', confidence, resolvedRect: null, reasons }
    }
    const scaled = areaDelta > NUMBER_EPSILON
    const originChanged = geometry.bounds.x !== entry.areaBounds.x || geometry.bounds.y !== entry.areaBounds.y
    const status: SkyAppMemoryMatchStatus = scaled ? 'scaled' : originChanged ? 'translated' : 'exact'
    let resolvedRect: SkyPixelRect
    if (scaled) {
      resolvedRect = projectRect(entry, geometry.bounds)
    } else {
      resolvedRect = {
        x: geometry.bounds.x + entry.rect.x,
        y: geometry.bounds.y + entry.rect.y,
        width: entry.rect.width,
        height: entry.rect.height,
      }
    }
    const base = status === 'exact' ? 0.86 : status === 'translated' ? 0.83 : Math.max(0.70, 0.80 - 0.30 * areaDelta)
    const successBoost = Math.min(0.12, Math.log2(entry.successCount) * 0.025)
    const mainWindowFit = 1 - Math.min(0.12, mainDelta)
    const confidence = roundConfidence(clamp((base + successBoost) * specificity * mainWindowFit, 0, 0.99))
    return { entry, status, confidence, resolvedRect, reasons: [] }
  }

  private backupPath(): string {
    const stamp = new Date(this.readClock()).toISOString().replace(/[:.]/g, '-')
    let candidate = `${this.filePath}.corrupt-${stamp}`
    let suffix = 1
    while (this.fs.existsSync(candidate)) {
      candidate = `${this.filePath}.corrupt-${stamp}-${suffix}`
      suffix++
    }
    return candidate
  }

  private recoverCorrupt(reason: string): SkyAppMemoryLoadReport {
    let backupPath: string
    try {
      backupPath = this.backupPath()
      this.fs.copyFileSync(this.filePath, backupPath)
    } catch (error) {
      throw new SkyAppMemoryError('CORRUPT_BACKUP_FAILED', 'Could not back up the corrupt app-memory store; original left untouched', { cause: error })
    }
    this.entries.clear()
    try {
      this.writeState()
    } catch (error) {
      throw new SkyAppMemoryError('STORE_WRITE_FAILED', 'Corrupt app-memory store was backed up but a clean store could not be written', { cause: error })
    }
    return {
      status: 'recovered', path: this.filePath, entries: 0, expiredRemoved: 0, evictedForCapacity: 0,
      backupPath, reason,
    }
  }

  private loadFromDisk(): SkyAppMemoryLoadReport {
    if (!this.fs.existsSync(this.filePath)) {
      this.entries.clear()
      return { status: 'missing', path: this.filePath, entries: 0, expiredRemoved: 0, evictedForCapacity: 0 }
    }
    let raw: string
    try {
      raw = this.fs.readFileSync(this.filePath, 'utf8')
    } catch (error) {
      const code = isPlainObject(error) && typeof error.code === 'string' ? error.code : undefined
      if (code === 'ENOENT') {
        this.entries.clear()
        return { status: 'missing', path: this.filePath, entries: 0, expiredRemoved: 0, evictedForCapacity: 0 }
      }
      throw new SkyAppMemoryError('STORE_READ_FAILED', `Could not read app-memory store at ${this.filePath}`, { cause: error })
    }
    if (Buffer.byteLength(raw, 'utf8') > this.maxFileBytes) {
      return this.recoverCorrupt('FILE_TOO_LARGE')
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw.replace(/^\uFEFF/, ''))
    } catch {
      return this.recoverCorrupt('INVALID_JSON')
    }
    let loaded: SkyAppMemoryEntry[]
    try {
      const root = objectAt(parsed, 'store')
      assertKeys(root, new Set(['schemaVersion', 'entries']), 'store')
      if (root.schemaVersion !== SKY_APP_MEMORY_SCHEMA_VERSION) invalid('unsupported app-memory schema version')
      if (!Array.isArray(root.entries)) invalid('store.entries must be an array')
      const seen = new Set<string>()
      loaded = []
      for (const item of root.entries) {
        const entry = normalizePersistedEntry(item)
        if (seen.has(entry.key)) invalid('duplicate persisted key')
        seen.add(entry.key)
        loaded.push(entry)
      }
    } catch {
      return this.recoverCorrupt('INVALID_STORE')
    }
    this.entries = new Map(loaded.map(entry => [entry.key, entry]))
    const currentTime = this.readClock()
    const expiredRemoved = this.removeExpiredInternal(currentTime)
    const evictedForCapacity = this.enforceCapacityInternal()
    if (expiredRemoved > 0 || evictedForCapacity > 0) this.writeState()
    return {
      status: 'loaded', path: this.filePath, entries: this.entries.size, expiredRemoved, evictedForCapacity,
    }
  }

  private writeState(): void {
    const state = { schemaVersion: SKY_APP_MEMORY_SCHEMA_VERSION, entries: [...this.entries.values()] }
    const serialized = `${JSON.stringify(state, null, 2)}\n`
    const tempPath = `${this.filePath}.${process.pid}.${++this.tempSequence}.${Math.random().toString(36).slice(2, 8)}.tmp`
    try {
      this.fs.mkdirSync(this.rootDir, { recursive: true })
      this.fs.writeFileSync(tempPath, serialized, { encoding: 'utf8', mode: 0o600 })
      this.fs.renameSync(tempPath, this.filePath)
    } catch (error) {
      try { this.fs.rmSync(tempPath, { force: true }) } catch { /* best-effort cleanup */ }
      throw new SkyAppMemoryError('STORE_WRITE_FAILED', `Could not atomically persist app-memory store at ${this.filePath}`, { cause: error })
    }
  }
}

function roundConfidence(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000
}

const STATUS_RANK: Record<SkyAppMemoryMatchStatus, number> = { exact: 3, translated: 2, scaled: 1, mismatch: 0 }

function compareEvaluations(left: Evaluation, right: Evaluation): number {
  const rank = STATUS_RANK[right.status] - STATUS_RANK[left.status]
  if (rank !== 0) return rank
  if (right.confidence !== left.confidence) return right.confidence - left.confidence
  if (right.entry.successCount !== left.entry.successCount) return right.entry.successCount - left.entry.successCount
  if (right.entry.lastUsedAt !== left.entry.lastUsedAt) return right.entry.lastUsedAt - left.entry.lastUsedAt
  if (right.entry.lastVerifiedAt !== left.entry.lastVerifiedAt) return right.entry.lastVerifiedAt - left.entry.lastVerifiedAt
  return left.entry.key.localeCompare(right.entry.key)
}

/** Factory alias for callers that prefer a functional entry point. */
export function createSkyAppMemoryStore(options: SkyAppMemoryStoreOptions = {}): SkyAppMemoryStore {
  return new SkyAppMemoryStore(options)
}

/** Pure helper for callers that want to preview normalization without recording. */
export function normalizeAppMemoryRect(rect: SkyPixelRect, bounds: Pick<SkyPixelRect, 'width' | 'height'>): SkyRelativeRect {
  const normalizedRect = normalizePixelRect(rect, 'rect', true)
  if (!Number.isInteger(bounds.width) || bounds.width < 1 || !Number.isInteger(bounds.height) || bounds.height < 1) {
    invalid('bounds must have positive integer width and height')
  }
  if (!rectInsideBounds(normalizedRect, { x: 0, y: 0, width: bounds.width, height: bounds.height })) {
    invalid('rect must lie inside bounds')
  }
  return makeRelativeRect(normalizedRect, { x: 0, y: 0, width: bounds.width, height: bounds.height })
}
