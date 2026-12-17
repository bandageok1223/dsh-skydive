import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  LassoController,
  readLassoAction,
  type ImageRef,
  type LassoAction,
  type LassoCaptureServiceLike,
  type LassoCaptureResult,
} from '../src/lasso.ts'
import { decodePng, encodePngRgba } from '../src/polygon-raster.ts'

const rect = { x: 10, y: 20, width: 200, height: 100 }
const display = { x: 0, y: 0, width: 1440, height: 900, scale: 2 }
const image: ImageRef = {
  attachmentId: 'att-1',
  mediaType: 'image/jpeg',
  bytes: 1234,
  width: 400,
  height: 200,
}

function captureResult(): LassoCaptureResult {
  return {
    data: new Uint8Array([1, 2, 3]),
    mediaType: 'image/jpeg',
    screen: { bounds: { x: 0, y: 0, width: 800, height: 600 }, scale: 2, appName: 'Finder' },
    foreground: { appName: 'Finder' },
    bounds: { x: 0, y: 0, width: 800, height: 600 },
  }
}

type CaptureInput = Parameters<LassoCaptureServiceLike['capture']>[0]
type SavedImageInput = { data: Uint8Array; mediaType: string; name?: string }

function setup(options: {
  now?: () => number
  sessionId?: () => string
  captureResult?: () => LassoCaptureResult
  saveImage?: (input: SavedImageInput) => ImageRef
} = {}) {
  const broadcasts: Record<string, unknown>[] = []
  const statuses: string[] = []
  const translated: ImageRef[] = []
  const captured: { mode: string; copy: boolean }[] = []
  const captureInputs: CaptureInput[] = []
  const saved: SavedImageInput[] = []
  const seeds: { sessionId: string; seed: unknown }[] = []
  const attachments = {
    saveImage(input: SavedImageInput) {
      saved.push(input)
      return Promise.resolve(options.saveImage === undefined ? image : options.saveImage(input))
    },
  }
  const controller = new LassoController({
    capture: () => ({
      capture(input) {
        captured.push({ mode: input.mode, copy: input.copyToClipboard === true })
        captureInputs.push(input)
        return Promise.resolve((options.captureResult ?? captureResult)())
      },
    }),
    attachments: () => attachments,
    seed: () => ({
      set(sessionId, seed) { seeds.push({ sessionId, seed }) },
      clear() {},
    }),
    broadcast: (message) => { broadcasts.push(message as Record<string, unknown>) },
    status: (text) => { statuses.push(text) },
    currentSessionId: options.sessionId ?? (() => 'session-1'),
    translate: (img) => { translated.push(img) },
    now: options.now ?? (() => 1_000),
  })
  return { controller, broadcasts, statuses, translated, captured, captureInputs, saved, seeds }
}

