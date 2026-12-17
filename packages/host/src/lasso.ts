/**
 * Lasso selections waiting for an instruction, and the capture each confirm-frame
 * button asks for. The helper owns the overlay; this module owns the durable image,
 * the clipboard copy, and the seed the next Computer Use turn consumes.
 */

import { randomUUID } from 'node:crypto'
import {
  decodePng,
  encodePngRgba,
  maskRgbaWithPolygon,
  MAX_POLYGON_COORDINATE,
  MAX_POLYGON_POINTS,
  type PixelTransform,
  type PolygonPoint,
} from './polygon-raster.ts'

export type { PolygonPoint } from './polygon-raster.ts'

export interface LassoRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface LassoDisplay extends LassoRect {
  readonly scale: number
}

export interface ImageRef {
  readonly attachmentId: string
  readonly mediaType: string
  readonly bytes: number
  readonly width: number
  readonly height: number
  readonly name?: string
  readonly originalDimensions?: { readonly width: number; readonly height: number }
}

export interface LassoCaptureScreen {
  readonly bounds: LassoRect
  readonly scale: number
  readonly windowId?: number
  readonly transientWindowIds?: readonly number[]
  readonly appName?: string
}

export interface LassoCaptureForeground {
  readonly appName: string
  readonly windowTitle?: string
  readonly finderFolder?: string
  readonly focusNote?: string
}

export interface LassoCaptureResult {
  readonly data: Uint8Array
  readonly mediaType: string
  readonly screen: LassoCaptureScreen
  readonly foreground: LassoCaptureForeground
  readonly bounds: LassoRect
}

export interface LassoCaptureServiceLike {
  capture(input: {
    readonly mode: 'highlight' | 'crop'
    readonly rect: LassoRect
    readonly physicalRect?: LassoRect
    readonly display: LassoDisplay
    readonly physicalDisplay?: LassoDisplay
    readonly copyToClipboard?: boolean
    readonly signal?: AbortSignal
  }): Promise<LassoCaptureResult>
}

export interface AttachmentStoreLike {
  saveImage(input: {
    readonly data: Uint8Array
    readonly mediaType: string
    readonly name?: string
  }): Promise<ImageRef>
}

export interface LassoSeedStoreLike {
  set(sessionId: string, seed: {
    readonly screen: LassoCaptureScreen
    readonly foreground: LassoCaptureForeground
    readonly image: ImageRef
  }): void
  clear(sessionId?: string): void
}

export interface PendingLasso {
  readonly id: string
  readonly sessionId: string | undefined
  readonly image: ImageRef
  readonly screen: LassoCaptureScreen
  readonly foreground: LassoCaptureForeground
  readonly size: { readonly width: number; readonly height: number }
  readonly at: number
}

export interface LassoAction {
  readonly action: 'send' | 'translate' | 'copy'
  readonly rect: LassoRect
  readonly physicalRect?: LassoRect
  readonly display: LassoDisplay
  readonly physicalDisplay?: LassoDisplay
  /** Final contour in DIP screen coordinates, closed automatically. Only meaningful for `send`. */
  readonly polygon?: readonly PolygonPoint[]
  /** Optional shape hint; informational only. */
  readonly shape?: LassoShape
}

export type LassoShape = 'free' | 'ellipse' | 'rect'

export interface LassoDeps {
  readonly capture: () => LassoCaptureServiceLike | undefined
  readonly attachments: () => AttachmentStoreLike | undefined
  readonly seed: () => LassoSeedStoreLike | undefined
  readonly broadcast: (message: unknown) => void
  readonly status: (text: string) => void
  readonly currentSessionId: () => string | undefined
  readonly translate: (image: ImageRef) => void
  readonly now?: () => number
}

const PENDING_TTL_MS = 10 * 60_000
const MAX_PENDING = 8

export class LassoController {
  private readonly pending = new Map<string, PendingLasso>()
  private readonly now: () => number

  constructor(private readonly deps: LassoDeps) {
    this.now = deps.now ?? Date.now
  }

