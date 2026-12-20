/**
 * Read-only native window perception + opt-in verified app-control memory.
 *
 * `windows` fixes the blind spot that caused the WeChat/Qt trial loop: official
 * CUA lists the app's main window while owned Qt popup HWNDs are absent. This
 * adapter lists those native windows and their real screen/client rectangles.
 * It never clicks or types.
 *
 * `recall` / `remember` provide a small persistent atlas of controls whose
 * effect was already verified. A model assertion is still a claim, not proof:
 * callers must only `remember` after an observed popup/text/message change.
 */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { createWindowsNativeWindowsExecutor, executeSkyNativeWindows, type SkyNativeWindowsExecutor, type SkyNativeWindowsResult } from './sky-native-windows.ts'
import { executeSkyOcr, type SkyOcrDeps } from './sky-ocr.ts'
import {
  createSkyAppMemoryStore, SkyAppMemoryError,
  type SkyActionRecipe, type SkyAppFingerprint, type SkyAppMemoryEntry, type SkyAppMemoryStore,
  type SkyMemoryArea, type SkyPixelRect, type SkySemanticTarget, type SkyVerificationEvidenceKind,
} from './sky-app-memory.ts'

export const name = 'tool-sky-ui'
export const inject = ['tools'] as const
export const SKY_UI_TOOL_NAME = 'sky_ui'
export const SKY_UI_TOOL_VERSION = 1 as const
export const SKY_UI_ENABLE_ENV = 'DSH_SKYDIVE_SKY_UI'
const OPS = ['windows', 'locate', 'recall', 'remember', 'forget', 'list'] as const
export type SkyUiOp = typeof OPS[number]

export interface SkyUiConfig {
  /** Default true for the read-only window list; set false to unregister. */
  readonly enabled?: boolean
  /** Optional override for the persistent atlas directory. */
  readonly memoryDir?: string
  /** Optional explicit Python 3.12 executable for local text grounding. */
  readonly ocrPython?: string
  /** Optional directory containing the isolated RapidOCR dependencies. */
  readonly ocrDepsDir?: string
  /** Optional override for the trusted sky_ocr_worker.py script. */
  readonly ocrWorkerPath?: string
}

export function resolveSkyUiEnabled(config?: SkyUiConfig | null, env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env[SKY_UI_ENABLE_ENV]
  if (raw !== undefined) {
    const value = raw.trim().toLowerCase()
    if (['1', 'true', 'yes', 'on'].includes(value)) return true
    if (['0', 'false', 'no', 'off'].includes(value)) return false
  }
  return config?.enabled !== false
}

export interface SkyUiDeps {
  readonly native?: SkyNativeWindowsExecutor
  readonly store?: SkyAppMemoryStore
  readonly memoryDir?: string
  readonly platform?: NodeJS.Platform
  /** Optional OCR runtime override; default resolves env/local isolated install. */
  readonly ocr?: SkyOcrDeps
}

function rec(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}
function int(value: unknown, fallback: number, min: number, max: number): number {
  return Number.isInteger(value) ? Math.min(max, Math.max(min, value as number)) : fallback
}
function stableKey(app: SkyAppFingerprint, target: SkySemanticTarget, area: SkyMemoryArea): string {
  const base = `${app.exe}|${app.windowClass}|${target.label ?? ''}|${target.role ?? ''}|${area.kind === 'main' ? 'main' : `popup:${area.windowClass}`}`
  let hash = 2166136261
  for (let i = 0; i < base.length; i++) hash = Math.imul(hash ^ base.charCodeAt(i), 16777619)
  return `ui-${(hash >>> 0).toString(16).padStart(8, '0')}`
}
function publicEntry(entry: SkyAppMemoryEntry): Record<string, unknown> {
  return {
    key: entry.key, app: entry.app, target: entry.target, area: entry.area, areaBounds: entry.areaBounds,
    rect: entry.rect, relativeRect: entry.relativeRect, recipe: entry.recipe, evidence: entry.evidence,
    successCount: entry.successCount, lastVerifiedAt: entry.lastVerifiedAt,
  }
}

