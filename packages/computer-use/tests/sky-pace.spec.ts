import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { deflateSync } from 'node:zlib'
import {
  SKY_PACE_DEFAULTS,
  SKY_PACE_INSTALL_SOURCE,
  benchmarkSkyPace,
  contentHashOfPng,
  createSkyPace,
  snap as referenceSnap,
  type SkyApp,
  type SkyImage,
  type SkyNamedWindow,
  type SkyPaceApi,
  type SkySnap,
  type SkyWindow,
} from '../src/sky-pace.ts'

type PaceGlobal = typeof globalThis & { __skyPace?: SkyPaceApi }

const originalPace = Object.getOwnPropertyDescriptor(globalThis, '__skyPace')
const tempDirs: string[] = []

afterEach(async () => {
  if (originalPace) Object.defineProperty(globalThis, '__skyPace', originalPace)
  else delete (globalThis as PaceGlobal).__skyPace
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

interface VirtualClock {
  readonly now: () => number
  readonly sleep: (ms: number) => Promise<void>
  readonly advance: (ms: number) => void
  readonly sleeps: number[]
}

function virtualClock(): VirtualClock {
  let time = 0
  const sleeps: number[] = []
  return {
    now: () => time,
    sleep: async (ms: number): Promise<void> => {
      sleeps.push(ms)
      time += ms
    },
    advance: (ms: number): void => {
      time += ms
    },
    sleeps,
  }
}

function image(path: string): SkyImage {
  return { path, width: 640, height: 480, attachmentId: `attachment:${path}` }
}

function virtualDigest(clock: VirtualClock, readMs = 0): (path: string) => Promise<string> {
  return async (path: string): Promise<string> => {
    clock.advance(readMs)
    return `hash:${path}`
  }
}

function virtualPace(clock: VirtualClock, readMs = 0) {
  return createSkyPace({ now: clock.now, sleep: clock.sleep, digest: virtualDigest(clock, readMs) })
}

interface ClickOptions {
  readonly windowId?: string
  readonly captureMs?: number
  readonly actionMs?: number
  readonly changeDelayMs?: number | null
  readonly result?: unknown
  readonly failure?: Error
}

type ClickWindow = SkyWindow & {
  readonly windowId: string
  click(...args: unknown[]): Promise<unknown>
}

function clickWindow(clock: VirtualClock, options: ClickOptions = {}) {
  const captureMs = options.captureMs ?? 2
  const actionMs = options.actionMs ?? 12
  const changeDelayMs = options.changeDelayMs === undefined ? 0 : options.changeDelayMs
  const result = options.result ?? { dispatched: true }
  const calls: { readonly args: unknown[]; readonly thisOk: boolean }[] = []
  let changedAt = Number.POSITIVE_INFINITY
  let screenshots = 0
  let win: ClickWindow
  win = {
    windowId: options.windowId ?? 'w-act',
    async getScreenshot(): Promise<SkyImage> {
      screenshots += 1
      clock.advance(captureMs)
      return image(clock.now() >= changedAt ? 'B' : 'A')
    },
    async click(this: ClickWindow, ...args: unknown[]): Promise<unknown> {
      calls.push({ args, thisOk: this === win })
      clock.advance(actionMs)
      if (options.failure) throw options.failure
      if (changeDelayMs !== null) changedAt = clock.now() + changeDelayMs
      return result
    },
  }
  return { win, calls, screenshots: () => screenshots }
}

interface CounterOptions {
  readonly windowId?: string
  readonly captureMs?: number
  readonly actionMs?: number
  readonly boom?: Error
}

type CounterWindow = SkyNamedWindow & {
  windowId: string
  click(...args: unknown[]): Promise<unknown>
  noop(...args: unknown[]): Promise<unknown>
  boom(...args: unknown[]): Promise<unknown>
}

function counterWindow(clock: VirtualClock, options: CounterOptions = {}) {
  const captureMs = options.captureMs ?? 2
  const actionMs = options.actionMs ?? 5
  let frame = 0
  let shots = 0
  const calls: unknown[][] = []
  const win: CounterWindow = {
    windowId: options.windowId ?? 'w-counter',
    async getScreenshot(): Promise<SkyImage> {
      shots += 1
      clock.advance(captureMs)
      return image(`frame-${frame}`)
    },
    async click(...args: unknown[]): Promise<unknown> {
      calls.push(args)
      clock.advance(actionMs)
      frame += 1
      return { dispatched: true }
    },
    async noop(...args: unknown[]): Promise<unknown> {
      calls.push(args)
      return { dispatched: false }
    },
    async boom(...args: unknown[]): Promise<unknown> {
      calls.push(args)
      clock.advance(actionMs)
      throw options.boom ?? new Error('counter boom')
    },
  }
  return { win, calls, shots: () => shots, frame: () => frame }
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

async function tempPngs(names: readonly string[]) {
  const dir = await mkdtemp(join(tmpdir(), 'sky-pace-'))
  tempDirs.push(dir)
  const images: Record<string, SkyImage> = {}
  const hashes: Record<string, string> = {}
  for (const [index, name] of names.entries()) {
    const bytes = Buffer.concat([PNG_SIGNATURE, Buffer.from(`sky-pace-${name}-${index}`)])
    const path = join(dir, `${name}.png`)
    await writeFile(path, bytes)
    images[name] = { path, width: 320, height: 200, attachmentId: `real:${name}` }
    hashes[name] = createHash('sha1').update(bytes).digest('hex')
  }
  return { dir, images, hashes }
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of data) crc = (CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8)) >>> 0
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), Buffer.from(data)])
  const checksum = Buffer.alloc(4)
  checksum.writeUInt32BE(crc32(body))
  return Buffer.concat([length, body, checksum])
}

function paeth(left: number, up: number, upperLeft: number): number {
  const p = left + up - upperLeft
  const pa = Math.abs(p - left)
  const pb = Math.abs(p - up)
  const pc = Math.abs(p - upperLeft)
  return pa <= pb && pa <= pc ? left : pb <= pc ? up : upperLeft
}

/** Minimal valid RGBA8 PNG encoder for tests; `filters[y]` selects filter 0..4. */
function encodePngRgba(width: number, height: number, pixels: Uint8Array, filters: readonly number[] = []): Buffer {
  const stride = width * 4
  const raw = Buffer.alloc(height * (stride + 1))
  for (let y = 0; y < height; y += 1) {
    const filter = filters[y] ?? 0
    const target = y * (stride + 1)
    raw[target] = filter
    for (let x = 0; x < stride; x += 1) {
      const value = pixels[y * stride + x]!
      const left = x >= 4 ? pixels[y * stride + x - 4]! : 0
      const up = y > 0 ? pixels[(y - 1) * stride + x]! : 0
      const upperLeft = y > 0 && x >= 4 ? pixels[(y - 1) * stride + x - 4]! : 0
      let predictor = 0
      if (filter === 1) predictor = left
      else if (filter === 2) predictor = up
      else if (filter === 3) predictor = (left + up) >> 1
      else if (filter === 4) predictor = paeth(left, up, upperLeft)
      raw[target + 1 + x] = (value - predictor) & 255
    }
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 6
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

function rgbaFill(width: number, height: number, rgba: readonly [number, number, number, number]): Buffer {
  const pixels = Buffer.alloc(width * height * 4)
  for (let i = 0; i < width * height; i += 1) pixels.set(rgba, i * 4)
  return pixels
}

async function chromeFixtures() {
  const width = 40
  const height = 60
  const basePixels = rgbaFill(width, height, [20, 40, 60, 255])
  const focusPixels = Buffer.from(basePixels)
  for (let y = 10; y <= 22; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4
      focusPixels[at] = 170
      focusPixels[at + 1] = 130
      focusPixels[at + 2] = 40
    }
  }
  // Mirror DWM transparency normalization: alpha changes below the chrome band too.
  for (let y = 32; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      focusPixels[(y * width + x) * 4 + 3] = (x * 5 + y * 7) & 255
    }
  }
  const alphaPixels = Buffer.from(basePixels)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      alphaPixels[(y * width + x) * 4 + 3] = (x * 3 + y * 11) & 255
    }
  }
  const finalPixels = Buffer.from(basePixels)
  finalPixels[(45 * width + 5) * 4 + 1] = 210
  const baseBytes = encodePngRgba(width, height, basePixels)
  const focusBytes = encodePngRgba(width, height, focusPixels)
  const alphaBytes = encodePngRgba(width, height, alphaPixels)
  const finalBytes = encodePngRgba(width, height, finalPixels)
  const dir = await mkdtemp(join(tmpdir(), 'sky-pace-png-'))
  tempDirs.push(dir)
  const basePath = join(dir, 'base.png')
  const focusPath = join(dir, 'focus.png')
  const alphaPath = join(dir, 'alpha-only.png')
  const finalPath = join(dir, 'final.png')
  await Promise.all([
    writeFile(basePath, baseBytes),
    writeFile(focusPath, focusBytes),
    writeFile(alphaPath, alphaBytes),
    writeFile(finalPath, finalBytes),
  ])
  return {
    dir, width, height, basePath, focusPath, alphaPath, finalPath,
    baseBytes, focusBytes, alphaBytes, finalBytes,
    rawBase: createHash('sha1').update(baseBytes).digest('hex'),
    rawFocus: createHash('sha1').update(focusBytes).digest('hex'),
    rawAlpha: createHash('sha1').update(alphaBytes).digest('hex'),
    rawFinal: createHash('sha1').update(finalBytes).digest('hex'),
    contentBase: contentHashOfPng(baseBytes)!,
    contentFocus: contentHashOfPng(focusBytes)!,
    contentAlpha: contentHashOfPng(alphaBytes)!,
    contentFinal: contentHashOfPng(finalBytes)!,
  }
}

