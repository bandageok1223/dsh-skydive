import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

const here = dirname(fileURLToPath(import.meta.url))
const patch = readFileSync(join(here, '../cordis.patch.yml'), 'utf8').replaceAll('\r\n', '\n')

function presetSection(id, nextId) {
  const start = patch.indexOf(`- id: ${id}`)
  const end = patch.indexOf(`- id: ${nextId}`, start)
  assert.ok(start >= 0, `missing ${id}`)
  assert.ok(end > start, `missing ${nextId} after ${id}`)
  return patch.slice(start, end)
}

const preset = presetSection('preset-computer-use', 'skydive-code-agent-registry')

function personaPrefix(section) {
  const marker = 'prefix: |-\n'
  const start = section.indexOf(marker)
  assert.ok(start >= 0, 'persona must use the literal `|-` block so the fast rules keep their line breaks')
  const bodyStart = start + marker.length
  const end = section.indexOf('\n          - id: tool-bash', bodyStart)
  assert.ok(end > bodyStart, 'persona block is unterminated')
  return section.slice(bodyStart, end)
    .split('\n')
    .map((line) => (line.startsWith('                ') ? line.slice(16) : line))
    .join('\n')
    .trimEnd()
}

const prefix = personaPrefix(preset)

describe('Skydive fast CUA persona', () => {
  it('keeps the existing GUI-tool, guide and delegation assertions intact', () => {
    assert.match(preset, /cua_run_code/)
    assert.match(preset, /cua\.listApps\(\)/)
    assert.match(preset, /getScreenshot\(\)/)
    assert.match(preset, /getAccessibilityTree\(\)/)
    assert.match(preset, /guide_annotate/)
    assert.match(preset, /code_agent/)
    assert.equal(preset.includes('desktop_'), false)
    assert.equal(preset.includes('computer_use'), false)
    // The agent loop registers only `provider` and `model`; an unknown prompt variable fails assembly.
    const variables = [...prefix.matchAll(/\{\{([^{}]+)\}\}/g)].map((match) => match[1])
    assert.deepEqual([...new Set(variables)], ['model'])
    // Row-level wiring that the fast rules must not disturb.
    assert.match(preset, /- id: tool-guide-annotate\n\s+name: 'dsh-skydive\/computer-use\/guide'/)
    assert.match(preset, /- id: tool-code-agent\n\s+name: 'dsh-skydive\/computer-use\/code-agent'/)
    assert.equal(preset.includes('id: tool-computer-use'), false)
  })

  it('caches App/Window handles on globalThis and forbids repeated resolution / capability probes', () => {
    assert.match(prefix, /persistent, per-agent REPL/)
    assert.match(prefix, /globalThis/)
    assert.match(prefix, /Never overwrite the global `cua`/)
    assert.match(prefix, /never re-declare `const` handles on every call/)
    assert.match(prefix, /g\.__sky\.chromeWin \?\?=/)
    assert.match(prefix, /Reuse the cached app\/window for every later step/)
    assert.match(prefix, /at most once per session/)
    assert.match(prefix, /Do not repeat `listApps`\/`getApp`\/`getWindows` while the cache works/)
    assert.match(prefix, /never invent a bundle id or marketing name/)
    assert.match(prefix, /STALE_SNAPSHOT/)
    assert.match(prefix, /WINDOW_CHANGED/)
    assert.match(prefix, /drop only that cache entry, resolve once again, update `globalThis`/)
    assert.match(prefix, /retry only the failed step/)
    assert.match(prefix, /Never replay an action that already returned `dispatched: true`/)
  })

  it('asks for one program per known sequence with per-step read-back and a stop on surprises', () => {
    assert.match(prefix, /Finish a known, deterministic sequence inside one `cua_run_code` program: resolve target → act → read back → stop on the first failure/)
    assert.match(prefix, /Do not spend separate model round-trips on one obvious click or one text entry/)
    assert.match(prefix, /verify with fresh evidence: the next accessibility tree, the field's new value, or the action result plus changed UI/)
    assert.match(prefix, /Batch only background steps whose targets and outcome are already known, with no destructive or irreversible effect/)
    assert.match(prefix, /when a new window, dialog or unknown state appears, stop and re-plan/)
    // Official foreground rule stays intact.
    assert.match(prefix, /For `useSystemInput: true` or foreground input keep the official rule: one gesture or one field per program/)
  })

  it('pins the real accessibility read options and keeps screenshots opt-in', () => {
    assert.match(prefix, /The only read options are `maxElements`, `maxDepth`, `includeMenus`, `showDiff` and `details`/)
    assert.match(prefix, /there is no `query` option/)
    assert.equal(/getAccessibilityTree\(\{[^}]*\bquery\b/.test(prefix), false, 'the persona must not show a non-existent query parameter')
    assert.match(prefix, /Read `getAccessibilityTree\(\)` before using element ids, and use ids only from the latest tree/)
    assert.match(prefix, /On Windows AX is window-scoped and app-level AX is unavailable/)
    assert.match(prefix, /Do not call `getScreenshot\(\)` or `inspect\(await win\.getScreenshot\(\)\)` by default/)
    assert.match(prefix, /only when the tree is missing\/thin, or pixels\/canvas are required/)
    assert.match(prefix, /never the whole tree or whole image/)
    assert.match(prefix, /`cua\.getState\(\)` only lists apps and browsers; it is not a window-content read/)
  })

  it('stops on named failures and carries an explicit end-of-program self-check', () => {
    for (const code of ['APP_NOT_FOUND', 'APP_ACCESS_DENIED', 'APP_APPROVAL_UNAVAILABLE', 'SCREENSHOT_REQUIRED', 'WINDOW_CHANGED', 'STALE_SNAPSHOT']) {
      assert.match(prefix, new RegExp(code))
    }
    assert.match(prefix, /Never repeat a successful action "to make sure", and never retry in a loop/)
    assert.match(prefix, /Before ending a `cua_run_code` program, self-check: \(1\) did every required action dispatch, \(2\) does a fresh read .* show the intended change is complete, \(3\) did anything unexpected open\?/)
    assert.match(prefix, /inspect only the final evidence and stop/)
  })

  it('ships two compact cached/batch/read-back templates with balanced code fences', () => {
    const fences = [...prefix.matchAll(/^ {2,}```/gm)]
    assert.equal(fences.length, 4, 'two fenced TypeScript templates open and close')
    assert.equal((prefix.match(/```ts/g) ?? []).length, 2)
    assert.match(prefix, /A\) cached resolve \+ known sequence \+ read-back:/)
    assert.match(prefix, /B\) cheap observe, then a same-program element action only when the target is unambiguous:/)
    assert.match(prefix, /g\.__sky\.chrome \?\?= await cua\.getApp\(info\.id\)/)
    assert.match(prefix, /g\.__sky\.chromeWin = await g\.__sky\.chrome\.getWindow\(wi\.windowId\)/)
    assert.match(prefix, /const t = await w\.getAccessibilityTree\(\{ maxDepth: 8, maxElements: 500, showDiff: true \}\)/)
    assert.match(prefix, /const tree = await w\.getAccessibilityTree\(\{ maxDepth: 10, maxElements: 600 \}\)/)
    assert.match(prefix, /invoke\(id\)\/setValue\(id, value\)/)
    assert.match(prefix, /Never guess an id or a coordinate, and never reuse ids from an older tree/)
    assert.equal(prefix.includes('{{cwd}}'), false)
  })
})
