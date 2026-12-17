import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

const here = fileURLToPath(new URL('.', import.meta.url))
const source = (relative: string): string => readFileSync(join(here, relative), 'utf8').replaceAll('\r\n', '\n')

describe('ball OS click-through hit testing', () => {
  it('defaults the transparent ball window to ignore-mouse and polls real OS cursor against renderer regions', () => {
    const main = source('../src/main.ts')
    assert.match(main, /created\.setIgnoreMouseEvents\(true, \{ forward: true \}\)/)
    assert.match(main, /ipcMain\.on\('skydive:hit-regions'/)
    assert.match(main, /function refreshBallHover\(\): void/)
    assert.match(main, /screen\.getCursorScreenPoint\(\)/)
    assert.match(main, /win\.getBounds\(\)/)
    assert.match(main, /ballHitRegions\.some\(\(rect\) => x >= rect\.x && x < rect\.x \+ rect\.width && y >= rect\.y && y < rect\.y \+ rect\.height\)/)
    assert.match(main, /ballHoverTimer = setInterval\(refreshBallHover, 30\)/)
    assert.match(main, /if \(ballAgentInputCloak \|\| !ballHoverInteractive\) \{\s+win\.setIgnoreMouseEvents\(true, \{ forward: true \}\)/s)
    assert.match(main, /win\.setIgnoreMouseEvents\(false\)/)
    assert.match(main, /win\.webContents\.sendInputEvent\(\{ type: 'mouseMove', x: Math\.round\(cursor\.x - bounds\.x\), y: Math\.round\(cursor\.y - bounds\.y\) \}\)/)
    assert.match(main, /created\.on\('show'[\s\S]{0,160}ballHoverInteractive = false/)
    assert.match(source('../preload.cjs'), /setHitRegions\(regions, hold\)[\s\S]{0,140}skydive:hit-regions/)
  })

  it('coordinates the agent-input cloak with the hover hit-test owner', () => {
    const overlays = source('../src/overlays.ts')
    const cloak = source('../src/cloak.ts')
    assert.match(overlays, /setBallClickThrough\?: \(clickThrough: boolean\) => void/)
    assert.match(overlays, /if \(deps\.setBallClickThrough\) \{\s+deps\.setBallClickThrough\(clickThrough\)/s)
    assert.match(cloak, /applyClickThrough\?: \(window: CloakWindow, clickThrough: boolean\) => void/)
    assert.match(cloak, /if \(applyClickThrough\) applyClickThrough\(ball, true\)/)
    assert.match(cloak, /if \(applyClickThrough\) applyClickThrough\(ball, false\)/)
    assert.match(source('../src/main.ts'), /ballHoverInteractive = false\s+syncBallMouse\(\)\s+if \(!clickThrough\) refreshBallHover\(\)/)
  })

  it('renderer publishes only visible widget surfaces and the mark halo, never the dormant rectangle', () => {
    const shell = source('../assets/shell.js')
    assert.match(shell, /const HIT_SURFACES = \['indicator', 'capsule', 'composer', 'panel'\]/)
    assert.match(shell, /const INDICATOR_HALO = 12/)
    assert.match(shell, /style\.pointerEvents === 'none'/)
    assert.match(shell, /const halo = id === 'indicator' \? INDICATOR_HALO : 0/)
    assert.match(shell, /width: Math\.round\(rect\.width \+ halo \* 2\)/)
    assert.match(shell, /const hold = pointerHeld \|\| dragging \|\| mouseButtonHeld/)
    assert.match(shell, /api\.setHitRegions\?\.\(regions, hold\)/)
    assert.match(shell, /new MutationObserver\(scheduleHitRegionsRefresh\)/)
    assert.match(shell, /document\.addEventListener\('transitionend', scheduleHitRegionsRefresh, true\)/)
    assert.match(shell, /setInterval\(\(\) => publishHitRegions\(\), 500\)/)
    assert.match(shell, /publishHitRegions\(true\)/)
  })

  it('does not show the hover X for the whole transparent window', () => {
    const css = source('../assets/skydive-bar.css')
    assert.equal(css.includes('body.hovering #minimize'), false)
    assert.equal(css.includes('body:not(.expanded) #widget:hover #minimize'), false)
    assert.match(css, /#indicator:hover #minimize,\s+#indicator:focus-within #minimize/)
  })
})
