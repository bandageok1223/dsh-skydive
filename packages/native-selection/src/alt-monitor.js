/**
 * Circle-to-Ask gesture watcher: report when the global Alt key becomes held or released.
 * The Win32 low-level hook lives in a dedicated worker thread with its own message loop.
 * This wrapper debounces raw edge messages over a 120 ms window: the first edge is
 * delivered at once (arming feels immediate), while changes inside the window collapse
 * into one trailing update of the latest state. The worker is unref'ed so it never keeps
 * the host alive on its own.
 * Other platforms have no watcher and return undefined.
 */

import { Worker } from 'node:worker_threads'
import { quitWindowsThread } from './win32-thread.js'

/** Leading-and-trailing debounce window for armed state changes. */
const DEBOUNCE_MS = 120

/**
 * @param {{
 *   onArmed: (armed: boolean) => void,
 *   onError?: (message: string) => void,
 * }} options
 * @returns {{ stop(): void } | undefined}
 */
export function startAltMonitor(options) {
  if (process.platform !== 'win32') return undefined
  let worker
  try {
    worker = new Worker(new URL('./windows-alt-worker.js', import.meta.url), {
      type: 'module',
    })
  } catch (error) {
    options.onError?.(error instanceof Error ? error.message : String(error))
    return undefined
  }

  let stopped = false
  let exited = false
  let threadId
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let fallback
  let desired = false
  let emitted = false
  let lastEmittedAt = 0
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer

  function flush() {
    timer = undefined
    if (stopped || desired === emitted) return
    emitted = desired
    lastEmittedAt = Date.now()
    options.onArmed(emitted)
  }

  function receive(armed) {
    if (armed === desired) return
    desired = armed
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    const wait = DEBOUNCE_MS - (Date.now() - lastEmittedAt)
    if (wait <= 0) {
      flush()
      return
    }
    timer = setTimeout(flush, wait)
    timer.unref?.()
  }

  worker.on('message', (event) => {
    if (event === null || typeof event !== 'object') return
    if (event.type === 'ready' && typeof event.threadId === 'number' && Number.isInteger(event.threadId) && event.threadId > 0) {
      threadId = event.threadId
      if (stopped) quitWindowsThread(threadId)
      return
    }
    if (stopped || event.type !== 'armed') return
    if (typeof event.armed === 'boolean') receive(event.armed)
  })
  worker.on('error', (error) => {
    if (!stopped) options.onError?.(error instanceof Error ? error.message : String(error))
  })
  worker.on('exit', () => {
    exited = true
    if (fallback !== undefined) {
      clearTimeout(fallback)
      fallback = undefined
    }
  })
  // The watcher must never keep the host process alive on its own.
  worker.unref()
  return {
    stop() {
      if (stopped) return
      stopped = true
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
      if (!exited) {
        if (threadId !== undefined) quitWindowsThread(threadId)
        // If the thread message queue never came up, force-terminate as a last resort.
        fallback = setTimeout(() => {
          fallback = undefined
          if (exited) return
          try {
            void worker.terminate()
          } catch {
            // Already gone.
          }
        }, 250)
        fallback.unref?.()
      }
    },
  }
}