  /** Handle one button press from the confirm frame. */
  async action(input: LassoAction): Promise<void> {
    const capture = this.deps.capture()
    const attachments = this.deps.attachments()
    if (capture === undefined || attachments === undefined) {
      console.error(`dsh-skydive: lasso ${input.action} unavailable: ${capture === undefined ? 'capture' : 'attachments'} service is missing`)
      this.result(input.action, false, '截图服务不可用')
      return
    }
    try {
      if (input.action === 'copy') {
        await capture.capture({
          mode: 'crop',
          rect: input.rect,
          physicalRect: input.physicalRect,
          display: input.display,
          physicalDisplay: input.physicalDisplay,
          copyToClipboard: true,
        })
        this.result('copy', true)
        return
      }
      if (input.action === 'translate') {
        const crop = await capture.capture({
          mode: 'crop',
          rect: input.rect,
          physicalRect: input.physicalRect,
          display: input.display,
          physicalDisplay: input.physicalDisplay,
        })
        const image = await attachments.saveImage({
          data: crop.data,
          mediaType: crop.mediaType,
          name: 'lasso-crop',
        })
        this.result('translate', true)
        this.deps.translate(image)
        return
      }
      const shot = await capture.capture({
        mode: 'crop',
        rect: input.rect,
        physicalRect: input.physicalRect,
        display: input.display,
        physicalDisplay: input.physicalDisplay,
      })
      const prepared = prepareCaptureImage(shot, input)
      const image = await attachments.saveImage({
        data: prepared.data,
        mediaType: prepared.mediaType,
        name: 'lasso-screen',
      })
      const id = randomUUID()
      this.prune()
      this.pending.set(id, {
        id,
        sessionId: this.deps.currentSessionId(),
        image,
        screen: shot.screen,
        foreground: shot.foreground,
        size: { width: Math.round(input.rect.width), height: Math.round(input.rect.height) },
        at: this.now(),
      })
      while (this.pending.size > MAX_PENDING) {
        const oldest = this.pending.keys().next().value
        if (typeof oldest !== 'string') break
        this.pending.delete(oldest)
      }
      this.deps.broadcast({
        type: 'lasso-attach',
        selectionId: id,
        image,
        size: { width: Math.round(input.rect.width), height: Math.round(input.rect.height) },
      })
      this.result('send', true)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error(`dsh-skydive: lasso ${input.action} failed: ${message}`)
      this.result(input.action, false, lassoErrorMessage(error))
    }
  }

  /** The chip was removed before sending: drop the image and any queued seed. */
  dismiss(id: string): void {
    const pending = this.pending.get(id)
    this.pending.delete(id)
    if (pending?.sessionId !== undefined) {
      this.deps.seed()?.clear(pending.sessionId)
    }
    if (pending !== undefined) this.deps.broadcast({ type: 'lasso-clear', id })
  }

  /**
   * The newest unexpired pending selection for a spoken follow-up: a selection made in
   * `sessionId` wins, otherwise the newest one overall. This only peeks; the entry stays
   * pending until `takeForPrompt` consumes it (or it is dismissed, cleared, or expires).
   */
  claimLatest(sessionId?: string): string | undefined {
    this.prune()
    let latest: string | undefined
    let latestInSession: string | undefined
    for (const pending of this.pending.values()) {
      latest = pending.id
      if (sessionId !== undefined && pending.sessionId === sessionId) latestInSession = pending.id
    }
    return latestInSession ?? latest
  }

  /**
   * Arm the first-frame seed for the prompt carrying this selection.
   * @returns true when the prompt should use the lasso screenshot instead of a live capture.
   */
  takeForPrompt(id: string, sessionId: string): boolean {
    const pending = this.pending.get(id)
    this.pending.delete(id)
    // Consume (or discard a stale/expired/mismatched) chip in the ball UI as soon
    // as a prompt claims it, including voice prompts that bypass the composer.
    this.deps.broadcast({ type: 'lasso-clear', id })
    if (pending === undefined) return false
    if (this.now() - pending.at > PENDING_TTL_MS) return false
    if (pending.sessionId !== undefined && pending.sessionId !== sessionId) return false
    const seed = this.deps.seed()
    if (seed === undefined) return false
    seed.set(sessionId, {
      screen: pending.screen,
      foreground: pending.foreground,
      image: pending.image,
    })
    return true
  }

  /** A transcript reset, a new session, or a switch drops a chip that no longer belongs. */
  clearSession(sessionId?: string): void {
    if (sessionId === undefined) {
      this.pending.clear()
      this.deps.seed()?.clear()
      return
    }
    for (const [id, pending] of this.pending) {
      if (pending.sessionId === undefined || pending.sessionId === sessionId) this.pending.delete(id)
    }
    this.deps.seed()?.clear(sessionId)
  }

  has(id: string): boolean {
    return this.pending.has(id)
  }

  private result(action: LassoAction['action'], ok: boolean, message?: string): void {
    this.deps.broadcast({
      type: 'lasso-result',
      action,
      ok,
      ...message === undefined ? {} : { message },
    })
  }

  private prune(): void {
    const cutoff = this.now() - PENDING_TTL_MS
    for (const [id, pending] of this.pending) {
      if (pending.at < cutoff) this.pending.delete(id)
    }
  }
}

function lassoErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  if (/screen recording|Screen Recording|permission/i.test(message)) {
    return '需要「屏幕录制」权限，请在系统设置中授权后重试'
  }
  return message === '' ? '截图失败，请重试' : message
}

