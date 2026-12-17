import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

/**
 * 0.9.4: where the official Computer Use runtime already implements a behaviour, Skydive
 * uses that implementation instead of drawing its own. Concretely the operation border and
 * the visible virtual pointer now come from `@deepseek-ai/dsh-cua-animations` on Windows
 * too; the hand-drawn helper frame bridge must not be attached alongside it.
 *
 * These are source-level pins because the animator itself is an official native process
 * outside this repository; runtime behaviour of the official packages is covered by DSH.
 */
// tests -> host -> packages -> repo root
const read = (relative: string): string => readFileSync(new URL(`../../../${relative}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n')

describe('official CUA animations policy (0.9.4)', () => {
  const patch = read('packages/bundle/cordis.patch.yml')
  const runtime = read('packages/host/src/skydive.ts')
  const client = read('packages/client-settings/client.js')

  it('keeps the official ui-cua runtime enabled with operation animations on and app-cast preview off', () => {
    assert.match(patch, /- id: ui-cua\n\s+config:\n\s+enabled: true\n\s+#[\s\S]{0,500}?\n\s+blockSystemInput: false\n\s+# The app-cast window previews are the official floating preview; keep them off\.\n\s+blockPreview: true\n\s+# Keep the official operation animations \(cobalt border \+ virtual pointer\) on\.\n\s+blockAnimations: false/)
  })

  it('does not disable the official cua-animations row on win32 (or any platform) anymore', () => {
    // Any id row (not a comment) that disables cua-animations would remove the official
    // cobalt border + virtual pointer. The bundle must not carry such an override.
    assert.equal(/- id: cua-animations\s*\n\s+disabled:/.test(patch), false)
    assert.equal(/platform === 'win32'[\s\S]{0,80}cua-animations/.test(patch), false)
    assert.match(patch, /cua-animations animator on BOTH Windows and macOS/)
  })

  it('SkydiveRuntime no longer attaches the hand-drawn observation-frame bridge', () => {
    const code = runtime.replaceAll(/\/\*[\s\S]*?\*\//g, '').replaceAll(/^\s*\/\/.*$/gm, '')
    assert.equal(/\battachCuaFrame\s*\(/.test(code), false, 'runtime must not start the legacy frame bridge')
    assert.equal(/\.cuaFrame\s*\.\s*stop\s*\(/.test(code), false)
    assert.equal(/this\.cuaFrame\s*=/.test(code), false)
    assert.match(code, /import type \{ CuaOperationSubmitEvent \} from '\.\/cua-frame\.ts'/)
  })

  it('removes the Skydive-only observation border switch from the settings UI', () => {
    assert.equal(client.includes("frameToggle: '显示操作窗口边框'"), false)
    assert.equal(client.includes("frameToggle: 'Show the operation window border'"), false)
    assert.equal(client.includes('/.dsh-skydive/observation-frame'), false)
    assert.equal(client.includes('Operation window border'), false)
    assert.equal(client.includes('操作窗口边框'), false)
  })
})
