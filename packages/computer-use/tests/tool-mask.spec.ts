import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { apply, maskSkydiveTools, SKYDIVE_TOOL_ALLOWLIST } from '../src/tool-mask.ts'

function fakeAgent(preset: string, names: readonly string[]) {
  let denied: readonly string[] | undefined
  let disposed = 0
  const agent = {
    session: { header: { agentPreset: preset } },
    ctx: {
      tools: {
        getAll: (scope: unknown) => {
          expect(scope).toBe(agent)
          return names.map(name => ({ name }))
        },
        restrict: (filter: { deny?: readonly string[] }) => {
          denied = filter.deny
          return () => { disposed += 1 }
        },
      },
    },
  }
  return { agent: agent as unknown as Agent, denied: () => denied, disposed: () => disposed }
}

describe('Skydive inherited-tool mask', () => {
  it('masks only inherited tools outside the desktop-assistant allowlist for the Skydive preset', () => {
    const names = [
      'ask_user_question', 'code_agent', 'code_agent_status', 'code_agent_stop', 'cua_run_code',
      'guide_annotate', 'pwsh', 'sky_batch', 'web_fetch', 'web_search',
      'mcp__godot__godot_game_get', 'mcp__earshot__measure', 'mcp__cartographer__cartographer_map',
      'mcp__godot__godot_scene_save', 'ui_design', 'purge_apply', 'purge_revert', 'load_workspace_dependencies',
      'list_mcp_resources', 'read_mcp_resource',
    ]
    const setup = fakeAgent('computer-use', names)
    const dispose = maskSkydiveTools(setup.agent)
    expect(dispose).toBeTypeOf('function')
    const denied = setup.denied() ?? []
    expect(denied.length).toBeGreaterThan(0)
    for (const name of denied) expect(SKYDIVE_TOOL_ALLOWLIST.has(name)).toBe(false)
    expect(denied).toContain('mcp__godot__godot_game_get')
    expect(denied).toContain('mcp__earshot__measure')
    expect(denied).toContain('mcp__cartographer__cartographer_map')
    expect(denied).toContain('ui_design')
    expect(denied).toContain('purge_apply')
    expect(denied).toContain('load_workspace_dependencies')
    for (const kept of names.slice(0, 10)) expect(denied).not.toContain(kept)
    dispose?.()
    expect(setup.disposed()).toBe(1)
  })

  it('leaves every other agent preset untouched and ignores an already-masked empty list', () => {
    const main = fakeAgent('default', ['cua_run_code', 'mcp__godot__godot_game_get'])
    expect(maskSkydiveTools(main.agent)).toBeUndefined()
    expect(main.denied()).toBeUndefined()
    const clean = fakeAgent('computer-use', ['cua_run_code', 'pwsh', 'web_search'])
    expect(maskSkydiveTools(clean.agent)).toBeUndefined()
    expect(clean.denied()).toBeUndefined()
  })

  it('recomputes the mask when late MCP tools register after agent creation', () => {
    const names = ['cua_run_code', 'pwsh', 'sky_batch']
    let denied: readonly string[] | undefined
    let disposed = 0
    const handlers = new Map<string, (...args: any[]) => any>()
    const agent: any = {
      session: { header: { agentPreset: 'computer-use' } },
      ctx: { tools: {
        getAll: () => names.map(name => ({ name })),
        restrict: (filter: { deny?: readonly string[] }) => {
          denied = filter.deny
          return () => { disposed += 1 }
        },
      } },
    }
    const ctx: any = {
      on: (event: string, handler: (...args: any[]) => any) => { handlers.set(event, handler) },
      effect: (install: () => () => void) => install(),
    }
    apply(ctx)
    handlers.get('agent/created')?.({agent})
    expect(denied).toBeUndefined()
    names.push('mcp__earshot__measure', 'mcp__earshot__critique')
    handlers.get('tools/change')?.()
    expect(denied).toEqual(['mcp__earshot__measure', 'mcp__earshot__critique'])
    expect(disposed).toBeLessThanOrEqual(1)
    names.push('mcp__godot__godot_game_get')
    handlers.get('tools/change')?.()
    expect(denied).toContain('mcp__godot__godot_game_get')
    expect(denied).not.toContain('cua_run_code')
    handlers.get('agent/disposed')?.({agent})
    expect(disposed).toBeGreaterThanOrEqual(2)
  })

  it('is mounted in the foreground preset and carries the live-narration/native-popup guardrails', () => {
    const patch = readFileSync(new URL('../../bundle/cordis.patch.yml', import.meta.url), 'utf8')
    expect(patch).toContain("name: 'dsh-skydive/computer-use/tool-mask'")
    expect(patch).toContain('Before EVERY later tool batch')
    expect(patch).toContain('Native popups')
    expect(patch).toContain('Do not replace them with PIL.ImageGrab or PowerShell OCR')
    expect(patch).toContain('retry at most once')
    expect(patch).toContain('Visible native mouse and keyboard')
    expect(patch).toContain('useSystemInput: true')
    expect(patch).toContain('Do NOT replace a requested GUI action')
    expect(patch).toContain('do NOT call `getAccessibilityTree()` on Notepad')
    expect(patch).toContain('blockSystemInput: false')
    expect(patch).toContain('Under Skydive\'s 完全权限 (full access) the user has delegated judgment to you')
    expect(patch).toContain('Do not call `ask_user_question` to request permission')
  })
})