describe('lasso controller', () => {
  it('saves the clean crop, broadcasts the chip, and seeds the next prompt', async () => {
    const { controller, broadcasts, captured, saved, seeds } = setup()
    await controller.action({ action: 'send', rect, display })
    assert.deepEqual(captured, [{ mode: 'crop', copy: false }])
    assert.deepEqual([...saved[0]!.data], [1, 2, 3], 'without a polygon the clean crop bytes are saved unchanged')
    assert.equal(saved[0]?.mediaType, 'image/jpeg')
    assert.equal(saved[0]?.name, 'lasso-screen')
    assert.equal(broadcasts[0]?.type, 'lasso-attach')
    assert.equal(broadcasts[1]?.type, 'lasso-result')
    assert.equal(broadcasts[1]?.ok, true)
    const id = broadcasts[0]?.selectionId
    assert.equal(typeof id, 'string')
    assert.equal(controller.has(id as string), true)
    assert.equal(controller.takeForPrompt(id as string, 'session-1'), true)
    assert.equal(seeds.length, 1)
    assert.equal(seeds[0]?.sessionId, 'session-1')
    assert.equal(controller.has(id as string), false)
  })

  it('does not seed a different session', async () => {
    const { controller, broadcasts } = setup()
    await controller.action({ action: 'send', rect, display })
    const id = broadcasts[0]?.selectionId as string
    assert.equal(controller.takeForPrompt(id, 'session-2'), false)
  })

  it('dismiss drops the pending image', async () => {
    const { controller, broadcasts } = setup()
    await controller.action({ action: 'send', rect, display })
    const id = broadcasts[0]?.selectionId as string
    controller.dismiss(id)
    assert.equal(controller.has(id), false)
    assert.equal(controller.takeForPrompt(id, 'session-1'), false)
  })

  it('broadcasts lasso-clear when the chip is dismissed or consumed by a prompt', async () => {
    const { controller, broadcasts } = setup()
    await controller.action({ action: 'send', rect, display })
    const first = broadcasts.find((message) => message.type === 'lasso-attach')?.selectionId as string
    controller.dismiss(first)
    assert.deepEqual(broadcasts.at(-1), { type: 'lasso-clear', id: first }, 'dismissal clears only its own chip')

    await controller.action({ action: 'send', rect, display })
    const second = broadcasts.filter((message) => message.type === 'lasso-attach').at(-1)?.selectionId as string
    assert.equal(controller.takeForPrompt(second, 'session-1'), true)
    assert.deepEqual(broadcasts.at(-1), { type: 'lasso-clear', id: second }, 'consumption clears the chip for typed and voice prompts alike')
    assert.equal(controller.takeForPrompt(second, 'session-1'), false)
    assert.deepEqual(broadcasts.at(-1), { type: 'lasso-clear', id: second }, 'a stale id still tells the ball to remove its expired chip')
  })

  it('claimLatest peeks at the newest pending selection without consuming it', async () => {
    const { controller, broadcasts } = setup()
    await controller.action({ action: 'send', rect, display })
    await controller.action({ action: 'send', rect, display })
    const ids = broadcasts.filter((message) => message.type === 'lasso-attach').map((message) => message.selectionId as string)
    assert.equal(ids.length, 2)
    const [first, second] = ids
    assert.ok(first)
    assert.ok(second)
    assert.notEqual(first, second)

    assert.equal(controller.claimLatest('session-1'), second, 'the newest pending selection wins')
    assert.equal(controller.claimLatest('session-1'), second, 'claiming again returns the same pending id')
    assert.equal(controller.has(first), true, 'claimLatest never removes the older entry')
    assert.equal(controller.has(second), true, 'claimLatest never removes the newest entry')

    assert.equal(controller.takeForPrompt(second, 'session-1'), true, 'takeForPrompt still consumes it later')
    assert.equal(controller.claimLatest('session-1'), first)
    assert.equal(controller.takeForPrompt(first, 'session-1'), true)
    assert.equal(controller.claimLatest('session-1'), undefined)
  })

  it('claimLatest prefers the newest selection from the same session and falls back to the newest overall', async () => {
    let now = 1_000
    let currentSession = 'session-a'
    const { controller, broadcasts } = setup({ now: () => now, sessionId: () => currentSession })
    const ids: string[] = []
    const captureIn = async (session: string) => {
      currentSession = session
      now += 100
      await controller.action({ action: 'send', rect, display })
      const id = broadcasts.filter((message) => message.type === 'lasso-attach').at(-1)?.selectionId as string
      ids.push(id)
      return id
    }

    const olderA = await captureIn('session-a')
    const newerB = await captureIn('session-b')
    assert.equal(controller.claimLatest('session-a'), olderA, 'a same-session selection beats a newer one from another session')
    assert.equal(controller.claimLatest('session-b'), newerB)
    assert.equal(controller.claimLatest('session-c'), newerB, 'no match falls back to the newest pending selection overall')
    assert.equal(controller.claimLatest(), newerB)

    const newestA = await captureIn('session-a')
    assert.equal(controller.claimLatest('session-a'), newestA, 'within the session the newest selection wins')
    assert.equal(controller.claimLatest('session-b'), newerB)
    assert.deepEqual(ids, [olderA, newerB, newestA])
  })

  it('claimLatest skips dismissed and expired selections', async () => {
    let now = 1_000
    const { controller, broadcasts } = setup({ now: () => now })
    await controller.action({ action: 'send', rect, display })
    const dismissed = broadcasts[0]?.selectionId as string
    controller.dismiss(dismissed)
    assert.equal(controller.claimLatest('session-1'), undefined)

    await controller.action({ action: 'send', rect, display })
    const expired = broadcasts.filter((message) => message.type === 'lasso-attach').at(-1)?.selectionId as string
    assert.equal(controller.claimLatest('session-1'), expired)
    now += 10 * 60_000 + 1
    assert.equal(controller.claimLatest('session-1'), undefined, 'prune drops the expired selection before claiming')
    assert.equal(controller.has(expired), false)
  })

  it('copies the crop and keeps the frame open', async () => {
    const { controller, broadcasts, captured } = setup()
    await controller.action({ action: 'copy', rect, display })
    assert.deepEqual(captured, [{ mode: 'crop', copy: true }])
    assert.deepEqual(broadcasts.at(-1), {
      type: 'lasso-result',
      action: 'copy',
      ok: true,
    })
  })

  it('saves the crop and starts a translation without a send chip', async () => {
    const { controller, broadcasts, translated, captured } = setup()
    await controller.action({ action: 'translate', rect, display })
    assert.deepEqual(captured, [{ mode: 'crop', copy: false }])
    assert.deepEqual(translated, [image])
    assert.deepEqual(broadcasts.at(-1), {
      type: 'lasso-result',
      action: 'translate',
      ok: true,
    })
  })

  it('reports a capture failure and leaves no chip', async () => {
    const results: Record<string, unknown>[] = []
    const failing = new LassoController({
      capture: () => ({ capture: () => Promise.reject(new Error('boom')) }),
      attachments: () => ({ saveImage: () => Promise.resolve(image) }),
      seed: () => undefined,
      broadcast: (message) => { results.push(message as Record<string, unknown>) },
      status: () => {},
      currentSessionId: () => 'session-1',
      translate: () => {},
    })
    await failing.action({ action: 'send', rect, display })
    assert.equal(results.at(-1)?.type, 'lasso-result')
    assert.equal(results.at(-1)?.ok, false)
  })
})

