/**
 * Global Ctrl+Space (show ⇄ minimize the widget) and Ctrl+D (Voice ⇄ Typing) for
 * continuous voice on Windows.
 *
 * RegisterHotKey posts WM_HOTKEY to the calling thread's message queue, so the
 * registrations live in a worker thread that drains that queue with PeekMessageW
 * on a short timer. The queue is polled instead of blocked in GetMessageW so the
 * worker still handles its `stop` message: the worker unregisters every chord it
 * owns and exits, instead of leaving a native-blocked thread behind for terminate().
 * Nothing new is shipped as a native file: user32 is called through koffi, loaded
 * from the staged copy the host names in DSH_SKYDIVE_KOFFI_DIR (or the packaged
 * one in the workspace).
 *
 * The two chords have separate RegisterHotKey ids and separate outcomes. Ctrl+Space
 * belongs to the visibility lifecycle; Ctrl+D is requested only while continuous
 * voice is alive (`typing: true`), so turning continuous off gives the editor its
 * normal Ctrl+D back. RegisterHotKey fails when another program already owns a
 * chord (1409). Each failure is reported once through its status callback; the
 * remaining chord and the rest of voice keep working.
 */

import { createRequire } from 'node:module'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { KOFFI_DIR_ENV } from './native-images.ts'

export interface VoiceHotkeyStatus {
  readonly registered: boolean
  readonly detail: string
}

export interface VoiceHotkeyStarterOptions {
  /** Ctrl+Space: show ⇄ minimize the floating widget. */
  onPress(): void
  /** Ctrl+D: Voice ⇄ Typing. Only fires when `typing` was requested and registered. */
  onTypingPress?(): void
  /** Also register Ctrl+D for this worker. Continuous voice passes true. */
  readonly typing?: boolean
  onStatus?(status: VoiceHotkeyStatus): void
  /** Registration outcome of the optional Ctrl+D chord. */
  onTypingStatus?(status: VoiceHotkeyStatus): void
}

export interface VoiceHotkeyHandle {
  stop(): void
}

export type VoiceHotkeyStarter = (options: VoiceHotkeyStarterOptions) => VoiceHotkeyHandle | undefined

/** MOD_CONTROL | MOD_NOREPEAT; virtual-key code of the space bar. */
export const VOICE_HOTKEY_MODIFIERS = 0x0002 | 0x4000
export const VOICE_HOTKEY_VK = 0x20
export const VOICE_HOTKEY_ID = 0x534b
/** Second chord in the same worker: MOD_CONTROL | MOD_NOREPEAT + 'D'. Must use its own id. */
export const VOICE_TYPING_HOTKEY_MODIFIERS = 0x0002 | 0x4000
export const VOICE_TYPING_HOTKEY_VK = 0x44
export const VOICE_TYPING_HOTKEY_ID = 0x534c

/**
 * The worker is plain CommonJS evaluated inside Node: it has no imports to resolve from
 * the bundle, so it keeps working from lib/index.js and from the packaged dist copy.
 */
const WORKER_SOURCE = [
  "'use strict'",
  "const { parentPort, workerData } = require('node:worker_threads')",
  'const chords = workerData.chords',
  'let koffi',
  'try {',
  '  koffi = require(workerData.koffi)',
  '} catch (error) {',
  '  const detail = error instanceof Error ? error.message : String(error)',
  "  for (const chord of chords) parentPort.postMessage({ type: 'status', chord: chord.kind, registered: false, detail })",
  '}',
  'if (koffi) try {',
  "  const user32 = koffi.load('user32.dll')",
  "  koffi.struct('DSH_SKYDIVE_HOTKEY_POINT', { x: 'int32', y: 'int32' })",
  "  koffi.struct('DSH_SKYDIVE_HOTKEY_MSG', { hwnd: 'void *', message: 'uint32', wParam: 'uintptr', lParam: 'intptr', time: 'uint32', pt: 'DSH_SKYDIVE_HOTKEY_POINT' })",
  "  const RegisterHotKey = user32.func('int __stdcall RegisterHotKey(void *hWnd, int id, uint32 fsModifiers, uint32 vk)')",
  "  const UnregisterHotKey = user32.func('int __stdcall UnregisterHotKey(void *hWnd, int id)')",
  "  const PeekMessageW = user32.func('int __stdcall PeekMessageW(_Out_ DSH_SKYDIVE_HOTKEY_MSG *msg, void *hwnd, uint32 min, uint32 max, uint32 remove)')",
  '  const WM_HOTKEY = 0x0312',
  '  const registered = []',
  '  for (const chord of chords) {',
  '    let ok = false',
  '    let detail = \'\'',
  '    try {',
  '      ok = RegisterHotKey(null, chord.id, chord.modifiers, chord.vk) !== 0',
  "      if (!ok) detail = 'RegisterHotKey failed (the chord is probably owned by another program)'",
  '    } catch (error) {',
  '      detail = error instanceof Error ? error.message : String(error)',
  '    }',
  '    if (ok) registered.push(chord.id)',
  "    parentPort.postMessage({ type: 'status', chord: chord.kind, registered: ok, detail: ok ? '' : detail })",
  '  }',
  '  if (registered.length > 0) {',
  '    const msg = [{}]',
  '    const timer = setInterval(() => {',
  '      try {',
  '        while (PeekMessageW(msg, null, WM_HOTKEY, WM_HOTKEY, 1) !== 0) {',
  '          const received = msg[0]',
  '          if (!received) continue',
  '          const id = Number(received.wParam)',
  '          for (const chord of chords) {',
  '            if (id !== chord.id) continue',
  "            parentPort.postMessage({ type: chord.kind === 'typing' ? 'hotkey-typing' : 'hotkey' })",
  '          }',
  '        }',
  '      } catch (error) {',
  '        const detail = error instanceof Error ? error.message : String(error)',
  "        for (const chord of chords) parentPort.postMessage({ type: 'status', chord: chord.kind, registered: false, detail })",
  '      }',
  '    }, 20)',
  '    parentPort.on(\'message\', (message) => {',
  '      if (!message || message.type !== \'stop\') return',
  '      clearInterval(timer)',
  '      for (const id of registered) {',
  '        try { UnregisterHotKey(null, id) } catch (error) { /* thread exit unregisters it too */ }',
  '      }',
  '      process.exit(0)',
  '    })',
  '  }',
  '} catch (error) {',
  '  const detail = error instanceof Error ? error.message : String(error)',
  "  for (const chord of chords) parentPort.postMessage({ type: 'status', chord: chord.kind, registered: false, detail })",
  '}',
].join('\n')