export type SkyUiReceipt =
  | ({ readonly ok: true; readonly version: 1; readonly op: 'windows'; readonly status: 'ok' } & Omit<Extract<SkyNativeWindowsResult, { ok: true }>, 'version'>)
  | { readonly ok: false; readonly version: 1; readonly op: SkyUiOp; readonly status: string; readonly code: string; readonly message: string; readonly metrics: { readonly durationMs: number } }
  | { readonly ok: boolean; readonly version: 1; readonly op: 'recall'; readonly status: string; readonly key: string; readonly confidence: number; readonly reusable: boolean; readonly resolvedRect: SkyPixelRect | null; readonly relativeRect: SkyAppMemoryEntry['relativeRect'] | null; readonly recipe?: SkyActionRecipe; readonly target?: SkySemanticTarget; readonly area?: SkyMemoryArea; readonly reasons: readonly string[]; readonly metrics: { readonly durationMs: number } }
  | { readonly ok: true; readonly version: 1; readonly op: 'remember' | 'forget' | 'list'; readonly status: 'remembered' | 'forgotten' | 'absent' | 'listed'; readonly key?: string; readonly entry?: Record<string, unknown>; readonly entries?: readonly Record<string, unknown>[]; readonly count?: number; readonly metrics: { readonly durationMs: number } }
  | (Record<string, unknown> & { readonly op: 'locate'; readonly version: 1; readonly ok: boolean; readonly status: string })

