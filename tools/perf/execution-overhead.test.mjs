import test from 'node:test'
import assert from 'node:assert/strict'
import { analyzeExecutionOverhead, isYtDlpInvocation, literalTimerMs } from './analyze-execution-overhead.mjs'

test('literal timer extraction ignores variable polling intervals and does not add separate timers twice', () => {
  assert.deepEqual(literalTimerMs('const p=ms=>new Promise(r=>setTimeout(r,ms)); await win.click([1,2]); await new Promise(r=>setTimeout(r,2500));'), { totalMs: 2500, delays: [2500] })
  assert.equal(literalTimerMs('setTimeout(()=>{done()}, 800)').totalMs, 800)
})

test('only actual yt-dlp commands count as blocking network executions', () => {
  assert.equal(isYtDlpInvocation("$cmds='yt-dlp','python'; Get-Command $c"), false)
  assert.equal(isYtDlpInvocation('& yt-dlp.exe --flat-playlist --socket-timeout 3 URL'), true)
  assert.equal(isYtDlpInvocation('$x=1; yt-dlp --dump-json URL'), true)
  assert.equal(isYtDlpInvocation('Write-Output "yt-dlp failed"'), false)
})

test('real-duration partition excludes timers in branches that did not execute', () => {
  const events = [
    { type: 'turn/start', time: 0 },
    { type: 'tool/call', time: 10, data: { name: 'cua_run_code', callId: 'a', arguments: JSON.stringify({ code: 'if(false){await new Promise(r=>setTimeout(r,3000))}' }) } },
    { type: 'tool/result', time: 229, data: { message: { toolCallId: 'a' } } },
    { type: 'tool/call', time: 300, data: { name: 'cua_run_code', callId: 'b', arguments: JSON.stringify({ code: 'await new Promise(r=>setTimeout(r,2500)); await win.click([1,2]); await win.getScreenshot()' }) } },
    { type: 'tool/result', time: 3264, data: { message: { toolCallId: 'b' } } },
    { type: 'tool/call', time: 4000, data: { name: 'pwsh', callId: 'c', arguments: JSON.stringify({ command: 'yt-dlp --dump-json URL' }) } },
    { type: 'tool/result', time: 10000, data: { message: { toolCallId: 'c' } } },
    { type: 'turn/end', time: 11000 },
  ]
  const r = analyzeExecutionOverhead(events)
  assert.equal(r.turns[0].cuaAttributableSleepMs, 2500)
  assert.equal(r.turns[0].cuaWorkMs, 683)
  assert.equal(r.turns[0].networkBlockingMs, 6000)
  assert.equal(r.summary.toolWallMs, 9183)
})

test('adaptive variable-delay polling has zero literal blind-wait attribution', () => {
  const events = [
    { type: 'turn/start', time: 0 },
    { type: 'tool/call', time: 10, data: { name: 'cua_run_code', callId: 'x', arguments: JSON.stringify({ code: 'new Promise(r=>setTimeout(r,intervalMs)); await win.getScreenshot(); await win.getScreenshot()' }) } },
    { type: 'tool/result', time: 410, data: { message: { toolCallId: 'x' } } },
    { type: 'turn/end', time: 500 },
  ]
  const r = analyzeExecutionOverhead(events)
  assert.equal(r.summary.cuaAttributableSleepMs, 0)
  assert.equal(r.summary.cuaWorkMs, 400)
})