/** Absolute path to the koffi entry the host itself would load. */
function koffiEntry(): string {
  const dir = process.env[KOFFI_DIR_ENV]
  if (dir !== undefined && dir !== '') {
    try {
      return createRequire(join(dir, 'index.js')).resolve('koffi')
    } catch {
      // Fall through to the packaged copy beside the host, exactly like requireKoffi.
    }
  }
  return createRequire(import.meta.url).resolve('koffi')
}

/** Chords a single worker should own. Ctrl+D is present only when typing is requested. */
export function voiceHotkeyChords(typing: boolean): { kind: 'visibility' | 'typing', id: number, modifiers: number, vk: number }[] {
  const chords: { kind: 'visibility' | 'typing', id: number, modifiers: number, vk: number }[] = [
    { kind: 'visibility', id: VOICE_HOTKEY_ID, modifiers: VOICE_HOTKEY_MODIFIERS, vk: VOICE_HOTKEY_VK },
  ]
  if (typing) {
    chords.push({ kind: 'typing', id: VOICE_TYPING_HOTKEY_ID, modifiers: VOICE_TYPING_HOTKEY_MODIFIERS, vk: VOICE_TYPING_HOTKEY_VK })
  }
  return chords
}

/**
 * Register the chords in a worker. Returns undefined when this platform has no
 * RegisterHotKey path (or inside the test runner, which must not grab desktop chords).
 */
export const startVoiceHotkey: VoiceHotkeyStarter = (options: VoiceHotkeyStarterOptions) => {
  if (process.platform !== 'win32' || process.env.NODE_TEST_CONTEXT) return undefined
  const typing = options.typing === true
  const chords = voiceHotkeyChords(typing)
  const fail = (detail: string): undefined => {
    options.onStatus?.({ registered: false, detail })
    if (typing) options.onTypingStatus?.({ registered: false, detail })
    return undefined
  }
  let entry: string
  try {
    entry = koffiEntry()
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error))
  }
  let worker: Worker
  try {
    worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: { koffi: entry, chords },
    })
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error))
  }
  let stopped = false
  let reported = new Set<string>()
  worker.on('message', (message: unknown) => {
    if (stopped || typeof message !== 'object' || message === null) return
    const record = message as { type?: unknown, chord?: unknown, registered?: unknown, detail?: unknown }
    if (record.type === 'hotkey') options.onPress()
    else if (record.type === 'hotkey-typing') options.onTypingPress?.()
    else if (record.type === 'status') {
      const status: VoiceHotkeyStatus = {
        registered: record.registered === true,
        detail: typeof record.detail === 'string' ? record.detail : '',
      }
      const kind = record.chord === 'typing' ? 'typing' : 'visibility'
      // A broken polling loop reports the same failure on every tick; only the first one counts.
      if (!status.registered) {
        const key = `${kind}:${status.detail}`
        if (reported.has(key)) return
        reported = reported.add(key)
      }
      if (kind === 'typing') options.onTypingStatus?.(status)
      else options.onStatus?.(status)
    }
  })
  worker.on('error', (error) => {
    if (stopped) return
    options.onStatus?.({ registered: false, detail: error.message })
    if (typing) options.onTypingStatus?.({ registered: false, detail: error.message })
  })
  // The chords must never be the reason the host stays alive.
  worker.unref()
  return {
    stop() {
      if (stopped) return
      stopped = true
      try {
        worker.postMessage({ type: 'stop' })
      } catch {
        // Already gone.
      }
      // If the worker cannot answer the stop message, terminate it after a short grace.
      const fallback = setTimeout(() => {
        try {
          void worker.terminate()
        } catch {
          // Already gone.
        }
      }, 500)
      fallback.unref?.()
    },
  }
}