function installSource(): SkyPaceApi {
  delete (globalThis as PaceGlobal).__skyPace
  new Function(SKY_PACE_INSTALL_SOURCE)()
  const pace = (globalThis as PaceGlobal).__skyPace
  expect(pace).toBeDefined()
  return pace as SkyPaceApi
}

describe('snapshot and adaptive act reference', () => {
  it('snap times getScreenshot plus SHA-1 over real temporary PNG bytes', async () => {
    const { images, hashes } = await tempPngs(['a', 'b'])
    const winA: SkyWindow = {
      async getScreenshot(): Promise<SkyImage> {
        await new Promise<void>((resolve) => setTimeout(resolve, 8))
        return images.a!
      },
    }
    const first = await referenceSnap(winA)
    expect(first.image).toBe(images.a)
    expect(first.hash).toBe(hashes.a)
    expect(first.contentHash).toBe(first.hash)
    expect(first.hash).toMatch(/^[0-9a-f]{40}$/)
    expect(first.snapMs).toBeGreaterThanOrEqual(1)
    const second = await referenceSnap({ getScreenshot: async () => images.b! })
    expect(second.hash).toBe(hashes.b)
    expect(second.contentHash).toBe(second.hash)
    expect(second.hash).not.toBe(first.hash)
  })

  it('contentHashOfPng excludes titlebar-only pixels, detects one content pixel, and decodes filters 0-4', async () => {
    const fixture = await chromeFixtures()
    expect(fixture.rawBase).not.toBe(fixture.rawFocus)
    expect(fixture.rawAlpha).not.toBe(fixture.rawBase)
    expect(fixture.contentAlpha).toBe(fixture.contentBase)
    // Focus changes top RGB plus below-chrome alpha (DWM normalization); neither affects contentHash.
    expect(fixture.contentBase).toBe(fixture.contentFocus)
    expect(fixture.contentFinal).not.toBe(fixture.contentBase)
    expect(fixture.rawFinal).not.toBe(fixture.rawBase)
    expect(fixture.contentBase).toMatch(/^[0-9a-f]{40}$/)

    const width = 7
    const height = 40
    const gradient = Buffer.alloc(width * height * 4)
    for (let i = 0; i < gradient.length; i += 1) gradient[i] = (i * 73 + 19) & 255
    const expected = contentHashOfPng(encodePngRgba(width, height, gradient))
    expect(expected).not.toBeNull()
    for (const filter of [0, 1, 2, 3, 4]) {
      const encoded = encodePngRgba(width, height, gradient, Array.from({ length: height }, () => filter))
      expect(contentHashOfPng(encoded)).toBe(expected)
    }
    const mixed = Array.from({ length: height }, (_, y) => y % 5)
    expect(contentHashOfPng(encodePngRgba(width, height, gradient, mixed))).toBe(expected)
    expect(contentHashOfPng(Buffer.from('not a png'))).toBeNull()

    const viaDefault = await referenceSnap({
      getScreenshot: async () => ({
        path: fixture.basePath,
        width: fixture.width,
        height: fixture.height,
        attachmentId: 'base',
      }),
    })
    expect(viaDefault.hash).toBe(fixture.rawBase)
    expect(viaDefault.contentHash).toBe(fixture.contentBase)
  })

  it('returns a fast single change early under the new 450 ms defaults instead of waiting for timeout', async () => {
    const clock = virtualClock()
    const pace = virtualPace(clock, 1)
    const fake = clickWindow(clock, {
      windowId: 'w-fast-default',
      captureMs: 24,
      actionMs: 8,
      changeDelayMs: 40,
    })
    const result = await pace.act(fake.win, 'click')
    expect(result).toMatchObject({
      ok: true,
      dispatched: true,
      changed: true,
      stable: true,
      timeout: false,
      reason: 'changed_and_stable',
      image: { path: 'B' },
      hash: 'hash:B',
      metrics: { polls: 11, actionMs: 8, waitMs: 575, totalMs: 608 },
    })
    expect(result.metrics.waitMs).toBeGreaterThanOrEqual(SKY_PACE_DEFAULTS.stableMs)
    expect(result.metrics.totalMs).toBeLessThan(SKY_PACE_DEFAULTS.actTimeoutMs / 3)
    expect(result.metrics.totalMs).toBeLessThan(2500 / 4)
    expect(clock.sleeps).toEqual(Array.from({ length: 10 }, () => 30))
  })

  it('does not accept a content transient at 40 ms that is replaced at 350 ms; final must cover 450 ms', async () => {
    const clock = virtualClock()
    let clickAt = Number.POSITIVE_INFINITY
    const win: SkyWindow & { windowId: string; click(): Promise<{ dispatched: true }> } = {
      windowId: 'w-content-transient',
      async getScreenshot(): Promise<SkyImage> {
        clock.advance(10)
        const t = clock.now()
        return image(t >= clickAt + 350 ? 'final' : t >= clickAt + 40 ? 'transient' : 'base')
      },
      async click(): Promise<{ dispatched: true }> {
        clock.advance(5)
        clickAt = clock.now()
        return { dispatched: true }
      },
    }
    const pace = createSkyPace({
      now: clock.now,
      sleep: clock.sleep,
      digest: async (path: string) => ({ hash: `raw:${path}`, contentHash: `content:${path}` }),
    })
    const result = await pace.act(win, 'click')
    expect(result).toMatchObject({
      ok: true,
      changed: true,
      stable: true,
      timeout: false,
      reason: 'changed_and_stable',
      image: { path: 'final' },
      hash: 'raw:final',
      metrics: { polls: 22, actionMs: 5, waitMs: 850, totalMs: 865 },
    })
    expect(result.image.path).not.toBe('transient')
    expect(clock.sleeps.every((ms) => ms > 0 && ms <= 30)).toBe(true)
  })

  it('ignores a real titlebar-only focus PNG at 40 ms and waits for the final PNG at 350 ms despite slow captures', async () => {
    const fixture = await chromeFixtures()
    const clock = virtualClock()
    const pace = createSkyPace({ now: clock.now, sleep: clock.sleep })
    let actionDoneAt = Number.POSITIVE_INFINITY
    const win: SkyWindow & { windowId: string; click(): Promise<{ dispatched: true }> } = {
      windowId: 'w-png-focus',
      async getScreenshot(): Promise<SkyImage> {
        clock.advance(150)
        const t = clock.now()
        const path = t >= actionDoneAt + 350
          ? fixture.finalPath
          : t >= actionDoneAt + 40
            ? fixture.focusPath
            : fixture.basePath
        return { path, width: fixture.width, height: fixture.height, attachmentId: 'png-fixture' }
      },
      async click(): Promise<{ dispatched: true }> {
        clock.advance(20)
        actionDoneAt = clock.now()
        return { dispatched: true }
      },
    }
    const result = await pace.act(win, 'click')
    expect(result).toMatchObject({
      ok: true,
      dispatched: true,
      changed: true,
      stable: true,
      timeout: false,
      reason: 'changed_and_stable',
      image: { path: fixture.finalPath },
      hash: fixture.rawFinal,
      metrics: { polls: 6, actionMs: 20, waitMs: 1050, totalMs: 1220 },
    })
    expect(result.image.path).not.toBe(fixture.focusPath)
    expect(result.image.path).not.toBe(fixture.basePath)
    expect(fixture.contentFinal).not.toBe(fixture.contentBase)
    expect(clock.now()).toBe(1220)
  })

  it('act waits for paint plus stability instead of a fixed 2500 ms sleep', async () => {
    const clock = virtualClock()
    const pace = virtualPace(clock, 1)
    const fake = clickWindow(clock, { captureMs: 2, actionMs: 12, changeDelayMs: 70 })
    const result = await pace.act(fake.win, 'click', { timeoutMs: 1800, stableMs: 30, intervalMs: 10 })
    expect(result).toMatchObject({
      ok: true,
      dispatched: true,
      changed: true,
      stable: true,
      timeout: false,
      reason: 'changed_and_stable',
      hash: 'hash:B',
      image: { path: 'B' },
      metrics: { polls: 10, actionMs: 12, waitMs: 120, totalMs: 135 },
    })
    expect(fake.screenshots()).toBe(result.metrics.polls + 1)
    expect(fake.calls).toEqual([{ args: [], thisOk: true }])
    expect(clock.sleeps).toEqual(Array.from({ length: 9 }, () => 10))
    expect(clock.sleeps.every((ms) => ms > 0 && ms <= 100)).toBe(true)
    expect(result.metrics.waitMs).toBeGreaterThanOrEqual(70 + 30)
    expect(result.metrics.waitMs).toBeLessThan(200)
    expect(result.metrics.totalMs).toBeLessThan(2500)
  })

  it('supports a named window method with args and the legacy dipatched:true receipt', async () => {
    const clock = virtualClock()
    const fake = clickWindow(clock, {
      windowId: 'w-method',
      captureMs: 1,
      actionMs: 5,
      result: { dipatched: true },
    })
    const pace = virtualPace(clock)
    const args = [10, 20, { button: 'left' }]
    const result = await pace.act(fake.win, 'click', { args, timeoutMs: 100, stableMs: 0, intervalMs: 10 })
    expect(result).toMatchObject({
      ok: true,
      dispatched: true,
      changed: true,
      stable: true,
      reason: 'changed_and_stable',
      image: { path: 'B' },
      metrics: { polls: 3, actionMs: 5, waitMs: 23, totalMs: 29 },
    })
    expect(fake.calls).toEqual([{ args, thisOk: true }])
  })

  it('returns immediately on explicit dispatched:false or dipatched:false without polling', async () => {
    for (const result of [{ dispatched: false }, { dipatched: false }]) {
      const clock = virtualClock()
      const fake = clickWindow(clock, { windowId: `w-false-${Object.keys(result)[0]}`, actionMs: 12, result })
      const pace = virtualPace(clock, 1)
      const receipt = await pace.act(fake.win, 'click', { timeoutMs: 500, stableMs: 20, intervalMs: 5 })
      expect(receipt).toEqual({
        ok: false,
        dispatched: false,
        changed: false,
        stable: false,
        timeout: false,
        reason: 'not_dispatched',
        image: image('A'),
        hash: 'hash:A',
        metrics: { polls: 0, actionMs: 12, waitMs: 0, totalMs: 15 },
      })
      expect(fake.screenshots()).toBe(1)
      expect(clock.sleeps).toEqual([])
    }
  })

  it('times out typed with the last image, or reports a transient flicker as changed', async () => {
    const clock = virtualClock()
    const fake = clickWindow(clock, {
      windowId: 'w-unchanged',
      captureMs: 1,
      actionMs: 1,
      changeDelayMs: null,
    })
    const pace = virtualPace(clock)
    const unchanged = await pace.act(fake.win, () => fake.win.click(), {
      timeoutMs: 70,
      stableMs: 20,
      intervalMs: 10,
    })
    expect(unchanged).toMatchObject({
      ok: false,
      dispatched: true,
      changed: false,
      stable: false,
      timeout: true,
      reason: 'timeout',
      image: { path: 'A' },
      hash: 'hash:A',
      metrics: { polls: 8, actionMs: 1, waitMs: 71, totalMs: 73 },
    })
    expect(clock.sleeps).toEqual([10, 10, 10, 10, 10, 10, 3])

    const flickerClock = virtualClock()
    let shots = 0
    const flickerWin: SkyWindow & { windowId: string; click(): Promise<{ dispatched: true }> } = {
      windowId: 'w-flicker',
      async getScreenshot(): Promise<SkyImage> {
        shots += 1
        return image(shots === 1 ? 'A' : shots <= 3 ? 'B' : 'A')
      },
      async click(): Promise<{ dispatched: true }> {
        return { dispatched: true }
      },
    }
    const flickerPace = virtualPace(flickerClock)
    const flickered = await flickerPace.act(flickerWin, 'click', {
      timeoutMs: 50,
      stableMs: 20,
      intervalMs: 10,
    })
    expect(flickered).toMatchObject({
      ok: false,
      dispatched: true,
      changed: true,
      stable: false,
      timeout: true,
      reason: 'timeout',
      hash: 'hash:A',
      image: { path: 'A' },
      metrics: { polls: 6, actionMs: 0, waitMs: 50, totalMs: 50 },
    })
    expect(flickerClock.sleeps).toEqual([10, 10, 10, 10, 10])
  })

  it('resets the stability window when the hash changes again', async () => {
    const clock = virtualClock()
    let shots = 0
    const win: SkyWindow & { windowId: string; click(): Promise<{ dispatched: true }> } = {
      windowId: 'w-reset',
      async getScreenshot(): Promise<SkyImage> {
        shots += 1
        return image(shots === 1 ? 'A' : shots <= 3 ? 'B' : 'C')
      },
      async click(): Promise<{ dispatched: true }> {
        return { dispatched: true }
      },
    }
    const pace = virtualPace(clock)
    const result = await pace.act(win, 'click', { timeoutMs: 200, stableMs: 30, intervalMs: 10 })
    expect(result).toMatchObject({
      ok: true,
      changed: true,
      stable: true,
      hash: 'hash:C',
      image: { path: 'C' },
      metrics: { polls: 6, actionMs: 0, waitMs: 50, totalMs: 50 },
    })
    expect(clock.sleeps).toEqual([10, 10, 10, 10, 10])
  })

  it('caps every poll sleep at 100 ms and rejects invalid durations', async () => {
    const clock = virtualClock()
    const fake = clickWindow(clock, {
      windowId: 'w-cap',
      captureMs: 1,
      actionMs: 1,
      changeDelayMs: null,
    })
    const pace = virtualPace(clock)
    const timedOut = await pace.act(fake.win, 'click', { timeoutMs: 120, stableMs: 20, intervalMs: 500 })
    expect(timedOut.timeout).toBe(true)
    expect(clock.sleeps.at(-1)).toBeLessThan(100)
    expect(clock.sleeps).toContain(100)
    expect(clock.sleeps.every((ms) => ms > 0 && ms <= 100)).toBe(true)

    const titleClock = virtualClock()
    let polls = 0
    const app: SkyApp = {
      async getWindows() {
        polls += 1
        return [{ windowId: 'w-title-cap', title: 'Old' }]
      },
    }
    const titleReceipt = await virtualPace(titleClock).title(app, 'w-title-cap', 'Old', {
      timeoutMs: 250,
      intervalMs: 500,
    })
    expect(titleReceipt).toMatchObject({
      ok: false,
      timeout: true,
      reason: 'timeout',
      elapsedMs: 250,
      polls: 4,
    })
    expect(polls).toBe(4)
    expect(titleClock.sleeps).toEqual([100, 100, 50])

    await expect(pace.act(fake.win, 'click', { timeoutMs: -1 })).rejects.toThrow(RangeError)
    await expect(pace.act(fake.win, 'click', { intervalMs: 0 })).rejects.toThrow(RangeError)
    await expect(pace.title(app, 'w-title-cap', 'Old', { intervalMs: Number.NaN })).rejects.toThrow(RangeError)
    await expect(
      (pace.title as unknown as (app: SkyApp, id: string, old: string, opts: unknown) => Promise<unknown>)(
        app, 'w-title-cap', 'Old', { contains: 42 },
      ),
    ).rejects.toThrow(TypeError)
  })

  it('propagates baseline, digest, action and post-action screenshot errors unchanged', async () => {
    const clock = virtualClock()
    const pace = virtualPace(clock)

    const shotError = new Error('baseline screenshot failed')
    const shotWin: SkyWindow & { windowId: string; click(): Promise<unknown> } = {
      windowId: 'w-error-shot',
      async getScreenshot(): Promise<SkyImage> {
        throw shotError
      },
      async click(): Promise<unknown> {
        return { dispatched: true }
      },
    }
    await expect(pace.act(shotWin, 'click')).rejects.toBe(shotError)

    const digestError = new Error('digest failed')
    const digestPace = createSkyPace({
      now: clock.now,
      sleep: clock.sleep,
      digest: async (): Promise<string> => {
        throw digestError
      },
    })
    await expect(digestPace.snap({ getScreenshot: async () => image('never') })).rejects.toBe(digestError)

    const actionError = new Error('click action failed')
    const actionFake = clickWindow(clock, { windowId: 'w-error-action', failure: actionError })
    await expect(pace.act(actionFake.win, 'click')).rejects.toBe(actionError)

    const postError = new Error('post-action screenshot failed')
    let shots = 0
    const postWin: SkyWindow & { windowId: string; click(): Promise<unknown> } = {
      windowId: 'w-error-post',
      async getScreenshot(): Promise<SkyImage> {
        shots += 1
        if (shots > 1) throw postError
        return image('A')
      },
      async click(): Promise<unknown> {
        return { dispatched: true }
      },
    }
    await expect(pace.act(postWin, 'click', { timeoutMs: 100 })).rejects.toBe(postError)
  })
})

