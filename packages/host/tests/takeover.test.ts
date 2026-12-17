import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const skydive = readFileSync(join(here, '../src/skydive.ts'), 'utf8')
const worker = readFileSync(join(here, '../../native-selection/src/windows-takeover-worker.js'), 'utf8')
const monitor = readFileSync(join(here, '../../native-selection/src/takeover-monitor.js'), 'utf8')

describe('take-over watcher wiring', () => {
  it('starts the physical-input watcher with the turn and stops it when the turn ends', () => {
    assert.match(skydive, /private beginTurn\(\): void \{\n(?:.*\n){0,8}?\s+this\.startTakeoverWatch\(\)\n/)
    assert.match(skydive, /private finishTurn\(\): void \{\n\s+this\.stopTakeoverWatch\(\)\n/)
    assert.match(skydive, /this\.stopBalancePoll\(\)\n\s+this\.stopTakeoverWatch\(\)\n\s+this\.stopCircleGestureWatch\(\)\n\s+this\.clearDirty\(\)/)
    assert.match(skydive, /private stopTakeoverWatch\(\): void \{\n\s+this\.takeoverMonitor\?\.stop\(\)\n\s+this\.takeoverMonitor = undefined\n\s+\}/)
  })

  it('a physical press stops the turn without counting an answer to a pending question as take-over', () => {
    assert.match(skydive, /private onUserTakeover\(source: 'key' \| 'mouse'\): void \{\n\s+if \(!this\.turnRunning\) return\n\s+if \(this\.pending !== undefined \|\| this\.questionBody !== undefined\n\s+\|\| this\.pendingApproval !== undefined \|\| this\.approvalBody !== undefined\) return/)
    assert.match(skydive, /this\.broadcast\(\{ type: 'takeover', source \}\)\n\s+this\.broadcast\(\{ type: 'annotation-clear' \}\)\n\s+this\.stopTranslation\(\)\n\s+this\.run\('stop', \(\) => this\.stopTurn\(epoch\)\)/)
  })

  it('excludes the helper process so clicking the Skydive panel is not a take-over', () => {
    assert.match(skydive, /excludePids: \(\) => \(this\.helperPid === undefined \? \[\] : \[this\.helperPid\]\)/)
  })

  it('only watches on Windows and reports through worker messages', () => {
    assert.match(monitor, /if \(process\.platform !== 'win32'\) return undefined/)
    assert.match(monitor, /new Worker\(new URL\('\.\/windows-takeover-worker\.js', import\.meta\.url\)/)
    assert.match(monitor, /worker\.unref\(\)/)
    assert.match(monitor, /quitWindowsThread\(threadId\)/)
    assert.match(worker, /PeekMessageW\(msg, null, 0, 0, 0\)\nparentPort\.postMessage\(\{ type: 'ready', threadId: GetCurrentThreadId\(\) \}\)/)
  })

  it('ignores injected (agent SendInput) key and mouse events', () => {
    assert.match(worker, /const LLKHF_INJECTED = 0x10/)
    assert.match(worker, /const LLMHF_INJECTED = 0x01/)
    assert.match(worker, /if \(\(!injected \|\| ALLOW_INJECTED\) && !excluded\.has\(pidOf\(GetForegroundWindow\(\)\)\)\) fire\('key'\)/)
    assert.match(worker, /if \(\(!injected \|\| ALLOW_INJECTED\) && !altHeld\(\) && !excluded\.has\(pidOf\(WindowFromPoint\(info\.pt\)\)\)\) fire\('mouse'\)/)
  })

  it('exempts the Circle-to-Ask Alt gesture without changing other key or mouse take-over rules', () => {
    assert.match(worker, /const VK_MENU = 0x12\nconst VK_LMENU = 0xA4\nconst VK_RMENU = 0xA5/)
    assert.match(worker, /const GetAsyncKeyState = user32\.func\('int16 __stdcall GetAsyncKeyState\(int vKey\)'\)/)
    assert.match(worker, /function isAltKey\(vkCode\) \{\n\s+return vkCode === VK_MENU \|\| vkCode === VK_LMENU \|\| vkCode === VK_RMENU\n\}/)
    assert.match(worker, /function altHeld\(\) \{\n\s+try \{\n\s+return \(GetAsyncKeyState\(VK_MENU\) & 0x8000\) !== 0\n\s+\} catch \{\n\s+return false\n\s+\}\n\}/)
    assert.match(worker, /if \(!isAltKey\(info\.vkCode\)\) \{\n\s+const injected = \(info\.flags & \(LLKHF_INJECTED \| LLKHF_LOWER_IL_INJECTED\)\) !== 0\n\s+if \(\(!injected \|\| ALLOW_INJECTED\) && !excluded\.has\(pidOf\(GetForegroundWindow\(\)\)\)\) fire\('key'\)\n\s+\}/)
    assert.match(worker, /if \(\(!injected \|\| ALLOW_INJECTED\) && !altHeld\(\) && !excluded\.has\(pidOf\(WindowFromPoint\(info\.pt\)\)\)\) fire\('mouse'\)/)
    assert.equal(/GetAsyncKeyState\(VK_MENU\)/.test(worker.match(/const keyboard = lib\.register\([\s\S]*?lib\.pointer\('DshSkydiveTkoHookProc'\)\)/)?.[0] ?? ''), false, 'other keys held together with Alt still take over')
  })

  it('the injected-input smoke-test switch is off unless the marker file exists', () => {
    assert.match(worker, /const ALLOW_INJECTED = workerData\?\.allowInjected === true/)
    assert.match(skydive, /allowInjected: \(\) => existsSync\(dshHomePath\('dsh-skydive', 'takeover-accept-injected'\)\)/)
  })
})
