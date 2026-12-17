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
  const masks = new Map<object, () => void>()
  const attach = (agent: Agent): void => {
    if (masks.has(agent)) return
    try {
      const dispose = maskSkydiveTools(agent)
      if (dispose !== undefined) masks.set(agent, dispose)
    } catch {
      // A future DSH without the restrict contract must not stop the agent from
      // starting; it simply keeps the inherited tool list.
    }
  }
  ctx.on('agent/created', ({ agent }) => {
    attach(agent)
    return undefined
  }, { global: true })
  ctx.on('agent/disposed', ({ agent }) => {
    masks.get(agent)?.()
    masks.delete(agent)
    return undefined
  }, { global: true })
  ctx.effect(() => () => {
    for (const dispose of masks.values()) dispose()
    masks.clear()
  })
}
