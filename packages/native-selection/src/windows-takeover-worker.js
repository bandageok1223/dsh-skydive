/**
 * Windows "take over" watcher: a real (non-injected) key press or mouse press that is
 * not aimed at the Skydive helper means the user wants the machine back while a turn
 * is running. Skydive's own input is injected by the host (SendInput) and carries the
 * LLKHF_INJECTED / LLMHF_INJECTED flag, so it never trips this watcher.
 *
 * Low-level hooks need the installing thread to pump messages; the host's Node thread
 * does not, so this file runs in a worker_threads worker. The host starts it when a
 * turn begins and terminates the worker when the turn ends.
 */

import { parentPort, workerData } from 'node:worker_threads'
import { requireKoffi } from './koffi.js'

const WH_KEYBOARD_LL = 13
const WH_MOUSE_LL = 14
const WM_KEYDOWN = 0x0100
const WM_SYSKEYDOWN = 0x0104
const WM_LBUTTONDOWN = 0x0201
const WM_RBUTTONDOWN = 0x0204
const WM_MBUTTONDOWN = 0x0207
const WM_MOUSEWHEEL = 0x020A
const WM_XBUTTONDOWN = 0x020B

const LLKHF_INJECTED = 0x10
const LLKHF_LOWER_IL_INJECTED = 0x02
const LLMHF_INJECTED = 0x01
const LLMHF_LOWER_IL_INJECTED = 0x02

const VK_MENU = 0x12
const VK_LMENU = 0xA4
const VK_RMENU = 0xA5

const lib = requireKoffi()
lib.struct('DSH_SKYDIVE_TKO_POINT', { x: 'int32', y: 'int32' })
lib.struct('DSH_SKYDIVE_TKO_MSLL', {
  pt: 'DSH_SKYDIVE_TKO_POINT',
  mouseData: 'uint32',
  flags: 'uint32',
  time: 'uint32',
  dwExtraInfo: 'uintptr',
})
lib.struct('DSH_SKYDIVE_TKO_KBDLL', {
  vkCode: 'uint32',
  scanCode: 'uint32',
  flags: 'uint32',
  time: 'uint32',
  dwExtraInfo: 'uintptr',
})
lib.struct('DSH_SKYDIVE_TKO_MSG', {
  hwnd: 'void *',
  message: 'uint32',
  wParam: 'uintptr',
  lParam: 'intptr',
  time: 'uint32',
  pt: 'DSH_SKYDIVE_TKO_POINT',
})
lib.proto('intptr __stdcall DshSkydiveTkoHookProc(int nCode, uintptr wParam, intptr lParam)')

const user32 = lib.load('user32.dll')
const CallNextHookEx = user32.func('intptr __stdcall CallNextHookEx(void *hhk, int nCode, uintptr wParam, intptr lParam)')
const SetWindowsHookExW = user32.func('void * __stdcall SetWindowsHookExW(int idHook, DshSkydiveTkoHookProc *lpfn, void *hMod, uint32 dwThreadId)')
const UnhookWindowsHookEx = user32.func('int __stdcall UnhookWindowsHookEx(void *hhk)')
const GetMessageW = user32.func('int __stdcall GetMessageW(_Out_ DSH_SKYDIVE_TKO_MSG *msg, void *hwnd, uint32 min, uint32 max)')
const PeekMessageW = user32.func('int __stdcall PeekMessageW(_Out_ DSH_SKYDIVE_TKO_MSG *msg, void *hwnd, uint32 min, uint32 max, uint32 remove)')
const TranslateMessage = user32.func('int __stdcall TranslateMessage(DSH_SKYDIVE_TKO_MSG *msg)')
const DispatchMessageW = user32.func('intptr __stdcall DispatchMessageW(DSH_SKYDIVE_TKO_MSG *msg)')
const GetForegroundWindow = user32.func('void * __stdcall GetForegroundWindow()')
const WindowFromPoint = user32.func('void * __stdcall WindowFromPoint(DSH_SKYDIVE_TKO_POINT pt)')
const GetWindowThreadProcessId = user32.func('uint32 __stdcall GetWindowThreadProcessId(void *hwnd, _Out_ uint32 *pid)')
const GetAsyncKeyState = user32.func('int16 __stdcall GetAsyncKeyState(int vKey)')
const GetCurrentThreadId = lib.load('kernel32.dll').func('uint32 __stdcall GetCurrentThreadId()')