/** Execute bounded typed UI-map operations. No coordinates are clicked here. */
export async function executeSkyUi(raw: unknown, deps: SkyUiDeps = {}): Promise<SkyUiReceipt> {
  const started = performance.now()
  const elapsed = () => ({ durationMs: Math.max(0, Math.round(performance.now() - started)) })
  const input = rec(raw)
  const op: SkyUiOp = input && OPS.includes(input.op as SkyUiOp) ? input.op as SkyUiOp : 'windows'
  const failure = (status: string, code: string, message: string): SkyUiReceipt => ({ ok: false, version: 1, op, status, code, message: message.slice(0, 800), metrics: elapsed() })
  if (!input || !OPS.includes(input.op as SkyUiOp)) return failure('invalid', 'INVALID_OPERATION', 'op must be windows, recall, remember, forget or list')

  if (op === 'windows') {
    const native = deps.native ?? createWindowsNativeWindowsExecutor()
    const result = await executeSkyNativeWindows({ maxWindows: int(input.maxWindows, 80, 1, 256), timeoutMs: int(input.timeoutMs, 5000, 250, 15000) }, { executor: native, platform: deps.platform ?? process.platform })
    if (!result.ok) {
      const { version: _version, ...rest } = result
      return { ...rest, op: 'windows', metrics: elapsed() } as SkyUiReceipt
    }
    const { version: _version, ...rest } = result
    return { ...rest, op: 'windows', metrics: elapsed() } as SkyUiReceipt
  }
  if (op === 'locate') {
    const result = await executeSkyOcr(input, deps.ocr ?? {})
    return { ...result, op: 'locate' } as SkyUiReceipt
  }

  try {
    const store = deps.store ?? createSkyAppMemoryStore(deps.memoryDir === undefined ? {} : { rootDir: deps.memoryDir })
    if (op === 'list') {
      const entries = store.list().map(publicEntry)
      return { ok: true, version: 1, op, status: 'listed', entries, count: entries.length, metrics: elapsed() }
    }
    if (op === 'forget') {
      const key = typeof input.key === 'string' ? input.key.trim() : ''
      if (!key) return failure('invalid', 'KEY_REQUIRED', 'forget requires the key returned by recall/list')
      const removed = store.revoke(key)
      return { ok: true, version: 1, op, status: removed ? 'forgotten' : 'absent', key, metrics: elapsed() }
    }

    const app = rec(input.app) as unknown as SkyAppFingerprint | undefined
    const target = rec(input.target) as unknown as SkySemanticTarget | undefined
    const area = (rec(input.area) as unknown as SkyMemoryArea | undefined) ?? { kind: 'main' }
    const bounds = rec(input.bounds) as unknown as SkyPixelRect | undefined
    if (!app || !target || (!target.label && !target.role) || !bounds) return failure('invalid', 'INVALID_MEMORY_QUERY', 'app fingerprint, semantic target(label or role), and current owning-window bounds {x,y,width,height} are required')

    if (op === 'recall') {
      const result = store.query(app, target, { area, bounds })
      const hit = result.best
      return {
        ok: result.reusable, version: 1, op, status: result.status, key: hit?.key ?? '', confidence: result.confidence,
        reusable: result.reusable, resolvedRect: result.resolvedRect, relativeRect: result.relativeRect, reasons: result.reasons,
        ...(hit === null ? {} : { recipe: hit.recipe, target: hit.target, area: hit.area }), metrics: elapsed(),
      }
    }

    const rect = rec(input.rect) as unknown as SkyPixelRect | undefined
    const recipe = rec(input.recipe) as unknown as SkyActionRecipe | undefined
    const evidenceRaw = Array.isArray(input.evidence) ? input.evidence : []
    const allowedEvidence: readonly SkyVerificationEvidenceKind[] = ['window-observed', 'control-observed', 'text-readback', 'action-effect-observed']
    const evidence = evidenceRaw.flatMap(item => {
      const e = rec(item)
      return e && e.matched === true && allowedEvidence.includes(e.kind as SkyVerificationEvidenceKind)
        ? [{ kind: e.kind as SkyVerificationEvidenceKind, matched: true as const }] : []
    })
    if (!rect || !recipe || evidence.length === 0) return failure('unverified', 'OBSERVED_EVIDENCE_REQUIRED', 'remember requires rect, bounded recipe, and at least one explicit matched evidence item from an observed window/control/text/action effect')
    const key = typeof input.key === 'string' && input.key.trim() ? input.key.trim() : stableKey(app, target, area)
    const entry = store.record({
      key, app, target, area, geometry: { area, bounds }, rect, recipe, verified: true, evidence,
    })
    return { ok: true, version: 1, op, status: 'remembered', key: entry.key, entry: publicEntry(entry), metrics: elapsed() }
  } catch (error) {
    if (error instanceof SkyAppMemoryError) return failure('rejected', error.code, error.message)
    return failure('failed', 'MEMORY_IO_FAILED', error instanceof Error ? error.message : String(error))
  }
}

const DESCRIPTION = 'Skydive native UI perception + local text grounding + persistent verified-control memory. Use op="windows" when accessibility is sparse or a native app (e.g. Qt/WeChat) opens popup menus/panels: it lists visible top-level AND owned popup windows with real screen/client rectangles, class, process, foreground and owner, read-only. Official CUA getWindows may omit those popups. For visible TEXT buttons/labels when AX gives no bounds, op="locate" with query and either a screenshot imagePath or screen bounds {x,y,width,height} from windows; it OCRs locally and returns best text box, screenCenter, confidence and similarity, or not_found/unavailable. It never recognizes arbitrary icons; use verified memory or official CUA for those. Before guessing a native control again, op="recall" with app fingerprint, generic target label/role and CURRENT owning-window bounds; a reusable hit returns resolvedRect in current screen pixels plus a safe recipe. Never reuse a mismatch or a rectangle outside its current bounds. Call op="remember" only AFTER observing real success (new popup HWND, changed text readback or new message), with explicit evidence; never store private text/message content, only generic control names and relative geometry. op="list"/"forget" inspect/revoke generic entries. This tool never clicks or types.'

