/**
 * Windows global Alt edge watcher for Circle-to-Ask.
 *
 * A WH_KEYBOARD_LL hook observes VK_MENU (plus the left/right specific codes Windows may
 * report) and posts { type: 'armed', armed } only when the logical Alt-held state changes.
 * The hook never swallows input: every path returns CallNextHookEx, so Alt keeps its usual
 * behavior in other applications. The host wrapper debounces these edges for 120 ms.
 */

import { parentPort } from 'node:worker_threads'
import { requireKoffi } from './koffi.js'

const WH_KEYBOARD_LL = 13
const WM_KEYDOWN = 0x0100
const WM_KEYUP = 0x0101
const WM_SYSKEYDOWN = 0x0104
const WM_SYSKEYUP = 0x0105
const VK_MENU = 0x12
const VK_LMENU = 0xA4
const VK_RMENU = 0xA5
const LLKHF_UP = 0x80

const lib = requireKoffi()
lib.struct('DSH_SKYDIVE_ALT_POINT', { x: 'int32', y: 'int32' })
lib.struct('DSH_SKYDIVE_ALT_KBDLL', {
  vkCode: 'uint32',
  scanCode: 'uint32',
  flags: 'uint32',
  time: 'uint32',
  dwExtraInfo: 'uintptr',
})
lib.struct('DSH_SKYDIVE_ALT_MSG', {
  hwnd: 'void *',
  message: 'uint32',
  wParam: 'uintptr',
  lParam: 'intptr',
  time: 'uint32',
  pt: 'DSH_SKYDIVE_ALT_POINT',
})
lib.proto('intptr __stdcall DshSkydiveAltHookProc(int nCode, uintptr wParam, intptr lParam)')

const user32 = lib.load('user32.dll')
const CallNextHookEx = user32.func('intptr __stdcall CallNextHookEx(void *hhk, int nCode, uintptr wParam, intptr lParam)')
const SetWindowsHookExW = user32.func('void * __stdcall SetWindowsHookExW(int idHook, DshSkydiveAltHookProc *lpfn, void *hMod, uint32 dwThreadId)')
const UnhookWindowsHookEx = user32.func('int __stdcall UnhookWindowsHookEx(void *hhk)')
const GetMessageW = user32.func('int __stdcall GetMessageW(_Out_ DSH_SKYDIVE_ALT_MSG *msg, void *hwnd, uint32 min, uint32 max)')
const PeekMessageW = user32.func('int __stdcall PeekMessageW(_Out_ DSH_SKYDIVE_ALT_MSG *msg, void *hwnd, uint32 min, uint32 max, uint32 remove)')
const TranslateMessage = user32.func('int __stdcall TranslateMessage(DSH_SKYDIVE_ALT_MSG *msg)')
const DispatchMessageW = user32.func('intptr __stdcall DispatchMessageW(DSH_SKYDIVE_ALT_MSG *msg)')
const GetCurrentThreadId = lib.load('kernel32.dll').func('uint32 __stdcall GetCurrentThreadId()')

function isAltKey(vkCode) {
  return vkCode === VK_MENU || vkCode === VK_LMENU || vkCode === VK_RMENU
}

const held = new Set()
let armed = false

function report(next) {
  if (next === armed) return
  armed = next
  parentPort.postMessage({ type: 'armed', armed: next })
}

const keyboard = lib.register((code, wParam, lParam) => {
  try {
    if (code >= 0) {
      const kind = Number(wParam)
      const info = lib.decode(lParam, 'DSH_SKYDIVE_ALT_KBDLL')
      if (isAltKey(info.vkCode)) {
        const up = kind === WM_KEYUP || kind === WM_SYSKEYUP || (info.flags & LLKHF_UP) !== 0
        const down = kind === WM_KEYDOWN || kind === WM_SYSKEYDOWN
        if (up) {
          held.delete(info.vkCode)
          report(held.size > 0)
        } else if (down) {
          held.add(info.vkCode)
          report(true)
        }
      }
    }
  } catch {
    // A hook fault must not swallow the rest of the keyboard chain.
  }
  return CallNextHookEx(null, code, wParam, lParam)
}, lib.pointer('DshSkydiveAltHookProc'))

const hook = SetWindowsHookExW(WH_KEYBOARD_LL, keyboard, null, 0)
if (hook === null || hook === undefined) {
  lib.unregister(keyboard)
  throw new Error('SetWindowsHookExW(WH_KEYBOARD_LL) failed for Alt monitor')
}

const msg = [{}]
// Create this thread's message queue before exposing its id to the host, so a stop
// requested immediately after startup can always be delivered as WM_QUIT.
PeekMessageW(msg, null, 0, 0, 0)
parentPort.postMessage({ type: 'ready', threadId: GetCurrentThreadId() })

while (GetMessageW(msg, null, 0, 0) > 0) {
  TranslateMessage(msg)
  DispatchMessageW(msg)
}

UnhookWindowsHookEx(hook)
lib.unregister(keyboard)
