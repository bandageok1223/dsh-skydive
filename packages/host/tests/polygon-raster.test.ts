import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { deflateSync } from 'node:zlib'
import {
  decodePng,
  encodePngRgba,
  maskPngWithPolygon,
  maskRgbaWithPolygon,
  rasterizePolygonMask,
  type PolygonPoint,
  type RgbaImage,
} from '../src/polygon-raster.ts'

const SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) !== 0 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

function u32(value: number): Uint8Array {
  return new Uint8Array([(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff])
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = new Uint8Array([...type].map((character) => character.charCodeAt(0)))
  const crcInput = new Uint8Array(4 + data.length)
  crcInput.set(typeBytes, 0)
  crcInput.set(data, 4)
  const result = new Uint8Array(12 + data.length)
  result.set(u32(data.length), 0)
  result.set(typeBytes, 4)
  result.set(data, 8)
  result.set(u32(crc32(crcInput)), 8 + data.length)
  return result
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    result.set(part, offset)
    offset += part.length
  }
  return result
}

function channelsOf(colorType: number): number {
  if (colorType === 0) return 1
  if (colorType === 2) return 3
  if (colorType === 4) return 2
  if (colorType === 6) return 4
  return 1
}

function paeth(left: number, up: number, upLeft: number): number {
  const p = left + up - upLeft
  const pa = Math.abs(p - left)
  const pb = Math.abs(p - up)
  const pc = Math.abs(p - upLeft)
  if (pa <= pb && pa <= pc) return left
  if (pb <= pc) return up
  return upLeft
}

/** Test-only PNG writer so the decoder is exercised against independently built scanlines. */
function fixturePng(options: {
  width: number
  height: number
  colorType: number
  raw: Uint8Array
  filters?: number | readonly number[]
  bitDepth?: number
  interlace?: number
  beforeIdat?: readonly Uint8Array[]
}): Uint8Array {
  const { width, height, colorType, raw } = options
  const channels = channelsOf(colorType)
  const rowBytes = width * channels
  assert.equal(raw.length, rowBytes * height)
  const filters = options.filters ?? 0
  const filtered = new Uint8Array(height * (rowBytes + 1))
  let previous = new Uint8Array(rowBytes)
  for (let y = 0; y < height; y += 1) {
    const row = raw.subarray(y * rowBytes, (y + 1) * rowBytes)
    const filter = typeof filters === 'number' ? filters : filters[y]!
    const target = y * (rowBytes + 1)
    filtered[target] = filter
    for (let x = 0; x < rowBytes; x += 1) {
      const left = x >= channels ? row[x - channels]! : 0
      const up = previous[x]!
      const upLeft = x >= channels ? previous[x - channels]! : 0
      let predictor = 0
      if (filter === 1) predictor = left
      else if (filter === 2) predictor = up
      else if (filter === 3) predictor = (left + up) >> 1
      else if (filter === 4) predictor = paeth(left, up, upLeft)
      filtered[target + 1 + x] = (row[x]! - predictor) & 0xff
    }
    previous = row
  }
  const ihdr = new Uint8Array(13)
  ihdr.set(u32(width), 0)
  ihdr.set(u32(height), 4)
  ihdr[8] = options.bitDepth ?? 8
  ihdr[9] = colorType
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = options.interlace ?? 0
  return concat([
    SIGNATURE,
    chunk('IHDR', ihdr),
    ...(options.beforeIdat ?? []),
    chunk('IDAT', new Uint8Array(deflateSync(filtered))),
    chunk('IEND', new Uint8Array(0)),
  ])
}

function image(width: number, height: number, rgba: readonly [number, number, number, number]): RgbaImage {
  const data = new Uint8Array(width * height * 4)
  for (let pixel = 0; pixel < width * height; pixel += 1) data.set(rgba, pixel * 4)
  return { width, height, data }
}

function alphaAt(target: RgbaImage, x: number, y: number): number {
  return target.data[(y * target.width + x) * 4 + 3]!
}

function assertClose(actual: number, expected: number, tolerance = 2): void {
  assert.ok(Math.abs(actual - expected) <= tolerance, `expected ${expected} ± ${tolerance}, got ${actual}`)
}

