import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_MODEL, ProfileStore } from '../src/preferences.ts'
import {
  SKYDIVE_DEFAULT_EFFORT,
  adaptInheritedSelection,
  capReasoningEffort,
  catalogAdvertises,
  fallbackSelection,
  inheritedReasoningEffort,
  readProductDefault,
  refreshModelFallback,
} from '../src/model-defaults.ts'

const roots: string[] = []
after(() => {
  for (const path of roots) rmSync(path, { recursive: true, force: true })
})

/** A profile directory whose other preference files are irrelevant here. */
function profile(): string {
  const path = mkdtempSync(join(tmpdir(), 'skydive-model-defaults-'))
  roots.push(path)
  return path
}

const efforts = (...ids: string[]) => ({
  efforts: ids.map((id) => ({ id, name: id })),
})
const dsReasoning = efforts('low', 'high', 'max')
const official = {
  id: 'deepseek-official',
  name: 'DeepSeek',
  models: [{ id: 'deepseek-flash', name: 'Flash', reasoning: dsReasoning }],
}
const account = {
  id: 'deepseek-account',
  name: 'DeepSeek Account',
  models: [{ id: 'deepseek-flash', name: 'Flash', reasoning: dsReasoning }],
}
const flash = { provider: 'deepseek-account', model: 'deepseek-flash', reasoningEffort: 'max' }
const flashLow = { provider: 'deepseek-account', model: 'deepseek-flash', reasoningEffort: 'low' }

