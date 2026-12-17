/**
 * Which model the two tracks use while the user has not picked one.
 *
 * The product owns that default: `agentDefaultModel.currentSelection()` is what a new Agent is
 * created with, and the account sign-in flow rewrites it to the account route when no provider
 * API key is configured. The ball follows it, so an account-only user is never left on the
 * API-key route. Picking a model in the ball menu or the settings page pins that track; a track
 * the user never touched keeps following.
 *
 * `refreshModelFallback` is called where the value has to be right: the plugin entry warms it
 * for the settings page, `adopt` refreshes it just before a session gets its model, and
 * `publishChrome` refreshes it for the ball menu and re-selects a live session when it moved.
 */

import { normalizeCatalog, type CatalogGroup, type ModelCatalog } from './catalog.ts'
import { DEFAULT_MODEL, sameSelection, type AgentModelSelection } from './preferences.ts'

/**
 * The reasoning effort a Skydive track follows when it has no explicit choice of its own.
 *
 * DeepSeek Flash and the Qwen token-plan DeepSeek snapshots advertise low/high/max. Skydive
 * is a latency-sensitive foreground loop (many small screenshot/click steps), so inheriting
 * the main chat's `max` is the wrong default. Explicitly saved Skydive choices never pass
 * through this policy; only inherited/shared defaults do.
 */
export const SKYDIVE_DEFAULT_EFFORT = 'low'

/** Levels above the cap. `medium` and below are left as the inherited choice. */
const ELEVATED_EFFORT_RANK = 4

const EFFORT_RANK: Readonly<Record<string, number>> = {
  off: 0,
  none: 0,
  minimal: 1,
  low: 2,
  medium: 3,
  high: 4,
  xhigh: 5,
  max: 6,
}

/** Preference order when the exact low target is unavailable. */
const LOWER_EFFORT_PREFERENCE = ['low', 'minimal', 'medium', 'off', 'none'] as const

/** Host services the fallback is read from. */
export interface ModelDefaultSource {
  /** Model catalog controller introduced in dsh 0.3 (`@deepseek-ai/dsh-api-settings-controller`). */
  readonly modelController?: { catalog(): unknown } | undefined
  /** Legacy host service that exposed `modelCatalog()` in dsh 0.1/0.2. */
  readonly sessionController?: { modelCatalog?(): unknown } | undefined
  readonly agentDefaultModel?: { currentSelection(): AgentModelSelection } | undefined
  /** Optional Cordis lookup used when `modelController` mounts after `skydive-host`. */
  get?(name: string): unknown
}

/**
 * Resolve `modelController` without triggering Cordis's `without inject` getter error on
 * live Context proxies, while still supporting plain mock objects without `get()`.
 */
function resolveModelController(source: ModelDefaultSource): { catalog?(): unknown } | undefined {
  if (typeof source.get === 'function') {
    const live = source.get('modelController') as { catalog?(): unknown } | undefined
    if (live !== undefined) return live
  }
  try {
    return source.modelController
  } catch {
    return undefined
  }
}

/**
 * Read the advertised model catalog from `modelController` (dsh 0.3+) or legacy
 * `sessionController.modelCatalog()` (dsh 0.1/0.2), returning an empty catalog when neither
 * controller is ready yet.
 */
export async function readModelCatalog(source: ModelDefaultSource): Promise<ModelCatalog> {
  const controller = resolveModelController(source)
  if (typeof controller?.catalog === 'function') {
    return normalizeCatalog(await controller.catalog())
  }
  const legacy = source.sessionController?.modelCatalog
  if (typeof legacy === 'function') {
    return normalizeCatalog(await legacy.call(source.sessionController))
  }
  return { groups: [] }
}

/** The store half this module writes: the memory-only fallback for the unpicked tracks. */
export interface ModelFallbackStore {
  applyModelFallback(selection: AgentModelSelection): boolean
}

/** True when the live catalog advertises this exact provider and model. */
export function catalogAdvertises(groups: readonly CatalogGroup[], selection: AgentModelSelection): boolean {
  return groups.some((group) => group.id === selection.provider
    && group.models.some((model) => model.id === selection.model))
}

/**
 * Pick an effort the catalog allows. Elevated inherited values are capped at low. When low
 * is not offered (for example DeepSeek V4 Pro, which advertises only high/max), choose the
 * closest allowed level without inventing a value the adapter would reject.
 */
export function capReasoningEffort(
  effort: string | undefined,
  allowed: readonly string[] | undefined,
  catalogDefault?: string,
): string | undefined {
  // The controller has not advertised this model yet: keep what the caller already had.
  if (allowed === undefined) return effort
  // A listed model with no reasoning metadata is a non-reasoning model; sending an effort fails.
  if (allowed.length === 0) return undefined
  const requested = effort ?? catalogDefault ?? SKYDIVE_DEFAULT_EFFORT
  if (allowed.includes(requested)) {
    return EFFORT_RANK[requested] !== undefined && EFFORT_RANK[requested] >= ELEVATED_EFFORT_RANK
      ? chooseSkydiveEffort(SKYDIVE_DEFAULT_EFFORT, allowed)
      : requested
  }
  const rank = EFFORT_RANK[requested]
  if (rank !== undefined && rank >= ELEVATED_EFFORT_RANK) {
    return chooseSkydiveEffort(SKYDIVE_DEFAULT_EFFORT, allowed)
  }
  return chooseSkydiveEffort(requested, allowed)
}