describe('title polling and defaults', () => {
  it('returns on an immediate title change or contains match, and ignores other windows', async () => {
    const immediateClock = virtualClock()
    const immediate = await virtualPace(immediateClock).title(
      { getWindows: async () => [{ windowId: 'w1', title: 'New' }] },
      'w1',
      'Old',
    )
    expect(immediate).toEqual({
      ok: true,
      timeout: false,
      found: true,
      changed: true,
      matchedContains: false,
      reason: 'changed',
      windowId: 'w1',
      previousTitle: 'Old',
      title: 'New',
      polls: 1,
      elapsedMs: 0,
    })
    expect(immediateClock.sleeps).toEqual([])

    const containsClock = virtualClock()
    const contains = await virtualPace(containsClock).title(
      { getWindows: async () => [{ windowId: 'w1', title: 'Ready - existing' }] },
      'w1',
      'Ready - existing',
      { contains: 'Ready', timeoutMs: 1000, intervalMs: 10 },
    )
    expect(contains).toMatchObject({
      ok: true,
      found: true,
      changed: false,
      matchedContains: true,
      reason: 'contains',
      title: 'Ready - existing',
      polls: 1,
      elapsedMs: 0,
    })
    expect(containsClock.sleeps).toEqual([])

    const delayedClock = virtualClock()
    let calls = 0
    const delayed = await virtualPace(delayedClock).title(
      {
        async getWindows() {
          calls += 1
          delayedClock.advance(1)
          return [
            { windowId: 'other', title: calls > 1 ? 'Changed other' : 'Old other' },
            { windowId: 'w1', title: calls < 4 ? 'Old' : 'New' },
          ]
        },
      },
      'w1',
      'Old',
      { timeoutMs: 200, intervalMs: 10 },
    )
    expect(delayed).toMatchObject({
      ok: true,
      found: true,
      changed: true,
      matchedContains: false,
      reason: 'changed',
      title: 'New',
      previousTitle: 'Old',
      polls: 4,
      elapsedMs: 34,
    })
    expect(delayedClock.sleeps).toEqual([10, 10, 10])
    expect(delayedClock.sleeps.every((ms) => ms > 0 && ms <= 100)).toBe(true)
  })

  it('times out typed for an unchanged title, an unmet contains, or a missing target', async () => {
    const clock = virtualClock()
    const app: SkyApp = {
      async getWindows() {
        return [
          { windowId: 'other', title: 'Other changed' },
          { windowId: 'w1', title: 'Old' },
        ]
      },
    }
    const pace = virtualPace(clock)
    const unchanged = await pace.title(app, 'w1', 'Old', { timeoutMs: 40, intervalMs: 10 })
    expect(unchanged).toEqual({
      ok: false,
      timeout: true,
      found: true,
      changed: false,
      matchedContains: false,
      reason: 'timeout',
      windowId: 'w1',
      previousTitle: 'Old',
      title: 'Old',
      polls: 5,
      elapsedMs: 40,
    })
    expect(clock.sleeps).toEqual([10, 10, 10, 10])

    const unmetClock = virtualClock()
    const unmet = await virtualPace(unmetClock).title(app, 'w1', 'Old', {
      contains: 'Ready',
      timeoutMs: 25,
      intervalMs: 10,
    })
    expect(unmet).toMatchObject({
      ok: false,
      timeout: true,
      found: true,
      changed: false,
      matchedContains: false,
      title: 'Old',
      elapsedMs: 25,
      polls: 4,
    })
    expect(unmetClock.sleeps).toEqual([10, 10, 5])

    const missingClock = virtualClock()
    const missing = await virtualPace(missingClock).title(app, 'gone', 'Old', {
      contains: 'Ready',
      timeoutMs: 20,
      intervalMs: 10,
    })
    expect(missing).toMatchObject({
      ok: false,
      timeout: true,
      found: false,
      changed: false,
      matchedContains: false,
      reason: 'timeout',
      title: null,
      polls: 3,
      elapsedMs: 20,
    })
    expect(missingClock.sleeps).toEqual([10, 10])
  })

  it('uses the documented 2400 ms act, 450 ms stable and 8000 ms title defaults on a virtual clock', async () => {
    const wallStarted = performance.now()
    const clock = virtualClock()
    const fake = clickWindow(clock, {
      windowId: 'w-default-act',
      captureMs: 1,
      actionMs: 1,
      changeDelayMs: null,
    })
    const pace = virtualPace(clock)
    const actReceipt = await pace.act(fake.win, 'click')
    expect(SKY_PACE_DEFAULTS).toMatchObject({
      actTimeoutMs: 2400,
      stableMs: 450,
      intervalMs: 30,
      titleTimeoutMs: 8000,
      maxIntervalMs: 100,
    })
    expect(actReceipt).toMatchObject({
      ok: false,
      timeout: true,
      reason: 'timeout',
      changed: false,
      stable: false,
    })
    expect(actReceipt.metrics.waitMs).toBeGreaterThanOrEqual(2400)
    expect(actReceipt.metrics.waitMs).toBeLessThan(2500)
    expect(actReceipt.metrics.totalMs).toBe(clock.now())
    expect(clock.now()).toBeLessThan(2500)
    expect(clock.sleeps.every((ms) => ms > 0 && ms <= 30)).toBe(true)

    const titleClock = virtualClock()
    const titleReceipt = await virtualPace(titleClock).title(
      { getWindows: async () => [{ windowId: 'w-default-title', title: 'Old' }] },
      'w-default-title',
      'Old',
    )
    expect(titleReceipt).toMatchObject({
      ok: false,
      timeout: true,
      reason: 'timeout',
      title: 'Old',
      elapsedMs: 8000,
    })
    expect(titleClock.now()).toBe(8000)
    expect(titleClock.sleeps.length).toBe(titleReceipt.polls - 1)
    expect(titleClock.sleeps.every((ms) => ms > 0 && ms <= 30)).toBe(true)
    expect(performance.now() - wallStarted).toBeLessThan(1000)
  })
})

