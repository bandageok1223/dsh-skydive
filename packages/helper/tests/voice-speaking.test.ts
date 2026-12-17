import { createRequire, Module } from 'node:module'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

const here = fileURLToPath(new URL('.', import.meta.url))

interface VoiceBridge {
  onVoiceSpeaking?: (callback: (speaking: boolean) => void) => void
}

/** Load preload.cjs with a fake electron: capture exposed API and channel listeners. */
function loadPreload(): { api: VoiceBridge; listeners: Map<string, (event: unknown, ...args: unknown[]) => void> } {
  const listeners = new Map<string, (event: unknown, ...args: unknown[]) => void>()
  const exposed: Record<string, VoiceBridge> = {}
  const electron = {
    contextBridge: {
      exposeInMainWorld(name: string, value: VoiceBridge) { exposed[name] = value },
    },
    ipcRenderer: {
      send() {},
      invoke() { return Promise.resolve() },
      on(channel: string, listener: (event: unknown, ...args: unknown[]) => void) { listeners.set(channel, listener) },
    },
  }
  const loader = Module as unknown as {
    _resolveFilename: (request: string, parent: unknown, isMain: boolean, options: unknown) => string
    _cache: Record<string, { id: string, filename: string, loaded: boolean, exports: unknown }>
  }
  const original = loader._resolveFilename
  loader._resolveFilename = function (request, parent, isMain, options) {
    if (request === 'electron') return 'electron-mock-dsh-skydive-voice-speaking'
    return original.call(this, request, parent, isMain, options)
  }
  loader._cache['electron-mock-dsh-skydive-voice-speaking'] = {
    id: 'electron-mock-dsh-skydive-voice-speaking',
    filename: 'electron-mock-dsh-skydive-voice-speaking',
    loaded: true,
    exports: electron,
  }
  const filename = join(here, '../preload.cjs')
  delete loader._cache[filename]
  try {
    createRequire(import.meta.url)(filename)
  } finally {
    loader._resolveFilename = original
    delete loader._cache['electron-mock-dsh-skydive-voice-speaking']
    delete loader._cache[filename]
  }
  return { api: exposed.dshSkydive ?? {}, listeners }
}

describe('voice-speaking relay', () => {
  it('preload listens on skydive:voice-speaking and hands the page a boolean', () => {
    const { api, listeners } = loadPreload()
    assert.equal(typeof api.onVoiceSpeaking, 'function')
    const heard: boolean[] = []
    api.onVoiceSpeaking?.((speaking) => { heard.push(speaking) })
    const listener = listeners.get('skydive:voice-speaking')
    assert.ok(listener, 'the preload subscribed to the skydive:voice-speaking channel')
    listener({}, true)
    listener({}, false)
    listener({}, undefined)
    listener({}, 'true')
    listener({}, 1)
    assert.deepEqual(heard, [true, false, false, false, false], 'only a real true turns the talking animation on')
  })

  it('helper main forwards host voice-speaking to skydive:voice-speaking as a strict boolean', () => {
    const source = readFileSync(join(here, '../src/main.ts'), 'utf8').replace(/\r\n/g, '\n')
    const relay = /if \(record\.type === 'voice-speaking'\) \{([\s\S]*?)\n  \}/.exec(source)
    assert.ok(relay, 'deliver() has a voice-speaking branch')
    assert.match(relay[1] ?? '', /win\.webContents\.send\('skydive:voice-speaking', \(record as \{ speaking\?: unknown \}\)\.speaking === true\)/)
    assert.match(relay[1] ?? '', /\breturn\b/)
    // The branch must live in deliver(), next to the other voice status relays, not in a window-specific path.
    const voiceSpeech = source.indexOf("if (record.type === 'voice-speech')")
    const voiceSpeaking = source.indexOf("if (record.type === 'voice-speaking')")
    const voicePrompt = source.indexOf("if (record.type === 'voice-prompt'")
    assert.ok(voiceSpeech >= 0 && voiceSpeaking > voiceSpeech && voiceSpeaking < voicePrompt)
  })
})