function chooseSkydiveEffort(desired: string, allowed: readonly string[]): string {
  if (allowed.includes(desired)) return desired
  const desiredRank = EFFORT_RANK[desired]
  if (desiredRank === undefined) return allowed[0] as string
  if (desiredRank >= ELEVATED_EFFORT_RANK || desired === SKYDIVE_DEFAULT_EFFORT) {
    for (const candidate of LOWER_EFFORT_PREFERENCE) {
      if (allowed.includes(candidate)) return candidate
    }
  }
  const ranked = allowed
    .map((id, index) => ({ id, index, rank: EFFORT_RANK[id] }))
    .filter((entry): entry is { id: string; index: number; rank: number } => entry.rank !== undefined)
  if (ranked.length === 0) return allowed[0] as string
  ranked.sort((left, right) => {
    const delta = Math.abs(left.rank - desiredRank) - Math.abs(right.rank - desiredRank)
    return delta !== 0 ? delta : left.rank !== right.rank ? left.rank - right.rank : left.index - right.index
  })
  return (ranked[0] as { id: string }).id
}

/**
 * Apply the Skydive cap to an inherited selection using the live catalog's advertised efforts.
 * A model that advertises no reasoning keeps only its provider/model; an unknown controller
 * keeps the selection unchanged and is retried when the catalog mounts.
 */
export function adaptInheritedSelection(
  selection: AgentModelSelection,
  groups: readonly CatalogGroup[],
): AgentModelSelection {
  const model = groups.find((group) => group.id === selection.provider)
    ?.models.find((entry) => entry.id === selection.model)
  if (model === undefined) return selection
  // A listed model with no reasoning metadata is plain: [] tells the policy to strip effort.
  const allowed = model.reasoning === undefined ? [] : model.reasoning.efforts.map((effort) => effort.id)
  const effort = capReasoningEffort(selection.reasoningEffort, allowed, model.reasoning?.defaultEffort)
  return {
    provider: selection.provider,
    model: selection.model,
    ...effort === undefined ? {} : { reasoningEffort: effort },
  }
}

/**
 * The effort an existing inherited Skydive session should move to, or undefined when the
 * session must be left alone. Only elevated inherited values are lowered, and only on the
 * same provider/model route: migration never changes the route the session is already on.
 */
export function inheritedReasoningEffort(
  current: AgentModelSelection,
  target: AgentModelSelection,
): string | undefined {
  if (current.provider !== target.provider || current.model !== target.model) return undefined
  const currentEffort = current.reasoningEffort
  const nextEffort = target.reasoningEffort
  if (currentEffort === undefined || nextEffort === undefined) return undefined
  const currentRank = EFFORT_RANK[currentEffort]
  const nextRank = EFFORT_RANK[nextEffort]
  if (currentRank === undefined || nextRank === undefined) return undefined
  if (currentRank < ELEVATED_EFFORT_RANK || nextRank >= currentRank) return undefined
  return nextEffort
}

/**
 * The selection both tracks follow until the user pins one.
 *
 * The product default comes first even though the shipped pair is usually advertised too: the
 * API-key route publishes its catalog without looking at credentials, so "is it advertised"
 * alone would keep an account-only user on the route that cannot authenticate. The shipped pair
 * is the fallback for a deployment whose catalog or product default predates the account
 * provider; the first advertised model is the last resort before the shipped pair.
 */
export function fallbackSelection(
  groups: readonly CatalogGroup[],
  product: AgentModelSelection | undefined,
): AgentModelSelection {
  if (product !== undefined && catalogAdvertises(groups, product)) return adaptInheritedSelection(product, groups)
  if (catalogAdvertises(groups, DEFAULT_MODEL)) return adaptInheritedSelection(DEFAULT_MODEL, groups)
  return firstAdvertised(groups) ?? DEFAULT_MODEL
}

/** The product's default model, or undefined when the service is missing or unusable. */
export function readProductDefault(source: ModelDefaultSource): AgentModelSelection | undefined {
  let selection: AgentModelSelection | undefined
  try {
    selection = source.agentDefaultModel?.currentSelection()
  } catch {
    // A config-editor write can leave the reference mid-update; the shipped pair covers the read.
    return undefined
  }
  if (selection === undefined) return undefined
  if (typeof selection.provider !== 'string' || selection.provider === '') return undefined
  if (typeof selection.model !== 'string' || selection.model === '') return undefined
  return {
    provider: selection.provider,
    model: selection.model,
    ...typeof selection.reasoningEffort === 'string' && selection.reasoningEffort !== ''
      ? { reasoningEffort: selection.reasoningEffort }
      : {},
  }
}

export interface ModelFallbackResult {
  readonly catalog: ModelCatalog
  /** True when the fallback itself moved, which is what makes a live session re-select. */
  readonly changed: boolean
}

/**
 * Read the live catalog and the product default, then adopt the fallback on the store.
 * `changed` never reports an explicit pick: only the value the unpicked tracks follow.
 */
export async function refreshModelFallback(
  source: ModelDefaultSource,
  store: ModelFallbackStore,
): Promise<ModelFallbackResult> {
  const catalog = await readModelCatalog(source)
  const changed = store.applyModelFallback(fallbackSelection(catalog.groups, readProductDefault(source)))
  return { catalog, changed }
}

/** First advertised model, carrying the effort its catalog entry defaults to. */
function firstAdvertised(groups: readonly CatalogGroup[]): AgentModelSelection | undefined {
  const group = groups[0]
  const model = group?.models[0]
  if (group === undefined || model === undefined) return undefined
  const defaultEffort = model.reasoning?.defaultEffort
  return adaptInheritedSelection({
    provider: group.id,
    model: model.id,
    ...defaultEffort === undefined ? {} : { reasoningEffort: defaultEffort },
  }, groups)
}

/** Re-exported so callers comparing the product default do not reach into the profile module. */
export { sameSelection }