describe('goto orchestration', () => {
  it('reads the old title, sends Ctrl+L/typeText/Enter in order, waits through animation, and caches the final image', async () => {
    const clock = virtualClock()
    const pace = virtualPace(clock)
    const url = 'https://example.test/page'
    const ops: string[] = []
    let shots = 0
    let titleAt = Number.POSITIVE_INFINITY
    let visualAt = Number.POSITIVE_INFINITY
    let finalAt = Number.POSITIVE_INFINITY
    type GotoWindow = SkyNamedWindow & {
      pressKey(...args: unknown[]): Promise<unknown>
      typeText(...args: unknown[]): Promise<unknown>
      noop(): Promise<unknown>
    }
    let win: GotoWindow
    win = {
      windowId: 'w-goto',
      async getScreenshot(): Promise<SkyImage> {
        shots += 1
        ops.push('getScreenshot')
        clock.advance(2)
        const t = clock.now()
        return image(t >= finalAt ? 'final' : t >= visualAt ? `loading-${shots}` : 'old')
      },
      async pressKey(this: GotoWindow, ...args: unknown[]): Promise<unknown> {
        ops.push(`pressKey:${args.map((arg) => Array.isArray(arg) ? arg.join('+') : String(arg)).join('+')}`)
        clock.advance(1)
        if (args[0] === 'Enter') {
          titleAt = clock.now() + 20
          visualAt = titleAt
          finalAt = visualAt + 70
        }
        return { dispatched: true }
      },
      async typeText(this: GotoWindow, ...args: unknown[]): Promise<unknown> {
        ops.push(`typeText:${String(args[0])}`)
        clock.advance(1)
        return { dispatched: true }
      },
      async noop(): Promise<unknown> {
        return { dispatched: false }
      },
    }
    const app: SkyApp = {
      async getWindows() {
        ops.push('getWindows')
        clock.advance(1)
        return [
          { windowId: 'other', title: 'Other' },
          { windowId: win.windowId, title: clock.now() >= titleAt ? 'Ready' : 'Old' },
        ]
      },
    }
    const result = await pace.goto(app, win, url, {
      timeoutMs: 500,
      intervalMs: 10,
      settleTimeoutMs: 500,
      settleIntervalMs: 10,
      stableMs: 30,
    })
    expect(ops.slice(0, 5)).toEqual([
      'getWindows',
      'getScreenshot',
      'pressKey:l+ctrl',
      `typeText:${url}`,
      'pressKey:Enter',
    ])
    expect(result).toMatchObject({
      ok: true,
      stage: 'done',
      reason: 'completed',
      timeout: false,
      url,
      windowId: 'w-goto',
      previousTitle: 'Old',
      title: 'Ready',
      titleChanged: true,
      image: { path: 'final' },
      hash: 'hash:final',
      metrics: {
        readTitleMs: 1,
        baselineMs: 2,
        actionMs: 3,
        titleWaitMs: 23,
        settleWaitMs: 110,
        totalMs: 139,
        polls: 13,
      },
    })
    expect(result.titleReceipt).toMatchObject({
      ok: true,
      changed: true,
      matchedContains: false,
      reason: 'changed',
      polls: 3,
      elapsedMs: 23,
    })
    expect(result.settleReceipt).toMatchObject({
      ok: true,
      stable: true,
      changed: true,
      timeout: false,
      polls: 10,
      waitMs: 110,
    })
    expect(shots).toBe(11)
    expect(clock.sleeps.every((ms) => ms > 0 && ms <= 10)).toBe(true)
    expect(clock.now()).toBe(139)

    const cachedNoop = await pace.act(win, 'noop')
    expect(cachedNoop).toMatchObject({
      ok: false,
      dispatched: false,
      reason: 'not_dispatched',
      image: { path: 'final' },
      hash: 'hash:final',
      metrics: { polls: 0 },
    })
    expect(shots).toBe(11)
  })

  it('goto ignores a titlebar-only focus frame and settles only after final content holds for 450 ms', async () => {
    const fixture = await chromeFixtures()
    const clock = virtualClock()
    const pace = createSkyPace({ now: clock.now, sleep: clock.sleep })
    let enteredAt = Number.POSITIVE_INFINITY
    let shots = 0
    type GotoWindow = SkyNamedWindow & {
      pressKey(...args: unknown[]): Promise<unknown>
      typeText(...args: unknown[]): Promise<unknown>
    }
    const win: GotoWindow = {
      windowId: 'w-goto-png-focus',
      async getScreenshot(): Promise<SkyImage> {
        shots += 1
        clock.advance(100)
        const t = clock.now()
        const path = t >= enteredAt + 350
          ? fixture.finalPath
          : t >= enteredAt + 40
            ? fixture.focusPath
            : fixture.basePath
        return { path, width: fixture.width, height: fixture.height, attachmentId: 'goto-png-fixture' }
      },
      async pressKey(...args: unknown[]): Promise<unknown> {
        if (args[0] === 'Enter') enteredAt = clock.now()
        return { dispatched: true }
      },
      async typeText(): Promise<unknown> {
        return { dispatched: true }
      },
    }
    const app: SkyApp = {
      async getWindows() {
        return [
          { windowId: 'other', title: 'Other' },
          { windowId: win.windowId, title: clock.now() >= enteredAt + 20 ? 'Ready' : 'Old' },
        ]
      },
    }
    const result = await pace.goto(app, win, 'https://example.test/slow-png')
    expect(result).toMatchObject({
      ok: true,
      stage: 'done',
      reason: 'completed',
      timeout: false,
      previousTitle: 'Old',
      title: 'Ready',
      titleChanged: true,
      image: { path: fixture.finalPath },
      hash: fixture.rawFinal,
      titleReceipt: { polls: 2, elapsedMs: 30 },
      settleReceipt: {
        ok: true,
        stable: true,
        changed: true,
        polls: 7,
        waitMs: 880,
        contentHash: fixture.contentFinal,
      },
      metrics: {
        readTitleMs: 0,
        baselineMs: 100,
        actionMs: 0,
        titleWaitMs: 30,
        settleWaitMs: 880,
        totalMs: 1010,
        polls: 9,
      },
    })
    expect(result.image?.path).not.toBe(fixture.focusPath)
    expect(result.image?.path).not.toBe(fixture.basePath)
    expect(shots).toBe(8)
    expect(clock.now()).toBe(1010)
  })

  it('uses an act-cached hash as goto baseline, then updates it; freshBaseline forces a recapture', async () => {
    const clock = virtualClock()
    const pace = virtualPace(clock, 1)
    let shots = 0
    let frame = 0
    let enters = 0
    let title = 'Start'
    type GotoWindow = SkyNamedWindow & {
      click(): Promise<unknown>
      pressKey(...args: unknown[]): Promise<unknown>
      typeText(...args: unknown[]): Promise<unknown>
    }
    const win: GotoWindow = {
      windowId: 'w-goto-cache',
      async getScreenshot(): Promise<SkyImage> {
        shots += 1
        clock.advance(1)
        return image(`frame-${frame}`)
      },
      async click(): Promise<unknown> {
        frame += 1
        return { dispatched: true }
      },
      async pressKey(...args: unknown[]): Promise<unknown> {
        if (args[0] === 'Enter') {
          enters += 1
          title = `Ready-${enters}`
          frame += 1
        }
        return { dispatched: true }
      },
      async typeText(): Promise<unknown> {
        return { dispatched: true }
      },
    }
    const app: SkyApp = { getWindows: async () => [{ windowId: win.windowId, title }] }
    const seeded = await pace.act(win, 'click', { timeoutMs: 100, stableMs: 0, intervalMs: 10 })
    expect(seeded).toMatchObject({
      ok: true,
      image: { path: 'frame-1' },
      metrics: { polls: 3, actionMs: 0, waitMs: 26, totalMs: 28 },
    })
    expect(shots).toBe(4)

    const reused = await pace.goto(app, win, 'https://example.test/one', {
      timeoutMs: 100,
      intervalMs: 10,
      settleTimeoutMs: 100,
      settleIntervalMs: 10,
      stableMs: 0,
    })
    expect(reused).toMatchObject({
      ok: true,
      previousTitle: 'Start',
      title: 'Ready-1',
      image: { path: 'frame-2' },
      metrics: { baselineMs: 0, polls: 4, settleWaitMs: 26, totalMs: 26 },
    })
    expect(shots).toBe(7)

    const fresh = await pace.goto(app, win, 'https://example.test/two', {
      freshBaseline: true,
      timeoutMs: 100,
      intervalMs: 10,
      settleTimeoutMs: 100,
      settleIntervalMs: 10,
      stableMs: 0,
    })
    expect(fresh).toMatchObject({
      ok: true,
      previousTitle: 'Ready-1',
      title: 'Ready-2',
      image: { path: 'frame-3' },
      metrics: { baselineMs: 2, polls: 4, settleWaitMs: 26, totalMs: 28 },
    })
    expect(shots).toBe(11)
  })

  it('returns typed goto failures on title timeout or explicit dispatch:false, and invalidates only after partial input', async () => {
    const timeoutClock = virtualClock()
    const timeoutPace = virtualPace(timeoutClock)
    let timeoutShots = 0
    const timeoutWin: SkyNamedWindow & {
      pressKey(...args: unknown[]): Promise<unknown>
      typeText(...args: unknown[]): Promise<unknown>
      noop(): Promise<unknown>
    } = {
      windowId: 'w-goto-timeout',
      async getScreenshot(): Promise<SkyImage> {
        timeoutShots += 1
        return image('old')
      },
      async pressKey(): Promise<unknown> {
        return { dispatched: true }
      },
      async typeText(): Promise<unknown> {
        return { dispatched: true }
      },
      async noop(): Promise<unknown> {
        return { dispatched: false }
      },
    }
    const timeoutApp: SkyApp = { getWindows: async () => [{ windowId: timeoutWin.windowId, title: 'Old' }] }
    const timedOut = await timeoutPace.goto(timeoutApp, timeoutWin, 'https://example.test', {
      timeoutMs: 40,
      intervalMs: 10,
      settleTimeoutMs: 100,
      stableMs: 10,
    })
    expect(timedOut).toMatchObject({
      ok: false,
      stage: 'title',
      reason: 'timeout',
      timeout: true,
      url: 'https://example.test',
      previousTitle: 'Old',
      title: 'Old',
      titleChanged: false,
      image: { path: 'old' },
      hash: 'hash:old',
      settleReceipt: null,
      titleReceipt: { ok: false, timeout: true, polls: 5, elapsedMs: 40 },
      metrics: { settleWaitMs: 0, polls: 5, totalMs: 40 },
    })
    expect(timeoutShots).toBe(1)
    const afterTimeout = await timeoutPace.act(timeoutWin, 'noop')
    expect(afterTimeout.ok).toBe(false)
    expect(afterTimeout.dispatched).toBe(false)
    expect(timeoutShots).toBe(2)

    const focusClock = virtualClock()
    const focusPace = virtualPace(focusClock)
    let focusShots = 0
    const focusCalls: string[] = []
    let focusWindows = 0
    const focusWin: SkyNamedWindow & {
      pressKey(...args: unknown[]): Promise<unknown>
      typeText(...args: unknown[]): Promise<unknown>
      noop(): Promise<unknown>
    } = {
      windowId: 'w-goto-focus-false',
      async getScreenshot(): Promise<SkyImage> {
        focusShots += 1
        return image('old')
      },
      async pressKey(...args: unknown[]): Promise<unknown> {
        focusCalls.push(`pressKey:${String(args[0])}`)
        return { dispatched: false }
      },
      async typeText(): Promise<unknown> {
        focusCalls.push('typeText')
        return { dispatched: true }
      },
      async noop(): Promise<unknown> {
        return { dispatched: false }
      },
    }
    const focusApp: SkyApp = {
      async getWindows() {
        focusWindows += 1
        return [{ windowId: focusWin.windowId, title: 'Old' }]
      },
    }
    const notFocused = await focusPace.goto(focusApp, focusWin, 'https://example.test', { timeoutMs: 50 })
    expect(notFocused).toMatchObject({
      ok: false,
      stage: 'focus',
      reason: 'not_dispatched',
      timeout: false,
      image: { path: 'old' },
      titleReceipt: null,
      settleReceipt: null,
      metrics: { polls: 0, titleWaitMs: 0, settleWaitMs: 0 },
    })
    expect(focusCalls).toEqual(['pressKey:l'])
    expect(focusWindows).toBe(1)
    expect(focusShots).toBe(1)
    const focusCached = await focusPace.act(focusWin, 'noop')
    expect(focusCached.dispatched).toBe(false)
    expect(focusShots).toBe(1)

    const partialClock = virtualClock()
    const partialPace = virtualPace(partialClock)
    let partialShots = 0
    const partialCalls: string[] = []
    let partialWindows = 0
    const partialWin: SkyNamedWindow & {
      pressKey(...args: unknown[]): Promise<unknown>
      typeText(...args: unknown[]): Promise<unknown>
      noop(): Promise<unknown>
    } = {
      windowId: 'w-goto-type-false',
      async getScreenshot(): Promise<SkyImage> {
        partialShots += 1
        return image('old')
      },
      async pressKey(...args: unknown[]): Promise<unknown> {
        partialCalls.push(`pressKey:${String(args[0])}`)
        return { dispatched: true }
      },
      async typeText(): Promise<unknown> {
        partialCalls.push('typeText')
        return { dispatched: false }
      },
      async noop(): Promise<unknown> {
        return { dispatched: false }
      },
    }
    const partialApp: SkyApp = {
      async getWindows() {
        partialWindows += 1
        return [{ windowId: partialWin.windowId, title: 'Old' }]
      },
    }
    const notTyped = await partialPace.goto(partialApp, partialWin, 'https://example.test', { timeoutMs: 50 })
    expect(notTyped).toMatchObject({
      ok: false,
      stage: 'type',
      reason: 'not_dispatched',
      timeout: false,
      titleReceipt: null,
      settleReceipt: null,
      metrics: { polls: 0 },
    })
    expect(partialCalls).toEqual(['pressKey:l', 'typeText'])
    expect(partialWindows).toBe(1)
    expect(partialShots).toBe(1)
    const afterPartial = await partialPace.act(partialWin, 'noop')
    expect(afterPartial.dispatched).toBe(false)
    expect(partialShots).toBe(2)
  })
})