describe('lasso polygon send', () => {
  const display = { x: 100, y: 50, width: 1000, height: 500, scale: 2 }
  const physicalDisplay = { x: 40, y: 60, width: 2000, height: 1000, scale: 2 }
  const dipRect = { x: 130, y: 70, width: 16, height: 16 }
  const physicalRect = { x: 100, y: 100, width: 32, height: 32 }
  const polygon = [{ x: 135, y: 75 }, { x: 145, y: 75 }, { x: 145, y: 85 }, { x: 135, y: 85 }]

  function solidPng(width: number, height: number): Uint8Array {
    const data = new Uint8Array(width * height * 4)
    for (let pixel = 0; pixel < width * height; pixel += 1) {
      data.set([12, 34, 56, 255], pixel * 4)
    }
    return encodePngRgba({ width, height, data })
  }

  it('captures the crop, maps the DIP polygon onto the real PNG pixels, and masks outside transparent', async () => {
    const width = 64
    const height = 64
    const source = solidPng(width, height)
    const shot: LassoCaptureResult = {
      data: source,
      mediaType: 'image/png',
      screen: { bounds: physicalRect, scale: 2, appName: 'Test' },
      foreground: { appName: 'Test' },
      bounds: physicalRect,
    }
    // display->physical: (x-100)*2+40, (y-50)*2+60.
    // Polygon DIP (135,75)-(145,85) => physical (110,110)-(130,130)
    // => crop-relative (10,10)-(30,30) => image pixels (20,20)-(60,60) after 64/32 calibration.
    const result: ImageRef = {
      attachmentId: 'att-mask',
      mediaType: 'image/png',
      bytes: 1,
      width,
      height,
    }
    const { controller, broadcasts, captureInputs, saved } = setup({
      captureResult: () => shot,
      saveImage: (input) => ({ ...result, bytes: input.data.length }),
    })
    await controller.action({
      action: 'send',
      rect: dipRect,
      physicalRect,
      display,
      physicalDisplay,
      polygon,
      shape: 'free',
    })

    assert.equal(captureInputs.length, 1)
    const call = captureInputs[0]!
    assert.equal(call.mode, 'crop', 'send must use the clean crop path, never highlight')
    assert.deepEqual(call.rect, dipRect)
    assert.deepEqual(call.physicalRect, physicalRect)
    assert.deepEqual(call.display, display)
    assert.deepEqual(call.physicalDisplay, physicalDisplay)
    assert.equal('copyToClipboard' in call, false)

    assert.equal(saved.length, 1)
    assert.equal(saved[0]?.mediaType, 'image/png')
    assert.equal(saved[0]?.name, 'lasso-screen')
    assert.notEqual(saved[0]?.data, source)
    const masked = decodePng(saved[0]!.data)
    assert.equal(masked.width, width)
    assert.equal(masked.height, height)
    const alphaAt = (x: number, y: number): number => masked.data[(y * width + x) * 4 + 3]!
    assert.equal(alphaAt(40, 40), 255, 'center is inside the mapped polygon')
    assert.equal(alphaAt(20, 20), 255)
    assert.equal(alphaAt(19, 40), 0, 'just outside the left boundary is transparent')
    assert.equal(alphaAt(40, 19), 0)
    assert.equal(alphaAt(5, 5), 0)
    assert.equal(alphaAt(10, 10), 0, 'coordinate calibration uses the real 64px PNG, not the 32px physical rect')
    assert.deepEqual([...masked.data.subarray((40 * width + 40) * 4, (40 * width + 40) * 4 + 4)], [12, 34, 56, 255])

    const attach = broadcasts.find((message) => message.type === 'lasso-attach')
    assert.ok(attach)
    assert.deepEqual(attach.image, { ...result, bytes: saved[0]!.data.length })
    assert.equal((attach.image as ImageRef).mediaType, 'image/png')
    assert.deepEqual(attach.size, { width: 16, height: 16 }, 'chip size stays the DIP rect size')
    assert.deepEqual(broadcasts.at(-1), { type: 'lasso-result', action: 'send', ok: true })
  })

  it('falls back to the raw clean crop when polygon masking cannot decode the capture', async () => {
    const raw = new Uint8Array([9, 8, 7, 6, 5])
    const shot: LassoCaptureResult = {
      data: raw,
      mediaType: 'image/png',
      screen: { bounds: physicalRect, scale: 2 },
      foreground: { appName: 'Test' },
      bounds: physicalRect,
    }
    const errors: string[] = []
    const original = console.error
    console.error = (...args: unknown[]) => { errors.push(args.map(String).join(' ')) }
    const { controller, broadcasts, captureInputs, saved } = setup({ captureResult: () => shot })
    try {
      await controller.action({
        action: 'send',
        rect: dipRect,
        physicalRect,
        display,
        physicalDisplay,
        polygon,
      })
    } finally {
      console.error = original
    }
    assert.equal(captureInputs[0]?.mode, 'crop')
    assert.equal(saved[0]?.data, raw, 'the original crop bytes are saved unchanged')
    assert.equal(saved[0]?.mediaType, 'image/png')
    assert.equal(saved[0]?.name, 'lasso-screen')
    assert.equal(errors.some((line) => line.includes('polygon mask failed') && line.includes('clean crop')), true)
    assert.deepEqual(broadcasts.at(-1), { type: 'lasso-result', action: 'send', ok: true })
  })

  it('saves an unexpected non-PNG crop unchanged and logs the mask fallback', async () => {
    const raw = new Uint8Array([1, 2, 3])
    const shot: LassoCaptureResult = {
      data: raw,
      mediaType: 'image/jpeg',
      screen: { bounds: physicalRect, scale: 2 },
      foreground: { appName: 'Test' },
      bounds: physicalRect,
    }
    const errors: string[] = []
    const original = console.error
    console.error = (...args: unknown[]) => { errors.push(args.map(String).join(' ')) }
    const { controller, captureInputs, saved } = setup({ captureResult: () => shot })
    try {
      await controller.action({ action: 'send', rect: dipRect, physicalRect, display, physicalDisplay, polygon })
    } finally {
      console.error = original
    }
    assert.equal(captureInputs[0]?.mode, 'crop')
    assert.equal(saved[0]?.data, raw)
    assert.equal(saved[0]?.mediaType, 'image/jpeg')
    assert.equal(errors.some((line) => line.includes('image/jpeg') && line.includes('clean crop')), true)
  })
})

