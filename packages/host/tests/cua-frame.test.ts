import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  attachCuaFrame,
  normalizeCuaFrameRect,
  parseCuaWindowId,
  type CuaFrameBounds,
  type CuaFrameMessage,
  type CuaOperationSubmitEvent,
  type CuaTimerHandle,
} from '../src/cua-frame.ts'

const patch = readFileSync(new URL('../../bundle/cordis.patch.yml', import.meta.url), 'utf8')

function presetSection(id: string, nextId: string): string {
  const start = patch.indexOf(`- id: ${id}`)
  assert.ok(start >= 0, `missing ${id}`)
  const end = patch.indexOf(`- id: ${nextId}`, start)
  assert.ok(end > start, `missing ${nextId} after ${id}`)
  return patch.slice(start, end)
}

describe('bundle patch: official Computer Use runtime', () => {
  const section = presetSection('preset-computer-use', 'skydive-code-agent-registry')

  it('drops the vendored GUI tool row and mounts guide_annotate + code_agent', () => {
    assert.equal(/name:\s*['"]?dsh-skydive\/computer-use['"]?\s*$/m.test(patch), false)
    assert.equal(section.includes('id: tool-computer-use'), false)
    assert.match(section, /- id: tool-guide-annotate/)
    assert.match(section, /name: 'dsh-skydive\/computer-use\/guide'/)
    assert.match(section, /- id: tool-code-agent/)
    assert.match(section, /name: 'dsh-skydive\/computer-use\/code-agent'/)
  })

  it('rewrites the persona around cua_run_code and stops naming the old GUI tools', () => {
    assert.match(section, /cua_run_code/)
    assert.match(section, /cua\.listApps\(\)/)
    assert.match(section, /getScreenshot\(\)/)
    assert.match(section, /getAccessibilityTree\(\)/)
    assert.match(section, /guide_annotate/)
    assert.match(section, /code_agent/)
    assert.equal(section.includes('desktop_'), false)
    assert.equal(section.includes('computer_use'), false)
  })

  it('enables ui-cua with previews blocked and keeps the official animations (border + virtual pointer) on for Windows and macOS', () => {
    const lastInsert = patch.lastIndexOf('- insert:')
    const uiCua = patch.indexOf('\n- id: ui-cua')
    assert.ok(uiCua > lastInsert, 'ui-cua override must come after every insert block')
    const uiBlock = patch.slice(uiCua)
    assert.match(uiBlock, /config:/)
    assert.match(uiBlock, /enabled: true/)
    assert.match(uiBlock, /blockPreview: true/)
    assert.match(uiBlock, /blockAnimations: false/)
    // 0.9.4: the official dsh-cua-animations animator is the only border + pointer renderer.
    // No platform gate may disable it; the hand-drawn cua-frame bridge is retired from runtime.
    assert.equal(/\n- id: cua-animations\s*(?:\n|$)/.test(patch), false)
    assert.equal(/disabled: !!js process\.platform === 'win32'[\s\S]{0,80}cua-animations/.test(patch), false)
    assert.match(uiBlock, /cua-animations animator on BOTH Windows and macOS/)
    // Overrides target the rows dsh-web-app already inserted; do not insert duplicates.
    assert.equal(/name: '@deepseek-ai\/dsh-cua'/.test(patch), false)
    assert.equal(/name: '@deepseek-ai\/dsh-cua-animations'/.test(patch), false)
  })
})

describe('cua-frame window id and rectangle parsing', () => {
  it('accepts decimal HWND strings the official Windows provider emits', () => {
    assert.equal(parseCuaWindowId('1'), 1)
    assert.equal(parseCuaWindowId('987654'), 987654)
    assert.equal(parseCuaWindowId('9999999999'), 9999999999)
  })

  it('rejects anything that is not a positive decimal HWND string', () => {
    for (const value of ['', '0', '0123', '12345678901', '0x1f', '1e5', '+5', ' 12', '12 ', '12\n', 'abc', -1, 12, null, undefined, {}, []]) {
      assert.equal(parseCuaWindowId(value), undefined, `expected ${JSON.stringify(value)} to be rejected`)
    }
  })

  it('accepts only finite rectangles with a positive size', () => {
    assert.deepEqual(normalizeCuaFrameRect({ x: -10, y: 20, width: 800, height: 600 }), { x: -10, y: 20, width: 800, height: 600 })
    assert.deepEqual(normalizeCuaFrameRect({ x: 0, y: 0, width: 1, height: 1 }), { x: 0, y: 0, width: 1, height: 1 })
    for (const value of [
      { x: 0, y: 0, width: 0, height: 10 },
      { x: 0, y: 0, width: 10, height: 0 },
      { x: 0, y: 0, width: Number.NaN, height: 10 },
      { x: 0, y: Number.POSITIVE_INFINITY, width: 10, height: 10 },
      { x: '0', y: 0, width: 10, height: 10 },
      null, undefined, 42, 'rect',
    ]) {
      assert.equal(normalizeCuaFrameRect(value), undefined)
    }
  })
})

class Clock {
  now = 0
  private seq = 0
  private readonly tasks = new Map<number, { at: number; fn: () => void }>()

  setTimer = (fn: () => void, ms: number): CuaTimerHandle => {
    const id = ++this.seq
    this.tasks.set(id, { at: this.now + ms, fn })
    return id
  }

  clearTimer = (handle: CuaTimerHandle): void => {
    this.tasks.delete(handle as number)
  }

  advance(ms: number): void {
    const target = this.now + ms
    for (;;) {
      let nextId: number | undefined
      let nextAt = Number.POSITIVE_INFINITY
      for (const [id, task] of this.tasks) {
        if (task.at <= target && task.at < nextAt) {
          nextAt = task.at
          nextId = id
        }
      }
      if (nextId === undefined) break
      const task = this.tasks.get(nextId)!
      this.tasks.delete(nextId)
      this.now = task.at
      task.fn()
    }
    this.now = target
  }

  get pending(): number {
    return this.tasks.size
  }
}

type Listener = (event: CuaOperationSubmitEvent) => void

function eventSource() {
  const listeners = new Set<Listener>()
  return {
    source: {
      on(_name: 'cua/operation-submit', listener: Listener): () => void {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    },
    emit(event: CuaOperationSubmitEvent): void {
      for (const listener of [...listeners]) listener(event)
    },
    get size(): number {
      return listeners.size
    },
  }
}

function rect(x: number, y: number, width = 800, height = 600): CuaFrameBounds {
  return { x, y, width, height }
}

function harness(options: {
  platform?: NodeJS.Platform
  connected?: boolean
  enabled?: boolean
  query?: (hwnd: number) => CuaFrameBounds | undefined
} = {}) {
  const clock = new Clock()
  const messages: CuaFrameMessage[] = []
  const logs: string[] = []
  const events = eventSource()
  const state = { connected: options.connected ?? true, enabled: options.enabled ?? true }
  const rects = new Map<number, CuaFrameBounds>()
  let queries = 0
  const bridge = attachCuaFrame({
    ctx: events.source,
    platform: options.platform ?? 'win32',
    connected: () => state.connected,
    enabled: () => state.enabled,
    broadcast: (message) => { messages.push(message) },
    queryRect: options.query ?? ((hwnd) => {
      queries += 1
      return rects.get(hwnd)
    }),
    now: () => clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    log: (message) => { logs.push(message) },
  })
  return { bridge, clock, messages, logs, events, rects, state, queries: () => queries }
}

function flush(): Promise<void> {
  return new Promise((resolve) => { setImmediate(resolve) })
}

describe('cua-frame bridge', () => {
  it('is inert off Windows (macOS keeps the official animator)', () => {
    const h = harness({ platform: 'darwin' })
    h.rects.set(101, rect(10, 20))
    h.events.emit({ sessionId: 's', method: 'click', target: { windowId: '101' }, finished: Promise.resolve({}) })
    assert.equal(h.events.size, 0)
    assert.deepEqual(h.messages, [])
    assert.equal(h.clock.pending, 0)
    h.bridge.stop()
  })

  it('shows the target window from the event target and hides after four idle seconds', () => {
    const h = harness()
    h.rects.set(101, rect(10, 20))
    h.events.emit({ sessionId: 's', method: 'click', target: { appId: 'a', appName: 'App', windowId: '101' }, finished: Promise.resolve({}) })
    assert.deepEqual(h.messages, [
      { type: 'observation-frame', id: 1, bounds: { x: 10, y: 20, width: 800, height: 600 } },
    ])
    assert.equal(h.clock.pending, 2, 'follow poll + hide timer')
    h.clock.advance(3999)
    assert.equal(h.messages.length, 1)
    h.clock.advance(1)
    assert.deepEqual(h.messages[1], { type: 'observation-frame', id: 2, bounds: null })
    assert.equal(h.clock.pending, 0)
    h.clock.advance(10_000)
    assert.equal(h.messages.length, 2)
  })

  it('follows a moving window every 200 ms for 1.2 s and stops re-reading afterwards', () => {
    const h = harness()
    h.rects.set(101, rect(10, 20))
    h.events.emit({ sessionId: 's', method: 'click', target: { windowId: '101' }, finished: Promise.resolve({}) })
    assert.equal(h.queries(), 1)

    // Unchanged rectangle polls are de-duplicated.
    h.clock.advance(200)
    assert.equal(h.messages.length, 1)
    assert.equal(h.queries(), 2)

    // Move the window: the next poll refreshes the border with a new id.
    h.rects.set(101, rect(310, 220))
    h.clock.advance(200)
    assert.deepEqual(h.messages[1], { type: 'observation-frame', id: 2, bounds: { x: 310, y: 220, width: 800, height: 600 } })
    assert.equal(h.queries(), 3)

    // Polls continue through t = 1200 (7 reads total: t=0 plus six ticks) and then stop.
    h.clock.advance(800)
    assert.equal(h.queries(), 7)
    h.clock.advance(1000)
    assert.equal(h.queries(), 7)
    assert.equal(h.messages.length, 2)

    // The hide timer still fires 4 s after the operation.
    h.clock.advance(1800)
    assert.deepEqual(h.messages[2], { type: 'observation-frame', id: 3, bounds: null })
  })

  it('re-arms both timers on each new operation', () => {
    const h = harness()
    h.rects.set(101, rect(0, 0))
    const submit = () => h.events.emit({ sessionId: 's', method: 'click', target: { windowId: '101' }, finished: Promise.resolve({}) })
    submit()
    h.clock.advance(3000)
    submit()
    // Same rectangle: no duplicate show message, but the hide timer moved to t = 7000.
    assert.equal(h.messages.length, 1)
    h.clock.advance(3999)
    assert.equal(h.messages.length, 1)
    h.clock.advance(1)
    assert.equal(h.messages.length, 2)
    assert.equal(h.messages[1].bounds, null)
  })

  it('follows the window reported by finished when the target names none', async () => {
    const h = harness()
    h.rects.set(202, rect(50, 60, 640, 480))
    let resolveFinished!: (value: { windowId?: string }) => void
    const finished = new Promise<{ windowId?: string }>((resolve) => { resolveFinished = resolve })
    h.events.emit({ sessionId: 's', method: 'activate', target: { appId: 'a', appName: 'App' }, finished })
    assert.deepEqual(h.messages, [])
    resolveFinished({ windowId: '202' })
    await flush()
    assert.deepEqual(h.messages, [
      { type: 'observation-frame', id: 1, bounds: { x: 50, y: 60, width: 640, height: 480 } },
    ])
    h.bridge.stop()
  })

  it('ignores a stale finished result once a newer operation named its own window', async () => {
    const h = harness()
    h.rects.set(101, rect(1, 1))
    h.rects.set(202, rect(2, 2))
    let resolveFinished!: (value: { windowId?: string }) => void
    const finished = new Promise<{ windowId?: string }>((resolve) => { resolveFinished = resolve })
    h.events.emit({ sessionId: 's', method: 'show', finished })
    h.events.emit({ sessionId: 's', method: 'click', target: { windowId: '202' }, finished: Promise.resolve({}) })
    resolveFinished({ windowId: '101' })
    await flush()
    assert.equal(h.messages.length, 1)
    assert.deepEqual(h.messages[0].bounds, { x: 2, y: 2, width: 800, height: 600 })
    h.bridge.stop()
  })

  it('ignores settled operations that name no window, and logs malformed ids', async () => {
    const h = harness()
    h.rects.set(1, rect(0, 0))
    h.events.emit({ sessionId: 's', method: 'getAccessibilityTree', finished: Promise.resolve({}) })
    await flush()
    assert.deepEqual(h.messages, [])
    assert.equal(h.clock.pending, 0)

    h.events.emit({ sessionId: 's', method: 'show', finished: Promise.resolve({ windowId: '00bad' }) })
    await flush()
    assert.deepEqual(h.messages, [])

    h.events.emit({ sessionId: 's', method: 'click', target: { windowId: '0x1f' }, finished: Promise.resolve({}) })
    assert.deepEqual(h.messages, [])
    assert.equal(h.logs.some((line) => line.includes('unrecognized')), true)
    assert.equal(h.logs.some((line) => line.includes('00bad')), true)
  })

  it('logs a rejected finished promise without throwing', async () => {
    const h = harness()
    h.events.emit({ sessionId: 's', method: 'show', finished: Promise.reject(new Error('cancelled')) })
    await flush()
    assert.deepEqual(h.messages, [])
    assert.equal(h.logs.some((line) => line.includes('cancelled')), true)
  })

  it('does nothing while no helper is connected or the border is disabled', () => {
    const off = harness({ connected: false })
    off.rects.set(101, rect(0, 0))
    off.events.emit({ sessionId: 's', method: 'click', target: { windowId: '101' }, finished: Promise.resolve({}) })
    assert.deepEqual(off.messages, [])
    assert.equal(off.queries(), 0)
    assert.equal(off.clock.pending, 0)

    const disabled = harness({ enabled: false })
    disabled.rects.set(101, rect(0, 0))
    disabled.events.emit({ sessionId: 's', method: 'click', target: { windowId: '101' }, finished: Promise.resolve({}) })
    assert.deepEqual(disabled.messages, [])
    assert.equal(disabled.clock.pending, 0)
  })

  it('hides at once when the helper disconnects or the border is turned off mid-follow', () => {
    const h = harness()
    h.rects.set(101, rect(0, 0))
    h.events.emit({ sessionId: 's', method: 'click', target: { windowId: '101' }, finished: Promise.resolve({}) })
    h.state.connected = false
    h.clock.advance(200)
    assert.deepEqual(h.messages[1], { type: 'observation-frame', id: 2, bounds: null })
    assert.equal(h.clock.pending, 0)

    h.state.connected = true
    h.events.emit({ sessionId: 's', method: 'click', target: { windowId: '101' }, finished: Promise.resolve({}) })
    assert.equal(h.messages.length, 3, 'a reconnect shows on the next operation')
    h.state.enabled = false
    h.clock.advance(200)
    assert.deepEqual(h.messages[3], { type: 'observation-frame', id: 4, bounds: null })
    assert.equal(h.clock.pending, 0)
  })

  it('hides when the queried window vanishes and stays quiet if the reader throws', () => {
    const h = harness()
    h.rects.set(101, rect(5, 6))
    h.events.emit({ sessionId: 's', method: 'click', target: { windowId: '101' }, finished: Promise.resolve({}) })
    h.rects.delete(101)
    h.clock.advance(200)
    assert.deepEqual(h.messages[1], { type: 'observation-frame', id: 2, bounds: null })
    // Follow stopped trying, but the hide timer still cleans the state at 4 s.
    h.clock.advance(3800)
    assert.equal(h.messages.length, 2)

    const failing = harness({ query: () => { throw new Error('no user32') } })
    assert.doesNotThrow(() => {
      failing.events.emit({ sessionId: 's', method: 'click', target: { windowId: '101' }, finished: Promise.resolve({}) })
    })
    assert.deepEqual(failing.messages, [])
    assert.equal(failing.logs.some((line) => line.includes('no user32')), true)
    assert.doesNotThrow(() => { failing.clock.advance(5000) })
  })

  it('stop() clears timers and hides a visible border', () => {
    const h = harness()
    h.rects.set(101, rect(0, 0))
    h.events.emit({ sessionId: 's', method: 'click', target: { windowId: '101' }, finished: Promise.resolve({}) })
    h.bridge.stop()
    assert.deepEqual(h.messages[1], { type: 'observation-frame', id: 2, bounds: null })
    assert.equal(h.clock.pending, 0)
    const count = h.messages.length
    h.clock.advance(10_000)
    assert.equal(h.messages.length, count)

    // The listener stays registered for a later helper start; a fresh operation shows again.
    h.events.emit({ sessionId: 's', method: 'click', target: { windowId: '101' }, finished: Promise.resolve({}) })
    assert.equal(h.messages.length, count + 1)
    assert.equal(h.messages[count].bounds !== null, true)
    h.bridge.stop()
  })
})