describe('per-window hash cache', () => {
  it('reuses the last act image and hash, skips the baseline screenshot, and honors freshBaseline', async () => {
    const clock = virtualClock()
    const pace = virtualPace(clock, 1)
    const fake = counterWindow(clock, { windowId: 'w-cache', captureMs: 2, actionMs: 5 })

    const first = await pace.act(fake.win, 'click', { timeoutMs: 500, stableMs: 20, intervalMs: 10 })
    expect(first).toMatchObject({
      ok: true,
      image: { path: 'frame-1' },
      hash: 'hash:frame-1',
      metrics: { polls: 3, actionMs: 5, waitMs: 29, totalMs: 37 },
    })
    expect(fake.shots()).toBe(4)
    expect(clock.now()).toBe(37)

    const second = await pace.act(fake.win, 'click', { timeoutMs: 500, stableMs: 20, intervalMs: 10 })
    expect(second).toMatchObject({
      ok: true,
      image: { path: 'frame-2' },
      hash: 'hash:frame-2',
      metrics: { polls: 3, actionMs: 5, waitMs: 29, totalMs: 34 },
    })
    expect(fake.shots()).toBe(7)
    expect(fake.shots() - 4).toBe(second.metrics.polls)
    expect(second.metrics.totalMs).toBe(second.metrics.actionMs + second.metrics.waitMs)

    const fresh = await pace.act(fake.win, 'click', {
      freshBaseline: true,
      timeoutMs: 500,
      stableMs: 0,
      intervalMs: 10,
    })
    expect(fresh).toMatchObject({
      ok: true,
      image: { path: 'frame-3' },
      hash: 'hash:frame-3',
      metrics: { polls: 3, actionMs: 5, waitMs: 29, totalMs: 37 },
    })
    expect(fake.shots()).toBe(11)
    expect(fake.shots() - 7).toBe(fresh.metrics.polls + 1)

    const noop = await pace.act(fake.win, 'noop')
    expect(noop).toMatchObject({
      ok: false,
      dispatched: false,
      reason: 'not_dispatched',
      image: { path: 'frame-3' },
      hash: 'hash:frame-3',
      metrics: { polls: 0, waitMs: 0 },
    })
    expect(fake.shots()).toBe(11)
  })

  it('invalidates the cached entry on an action error and takes a fresh baseline next time', async () => {
    const clock = virtualClock()
    const pace = virtualPace(clock, 1)
    const boom = new Error('action exploded')
    const fake = counterWindow(clock, { windowId: 'w-cache-error', boom })
    const seeded = await pace.act(fake.win, 'click', { timeoutMs: 100, stableMs: 0, intervalMs: 10 })
    expect(seeded.ok).toBe(true)
    expect(fake.shots()).toBe(4)

    await expect(pace.act(fake.win, 'boom')).rejects.toBe(boom)
    expect(fake.shots()).toBe(4)

    const retry = await pace.act(fake.win, 'click', { timeoutMs: 100, stableMs: 0, intervalMs: 10 })
    expect(retry).toMatchObject({ ok: true, image: { path: 'frame-2' }, metrics: { polls: 3 } })
    expect(fake.shots()).toBe(8)
  })

  it('isolates entries by windowId and invalidates and updates when a handle windowId changes', async () => {
    const clock = virtualClock()
    const pace = virtualPace(clock, 1)
    const fake = counterWindow(clock, { windowId: 'w-one', captureMs: 2, actionMs: 5 })
    const opts = { timeoutMs: 100, stableMs: 0, intervalMs: 10 }
    const a = await pace.act(fake.win, 'click', opts)
    expect(a).toMatchObject({ ok: true, image: { path: 'frame-1' }, metrics: { polls: 3 } })
    expect(fake.shots()).toBe(4)

    fake.win.windowId = 'w-two'
    const b = await pace.act(fake.win, 'click', opts)
    expect(b).toMatchObject({ ok: true, image: { path: 'frame-2' }, metrics: { polls: 3 } })
    expect(fake.shots()).toBe(8)

    fake.win.windowId = 'w-one'
    const c = await pace.act(fake.win, 'click', opts)
    expect(c).toMatchObject({ ok: true, image: { path: 'frame-3' }, metrics: { polls: 3 } })
    expect(fake.shots()).toBe(12)

    const other = counterWindow(clock, { windowId: 'w-other' })
    const d = await pace.act(other.win, 'click', opts)
    expect(d).toMatchObject({ ok: true, image: { path: 'frame-1' }, metrics: { polls: 3 } })
    expect(other.shots()).toBe(4)
  })
})