const excluded = new Set((workerData && Array.isArray(workerData.excludePids) ? workerData.excludePids : [])
  .filter((pid) => Number.isInteger(pid) && pid > 0))
/**
 * Smoke-test hook: the host sets this from a marker file (see skydive.ts startTakeoverWatch).
 * Real User input is never injected; only automated tests need injected events to look
 * physical, because SendInput / mouse_event always carry the injected flag.
 */
const ALLOW_INJECTED = workerData?.allowInjected === true

function pidOf(hwnd) {
  if (hwnd === null || hwnd === undefined || hwnd === 0) return 0
  const pid = [0]
  try {
    GetWindowThreadProcessId(hwnd, pid)
  } catch {
    return 0
  }
  return pid[0] ?? 0
}

function isAltKey(vkCode) {
  return vkCode === VK_MENU || vkCode === VK_LMENU || vkCode === VK_RMENU
}

/** Circle-to-Ask uses Alt+drag and Alt+wheel: mouse gestures while Alt is held must not end a turn. */
function altHeld() {
  try {
    return (GetAsyncKeyState(VK_MENU) & 0x8000) !== 0
  } catch {
    return false
  }
}

const DEBOUNCE_MS = 120
let lastPosted = 0

function fire(source) {
  const now = Date.now()
  if (now - lastPosted < DEBOUNCE_MS) return
  lastPosted = now
  parentPort.postMessage({ type: 'takeover', source })
}

const hooks = []
const callbacks = []

const mouse = lib.register((code, wParam, lParam) => {
  try {
    if (code >= 0) {
      const kind = Number(wParam)
      if (kind === WM_LBUTTONDOWN || kind === WM_RBUTTONDOWN || kind === WM_MBUTTONDOWN
        || kind === WM_MOUSEWHEEL || kind === WM_XBUTTONDOWN) {
        const info = lib.decode(lParam, 'DSH_SKYDIVE_TKO_MSLL')
        const injected = (info.flags & (LLMHF_INJECTED | LLMHF_LOWER_IL_INJECTED)) !== 0
        if ((!injected || ALLOW_INJECTED) && !altHeld() && !excluded.has(pidOf(WindowFromPoint(info.pt)))) fire('mouse')
      }
    }
  } catch {
    // A hook fault must not swallow the rest of the mouse chain.
  }
  return CallNextHookEx(null, code, wParam, lParam)
}, lib.pointer('DshSkydiveTkoHookProc'))
callbacks.push(mouse)
hooks.push(SetWindowsHookExW(WH_MOUSE_LL, mouse, null, 0))

const keyboard = lib.register((code, wParam, lParam) => {
  try {
    if (code >= 0) {
      const kind = Number(wParam)
      if (kind === WM_KEYDOWN || kind === WM_SYSKEYDOWN) {
        const info = lib.decode(lParam, 'DSH_SKYDIVE_TKO_KBDLL')
        if (!isAltKey(info.vkCode)) {
          const injected = (info.flags & (LLKHF_INJECTED | LLKHF_LOWER_IL_INJECTED)) !== 0
          if ((!injected || ALLOW_INJECTED) && !excluded.has(pidOf(GetForegroundWindow()))) fire('key')
        }
      }
    }
  } catch {
    // A hook fault must not swallow the rest of the keyboard chain.
  }
  return CallNextHookEx(null, code, wParam, lParam)
}, lib.pointer('DshSkydiveTkoHookProc'))
callbacks.push(keyboard)
hooks.push(SetWindowsHookExW(WH_KEYBOARD_LL, keyboard, null, 0))

const msg = [{}]
// Create the message queue before publishing the thread id so stop can post WM_QUIT.
PeekMessageW(msg, null, 0, 0, 0)
parentPort.postMessage({ type: 'ready', threadId: GetCurrentThreadId() })

while (GetMessageW(msg, null, 0, 0) > 0) {
  TranslateMessage(msg)
  DispatchMessageW(msg)
}

for (const hook of hooks) {
  if (hook !== null && hook !== undefined) UnhookWindowsHookEx(hook)
}
for (const callback of callbacks) lib.unregister(callback)
