import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'

const here = import.meta.dirname
const text = (path: string): string => readFileSync(join(here, path), 'utf8').replace(/\r\n/g, '\n')
const skydive = text('../src/skydive.ts')
const altMonitor = text('../../native-selection/src/alt-monitor.js')
const altWorker = text('../../native-selection/src/windows-alt-worker.js')
const win32Thread = text('../../native-selection/src/win32-thread.js')
const nativeIndex = text('../../native-selection/src/index.js')
const nativeTypes = text('../../native-selection/src/index.d.ts')

describe('Circle-to-Ask Alt gesture watcher', () => {
  it('exports startAltMonitor and its public types from native-selection', () => {
    assert.match(nativeIndex, /export \{ startAltMonitor \} from '\.\/alt-monitor\.js'/)
    assert.match(nativeTypes, /export interface AltMonitorOptions \{[\s\S]*?onArmed: \(armed: boolean\) => void/)
    assert.match(nativeTypes, /export interface AltMonitor \{\n\s+stop\(\): void\n\}/)
    assert.match(nativeTypes, /export function startAltMonitor\(options: AltMonitorOptions\): AltMonitor \| undefined/)
  })

  it('keeps the monitor Windows-only, 120 ms debounced, unrefed, and stoppable', () => {
    assert.match(altMonitor, /const DEBOUNCE_MS = 120/)
    assert.match(altMonitor, /if \(process\.platform !== 'win32'\) return undefined/)
    assert.match(altMonitor, /new Worker\(new URL\('\.\/windows-alt-worker\.js', import\.meta\.url\)/)
    assert.match(altMonitor, /const wait = DEBOUNCE_MS - \(Date\.now\(\) - lastEmittedAt\)/)
    assert.match(altMonitor, /timer = setTimeout\(flush, wait\)\n\s+timer\.unref\?\.\(\)/)
    assert.match(altMonitor, /worker\.unref\(\)/)
    assert.match(altMonitor, /void worker\.terminate\(\)/)
    assert.match(altMonitor, /if \(threadId !== undefined\) quitWindowsThread\(threadId\)/)
    assert.match(altMonitor, /if \(!stopped\) options\.onError\?\.\(error instanceof Error \? error\.message : String\(error\)\)/)
    assert.match(win32Thread, /const WM_QUIT = 0x0012/)
    assert.match(win32Thread, /postThreadMessage = user32\.func\('int __stdcall PostThreadMessageW\(uint32 idThread, uint32 Msg, uintptr wParam, intptr lParam\)'\)/)
    assert.match(win32Thread, /return postThreadMessage\(threadId, WM_QUIT, 0, 0\) !== 0/)
  })

  it('observes WH_KEYBOARD_LL Alt down/up edges without swallowing input', () => {
    assert.match(altWorker, /const WH_KEYBOARD_LL = 13/)
    assert.match(altWorker, /const VK_MENU = 0x12\nconst VK_LMENU = 0xA4\nconst VK_RMENU = 0xA5/)
    assert.match(altWorker, /const WM_SYSKEYDOWN = 0x0104\nconst WM_SYSKEYUP = 0x0105/)
    assert.match(altWorker, /const LLKHF_UP = 0x80/)
    assert.match(altWorker, /const up = kind === WM_KEYUP \|\| kind === WM_SYSKEYUP \|\| \(info\.flags & LLKHF_UP\) !== 0/)
    assert.match(altWorker, /parentPort\.postMessage\(\{ type: 'armed', armed: next \}\)/)
    assert.match(altWorker, /SetWindowsHookExW\(WH_KEYBOARD_LL, keyboard, null, 0\)/)
    assert.match(altWorker, /PeekMessageW\(msg, null, 0, 0, 0\)\nparentPort\.postMessage\(\{ type: 'ready', threadId: GetCurrentThreadId\(\) \}\)/)
    assert.match(altWorker, /return CallNextHookEx\(null, code, wParam, lParam\)/)
    assert.equal(/LLKHF_INJECTED/.test(altWorker), false, 'the watcher observes edges and never filters injected input')
  })

  it('starts the watcher for the runtime, broadcasts armed edges, seeds new helpers, and stops on halt', () => {
    assert.match(skydive, /this\.startCircleGestureWatch\(\)\n\s+this\.launch\(\)/)
    assert.match(skydive, /this\.altMonitorStarter = options\.altMonitor \?\? startAltMonitor/)
    assert.match(skydive, /this\.broadcast\(\{ type: 'circle-gesture', armed \}\)/)
    assert.match(skydive, /this\.send\(socket, \{ type: 'circle-gesture', armed: this\.circleGestureArmed \}\)/)
    assert.match(skydive, /private stopCircleGestureWatch\(\): void \{\n\s+this\.altMonitor\?\.stop\(\)\n\s+this\.altMonitor = undefined\n\s+this\.circleGestureArmed = false\n\s+\}/)
    assert.match(skydive, /this\.stopTakeoverWatch\(\)\n\s+this\.stopCircleGestureWatch\(\)\n\s+this\.clearDirty\(\)/)
    assert.match(skydive, /console\.error\(`dsh-skydive: circle-gesture watcher: \$\{message\}`\)/)
    assert.match(skydive, /console\.error\('dsh-skydive: circle-gesture watcher unavailable'\)/)
    assert.match(skydive, /console\.error\(`dsh-skydive: circle-gesture watcher did not start: \$\{error instanceof Error \? error\.message : String\(error\)\}`\)/)
  })
})