describe('installed plain-JavaScript source', () => {
  it('installs through new Function, hashes real PNGs, reuses cache, and forces freshBaseline', async () => {
    const { images, hashes } = await tempPngs(['a', 'b', 'c'])
    const pace = installSource()
    expect(Object.keys(pace).sort()).toEqual(['act', 'goto', 'snap', 'title'])
    expect(Object.isFrozen(pace)).toBe(true)

    const order = [images.a!, images.b!, images.c!]
    let index = 0
    let shots = 0
    let thisOk = true
    type SrcWindow = SkyWindow & {
      windowId: string
      click(...args: unknown[]): Promise<unknown>
      noop(...args: unknown[]): Promise<unknown>
    }
    let win: SrcWindow
    win = {
      windowId: 'src-act-window',
      async getScreenshot(): Promise<SkyImage> {
        shots += 1
        return order[index]!
      },
      async click(this: SrcWindow, ...args: unknown[]): Promise<unknown> {
        void args
        thisOk = this === win
        const next = Math.min(index + 1, order.length - 1)
        setTimeout(() => {
          index = next
        }, 22)
        await new Promise<void>((resolve) => setTimeout(resolve, 5))
        return { dispatched: true }
      },
      async noop(): Promise<unknown> {
        return { dispatched: false }
      },
    }
    const first = await pace.act(win, 'click', { timeoutMs: 500, stableMs: 18, intervalMs: 7 })
    expect(first).toMatchObject({
      ok: true,
      dispatched: true,
      changed: true,
      stable: true,
      timeout: false,
      reason: 'changed_and_stable',
      image: { path: images.b!.path },
      hash: hashes.b,
    })
    expect(thisOk).toBe(true)
    expect(first.metrics.actionMs).toBeGreaterThanOrEqual(4)
    expect(first.metrics.waitMs).toBeGreaterThanOrEqual(18)
    expect(first.metrics.totalMs).toBeLessThan(500)
    expect(shots).toBe(first.metrics.polls + 1)

    const shotsAfterFirst = shots
    const second = await pace.act(win, 'click', { timeoutMs: 500, stableMs: 18, intervalMs: 7 })
    expect(second).toMatchObject({
      ok: true,
      changed: true,
      stable: true,
      image: { path: images.c!.path },
      hash: hashes.c,
    })
    expect(second.metrics.waitMs).toBeGreaterThanOrEqual(18)
    expect(second.metrics.totalMs).toBeLessThan(500)
    expect(shots - shotsAfterFirst).toBe(second.metrics.polls)

    const shotsBeforeFresh = shots
    const fresh = await pace.act(win, 'noop', { freshBaseline: true })
    expect(fresh).toMatchObject({
      ok: false,
      dispatched: false,
      reason: 'not_dispatched',
      image: { path: images.c!.path },
      hash: hashes.c,
      metrics: { polls: 0, waitMs: 0 },
    })
    expect(shots).toBe(shotsBeforeFresh + 1)

    const cached = await pace.act(win, 'noop')
    expect(cached).toMatchObject({
      ok: false,
      dispatched: false,
      image: { path: images.c!.path },
      hash: hashes.c,
      metrics: { polls: 0 },
    })
    expect(shots).toBe(shotsBeforeFresh + 1)
  })

  it('forwards action and missing-file errors without swallowing them', async () => {
    const { dir, images } = await tempPngs(['a'])
    const pace = installSource()
    const boom = new Error('source action exploded')
    let shots = 0
    type ErrorWindow = SkyWindow & {
      windowId: string
      click(): Promise<unknown>
      noop(): Promise<unknown>
    }
    const win: ErrorWindow = {
      windowId: 'src-error-window',
      async getScreenshot(): Promise<SkyImage> {
        shots += 1
        return images.a!
      },
      async click(): Promise<unknown> {
        throw boom
      },
      async noop(): Promise<unknown> {
        return { dispatched: false }
      },
    }
    await pace.act(win, 'noop')
    expect(shots).toBe(1)
    await expect(pace.act(win, 'click')).rejects.toBe(boom)
    const retry = await pace.act(win, 'noop')
    expect(retry.ok).toBe(false)
    expect(shots).toBe(2)

    const missing: SkyWindow = {
      getScreenshot: async (): Promise<SkyImage> => ({
        path: join(dir, 'missing.png'),
        width: 1,
        height: 1,
        attachmentId: 'missing',
      }),
    }
    await expect(pace.snap(missing)).rejects.toThrow(/ENOENT/)
  })

  it('runs goto with real short timers, preserves action order, and caches the final frame for act', async () => {
    const { images, hashes } = await tempPngs(['old', 'final'])
    const pace = installSource()
    const url = 'https://example.test/source-goto'
    let title = 'Old'
    let final = false
    let shots = 0
    const keys: string[] = []
    type SrcGotoWindow = SkyNamedWindow & {
      pressKey(...args: unknown[]): Promise<unknown>
      typeText(...args: unknown[]): Promise<unknown>
      noop(): Promise<unknown>
    }
    let win: SrcGotoWindow
    win = {
      windowId: 'src-goto-window',
      async getScreenshot(): Promise<SkyImage> {
        shots += 1
        return final ? images.final! : images.old!
      },
      async pressKey(this: SrcGotoWindow, ...args: unknown[]): Promise<unknown> {
        void this
        keys.push(`pressKey:${args.map((arg) => Array.isArray(arg) ? arg.join('+') : String(arg)).join('+')}`)
        if (args[0] === 'Enter') {
          setTimeout(() => {
            title = 'Ready'
          }, 8)
          setTimeout(() => {
            final = true
          }, 16)
        }
        return { dispatched: true }
      },
      async typeText(this: SrcGotoWindow, ...args: unknown[]): Promise<unknown> {
        void this
        keys.push(`typeText:${String(args[0])}`)
        return { dispatched: true }
      },
      async noop(): Promise<unknown> {
        return { dispatched: false }
      },
    }
    const app: SkyApp = {
      async getWindows() {
        return [
          { windowId: 'other', title: 'Other' },
          { windowId: win.windowId, title },
        ]
      },
    }
    const result = await pace.goto(app, win, url, {
      timeoutMs: 500,
      intervalMs: 6,
      settleTimeoutMs: 500,
      settleIntervalMs: 6,
      stableMs: 14,
    })
    expect(result).toMatchObject({
      ok: true,
      stage: 'done',
      reason: 'completed',
      timeout: false,
      url,
      windowId: 'src-goto-window',
      previousTitle: 'Old',
      title: 'Ready',
      titleChanged: true,
      image: { path: images.final!.path },
      hash: hashes.final,
    })
    expect(keys).toEqual(['pressKey:l+ctrl', `typeText:${url}`, 'pressKey:Enter'])
    expect(result.titleReceipt?.ok).toBe(true)
    expect(result.titleReceipt?.polls).toBeGreaterThanOrEqual(2)
    expect(result.settleReceipt).toMatchObject({ ok: true, stable: true, changed: true, timeout: false })
    expect(result.metrics.settleWaitMs).toBeGreaterThanOrEqual(14)
    expect(result.metrics.totalMs).toBeLessThan(500)
    expect(shots).toBeGreaterThanOrEqual(3)

    const shotsBefore = shots
    const cached = await pace.act(win, 'noop')
    expect(cached).toMatchObject({
      ok: false,
      dispatched: false,
      reason: 'not_dispatched',
      image: { path: images.final!.path },
      hash: hashes.final,
      metrics: { polls: 0 },
    })
    expect(shots).toBe(shotsBefore)
  })

  it('installed source matches content-aware PNG digests, ignores a focus-only PNG, and confirms fast paint under 450 ms defaults', async () => {
    const fixture = await chromeFixtures()
    const pace = installSource()
    const snapAt = async (path: string): Promise<SkySnap> => pace.snap({
      getScreenshot: async () => ({
        path,
        width: fixture.width,
        height: fixture.height,
        attachmentId: 'installed-png',
      }),
    })
    const baseSnap = await snapAt(fixture.basePath)
    const focusSnap = await snapAt(fixture.focusPath)
    const alphaSnap = await snapAt(fixture.alphaPath)
    const finalSnap = await snapAt(fixture.finalPath)
    expect(baseSnap).toMatchObject({ hash: fixture.rawBase, contentHash: fixture.contentBase })
    expect(focusSnap).toMatchObject({ hash: fixture.rawFocus, contentHash: fixture.contentBase })
    expect(alphaSnap).toMatchObject({ hash: fixture.rawAlpha, contentHash: fixture.contentBase })
    expect(finalSnap).toMatchObject({ hash: fixture.rawFinal, contentHash: fixture.contentFinal })
    expect(focusSnap.hash).not.toBe(baseSnap.hash)
    expect(focusSnap.contentHash).toBe(baseSnap.contentHash)
    expect(alphaSnap.hash).not.toBe(baseSnap.hash)
    expect(alphaSnap.contentHash).toBe(baseSnap.contentHash)
    expect(finalSnap.contentHash).not.toBe(baseSnap.contentHash)

    let active = fixture.basePath
    const transientWin: SkyWindow & { windowId: string; click(): Promise<{ dispatched: true }> } = {
      windowId: 'src-png-focus-transient',
      async getScreenshot(): Promise<SkyImage> {
        return { path: active, width: fixture.width, height: fixture.height, attachmentId: 'src-focus' }
      },
      async click(): Promise<{ dispatched: true }> {
        active = fixture.focusPath
        setTimeout(() => {
          active = fixture.finalPath
        }, 50)
        return { dispatched: true }
      },
    }
    const transient = await pace.act(transientWin, 'click', { timeoutMs: 600, stableMs: 8, intervalMs: 3 })
    expect(transient).toMatchObject({
      ok: true,
      dispatched: true,
      changed: true,
      stable: true,
      timeout: false,
      image: { path: fixture.finalPath },
      hash: fixture.rawFinal,
    })
    expect(transient.metrics.waitMs).toBeGreaterThanOrEqual(45)
    expect(transient.metrics.totalMs).toBeLessThan(600)

    let fastActive = fixture.basePath
    const fastWin: SkyWindow & { windowId: string; click(): Promise<{ dispatched: true }> } = {
      windowId: 'src-default-fast-paint',
      async getScreenshot(): Promise<SkyImage> {
        return { path: fastActive, width: fixture.width, height: fixture.height, attachmentId: 'src-fast' }
      },
      async click(): Promise<{ dispatched: true }> {
        fastActive = fixture.finalPath
        return { dispatched: true }
      },
    }
    const fast = await pace.act(fastWin, 'click')
    expect(fast).toMatchObject({
      ok: true,
      changed: true,
      stable: true,
      timeout: false,
      image: { path: fixture.finalPath },
      hash: fixture.rawFinal,
    })
    expect(fast.metrics.waitMs).toBeGreaterThanOrEqual(450)
    expect(fast.metrics.totalMs).toBeGreaterThanOrEqual(450)
    expect(fast.metrics.totalMs).toBeLessThan(1500)
    expect(SKY_PACE_INSTALL_SOURCE).toContain("duration(o.timeoutMs, 2400, 'timeoutMs')")
    expect(SKY_PACE_INSTALL_SOURCE).toContain("duration(o.stableMs, 450, 'stableMs')")
    expect(SKY_PACE_INSTALL_SOURCE).toContain("duration(o.settleTimeoutMs, 2400, 'settleTimeoutMs')")
  })
})