describe('lasso action validation', () => {
  it('accepts a well formed action', () => {
    assert.deepEqual(readLassoAction({ action: 'send', rect, display }), {
      action: 'send',
      rect,
      display,
    })
  })

  it('rejects unknown actions and broken rects', () => {
    assert.equal(readLassoAction({ action: 'save', rect, display }), undefined)
    assert.equal(readLassoAction({ action: 'send', rect: { x: 0, y: 0, width: 0, height: 10 }, display }), undefined)
    assert.equal(readLassoAction({ action: 'send', rect }), undefined)
  })

  it('accepts and copies an optional valid polygon and whitelisted shape', () => {
    const points = [{ x: -12.5, y: 20 }, { x: 210, y: 20.25 }, { x: 210, y: 140 }, { x: -12.5, y: 80 }]
    for (const shape of ['free', 'ellipse', 'rect'] as const) {
      const action = readLassoAction({ action: 'send', rect, display, polygon: points, shape })
      assert.ok(action)
      assert.deepEqual(action.polygon, points)
      assert.notEqual(action.polygon, points, 'points are copied onto fresh objects')
      assert.notEqual(action.polygon?.[0], points[0])
      assert.equal(action.shape, shape)
    }
    const maxPoints = Array.from({ length: 4096 }, (_, index) => ({ x: (index % 64) * 2, y: Math.floor(index / 64) * 2 }))
    assert.equal(readLassoAction({ action: 'send', rect, display, polygon: maxPoints })?.polygon?.length, 4096)
  })

  it('ignores malformed polygons and unknown shapes without rejecting the action', () => {
    const point = { x: 1, y: 2 }
    const tooMany = Array.from({ length: 4097 }, (_, index) => ({ x: index % 10, y: 0 }))
    const invalidPolygons: unknown[] = [
      null,
      'polygon',
      [],
      [point, point],
      [point, { x: 3, y: 4 }, null],
      [point, { x: '3', y: 4 }, { x: 5, y: 6 }],
      [point, { x: Number.NaN, y: 4 }, { x: 5, y: 6 }],
      [point, { x: 3, y: Number.POSITIVE_INFINITY }, { x: 5, y: 6 }],
      [point, { x: 3, y: 4 }, { x: 1_000_001, y: 6 }],
      [point, { x: 3, y: 4 }, { x: 5, y: -1_000_001 }],
      tooMany,
    ]
    for (const polygon of invalidPolygons) {
      const action = readLassoAction({ action: 'send', rect, display, polygon, shape: 'circle' })
      assert.ok(action)
      assert.equal(action.polygon, undefined)
      assert.equal(action.shape, undefined)
      assert.equal('polygon' in action, false)
      assert.equal('shape' in action, false)
      assert.deepEqual(action.rect, rect)
    }
    assert.equal(readLassoAction({ action: 'send', rect, display, shape: 'triangle' })?.shape, undefined)
  })

  it('only parses polygon and shape for send actions', () => {
    const polygon = [{ x: 1, y: 2 }, { x: 8, y: 2 }, { x: 4, y: 9 }]
    for (const action of ['translate', 'copy'] as const) {
      const parsed = readLassoAction({ action, rect, display, polygon, shape: 'rect' })
      assert.ok(parsed)
      assert.equal(parsed.polygon, undefined)
      assert.equal(parsed.shape, undefined)
    }
  })
})
