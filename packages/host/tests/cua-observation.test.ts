import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { isObservationOnlyCuaArguments } from '../src/cua-observation.ts'

const args = (code: string) => JSON.stringify({ code })

describe('CUA phase heuristic for queued voice promotion', () => {
  it('recognizes the real standalone screenshot/timer self-review programs as observation-only', () => {
    assert.equal(isObservationOnlyCuaArguments(args('try { const w = globalThis.__sky.win; await new Promise(r=>setTimeout(r,3500)); inspect(await w.getScreenshot()); } catch(e){ inspect(String(e).slice(0,500)); }')), true)
    assert.equal(isObservationOnlyCuaArguments(args('const t = await g.win.getAccessibilityTree({maxDepth:1,maxElements:5}); inspect(t);')), true)
    assert.equal(isObservationOnlyCuaArguments(args('inspect(await g.chrome.getWindows());')), true)
  })

  it('protects every program that can change desktop state, including action plus verification batches', () => {
    assert.equal(isObservationOnlyCuaArguments(args('await w.click([228,520]); await new Promise(r=>setTimeout(r,5000)); inspect(await w.getScreenshot());')), false)
    assert.equal(isObservationOnlyCuaArguments(args('await w.scroll({x:700,y:700,deltaLinesY:-6,deltaLinesX:0}); inspect(await w.getScreenshot());')), false)
    assert.equal(isObservationOnlyCuaArguments(args('await w.typeText("hello"); inspect(await w.getScreenshot());')), false)
    assert.equal(isObservationOnlyCuaArguments(args('await g.chrome.activate(); inspect(await w.getTree?.());')), false)
    assert.equal(isObservationOnlyCuaArguments(args('const m = w["click"]; await m([1,2]); inspect(await w.getScreenshot());')), false)
    assert.equal(isObservationOnlyCuaArguments(args('eval("w.click([1,2])"); inspect(await w.getScreenshot());')), false)
  })

  it('defaults to the safe in-flight queue for malformed or ambiguous input', () => {
    assert.equal(isObservationOnlyCuaArguments(undefined), false)
    assert.equal(isObservationOnlyCuaArguments('{'), false)
    assert.equal(isObservationOnlyCuaArguments(args('')), false)
    assert.equal(isObservationOnlyCuaArguments(args('await w.getScreenshot();')), true)
    assert.equal(isObservationOnlyCuaArguments(args('somethingUnknown(await w.getScreenshot());')), true, 'unknown JS is still observation-only unless it names a desktop mutation')
    assert.equal(isObservationOnlyCuaArguments(args('await w.getScreenshot(); /* click afterwards */')), false, 'conservative: even a mutator word in a comment delays takeover')
  })
})