export function createSkyUiTool(deps: SkyUiDeps = {}): ToolDefinition {
  const tool = defineTool({
    name: SKY_UI_TOOL_NAME, description: DESCRIPTION,
    parameters: {
      op: { type: 'string', required: true, enum: OPS, description: 'window listing or verified-control memory operation.' },
      maxWindows: { type: 'integer', description: 'windows: 1..256, default 80.' },
      timeoutMs: { type: 'integer', description: 'windows: 250..15000 ms default 5000; locate: OCR timeout ms.' },
      query: { type: 'string', description: 'locate: visible literal text to find (not private content to store).' },
      imagePath: { type: 'string', description: 'locate: existing PNG/BMP screenshot path; mutually optional with bounds.' },
      threshold: { type: 'number', description: 'locate: normalized similarity threshold 0..1, default 0.75.' },
      maxCandidates: { type: 'integer', description: 'locate: top near candidates 1..20.' },
      key: { type: 'string', description: 'remember optional stable key; forget requires key.' },
      app: { type: 'object', description: 'App fingerprint: exe,version,windowClass,dpi,locale,theme,mainWindowWidth,mainWindowHeight.', additionalProperties: true },
      target: { type: 'object', description: 'Generic semantic control label and/or role. Never user message content.', additionalProperties: true },
      area: { type: 'object', description: '{kind:"main"} or {kind:"popup",windowClass}.', additionalProperties: true },
      bounds: { type: 'object', description: 'CURRENT screen pixels {x,y,width,height} of the owning main/popup window.', additionalProperties: true },
      rect: { type: 'object', description: 'remember: VERIFIED target rect in pixels relative to owning area.', additionalProperties: true },
      recipe: { type: 'object', description: 'remember: {kind:"click",button?,clickCount?,modifiers?} | {kind:"pressKey",key,modifiers?} | {kind:"type",strategy?}; type recipe stores no text.', additionalProperties: true },
      evidence: { type: 'array', items: { type: 'object', additionalProperties: true }, description: 'remember: nonempty [{kind:"window-observed"|"control-observed"|"text-readback"|"action-effect-observed",matched:true}].' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    timeoutMs: 20_000, isConcurrencySafe: () => false,
    presentCall: args => ({ card: 'generic', title: 'Sky UI map', kind: 'execute', rawInput: args }),
    async execute(args) { return await executeSkyUi(args, deps) as never },
  })
  return { ...tool, parameters: { type: 'object', additionalProperties: false, properties: {
    op: { type: 'string', enum: [...OPS] }, maxWindows: { type: 'integer', minimum: 1, maximum: 256 }, timeoutMs: { type: 'integer', minimum: 250, maximum: 30000 },
    query: { type: 'string' }, imagePath: { type: 'string' }, threshold: { type: 'number', minimum: 0, maximum: 1 }, maxCandidates: { type: 'integer', minimum: 1, maximum: 20 },
    key: { type: 'string' }, app: { type: 'object', additionalProperties: true }, target: { type: 'object', additionalProperties: true },
    area: { type: 'object', additionalProperties: true }, bounds: { type: 'object', additionalProperties: true }, rect: { type: 'object', additionalProperties: true },
    recipe: { type: 'object', additionalProperties: true }, evidence: { type: 'array', items: { type: 'object', additionalProperties: true } },
  }, required: ['op'] } as Record<string, unknown> }
}

export function apply(ctx: Context, config: SkyUiConfig = {}): void {
  if (!resolveSkyUiEnabled(config)) return
  const memoryDir = typeof config.memoryDir === 'string' && config.memoryDir.trim() ? config.memoryDir.trim() : undefined
  ctx.tools.register(createSkyUiTool({
    ...(memoryDir === undefined ? {} : { memoryDir }),
    ocr: {
      ...(typeof config.ocrPython === 'string' && config.ocrPython.trim() ? { python: config.ocrPython.trim() } : {}),
      ...(typeof config.ocrDepsDir === 'string' && config.ocrDepsDir.trim() ? { depsDir: config.ocrDepsDir.trim() } : {}),
      ...(typeof config.ocrWorkerPath === 'string' && config.ocrWorkerPath.trim() ? { workerPath: config.ocrWorkerPath.trim() } : {}),
    },
  }))
}
