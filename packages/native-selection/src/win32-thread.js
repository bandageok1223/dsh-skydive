/**
 * Ask a Windows worker thread blocked in its native GetMessageW loop to quit.
 * Posting WM_QUIT wakes the loop so the worker can remove its hooks and exit cleanly;
 * worker.terminate() alone stays pending while the thread is inside the native call.
 */

import { requireKoffi } from './koffi.js'

const WM_QUIT = 0x0012
let postThreadMessage

/**
 * @param {number} threadId
 * @returns {boolean} true when the thread message queue accepted WM_QUIT
 */
export function quitWindowsThread(threadId) {
  if (!Number.isInteger(threadId) || threadId <= 0) return false
  try {
    if (postThreadMessage === undefined) {
      const user32 = requireKoffi().load('user32.dll')
      postThreadMessage = user32.func('int __stdcall PostThreadMessageW(uint32 idThread, uint32 Msg, uintptr wParam, intptr lParam)')
    }
    return postThreadMessage(threadId, WM_QUIT, 0, 0) !== 0
  } catch {
    return false
  }
}
