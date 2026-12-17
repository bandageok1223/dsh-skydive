import { createRequire, Module } from 'node:module'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

const here = fileURLToPath(new URL('.', import.meta.url))

interface SkydiveBridge {
  minimizeWidget?: () => void
  toggleVoice?: () => void
  onTypingToggle?: (callback: () => void) => void
  onVoiceMode?: (callback: (mode: string) => void) => void
  setExpanded?: (expanded: boolean, height?: number) => Promise<unknown>
}

/** Load preload.cjs with a fake electron: record ipcRenderer.send calls and registered listeners. */
function loadPreload(): { api: SkydiveBridge; sent: unknown[][]; listeners: Map<string, (event: unknown, ...args: unknown[]) => void> } {
  const listeners = new Map<string, (event: unknown, ...args: unknown[]) => void>()
  const sent: unknown[][] = []
  const exposed: Record<string, SkydiveBridge> = {}
  const electron = {
    contextBridge: {
      exposeInMainWorld(name: string, value: SkydiveBridge) { exposed[name] = value },
    },
    ipcRenderer: {
      send(...args: unknown[]) { sent.push(args) },
      invoke() { return Promise.resolve() },
      on(channel: string, listener: (event: unknown, ...args: unknown[]) => void) {
        // Keep the first listener per channel, like a page registering its bridge once.
        if (!listeners.has(channel)) listeners.set(channel, listener)
      },
    },
  }
  const loader = Module as unknown as {
    _resolveFilename: (request: string, parent: unknown, isMain: boolean, options: unknown) => string
    _cache: Record<string, { id: string, filename: string, loaded: boolean, exports: unknown }>
  }
  const original = loader._resolveFilename
  loader._resolveFilename = function (request, parent, isMain, options) {
    if (request === 'electron') return 'electron-mock-dsh-skydive-interaction-relay'
    return original.call(this, request, parent, isMain, options)
  }
  loader._cache['electron-mock-dsh-skydive-interaction-relay'] = {
    id: 'electron-mock-dsh-skydive-interaction-relay',
    filename: 'electron-mock-dsh-skydive-interaction-relay',
    loaded: true,
    exports: electron,
  }
  const filename = join(here, '../preload.cjs')
  delete loader._cache[filename]
  try {
    createRequire(import.meta.url)(filename)
  } finally {
    loader._resolveFilename = original
    delete loader._cache['electron-mock-dsh-skydive-interaction-relay']
    delete loader._cache[filename]
  }
  return { api: exposed.dshSkydive ?? {}, sent, listeners }
}

const helperMain = readFileSync(join(here, '../src/main.ts'), 'utf8').replace(/\r\n/g, '\n')

describe('preload widget interaction bridge', () => {
  it('minimizeWidget() sends skydive:minimize-widget to the helper main process', () => {
    const { api, sent } = loadPreload()
    assert.equal(typeof api.minimizeWidget, 'function')
    api.minimizeWidget?.()
    assert.deepEqual(sent, [['skydive:minimize-widget']])
  })

  it('toggleVoice() sends skydive:toggle-voice to the helper main process', () => {
    const { api, sent } = loadPreload()
    assert.equal(typeof api.toggleVoice, 'function')
    api.toggleVoice?.()
    api.toggleVoice?.()
    assert.deepEqual(sent, [['skydive:toggle-voice'], ['skydive:toggle-voice']])
  })

  it('onTypingToggle(callback) subscribes to skydive:typing-toggle and invokes the callback with no payload', () => {
    const { api, listeners } = loadPreload()
    assert.equal(typeof api.onTypingToggle, 'function')
    let calls = 0
    let args = -1
    api.onTypingToggle?.(function (...received: unknown[]) {
      calls += 1
      args = received.length
    })
    const listener = listeners.get('skydive:typing-toggle')
    assert.ok(listener, 'the preload subscribed to the skydive:typing-toggle channel')
    listener({})
    listener({}, 'ignored')
    assert.equal(calls, 2)
    assert.equal(args, 0, 'the page event carries no payload; the page derives the direction from voice-mode')
  })
})