describe('synthetic evaluation', () => {
  it('keeps fast/slow paint early, waits out a focus transient, and bounds the no-change case', async () => {
    const rows = await benchmarkSkyPace()
    expect(rows.map((row) => row.name)).toEqual(['fast-paint', 'slow-paint', 'focus-transient', 'no-change'])
    const [fast, slow, focus, missing] = rows
    expect(fast).toMatchObject({
      changeDelayMs: 40,
      transientDelayMs: null,
      oldFixedWaitMs: 2532,
      adaptiveMs: 608,
      adaptiveOk: true,
      adaptiveChanged: true,
      adaptiveTimeout: false,
      savedMs: 1924,
      polls: 11,
    })
    expect(slow).toMatchObject({
      changeDelayMs: 600,
      transientDelayMs: null,
      oldFixedWaitMs: 2532,
      adaptiveMs: 1158,
      adaptiveOk: true,
      adaptiveChanged: true,
      adaptiveTimeout: false,
      savedMs: 1374,
      polls: 21,
    })
    expect(focus).toMatchObject({
      changeDelayMs: 350,
      transientDelayMs: 40,
      oldFixedWaitMs: 2532,
      adaptiveMs: 883,
      adaptiveOk: true,
      adaptiveChanged: true,
      adaptiveTimeout: false,
      savedMs: 1649,
      polls: 16,
    })
    expect(missing).toMatchObject({
      changeDelayMs: null,
      transientDelayMs: null,
      oldFixedWaitMs: 2532,
      adaptiveMs: 2458,
      adaptiveOk: false,
      adaptiveChanged: false,
      adaptiveTimeout: true,
      savedMs: 74,
      polls: 45,
    })
    expect(fast!.adaptiveMs).toBeLessThan(fast!.oldFixedWaitMs / 4)
    expect(slow!.adaptiveMs).toBeLessThan(slow!.oldFixedWaitMs / 2)
    expect(focus!.adaptiveMs).toBeLessThan(focus!.oldFixedWaitMs / 2.5)
    expect(focus!.adaptiveMs).toBeGreaterThan(350)
    expect(missing!.adaptiveMs).toBeLessThan(missing!.oldFixedWaitMs)
    for (const row of rows) {
      expect(row.savedMs).toBeGreaterThan(0)
      expect(row.speedup).toBeGreaterThan(1)
      expect(row.sleeps.length).toBeGreaterThan(0)
      expect(row.sleeps.every((ms) => ms > 0 && ms <= 100)).toBe(true)
    }
  })
})