describe('model defaults', () => {
  it('ships a non-max foreground default', () => {
    assert.equal(DEFAULT_MODEL.reasoningEffort, 'low')
    assert.equal(SKYDIVE_DEFAULT_EFFORT, 'low')
  })

  it('advertises exactly the provider and model pair', () => {
    assert.equal(catalogAdvertises([official, account], flash), true)
    assert.equal(catalogAdvertises([official], flash), false)
    assert.equal(catalogAdvertises([account], { provider: 'deepseek-account', model: 'not-listed' }), false)
    assert.equal(catalogAdvertises([], DEFAULT_MODEL), false)
  })

  it('caps an inherited high/max effort while preserving the main route and model', () => {
    // The account route is what the sign-in wrote and the catalog advertises it, so it
    // wins even though the shipped pair is advertised too; only its effort is lowered.
    assert.deepEqual(fallbackSelection([official, account], flash), flashLow)
    assert.deepEqual(fallbackSelection([official, account], { ...flash, reasoningEffort: 'high' }), flashLow)
    // DeepSeek Flash does not advertise medium; an inherited unsupported value adapts to
    // an allowed level, while a model that does advertise medium keeps it.
    assert.deepEqual(fallbackSelection([official, account], { ...flash, reasoningEffort: 'medium' }), flashLow)
    const mediumModel = {
      id: 'other',
      name: 'Other',
      models: [{ id: 'm', name: 'M', reasoning: efforts('low', 'medium', 'high', 'max') }],
    }
    assert.deepEqual(
      fallbackSelection([mediumModel], { provider: 'other', model: 'm', reasoningEffort: 'medium' }),
      { provider: 'other', model: 'm', reasoningEffort: 'medium' },
    )
    // A product default the catalog dropped must not strand the ball on it.
    assert.deepEqual(
      fallbackSelection([official], { provider: 'deepseek-account', model: 'deepseek-flash' }),
      DEFAULT_MODEL,
    )
    // Nothing shipped is advertised: the first advertised model is the last resort, and its
    // catalog default is capped too (never inheriting a max just because it is the default).
    const other = {
      id: 'other',
      name: 'Other',
      models: [{ id: 'm', name: 'M', reasoning: { ...efforts('low', 'high', 'max'), defaultEffort: 'max' } }],
    }
    assert.deepEqual(fallbackSelection([other], undefined), { provider: 'other', model: 'm', reasoningEffort: 'low' })
    // No catalog at all: the shipped pair, so a caller always has something to route.
    assert.deepEqual(fallbackSelection([], undefined), DEFAULT_MODEL)
    assert.deepEqual(fallbackSelection([], { provider: 'gone', model: 'gone' }), DEFAULT_MODEL)
  })

  it('chooses the nearest catalog-advertised effort when low is unavailable', () => {
    assert.equal(capReasoningEffort('max', ['low', 'high', 'max']), 'low')
    assert.equal(capReasoningEffort('high', ['low', 'high', 'max']), 'low')
    assert.equal(capReasoningEffort('xhigh', ['low', 'medium', 'xhigh']), 'low')
    assert.equal(capReasoningEffort('medium', ['low', 'medium', 'high']), 'medium')
    assert.equal(capReasoningEffort('low', ['low', 'medium', 'xhigh']), 'low', 'allowed exact values stay')
    assert.equal(capReasoningEffort('low', ['off', 'medium', 'xhigh']), 'medium', 'unsupported low adapts to nearest allowed')
    // Pro-like models advertise only high/max: high is the nearest allowed level to low.
    assert.equal(capReasoningEffort('max', ['high', 'max']), 'high')
    assert.equal(capReasoningEffort('max', ['max']), 'max')
    // Lowest permitted fallback candidates, preferring low, minimal, medium, then off.
    assert.equal(capReasoningEffort('max', ['off', 'high']), 'off')
    assert.equal(capReasoningEffort('max', ['minimal', 'high']), 'minimal')
    assert.equal(capReasoningEffort('max', ['medium', 'xhigh']), 'medium')
    assert.equal(capReasoningEffort('max', ['off', 'medium']), 'medium')
    // An omitted effort uses the catalog default when it is below the cap, otherwise low.
    assert.equal(capReasoningEffort(undefined, ['low', 'high', 'max'], 'max'), 'low')
    assert.equal(capReasoningEffort(undefined, ['low', 'high', 'max']), 'low')
    assert.equal(capReasoningEffort(undefined, ['low', 'medium', 'high'], 'medium'), 'medium')
    assert.equal(capReasoningEffort(undefined, ['off', 'high'], 'off'), 'off')
    // Non-reasoning models must not receive an effort; unknown catalogs keep what they had.
    assert.equal(capReasoningEffort('max', []), undefined)
    assert.equal(capReasoningEffort('max', undefined), 'max')
    assert.equal(capReasoningEffort('custom-level', ['custom-level', 'max']), 'custom-level')
  })

  it('adapts a complete selection: strips effort for plain models, keeps unknown ones unchanged', () => {
    assert.deepEqual(adaptInheritedSelection(flash, [account]), flashLow)
    assert.deepEqual(adaptInheritedSelection(flash, [{
      id: 'acme', name: 'Acme', models: [{ id: 'plain', name: 'Plain' }],
    }]), flash, 'unknown model is returned unchanged')
    assert.deepEqual(adaptInheritedSelection({ provider: 'acme', model: 'plain', reasoningEffort: 'max' }, [{
      id: 'acme', name: 'Acme', models: [{ id: 'plain', name: 'Plain' }],
    }]), { provider: 'acme', model: 'plain' })
  })

  it('only lowers an elevated inherited effort on the same provider/model route', () => {
    assert.equal(inheritedReasoningEffort(flash, flashLow), 'low')
    assert.equal(inheritedReasoningEffort({ ...flash, reasoningEffort: 'high' }, flashLow), 'low')
    assert.equal(inheritedReasoningEffort({ ...flash, reasoningEffort: 'xhigh' }, flashLow), 'low')
    assert.equal(inheritedReasoningEffort(flash, { ...flash, reasoningEffort: 'high' }), 'high')
    // Lower/custom levels and other routes are never rewritten by migration.
    assert.equal(inheritedReasoningEffort({ ...flash, reasoningEffort: 'medium' }, flashLow), undefined)
    assert.equal(inheritedReasoningEffort({ ...flash, reasoningEffort: 'low' }, flashLow), undefined)
    assert.equal(inheritedReasoningEffort({ ...flash, provider: 'other' }, flashLow), undefined)
    assert.equal(inheritedReasoningEffort(flash, { provider: 'other', model: 'deepseek-flash', reasoningEffort: 'low' }), undefined)
    assert.equal(inheritedReasoningEffort(flash, { provider: flash.provider, model: flash.model }), undefined)
    assert.equal(inheritedReasoningEffort(flash, { ...flash, reasoningEffort: 'max' }), undefined)
  })

  it('reads the product default defensively', () => {
    const catalog = { modelCatalog: () => ({}) }
    assert.deepEqual(readProductDefault({ sessionController: catalog, agentDefaultModel: { currentSelection: () => flash } }), flash)
    // A missing or partial selection is not usable: the shipped pair covers the read.
    assert.equal(readProductDefault({ sessionController: catalog }), undefined)
    assert.equal(readProductDefault({
      sessionController: catalog,
      agentDefaultModel: { currentSelection: () => ({ provider: '', model: 'm' }) },
    }), undefined)
    assert.equal(readProductDefault({
      sessionController: catalog,
      agentDefaultModel: { currentSelection: () => ({ provider: 'p', model: 'm', reasoningEffort: '' }) },
    })?.reasoningEffort, undefined)
    // A config-editor write can leave the reference mid-update.
    assert.equal(readProductDefault({
      sessionController: catalog,
      agentDefaultModel: { currentSelection: () => { throw new Error('mid-update') } },
    }), undefined)
  })

  it('installs the capped fallback on the store and reports when it moved', async () => {
    const store = new ProfileStore(profile())
    const source = {
      sessionController: { modelCatalog: () => ({ groups: [official, account] }) },
      agentDefaultModel: { currentSelection: () => flash },
    }
    const refreshed = await refreshModelFallback(source, store)
    assert.deepEqual(refreshed.catalog.groups.map((group) => group.id), ['deepseek-official', 'deepseek-account'])
    assert.equal(refreshed.changed, true)
    assert.deepEqual(store.models(), { overlay: flashLow, background: flashLow })
    // The same answer again is not a move: a live session must not re-select.
    assert.equal((await refreshModelFallback(source, store)).changed, false)
  })

  it('leaves the store alone when the catalog read fails', async () => {
    const store = new ProfileStore(profile())
    const source = {
      sessionController: { modelCatalog: () => { throw new Error('catalog unavailable') } },
      agentDefaultModel: { currentSelection: () => flash },
    }
    // The caller decides: the runtime keeps the previous fallback and logs the failure.
    await assert.rejects(refreshModelFallback(source, store), /catalog unavailable/)
    assert.deepEqual(store.models().overlay, DEFAULT_MODEL)
  })

  it('prefers modelController.catalog over legacy sessionController and tolerates absent catalogs', async () => {
    const store = new ProfileStore(profile())
    // Direct modelController (dsh 0.3+).
    const viaDirect = await refreshModelFallback({
      modelController: { catalog: () => ({ groups: [official, account] }) },
      sessionController: {},
      agentDefaultModel: { currentSelection: () => flash },
    }, store)
    assert.deepEqual(viaDirect.catalog.groups.map((group) => group.id), ['deepseek-official', 'deepseek-account'])
    assert.equal(viaDirect.changed, true)
    assert.deepEqual(store.models(), { overlay: flashLow, background: flashLow })

    // Service lookup via ctx.get('modelController') when modelController mounts lazily.
    const viaLookup = await refreshModelFallback({
      sessionController: {},
      get: (name) => name === 'modelController' ? { catalog: () => ({ groups: [official] }) } : undefined,
      agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-flash' }) },
    }, store)
    assert.deepEqual(viaLookup.catalog.groups.map((group) => group.id), ['deepseek-official'])
    assert.equal(store.models().overlay.reasoningEffort, 'low', 'a product default without effort does not escape the cap')

    // Neither controller has a catalog yet: degrades cleanly to an empty catalog instead of throwing.
    const empty = await refreshModelFallback({ sessionController: {} }, store)
    assert.deepEqual(empty.catalog, { groups: [] })

    // Cordis Context proxy behavior: reading `.modelController` directly without `inject` throws,
    // so `readModelCatalog` must consult `get('modelController')` first and fall back safely.
    const cordisLikeWithController: Record<string, unknown> = {
      sessionController: {},
      get: (name: string) => name === 'modelController' ? { catalog: () => ({ groups: [official, account] }) } : undefined,
      agentDefaultModel: { currentSelection: () => flash },
    }
    Object.defineProperty(cordisLikeWithController, 'modelController', {
      get() { throw new Error('cannot get property "modelController" without inject') },
    })
    const viaCordis = await refreshModelFallback(cordisLikeWithController as never, store)
    assert.deepEqual(viaCordis.catalog.groups.map((group) => group.id), ['deepseek-official', 'deepseek-account'])

    const cordisLikePending: Record<string, unknown> = {
      sessionController: { modelCatalog: () => ({ groups: [official] }) },
      get: () => undefined,
    }
    Object.defineProperty(cordisLikePending, 'modelController', {
      get() { throw new Error('cannot get property "modelController" without inject') },
    })
    const viaLegacyFallback = await refreshModelFallback(cordisLikePending as never, store)
    assert.deepEqual(viaLegacyFallback.catalog.groups.map((group) => group.id), ['deepseek-official'])
  })
})