describe('helper main widget interaction relay', () => {
  it('hideWidget() only hides a visible window and never quits, closes, or reports a stop', () => {
    const hide = /function hideWidget\(\): void \{([\s\S]*?)\n\}/.exec(helperMain)
    assert.ok(hide, 'helper main defines hideWidget()')
    assert.match(hide[1] ?? '', /if \(!win \|\| win\.isDestroyed\(\)\) return/)
    assert.match(hide[1] ?? '', /if \(win\.isVisible\(\)\) win\.hide\(\)/)
    assert.equal(/app\.quit|\.close\(\)|app\.exit|write\(|'stop'/.test(hide[1] ?? ''), false, 'minimizing keeps the process, socket, and voice alive')
  })

  it('toggleWidgetVisibility() hides a visible widget and showInactive() restores a hidden one', () => {
    const toggle = /function toggleWidgetVisibility\(\): void \{([\s\S]*?)\n\}/.exec(helperMain)
    assert.ok(toggle, 'helper main defines toggleWidgetVisibility()')
    assert.match(toggle[1] ?? '', /if \(win\.isVisible\(\)\) win\.hide\(\)[\s\S]{0,220}win\.showInactive\(\)/, 'restored widget resets click-through hover state before showInactive')
    assert.equal(/app\.quit|\.close\(\)|app\.exit|write\(/.test(toggle[1] ?? ''), false)
    assert.match(helperMain, /if \(record\.type === 'widget-visibility'\) \{[\s\S]*?action === 'toggle'\) toggleWidgetVisibility\(\)\n\s+return\n\s+\}/)
    assert.equal(helperMain.includes("record.type === 'widget-visibility'") && helperMain.includes("win.webContents.send('skydive:widget-visibility')"), false, 'visibility is handled by main, not forwarded as a page event')
  })

  it('skydive:minimize-widget (hover X) hides the widget and skydive:toggle-voice forwards voice-toggle to the host', () => {
    assert.match(helperMain, /ipcMain\.on\('skydive:minimize-widget', \(event\) => \{\n\s+if \(!fromBall\(event\)\) return\n\s+hideWidget\(\)\n\}\)/)
    assert.match(helperMain, /ipcMain\.on\('skydive:toggle-voice', \(event\) => \{\n\s+if \(!fromBall\(event\)\) return\n\s+write\(\{ type: 'voice-toggle' \}\)\n\}\)/)
    const minimize = /ipcMain\.on\('skydive:minimize-widget'[\s\S]*?\n\}\)/.exec(helperMain)
    assert.ok(minimize)
    assert.equal(/app\.quit|'stop'|voice-toggle|\.close\(\)/.test(minimize[0].replace(/^[^\n]*\n/, '')), false)
  })

  it('typing-toggle restores a hidden widget synchronously with showInactive() before forwarding skydive:typing-toggle', () => {
    const branch = /if \(record\.type === 'typing-toggle'\) \{([\s\S]*?)\n  \}/.exec(helperMain)
    assert.ok(branch, 'deliver() handles host typing-toggle')
    const body = branch[1] ?? ''
    const restore = body.indexOf('win.showInactive()')
    const forward = body.indexOf("win.webContents.send('skydive:typing-toggle')")
    assert.ok(restore >= 0, 'Ctrl+D reveals a minimized widget so the typing input can be seen and focused')
    assert.ok(forward > restore, 'restore happens before the page is told to expand/focus')
    assert.match(body, /if \(!win\.isDestroyed\(\) && !win\.isVisible\(\)\) win\.showInactive\(\)/)
    assert.match(body, /win\.webContents\.send\('skydive:typing-toggle'\)\n\s+return/)
    assert.equal(/app\.quit|voice-toggle|'stop'/.test(body), false)
  })
})
