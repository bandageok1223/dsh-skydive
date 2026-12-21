/**
 * Keep the foreground Skydive preset focused on desktop-assistant tools.
 *
 * The desktop profile also mounts workspace MCP suites (Godot, earshot,
 * cartographer, ...) and generic development tools at app scope. Those tools
 * are inherited by every agent, so a Skydive turn was shipping 130 tool
 * definitions (~122 KB, about 100 KB of them unrelated MCP helpers) on every
 * model request. This preset-local mask removes inherited tools outside the
 * desktop workflow while leaving the main DSH agent, code_agent workers and
 * other presets untouched. Tools registered by this preset itself stay
 * visible (tools.restrict only masks inherited registrations).
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-tools'

/** Cordis plugin name. */
export const name = 'skydive-tool-mask'

/** Inherited/self tool names intentionally offered to the Skydive agent. */
export const SKYDIVE_TOOL_ALLOWLIST: ReadonlySet<string> = new Set([
  'ask_user_question',
  'bash',
  'code_agent',
  'code_agent_status',
  'code_agent_stop',
  'cua_run_code',
  'guide_annotate',
  'pwsh',
  'sky_batch',
  'web_fetch',
  'web_search',
])

/**
 * Mask tools inherited by a Skydive agent. Exported for focused unit tests.
 * @param agent - the newly created Scoped agent.
 * @returns a disposer when a restriction was installed; undefined when there is nothing to mask.
 */
export function maskSkydiveTools(agent: Agent): (() => void) | undefined {
  if (agent.session.header.agentPreset !== 'computer-use') return undefined
  const definitions = agent.ctx.tools.getAll(agent)
  const deny = definitions.map(definition => definition.name).filter(tool => !SKYDIVE_TOOL_ALLOWLIST.has(tool))
  if (deny.length === 0) return undefined
  return agent.ctx.tools.restrict({ deny })
}

/** Install the mask for every Skydive agent created in this preset. */
export function apply(ctx: Context): void {
  const agents = new Set<Agent>()
  const masks = new Map<Agent, () => void>()
  let refreshing = false
  /**
   * Recompute from the unfiltered registry. MCP suites on this desktop register
   * asynchronously: the 2026-12-21 restart showed all 16 earshot audio tools
   * arriving after agent/created, bypassing a one-shot snapshot and consuming
   * 24,523 of 45,348 tool-schema characters in the voice request. `restrict`
   * compiles a static deny set, so lift the previous mask, read again and
   * install the new snapshot whenever the registry changes.
   */
  const refresh = (agent: Agent): void => {
    if (!agents.has(agent) || refreshing) return
    refreshing = true
    try {
      masks.get(agent)?.()
      masks.delete(agent)
      const dispose = maskSkydiveTools(agent)
      if (dispose !== undefined) masks.set(agent, dispose)
    } catch {
      // A future DSH without the restrict contract must not stop the agent from
      // starting; it simply keeps the inherited tool list.
    } finally {
      refreshing = false
    }
  }
  ctx.on('agent/created', ({ agent }) => {
    if (agent.session.header.agentPreset !== 'computer-use') return undefined
    agents.add(agent)
    refresh(agent)
    return undefined
  }, { global: true })
  ctx.on('tools/change', () => {
    // Disposing/appending a restriction emits tools/change again; `refreshing`
    // collapses those nested notifications into the one authoritative pass.
    for (const agent of [...agents]) refresh(agent)
    return undefined
  }, { global: true })
  ctx.on('agent/disposed', ({ agent }) => {
    masks.get(agent)?.()
    masks.delete(agent)
    agents.delete(agent)
    return undefined
  }, { global: true })
  ctx.effect(() => () => {
    for (const dispose of masks.values()) dispose()
    masks.clear()
    agents.clear()
  })
}