function verifyChunkCrcs(png: Uint8Array): string[] {
  const types: string[] = []
  let offset = SIGNATURE.length
  while (offset < png.length) {
    const length = ((png[offset]! << 24) | (png[offset + 1]! << 16) | (png[offset + 2]! << 8) | png[offset + 3]!) >>> 0
    const type = String.fromCharCode(png[offset + 4]!, png[offset + 5]!, png[offset + 6]!, png[offset + 7]!)
    const crcOffset = offset + 8 + length
    const stored = ((png[crcOffset]! << 24) | (png[crcOffset + 1]! << 16) | (png[crcOffset + 2]! << 8) | png[crcOffset + 3]!) >>> 0
    assert.equal(stored, crc32(png.subarray(offset + 4, crcOffset)), `CRC mismatch in ${type}`)
    types.push(type)
    offset = crcOffset + 4
  }
  return types
}

describe('PNG codec', () => {
  it('round-trips tightly packed RGBA and writes valid chunk CRCs', () => {
    const source: RgbaImage = {
      width: 3,
      height: 2,
      data: new Uint8Array([
        255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0,
        10, 20, 30, 40, 200, 100, 50, 255, 1, 2, 3, 4,
      ]),
    }
    const png = encodePngRgba(source)
    assert.deepEqual([...png.subarray(0, 8)], [...SIGNATURE])
    assert.deepEqual(verifyChunkCrcs(png), ['IHDR', 'IDAT', 'IEND'])
    const decoded = decodePng(png)
    assert.equal(decoded.width, 3)
    assert.equal(decoded.height, 2)
    assert.deepEqual([...decoded.data], [...source.data])
  })

  it('decodes 8-bit RGB, grayscale, and grayscale+alpha to RGBA', () => {
    const rgb = decodePng(fixturePng({
      width: 2,
      height: 2,
      colorType: 2,
      raw: new Uint8Array([10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120]),
    }))
    assert.deepEqual([...rgb.data], [10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 255, 100, 110, 120, 255])

    const gray = decodePng(fixturePng({
      width: 2,
      height: 2,
      colorType: 0,
      raw: new Uint8Array([0, 127, 200, 255]),
    }))
    assert.deepEqual([...gray.data], [0, 0, 0, 255, 127, 127, 127, 255, 200, 200, 200, 255, 255, 255, 255, 255])

    const grayAlpha = decodePng(fixturePng({
      width: 2,
      height: 2,
      colorType: 4,
      raw: new Uint8Array([50, 0, 120, 128, 200, 64, 255, 255]),
    }))
    assert.deepEqual([...grayAlpha.data], [50, 50, 50, 0, 120, 120, 120, 128, 200, 200, 200, 64, 255, 255, 255, 255])
  })

  it('unfilters all five PNG row filters (None, Sub, Up, Average, Paeth)', () => {
    const rgba = new Uint8Array(5 * 4 * 4)
    let seed = 0x12345678
    for (let index = 0; index < rgba.length; index += 1) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      rgba[index] = seed >>> 24
    }
    for (let filter = 0; filter <= 4; filter += 1) {
      const decoded = decodePng(fixturePng({ width: 5, height: 4, colorType: 6, raw: rgba, filters: filter }))
      assert.deepEqual([...decoded.data], [...rgba], `filter ${filter}`)
    }

    const rgb = new Uint8Array(4 * 5 * 3)
    for (let index = 0; index < rgb.length; index += 1) rgb[index] = (index * 37 + 11) & 0xff
    const mixed = decodePng(fixturePng({ width: 4, height: 5, colorType: 2, raw: rgb, filters: [0, 1, 2, 3, 4] }))
    const expected = new Uint8Array(4 * 5 * 4)
    for (let pixel = 0; pixel < 20; pixel += 1) {
      expected.set(rgb.subarray(pixel * 3, pixel * 3 + 3), pixel * 4)
      expected[pixel * 4 + 3] = 255
    }
    assert.deepEqual([...mixed.data], [...expected])
  })

  it('ignores a large ancillary chunk', () => {
    const data = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])
    const png = fixturePng({
      width: 2,
      height: 1,
      colorType: 6,
      raw: data,
      beforeIdat: [chunk('tEXt', new Uint8Array(256 * 1024))],
    })
    const decoded = decodePng(png)
    assert.deepEqual([...decoded.data], [...data])
  })

  it('throws on unsupported or malformed PNG data', () => {
    const encode = () => encodePngRgba(image(2, 2, [1, 2, 3, 255]))
    assert.throws(() => decodePng(new Uint8Array([1, 2, 3])), /signature/)
    assert.throws(() => decodePng(fixturePng({ width: 2, height: 1, colorType: 3, raw: new Uint8Array(2) })), /color type/)
    assert.throws(() => decodePng(fixturePng({ width: 1, height: 1, colorType: 6, raw: new Uint8Array(4), bitDepth: 16 })), /bit depth/)
    assert.throws(() => decodePng(fixturePng({ width: 1, height: 1, colorType: 6, raw: new Uint8Array(4), interlace: 1 })), /interlaced/)
    const valid = encode()
    assert.throws(() => decodePng(valid.subarray(0, 16)), /truncated|missing/)
    assert.throws(() => decodePng(valid.subarray(0, valid.length - 8)), /truncated|missing/)
    const badFilter = fixturePng({ width: 1, height: 1, colorType: 6, raw: new Uint8Array(4), filters: 5 })
    assert.throws(() => decodePng(badFilter), /filter/)
  })
})

