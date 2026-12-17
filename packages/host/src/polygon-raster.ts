/**
 * Pure raster helpers for Circle-to-Ask polygon captures.
 *
 * PNG decoding is deliberately small: 8-bit non-interlaced RGB/RGBA/gray/gray+alpha
 * with the five standard row filters, backed by Node's zlib. Polygon masking uses four
 * sub-scanlines per pixel row and exact fractional horizontal coverage to produce an
 * antialiased 0..255 coverage mask which multiplies the source alpha. Nothing here
 * touches the filesystem, a canvas, or optional native dependencies.
 */

import { deflateSync, inflateSync } from 'node:zlib'

export interface PolygonPoint {
  readonly x: number
  readonly y: number
}

export interface RgbaImage {
  readonly width: number
  readonly height: number
  /** Tightly packed 8-bit RGBA pixels, four bytes per pixel in row-major order. */
  readonly data: Uint8Array
}

export interface PixelTransform {
  readonly scaleX: number
  readonly scaleY: number
  readonly offsetX: number
  readonly offsetY: number
}

export const MAX_POLYGON_POINTS = 4096
export const MAX_POLYGON_COORDINATE = 1_000_000

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const EMPTY = new Uint8Array(0)
const SUBSAMPLES = 4
const MAX_IMAGE_DIMENSION = 100_000
const MAX_IMAGE_PIXELS = 100_000_000

const CRC_TABLE = createCrcTable()

function createCrcTable(): Uint32Array {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) !== 0 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    }
    table[index] = value >>> 0
  }
  return table
}

function readU32(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset]! << 24)
      | (bytes[offset + 1]! << 16)
      | (bytes[offset + 2]! << 8)
      | bytes[offset + 3]!) >>> 0
  )
}

function writeU32(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = (value >>> 24) & 0xff
  bytes[offset + 1] = (value >>> 16) & 0xff
  bytes[offset + 2] = (value >>> 8) & 0xff
  bytes[offset + 3] = value & 0xff
}

