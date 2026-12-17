/**
 * "Take over" watcher: while a Skydive turn runs on Windows, report physical (non-injected)
 * keyboard or mouse presses that are not aimed at the helper process. The host turns that
 * into a stop so the user gets the machine back simply by using it.
 *
 * The low-level hooks live in a worker thread with its own Win32 message loop.
 * Linux and macOS have no watcher yet (returns undefined).
 */

import { Worker } from 'node:worker_threads'
import { quitWindowsThread } from './win32-thread.js'

/**
 * @param {{
 *   excludePids?: () => readonly number[],
 *   allowInjected?: () => boolean,
 *   onTakeover: (source: 'key' | 'mouse') => void,
 *   onError?: (message: string) => void,
 * }} options
 * @returns {{ stop(): void } | undefined}
 */
export function startTakeoverMonitor(options) {
  if (process.platform !== 'win32') return undefined
  let excludePids = []
  try {
    excludePids = [...(options.excludePids?.() ?? [])].filter((pid) => Number.isInteger(pid) && pid > 0)
  } catch {
    excludePids = []
  }
  let allowInjected = false
  try {
    allowInjected = options.allowInjected?.() === true
  } catch {
    allowInjected = false
  }
  let worker
  try {
    worker = new Worker(new URL('./windows-takeover-worker.js', import.meta.url), {
      type: 'module',
      workerData: { excludePids, allowInjected },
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
  worker.on('message', (event) => {
    if (event === null || typeof event !== 'object') return
    if (event.type === 'ready' && typeof event.threadId === 'number' && Number.isInteger(event.threadId) && event.threadId > 0) {
      threadId = event.threadId
      if (stopped) quitWindowsThread(threadId)
      return
    }
    if (!stopped && event.type === 'takeover') {
      options.onTakeover(event.source === 'key' ? 'key' : 'mouse')
    }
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
      if (exited) return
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
    },
  }
}