/** Validate one helper action without trusting its shape. */
export function readLassoAction(value: unknown): LassoAction | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  if (record.action !== 'send' && record.action !== 'translate' && record.action !== 'copy') return undefined
  const rect = readRect(record.rect)
  const display = readDisplay(record.display)
  if (rect === undefined || display === undefined) return undefined
  const physicalRect = readRect(record.physicalRect)
  const physicalDisplay = readDisplay(record.physicalDisplay)
  const polygon = record.action === 'send' ? readPolygon(record.polygon) : undefined
  const shape = record.action === 'send' ? readShape(record.shape) : undefined
  return {
    action: record.action,
    rect,
    display,
    ...physicalRect === undefined ? {} : { physicalRect },
    ...physicalDisplay === undefined ? {} : { physicalDisplay },
    ...polygon === undefined ? {} : { polygon },
    ...shape === undefined ? {} : { shape },
  }
}

function readPolygon(value: unknown): readonly PolygonPoint[] | undefined {
  if (!Array.isArray(value) || value.length < 3 || value.length > MAX_POLYGON_POINTS) return undefined
  const points: PolygonPoint[] = []
  for (const item of value) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return undefined
    const { x, y } = item as { x?: unknown; y?: unknown }
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return undefined
    if (Math.abs(x) > MAX_POLYGON_COORDINATE || Math.abs(y) > MAX_POLYGON_COORDINATE) return undefined
    points.push({ x, y })
  }
  return points
}

function readShape(value: unknown): LassoShape | undefined {
  return value === 'free' || value === 'ellipse' || value === 'rect' ? value : undefined
}

interface PreparedCaptureImage {
  readonly data: Uint8Array
  readonly mediaType: string
}

/** Crop pixels from the polygon's bounding box, keeping only the polygon's alpha. */
function prepareCaptureImage(shot: LassoCaptureResult, action: LassoAction): PreparedCaptureImage {
  if (action.polygon === undefined) return { data: shot.data, mediaType: shot.mediaType }
  try {
    if (shot.mediaType !== 'image/png') throw new Error(`capture media type is ${shot.mediaType}, not image/png`)
    const decoded = decodePng(shot.data)
    const masked = maskRgbaWithPolygon(decoded, action.polygon, polygonTransform(action, shot, decoded.width, decoded.height))
    return { data: encodePngRgba(masked), mediaType: 'image/png' }
  } catch (error) {
    console.error(`dsh-skydive: lasso polygon mask failed; keeping clean crop: ${error instanceof Error ? error.message : String(error)}`)
    return { data: shot.data, mediaType: shot.mediaType }
  }
}

/**
 * DIP polygon -> clean-crop image pixels.
 * First map DIP display space onto physical display space, subtract the actual crop
 * origin, then calibrate against the PNG's real size versus the requested physical rect.
 */
function polygonTransform(
  action: LassoAction,
  shot: LassoCaptureResult,
  imageWidth: number,
  imageHeight: number,
): PixelTransform {
  const { rect, display, physicalRect, physicalDisplay } = action
  const windows = process.platform === 'win32'
  const scaledDisplay = windows
    ? {
        x: display.x * display.scale,
        y: display.y * display.scale,
        width: display.width * display.scale,
        height: display.height * display.scale,
        scale: display.scale,
      }
    : display
  const targetDisplay = physicalDisplay ?? scaledDisplay
  const targetRect = physicalRect ?? (windows
    ? {
        x: rect.x * display.scale,
        y: rect.y * display.scale,
        width: rect.width * display.scale,
        height: rect.height * display.scale,
      }
    : rect)
  if (!(targetRect.width > 0) || !(targetRect.height > 0)) throw new Error('physical crop rect is empty')
  const toPhysicalX = targetDisplay.width / display.width
  const toPhysicalY = targetDisplay.height / display.height
  const physicalOffsetX = targetDisplay.x - display.x * toPhysicalX
  const physicalOffsetY = targetDisplay.y - display.y * toPhysicalY
  const calibrateX = imageWidth / targetRect.width
  const calibrateY = imageHeight / targetRect.height
  return {
    scaleX: toPhysicalX * calibrateX,
    scaleY: toPhysicalY * calibrateY,
    offsetX: (physicalOffsetX - shot.bounds.x) * calibrateX,
    offsetY: (physicalOffsetY - shot.bounds.y) * calibrateY,
  }
}

function readRect(value: unknown): LassoRect | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  const numbers = [record.x, record.y, record.width, record.height]
  if (!numbers.every((field) => typeof field === 'number' && Number.isFinite(field))) return undefined
  if ((record.width as number) < 1 || (record.height as number) < 1) return undefined
  return {
    x: record.x as number,
    y: record.y as number,
    width: record.width as number,
    height: record.height as number,
  }
}

function readDisplay(value: unknown): LassoDisplay | undefined {
  const rect = readRect(value)
  if (rect === undefined) return undefined
  const scale = (value as Record<string, unknown>).scale
  if (typeof scale !== 'number' || !Number.isFinite(scale) || scale <= 0) return undefined
  return { ...rect, scale }
}