describe('polygon alpha masking', () => {
  it('keeps pixels inside opaque, clears the outside, preserves RGB, and multiplies source alpha', () => {
    const source = image(8, 8, [10, 20, 30, 255])
    const square: PolygonPoint[] = [{ x: 2, y: 2 }, { x: 6, y: 2 }, { x: 6, y: 6 }, { x: 2, y: 6 }]
    const masked = maskRgbaWithPolygon(source, square)
    assert.equal(alphaAt(masked, 3, 3), 255)
    assert.equal(alphaAt(masked, 2, 2), 255)
    assert.equal(alphaAt(masked, 6, 2), 0)
    assert.equal(alphaAt(masked, 0, 0), 0)
    assert.deepEqual([...masked.data.subarray((3 * 8 + 3) * 4, (3 * 8 + 3) * 4 + 4)], [10, 20, 30, 255])
    assert.equal(alphaAt(source, 0, 0), 255, 'the source image is not mutated')

    const translucent = maskRgbaWithPolygon(image(8, 8, [10, 20, 30, 180]), square)
    assert.equal(alphaAt(translucent, 3, 3), 180)
    assert.equal(alphaAt(translucent, 0, 0), 0)

    const rgbMasked = maskRgbaWithPolygon(image(8, 8, [9, 8, 7, 255]), square)
    assert.deepEqual([...rgbMasked.data.subarray((3 * 8 + 3) * 4, (3 * 8 + 3) * 4 + 4)], [9, 8, 7, 255])
    assert.equal(alphaAt(rgbMasked, 7, 7), 0)
  })

  it('produces fractional semi-transparent coverage at horizontal and vertical edges', () => {
    const polygon: PolygonPoint[] = [{ x: 0.25, y: 0.5 }, { x: 5.75, y: 0.5 }, { x: 5.75, y: 3 }, { x: 0.25, y: 3 }]
    const masked = maskRgbaWithPolygon(image(6, 4, [200, 100, 50, 255]), polygon)
    // Row 0 is half covered vertically and fractional horizontally: 0.75 * 0.5 = 0.375.
    assertClose(alphaAt(masked, 0, 0), 96)
    assertClose(alphaAt(masked, 2, 0), 128)
    assertClose(alphaAt(masked, 5, 0), 96)
    // Full rows: x edge fraction 0.75, middle pixels fully inside.
    assertClose(alphaAt(masked, 0, 1), 191)
    assertClose(alphaAt(masked, 2, 1), 255)
    assert.equal(alphaAt(masked, 5, 2), 191)
    // The polygon ends at y=3, so row 3 is outside.
    assert.equal(alphaAt(masked, 2, 3), 0)
    assert.equal(alphaAt(masked, 0, 3), 0)
  })

  it('fills concave L shapes without covering the notch', () => {
    const outline: PolygonPoint[] = [
      { x: 1, y: 1 }, { x: 5, y: 1 }, { x: 5, y: 3 },
      { x: 3, y: 3 }, { x: 3, y: 6 }, { x: 1, y: 6 },
    ]
    const masked = maskRgbaWithPolygon(image(8, 8, [20, 40, 60, 255]), outline)
    assert.equal(alphaAt(masked, 2, 2), 255)
    assert.equal(alphaAt(masked, 4, 2), 255)
    assert.equal(alphaAt(masked, 2, 5), 255)
    assert.equal(alphaAt(masked, 4, 4), 0, 'the concave notch stays transparent')
    assert.equal(alphaAt(masked, 3, 4), 0)
    assert.equal(alphaAt(masked, 0, 3), 0)
  })

  it('fills a curved concave crescent band but leaves its hollow center clear', () => {
    const outer: PolygonPoint[] = []
    const inner: PolygonPoint[] = []
    const steps = 24
    for (let index = 0; index <= steps; index += 1) {
      const angle = -Math.PI / 2 + Math.PI * (index / steps)
      outer.push({ x: 10 + 8 * Math.cos(angle), y: 10 + 8 * Math.sin(angle) })
    }
    for (let index = steps; index >= 0; index -= 1) {
      const angle = -Math.PI / 2 + Math.PI * (index / steps)
      inner.push({ x: 10 + 5 * Math.cos(angle), y: 10 + 5 * Math.sin(angle) })
    }
    const masked = maskRgbaWithPolygon(image(20, 20, [50, 60, 70, 255]), [...outer, ...inner])
    assert.equal(alphaAt(masked, 16, 10), 255, 'inside the curved band')
    assert.equal(alphaAt(masked, 13, 10), 0, 'inside the hollow of the crescent')
    assert.equal(alphaAt(masked, 10, 10), 0)
    assert.equal(alphaAt(masked, 19, 19), 0)
  })

  it('rasterizes small triangles with area-conserving antialiasing and clips out-of-bounds polygons', () => {
    const triangle: PolygonPoint[] = [{ x: 0.5, y: 0.5 }, { x: 4.5, y: 0.5 }, { x: 2.5, y: 4.5 }]
    const mask = rasterizePolygonMask(6, 6, triangle)
    const area = mask.reduce((sum, value) => sum + value / 255, 0)
    assert.ok(Math.abs(area - 8) < 0.5, `small triangle coverage area ${area.toFixed(3)} should approximate 8`)
    assert.ok(mask.some((value) => value > 0 && value < 255), 'edge pixels have partial coverage')
    assert.equal(mask[5 * 6 + 5], 0)

    const upperHalf: PolygonPoint[] = [{ x: -4, y: -4 }, { x: 12, y: -4 }, { x: 12, y: 4 }, { x: -4, y: 4 }]
    const masked = maskRgbaWithPolygon(image(8, 8, [1, 2, 3, 255]), upperHalf)
    assert.equal(alphaAt(masked, 0, 0), 255)
    assert.equal(alphaAt(masked, 7, 3), 255)
    assert.equal(alphaAt(masked, 7, 4), 0)
    assert.equal(alphaAt(masked, 0, 7), 0)

    const fullyOutside: PolygonPoint[] = [{ x: 20, y: 20 }, { x: 30, y: 20 }, { x: 30, y: 30 }]
    assert.equal(rasterizePolygonMask(8, 8, fullyOutside).every((value) => value === 0), true)
  })

  it('applies the affine pixel transform and masks PNG end to end', () => {
    const source = image(8, 8, [30, 40, 50, 255])
    const square: PolygonPoint[] = [{ x: 1, y: 1 }, { x: 3, y: 1 }, { x: 3, y: 3 }, { x: 1, y: 3 }]
    const mapped = maskRgbaWithPolygon(source, square, { scaleX: 2, scaleY: 2, offsetX: 2, offsetY: 2 })
    assert.equal(alphaAt(mapped, 5, 5), 255)
    assert.equal(alphaAt(mapped, 2, 2), 0)
    assert.equal(alphaAt(mapped, 4, 4), 255)

    const png = maskPngWithPolygon(encodePngRgba(image(8, 8, [7, 8, 9, 255])), square)
    const decoded = decodePng(png)
    assert.equal(alphaAt(decoded, 2, 2), 255)
    assert.equal(alphaAt(decoded, 0, 0), 0)
    assert.deepEqual([...decoded.data.subarray((2 * 8 + 2) * 4, (2 * 8 + 2) * 4 + 4)], [7, 8, 9, 255])
  })

  it('rejects empty or invalid polygons for masking', () => {
    const source = image(4, 4, [1, 2, 3, 255])
    assert.throws(() => maskRgbaWithPolygon(source, []), /between 3 and/)
    assert.throws(() => maskRgbaWithPolygon(source, [{ x: 0, y: 0 }, { x: 1, y: 1 }]), /between 3 and/)
    assert.throws(() => maskRgbaWithPolygon(source, [{ x: 0, y: 0 }, { x: Number.NaN, y: 1 }, { x: 2, y: 2 }]), /range/)
    const tooMany: PolygonPoint[] = Array.from({ length: 4097 }, (_, index) => ({ x: index % 4, y: Math.floor(index / 4) }))
    assert.throws(() => maskRgbaWithPolygon(source, tooMany), /between 3 and 4096/)
  })
})