function crc32TypeData(type: string, data: Uint8Array): number {
  let crc = 0xffffffff
  for (let index = 0; index < 4; index += 1) {
    crc = CRC_TABLE[(crc ^ type.charCodeAt(index)) & 0xff]! ^ (crc >>> 8)
  }
  for (let index = 0; index < data.length; index += 1) {
    crc = CRC_TABLE[(crc ^ data[index]!) & 0xff]! ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  if (type.length !== 4) throw new Error('PNG chunk type must be four ASCII bytes')
  const chunk = new Uint8Array(12 + data.length)
  writeU32(chunk, 0, data.length)
  for (let index = 0; index < 4; index += 1) chunk[4 + index] = type.charCodeAt(index)
  chunk.set(data, 8)
  writeU32(chunk, 8 + data.length, crc32TypeData(type, data))
  return chunk
}

function hasSignature(bytes: Uint8Array): boolean {
  if (bytes.length < PNG_SIGNATURE.length) return false
  for (let index = 0; index < PNG_SIGNATURE.length; index += 1) {
    if (bytes[index] !== PNG_SIGNATURE[index]) return false
  }
  return true
}

interface PngHeader {
  readonly width: number
  readonly height: number
  readonly colorType: 0 | 2 | 4 | 6
  readonly channels: 1 | 2 | 3 | 4
}

function readHeader(bytes: Uint8Array, dataOffset: number, length: number): PngHeader {
  if (length !== 13) throw new Error('invalid PNG IHDR length')
  const width = readU32(bytes, dataOffset)
  const height = readU32(bytes, dataOffset + 4)
  const bitDepth = bytes[dataOffset + 8]!
  const colorType = bytes[dataOffset + 9]!
  const compression = bytes[dataOffset + 10]!
  const filterMethod = bytes[dataOffset + 11]!
  const interlace = bytes[dataOffset + 12]!
  if (width === 0 || height === 0) throw new Error('invalid PNG dimensions')
  if (width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION || width * height > MAX_IMAGE_PIXELS) {
    throw new Error('PNG dimensions exceed the supported limit')
  }
  if (bitDepth !== 8) throw new Error(`unsupported PNG bit depth: ${bitDepth}`)
  if (colorType !== 0 && colorType !== 2 && colorType !== 4 && colorType !== 6) {
    throw new Error(`unsupported PNG color type: ${colorType}`)
  }
  if (compression !== 0 || filterMethod !== 0) throw new Error('unsupported PNG compression or filter method')
  if (interlace !== 0) throw new Error('interlaced PNG is not supported')
  const channels = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 4 ? 2 : 4
  return { width, height, colorType, channels }
}

function paeth(left: number, up: number, upLeft: number): number {
  const estimate = left + up - upLeft
  const leftDistance = Math.abs(estimate - left)
  const upDistance = Math.abs(estimate - up)
  const upLeftDistance = Math.abs(estimate - upLeft)
  if (leftDistance <= upDistance && leftDistance <= upLeftDistance) return left
  if (upDistance <= upLeftDistance) return up
  return upLeft
}

function unfilterRows(inflated: Uint8Array, width: number, height: number, bpp: number): Uint8Array {
  const rowBytes = width * bpp
  const stride = rowBytes + 1
  if (inflated.length !== stride * height) throw new Error('invalid PNG scanline length')
  const raw = new Uint8Array(rowBytes * height)
  for (let y = 0; y < height; y += 1) {
    const filter = inflated[y * stride]!
    const source = y * stride + 1
    const target = y * rowBytes
    const previous = target - rowBytes
    switch (filter) {
      case 0:
        raw.set(inflated.subarray(source, source + rowBytes), target)
        break
      case 1:
        for (let x = 0; x < rowBytes; x += 1) {
          const left = x >= bpp ? raw[target + x - bpp]! : 0
          raw[target + x] = (inflated[source + x]! + left) & 0xff
        }
        break
      case 2:
        for (let x = 0; x < rowBytes; x += 1) {
          const up = y > 0 ? raw[previous + x]! : 0
          raw[target + x] = (inflated[source + x]! + up) & 0xff
        }
        break
      case 3:
        for (let x = 0; x < rowBytes; x += 1) {
          const left = x >= bpp ? raw[target + x - bpp]! : 0
          const up = y > 0 ? raw[previous + x]! : 0
          raw[target + x] = (inflated[source + x]! + ((left + up) >> 1)) & 0xff
        }
        break
      case 4:
        for (let x = 0; x < rowBytes; x += 1) {
          const left = x >= bpp ? raw[target + x - bpp]! : 0
          const up = y > 0 ? raw[previous + x]! : 0
          const upLeft = y > 0 && x >= bpp ? raw[previous + x - bpp]! : 0
          raw[target + x] = (inflated[source + x]! + paeth(left, up, upLeft)) & 0xff
        }
        break
      default:
        throw new Error(`unsupported PNG row filter: ${filter}`)
    }
  }
  return raw
}

function toRgba(header: PngHeader, raw: Uint8Array): RgbaImage {
  const { width, height, colorType } = header
  const pixels = width * height
  if (colorType === 6) return { width, height, data: raw }
  const rgba = new Uint8Array(pixels * 4)
  if (colorType === 2) {
    for (let pixel = 0; pixel < pixels; pixel += 1) {
      const source = pixel * 3
      const target = pixel * 4
      rgba[target] = raw[source]!
      rgba[target + 1] = raw[source + 1]!
      rgba[target + 2] = raw[source + 2]!
      rgba[target + 3] = 0xff
    }
  } else if (colorType === 0) {
    for (let pixel = 0; pixel < pixels; pixel += 1) {
      const gray = raw[pixel]!
      const target = pixel * 4
      rgba[target] = gray
      rgba[target + 1] = gray
      rgba[target + 2] = gray
      rgba[target + 3] = 0xff
    }
  } else {
    // Color type 4: gray + alpha.
    for (let pixel = 0; pixel < pixels; pixel += 1) {
      const gray = raw[pixel * 2]!
      const target = pixel * 4
      rgba[target] = gray
      rgba[target + 1] = gray
      rgba[target + 2] = gray
      rgba[target + 3] = raw[pixel * 2 + 1]!
    }
  }
  return { width, height, data: rgba }
}

/** Decode an 8-bit non-interlaced RGB/RGBA/gray/gray+alpha PNG into tightly packed RGBA. */
export function decodePng(bytes: Uint8Array): RgbaImage {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('decodePng expects a Uint8Array')
  if (!hasSignature(bytes)) throw new Error('invalid PNG signature')
  let offset = PNG_SIGNATURE.length
  let header: PngHeader | undefined
  let ended = false
  const idat: Uint8Array[] = []
  while (offset < bytes.length) {
    if (offset + 12 > bytes.length) throw new Error('truncated PNG chunk header')
    const length = readU32(bytes, offset)
    const typeOffset = offset + 4
    const dataOffset = offset + 8
    const crcOffset = dataOffset + length
    if (crcOffset + 4 > bytes.length) throw new Error('truncated PNG chunk data')
    const type = String.fromCharCode(
      bytes[typeOffset]!, bytes[typeOffset + 1]!, bytes[typeOffset + 2]!, bytes[typeOffset + 3]!,
    )
    if (type === 'IHDR') {
      if (header !== undefined) throw new Error('duplicate PNG IHDR')
      if (idat.length > 0) throw new Error('PNG IHDR must precede IDAT')
      header = readHeader(bytes, dataOffset, length)
    } else if (type === 'IDAT') {
      if (header === undefined) throw new Error('PNG IDAT appears before IHDR')
      if (length > 0) idat.push(bytes.subarray(dataOffset, crcOffset))
    } else if (type === 'IEND') {
      ended = true
      break
    }
    // Ancillary and unknown chunks are ignored without copying, including large ones.
    offset = crcOffset + 4
  }
  if (header === undefined) throw new Error('PNG is missing IHDR')
  if (!ended) throw new Error('PNG is missing IEND')
  if (idat.length === 0) throw new Error('PNG is missing IDAT')
  const rowBytes = header.width * header.channels
  const expected = header.height * (rowBytes + 1)
  const compressed = Buffer.concat(idat)
  let inflated: Buffer
  try {
    inflated = inflateSync(compressed, { maxOutputLength: expected })
  } catch (error) {
    throw new Error(`invalid PNG image data: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (inflated.length !== expected) throw new Error('invalid PNG scanline length')
  const raw = unfilterRows(inflated, header.width, header.height, header.channels)
  return toRgba(header, raw)
}

function assertImageSize(width: number, height: number, label: string): void {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
    throw new RangeError(`${label} width and height must be positive integers`)
  }
  if (width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION || width * height > MAX_IMAGE_PIXELS) {
    throw new RangeError(`${label} dimensions exceed the supported limit`)
  }
}

/** Encode tightly packed RGBA pixels as a PNG (color type 6, filter 0, no ancillary chunks). */
export function encodePngRgba(image: RgbaImage): Uint8Array {
  const { width, height, data } = image
  assertImageSize(width, height, 'PNG')
  if (!(data instanceof Uint8Array) || data.length !== width * height * 4) {
    throw new RangeError('RGBA data length does not match width * height * 4')
  }
  const rowBytes = width * 4
  const filtered = new Uint8Array(height * (rowBytes + 1))
  for (let y = 0; y < height; y += 1) {
    const target = y * (rowBytes + 1)
    filtered[target] = 0
    filtered.set(data.subarray(y * rowBytes, (y + 1) * rowBytes), target + 1)
  }
  const compressed = deflateSync(filtered, { level: 6 })
  const ihdr = new Uint8Array(13)
  writeU32(ihdr, 0, width)
  writeU32(ihdr, 4, height)
  ihdr[8] = 8
  ihdr[9] = 6
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0
  const chunks = [
    PNG_SIGNATURE,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', EMPTY),
  ]
  let size = 0
  for (const chunk of chunks) size += chunk.length
  const png = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    png.set(chunk, offset)
    offset += chunk.length
  }
  return png
}

function normalizeTransform(transform: PixelTransform | undefined): PixelTransform {
  if (transform === undefined) return { scaleX: 1, scaleY: 1, offsetX: 0, offsetY: 0 }
  if (
    !Number.isFinite(transform.scaleX) || !Number.isFinite(transform.scaleY)
    || !Number.isFinite(transform.offsetX) || !Number.isFinite(transform.offsetY)
  ) {
    throw new RangeError('polygon transform values must be finite')
  }
  return transform
}

function assertPolygon(polygon: readonly PolygonPoint[]): void {
  if (!Array.isArray(polygon)) throw new TypeError('polygon must be an array of points')
  if (polygon.length < 3 || polygon.length > MAX_POLYGON_POINTS) {
    throw new RangeError(`polygon needs between 3 and ${MAX_POLYGON_POINTS} points`)
  }
  for (const point of polygon) {
    if (point === null || typeof point !== 'object') throw new RangeError('polygon point is invalid')
    const { x, y } = point as PolygonPoint
    if (
      typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)
      || Math.abs(x) > MAX_POLYGON_COORDINATE || Math.abs(y) > MAX_POLYGON_COORDINATE
    ) {
      throw new RangeError('polygon point is outside the supported range')
    }
  }
}

function addSpan(
  left: number,
  right: number,
  row: Float32Array,
  diff: Float32Array,
  width: number,
): void {
  if (!(right > left)) return
  const clippedLeft = Math.max(0, left)
  const clippedRight = Math.min(width, right)
  if (!(clippedRight > clippedLeft)) return
  const first = Math.floor(clippedLeft)
  const last = Math.ceil(clippedRight) - 1
  if (first === last) {
    row[first]! += clippedRight - clippedLeft
    return
  }
  row[first]! += first + 1 - clippedLeft
  row[last]! += clippedRight - last
  const fullStart = first + 1
  if (fullStart < last) {
    diff[fullStart]! += 1
    diff[last]! -= 1
  }
}

/**
 * Rasterize a polygon into an antialiased coverage map, one 0..255 byte per pixel.
 * Four sub-scanlines are sampled in every pixel row; horizontal coverage inside each
 * sub-scanline is computed as exact fractional pixel overlap. The even-odd rule fills
 * arbitrary simple concave polygons, and spans are clipped to the image bounds.
 */
export function rasterizePolygonMask(
  width: number,
  height: number,
  polygon: readonly PolygonPoint[],
  transform?: PixelTransform,
): Uint8Array {
  assertImageSize(width, height, 'image')
  assertPolygon(polygon)
  const map = normalizeTransform(transform)
  const count = polygon.length
  const xs = new Float64Array(count)
  const ys = new Float64Array(count)
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (let index = 0; index < count; index += 1) {
    const point = polygon[index]!
    const x = point.x * map.scaleX + map.offsetX
    const y = point.y * map.scaleY + map.offsetY
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new RangeError('polygon transform produced non-finite coordinates')
    }
    xs[index] = x
    ys[index] = y
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }
  const mask = new Uint8Array(width * height)
  const yStart = Math.max(0, Math.floor(minY))
  const yEnd = Math.min(height - 1, Math.ceil(maxY) - 1)
  const xStart = Math.max(0, Math.floor(minX))
  const xEnd = Math.min(width - 1, Math.ceil(maxX) - 1)
  if (yStart > yEnd || xStart > xEnd) return mask

  interface Edge {
    readonly x0: number
    readonly y0: number
    readonly x1: number
    readonly y1: number
    readonly low: number
    readonly high: number
  }
  const edges: Edge[] = []
  for (let index = 0; index < count; index += 1) {
    const next = (index + 1) % count
    const x0 = xs[index]!
    const y0 = ys[index]!
    const x1 = xs[next]!
    const y1 = ys[next]!
    if (y0 === y1) continue
    edges.push({ x0, y0, x1, y1, low: Math.min(y0, y1), high: Math.max(y0, y1) })
  }
  if (edges.length === 0) return mask

  const rowCoverage = new Float32Array(width)
  const diff = new Float32Array(width + 1)
  const crossings: number[] = []
  for (let y = yStart; y <= yEnd; y += 1) {
    rowCoverage.fill(0)
    diff.fill(0)
    for (let sample = 0; sample < SUBSAMPLES; sample += 1) {
      const scanY = y + (sample + 0.5) / SUBSAMPLES
      crossings.length = 0
      for (const edge of edges) {
        if (scanY >= edge.low && scanY < edge.high) {
          crossings.push(edge.x0 + (scanY - edge.y0) * (edge.x1 - edge.x0) / (edge.y1 - edge.y0))
        }
      }
      crossings.sort((a, b) => a - b)
      for (let index = 0; index + 1 < crossings.length; index += 2) {
        addSpan(crossings[index]!, crossings[index + 1]!, rowCoverage, diff, width)
      }
    }
    let running = 0
    const rowOffset = y * width
    for (let x = xStart; x <= xEnd; x += 1) {
      running += diff[x]!
      let coverage = (rowCoverage[x]! + running) / SUBSAMPLES
      if (coverage <= 0) continue
      if (coverage > 1) coverage = 1
      mask[rowOffset + x] = Math.round(coverage * 255)
    }
  }
  return mask
}

/**
 * Return a masked copy of an RGBA image: RGB is unchanged while each alpha byte is
 * multiplied by the polygon's fractional coverage. The input is never mutated.
 */
export function maskRgbaWithPolygon(
  image: RgbaImage,
  polygon: readonly PolygonPoint[],
  transform?: PixelTransform,
): RgbaImage {
  assertImageSize(image.width, image.height, 'image')
  if (!(image.data instanceof Uint8Array) || image.data.length !== image.width * image.height * 4) {
    throw new RangeError('RGBA data length does not match width * height * 4')
  }
  const mask = rasterizePolygonMask(image.width, image.height, polygon, transform)
  const data = new Uint8Array(image.data)
  for (let index = 0; index < mask.length; index += 1) {
    const alphaOffset = index * 4 + 3
    data[alphaOffset] = Math.round(data[alphaOffset]! * mask[index]! / 255)
  }
  return { width: image.width, height: image.height, data }
}

/** Decode, mask, and re-encode a PNG in one pure call. */
export function maskPngWithPolygon(
  png: Uint8Array,
  polygon: readonly PolygonPoint[],
  transform?: PixelTransform,
): Uint8Array {
  return encodePngRgba(maskRgbaWithPolygon(decodePng(png), polygon, transform))
}
