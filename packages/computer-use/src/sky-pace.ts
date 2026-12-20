/**
 * Adaptive pacing for the official `cua_run_code` persistent REPL.
 *
 * `SKY_PACE_INSTALL_SOURCE` is plain, self-contained JavaScript. Paste it once
 * into the persistent REPL to install `globalThis.__skyPace`, or execute it
 * with `new Function(SKY_PACE_INSTALL_SOURCE)()`. The TypeScript exports below
 * are the reference implementation and an injectable/virtual-clock harness;
 * neither touches a real desktop or CUA service.
 */

import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { inflateSync } from 'node:zlib'

export const SKY_PACE_DEFAULTS = Object.freeze({
  actTimeoutMs: 2400,
  stableMs: 450,
  intervalMs: 30,
  titleTimeoutMs: 8000,
  titleIntervalMs: 30,
  maxIntervalMs: 100,
})

export interface SkyImage {
  readonly path: string
  readonly width: number
  readonly height: number
  readonly attachmentId: string
}

export interface SkyWindowInfo {
  readonly windowId: string
  readonly title?: string
  readonly [key: string]: unknown
}

export interface SkyApp {
  getWindows(): Promise<readonly SkyWindowInfo[]>
}

export interface SkyWindow {
  readonly windowId?: string
  getScreenshot(): Promise<SkyImage>
  readonly [key: string]: unknown
}

export interface SkyNamedWindow extends SkyWindow {
  readonly windowId: string
}

export interface SkySnap {
  readonly image: SkyImage
  /** Raw SHA-1 of the screenshot file bytes. */
  readonly hash: string
  /** SHA-1 of decoded content below the top chrome band; falls back to `hash`. */
  readonly contentHash: string
  readonly snapMs: number
}

export interface SkyDigest {
  readonly hash: string
  readonly contentHash?: string | undefined
}

export type SkyAction = ((win: SkyWindow) => unknown) | string

export interface SkyActOptions {
  /** Arguments passed when `action` is a method name such as `click` or `pressKey`. */
  readonly args?: readonly unknown[] | undefined
  /** Skip the last-known hash cache and always take a baseline screenshot. */
  readonly freshBaseline?: boolean | undefined
  /** Budget for observing the visual change after the action returns. Default 2400 ms. */
  readonly timeoutMs?: number | undefined
  /**
   * How long the new hash must stay unchanged, measured from sample starts,
   * after at least two unchanged resamples. Default 450 ms.
   */
  readonly stableMs?: number | undefined
  /** Screenshot polling interval, clamped to 1..100 ms. Default 30 ms. */
  readonly intervalMs?: number | undefined
}

export interface SkyMetrics {
  /** Post-action screenshots; the baseline screenshot is not counted. */
  readonly polls: number
  readonly actionMs: number
  readonly waitMs: number
  readonly totalMs: number
}

export interface SkyActReceipt {
  readonly ok: boolean
  readonly dispatched: boolean
  readonly changed: boolean
  readonly stable: boolean
  readonly timeout: boolean
  readonly reason: 'changed_and_stable' | 'not_dispatched' | 'timeout'
  readonly image: SkyImage
  readonly hash: string
  readonly metrics: SkyMetrics
}

export interface SkyTitleOptions {
  /** Default 8000 ms. */
  readonly timeoutMs?: number | undefined
  /** Poll interval, clamped to 1..100 ms. Default 30 ms. */
  readonly intervalMs?: number | undefined
  /** Optional OR-condition: succeed as soon as the current title contains this text. */
  readonly contains?: string | undefined
}

export interface SkyTitleReceipt {
  readonly ok: boolean
  readonly timeout: boolean
  readonly found: boolean
  readonly changed: boolean
  readonly matchedContains: boolean
  readonly reason: 'changed' | 'contains' | 'changed+contains' | 'timeout'
  readonly windowId: string
  readonly previousTitle: string
  readonly title: string | null
  readonly polls: number
  readonly elapsedMs: number
}

export interface SkyGotoOptions extends SkyTitleOptions {
  /** Skip the last-known hash cache and always take a baseline screenshot. */
  readonly freshBaseline?: boolean | undefined
  /** Title-phase timeout in ms. Default 8000 ms. */
  readonly timeoutMs?: number | undefined
  /** Poll interval for both phases, clamped to 1..100 ms. Default 30 ms. */
  readonly intervalMs?: number | undefined
  /** Optional OR-condition passed to `title`. */
  readonly contains?: string | undefined
  /** Post-title image timeout in ms. Default 2400 ms. */
  readonly settleTimeoutMs?: number | undefined
  /** Image polling interval, clamped to 1..100 ms. Default 30 ms. */
  readonly settleIntervalMs?: number | undefined
  /** How long the post-navigation hash must hold after two resamples. Default 450 ms. */
  readonly stableMs?: number | undefined
}

export interface SkyGotoMetrics {
  readonly readTitleMs: number
  readonly baselineMs: number
  readonly actionMs: number
  readonly titleWaitMs: number
  readonly settleWaitMs: number
  readonly totalMs: number
  /** Window polls plus image polls; initial title read and baseline are not polls. */
  readonly polls: number
}

export interface SkyGotoReceipt {
  readonly ok: boolean
  readonly stage: 'focus' | 'type' | 'enter' | 'title' | 'settle' | 'done'
  readonly reason: 'completed' | 'not_dispatched' | 'timeout'
  readonly timeout: boolean
  readonly url: string
  readonly windowId: string
  readonly previousTitle: string
  readonly title: string | null
  readonly titleChanged: boolean
  readonly image: SkyImage | null
  readonly hash: string | null
  readonly titleReceipt: SkyTitleReceipt | null
  readonly settleReceipt: SkySettleReceipt | null
  readonly metrics: SkyGotoMetrics
}

export interface SkySettleReceipt {
  readonly ok: boolean
  readonly stable: boolean
  readonly changed: boolean
  readonly timeout: boolean
  readonly image: SkyImage
  readonly hash: string
  readonly contentHash: string
  readonly polls: number
  readonly waitMs: number
}

export interface SkyPaceApi {
  snap(win: SkyWindow): Promise<SkySnap>
  act(win: SkyWindow, action: SkyAction, opts?: SkyActOptions): Promise<SkyActReceipt>
  title(app: SkyApp, windowId: string, oldTitle: string, opts?: SkyTitleOptions): Promise<SkyTitleReceipt>
  goto(app: SkyApp, win: SkyNamedWindow, url: string, opts?: SkyGotoOptions): Promise<SkyGotoReceipt>
}

export interface SkyPaceEnvironment {
  readonly now?: (() => number) | undefined
  readonly sleep?: ((ms: number) => Promise<void>) | undefined
  readonly digest?: ((path: string) => Promise<string | SkyDigest>) | undefined
}

/** Plain JavaScript payload for `globalThis.__skyPace`; contains no TS syntax or package imports. */
export const SKY_PACE_INSTALL_SOURCE = `globalThis.__skyPace = (() => {
  'use strict';
  let fsM, hashM, zlibM;
  const now = () => performance.now();
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
  const duration = (value, fallback, name) => {
    const n = value ?? fallback;
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) throw new RangeError('skyPace: ' + name + ' must be a finite number >= 0');
    return n;
  };
  const interval = (value, fallback, name) => {
    const n = duration(value, fallback, name);
    if (n <= 0) throw new RangeError('skyPace: ' + name + ' must be > 0');
    return Math.min(100, Math.max(1, Math.floor(n)));
  };
  const notDispatched = (r) => {
    if (!r || typeof r !== 'object') return false;
    return typeof r.dispatched === 'boolean' ? r.dispatched === false : r.dipatched === false;
  };
  const contentHashOfPng = (bytes, zlib, crypto) => {
    const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(4) !== 0x0d0a1a0a) return null;
    let width = 0, height = 0, colorType = 0, ok = false, offset = 8;
    const idat = [];
    while (offset + 12 <= buf.length) {
      const len = buf.readUInt32BE(offset);
      const type = buf.toString('latin1', offset + 4, offset + 8);
      const start = offset + 8, end = start + len;
      if (end + 4 > buf.length) return null;
      if (type === 'IHDR') {
        if (len !== 13) return null;
        width = buf.readUInt32BE(start);
        height = buf.readUInt32BE(start + 4);
        if (buf[start + 8] !== 8 || (buf[start + 9] !== 2 && buf[start + 9] !== 6) || buf[start + 10] !== 0 || buf[start + 11] !== 0 || buf[start + 12] !== 0) return null;
        colorType = buf[start + 9];
        ok = true;
      } else if (type === 'IDAT') {
        idat.push(buf.subarray(start, end));
      } else if (type === 'IEND') {
        break;
      }
      offset = end + 4;
    }
    if (!ok || !idat.length || width < 1 || height < 1) return null;
    const bpp = colorType === 6 ? 4 : 3, stride = width * bpp, expected = height * (stride + 1);
    if (expected > 67108864) return null;
    let raw;
    try {
      raw = zlib.inflateSync(idat.length === 1 ? idat[0] : Buffer.concat(idat));
    } catch {
      return null;
    }
    if (raw.length !== expected) return null;
    const pixels = Buffer.allocUnsafe(height * stride);
    for (let y = 0; y < height; y += 1) {
      const ft = raw[y * (stride + 1)];
      if (ft > 4) return null;
      const src = y * (stride + 1) + 1, dst = y * stride, prev = (y - 1) * stride;
      for (let x = 0; x < stride; x += 1) {
        const left = x >= bpp ? pixels[dst + x - bpp] : 0;
        const up = y > 0 ? pixels[prev + x] : 0;
        const ul = y > 0 && x >= bpp ? pixels[prev + x - bpp] : 0;
        let add = 0;
        if (ft === 1) add = left;
        else if (ft === 2) add = up;
        else if (ft === 3) add = (left + up) >> 1;
        else if (ft === 4) {
          const p = left + up - ul, pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - ul);
          add = pa <= pb && pa <= pc ? left : pb <= pc ? up : ul;
        }
        pixels[dst + x] = (raw[src + x] + add) & 255;
      }
    }
    const top = Math.min(height - 1, Math.max(32, Math.round(height * 0.1)));
    const h = crypto.createHash('sha1');
    h.update('rgb8:' + colorType + ':' + width + 'x' + height + ':top=' + top + ':');
    const rgbRow = bpp === 4 ? Buffer.allocUnsafe(width * 3) : null;
    for (let y = top; y < height; y += 1) {
      const row = y * stride;
      if (!rgbRow) {
        h.update(pixels.subarray(row, row + stride));
      } else {
        for (let x = 0; x < width; x += 1) {
          const p = row + x * 4, q = x * 3;
          rgbRow[q] = pixels[p];
          rgbRow[q + 1] = pixels[p + 1];
          rgbRow[q + 2] = pixels[p + 2];
        }
        h.update(rgbRow);
      }
    }
    return h.digest('hex');
  };
  const digest = async (path) => {
    if (!fsM && typeof process !== 'undefined' && typeof process.getBuiltinModule === 'function') {
      fsM = process.getBuiltinModule('node:fs/promises');
      hashM = process.getBuiltinModule('node:crypto');
      zlibM = process.getBuiltinModule('node:zlib');
    }
    if (!fsM) fsM = await import('node:fs/promises');
    if (!hashM) hashM = await import('node:crypto');
    if (!zlibM) zlibM = await import('node:zlib');
    const bytes = await fsM.readFile(path);
    const hash = hashM.createHash('sha1').update(bytes).digest('hex');
    const content = contentHashOfPng(bytes, zlibM, hashM);
    return { hash, contentHash: content ?? hash };
  };
  const snap = async (win) => {
    const started = now();
    const image = await win.getScreenshot();
    const h = await digest(image.path);
    return { image, hash: h.hash, contentHash: h.contentHash, snapMs: Math.max(0, now() - started) };
  };
  const cache = new Map(), keys = new WeakMap();
  const keyOf = (win) => {
    const id = win && typeof win.windowId === 'string' && win.windowId.length ? win.windowId : null;
    if (win && (typeof win === 'object' || typeof win === 'function')) {
      const old = keys.get(win);
      if (old && old !== id) cache.delete(old);
      if (id) keys.set(win, id);
    }
    return id;
  };
  const recall = (key) => key ? cache.get(key) : null;
  const remember = (key, shot) => { if (key) cache.set(key, { image: shot.image, hash: shot.hash, contentHash: shot.contentHash }); };
  const forget = (key) => { if (key) cache.delete(key); };
  const invoke = async (win, action, args) => {
    if (typeof action === 'function') return await action(win);
    if (typeof action !== 'string' || !action.length) throw new TypeError('skyPace: action must be a function or window method name');
    const method = win[action];
    if (typeof method !== 'function') throw new TypeError('skyPace: window has no method ' + action);
    return await method.apply(win, args);
  };
  const waitStable = async (win, baselineHash, timeoutMs, stableMs, intervalMs) => {
    const started = now();
    const deadline = started + timeoutMs;
    let polls = 0, changed = false, candidate = null, candidateAt = 0, confirmations = 0;
    for (;;) {
      const sampledAt = now();
      const shot = await snap(win);
      polls += 1;
      const t = now();
      const differs = baselineHash === null || shot.contentHash !== baselineHash;
      if (differs) {
        if (baselineHash !== null) changed = true;
        if (candidate !== shot.contentHash) {
          candidate = shot.contentHash;
          candidateAt = sampledAt;
          confirmations = 1;
        } else {
          confirmations += 1;
        }
        if (confirmations >= 3 && sampledAt - candidateAt >= stableMs) {
          return { ok: true, stable: true, changed, timeout: false, image: shot.image, hash: shot.hash, contentHash: shot.contentHash, polls, waitMs: Math.max(0, now() - started) };
        }
      } else {
        candidate = null;
        confirmations = 0;
      }
      if (t >= deadline) {
        return { ok: false, stable: false, changed, timeout: true, image: shot.image, hash: shot.hash, contentHash: shot.contentHash, polls, waitMs: Math.max(0, now() - started) };
      }
      const pause = Math.min(intervalMs, Math.max(0, deadline - now()));
      if (pause > 0) await sleep(pause);
    }
  };
  const act = async (win, action, opts) => {
    const o = opts ?? {};
    const timeoutMs = duration(o.timeoutMs, 2400, 'timeoutMs');
    const stableMs = duration(o.stableMs, 450, 'stableMs');
    const intervalMs = interval(o.intervalMs, 30, 'intervalMs');
    const started = now();
    const key = keyOf(win);
    const cached = o.freshBaseline === true ? null : recall(key);
    let baseline;
    if (cached) baseline = cached;
    else {
      try { baseline = await snap(win); } catch (error) { forget(key); throw error; }
    }
    const actionStart = now();
    let result;
    try { result = await invoke(win, action, o.args ?? []); } catch (error) { forget(key); throw error; }
    const actionEnd = now();
    const actionMs = Math.max(0, actionEnd - actionStart);
    if (notDispatched(result)) {
      remember(key, baseline);
      return { ok: false, dispatched: false, changed: false, stable: false, timeout: false, reason: 'not_dispatched', image: baseline.image, hash: baseline.hash, metrics: { polls: 0, actionMs, waitMs: 0, totalMs: Math.max(0, now() - started) } };
    }
    let settled;
    try { settled = await waitStable(win, baseline.contentHash, timeoutMs, stableMs, intervalMs); } catch (error) { forget(key); throw error; }
    remember(key, settled);
    const metrics = { polls: settled.polls, actionMs, waitMs: settled.waitMs, totalMs: Math.max(0, now() - started) };
    return settled.ok
      ? { ok: true, dispatched: true, changed: settled.changed, stable: true, timeout: false, reason: 'changed_and_stable', image: settled.image, hash: settled.hash, metrics }
      : { ok: false, dispatched: true, changed: settled.changed, stable: false, timeout: true, reason: 'timeout', image: settled.image, hash: settled.hash, metrics };
  };
  const title = async (app, windowId, oldTitle, opts) => {
    const o = opts ?? {};
    const timeoutMs = duration(o.timeoutMs, 8000, 'timeoutMs');
    const intervalMs = interval(o.intervalMs, 30, 'intervalMs');
    const contains = o.contains;
    if (contains !== undefined && typeof contains !== 'string') throw new TypeError('skyPace: contains must be a string');
    const started = now();
    const deadline = started + timeoutMs;
    let polls = 0;
    for (;;) {
      const windows = await app.getWindows();
      polls += 1;
      const found = windows.find((item) => item && item.windowId === windowId);
      const current = found && typeof found.title === 'string' ? found.title : null;
      const changed = current !== null && current !== oldTitle;
      const hit = current !== null && contains !== undefined && current.includes(contains);
      const t = now();
      if (changed || hit) {
        return { ok: true, timeout: false, found: true, changed, matchedContains: hit, reason: hit ? (changed ? 'changed+contains' : 'contains') : 'changed', windowId, previousTitle: oldTitle, title: current, polls, elapsedMs: Math.max(0, t - started) };
      }
      if (t >= deadline) {
        return { ok: false, timeout: true, found: current !== null, changed: false, matchedContains: false, reason: 'timeout', windowId, previousTitle: oldTitle, title: current, polls, elapsedMs: Math.max(0, t - started) };
      }
      await sleep(Math.min(intervalMs, Math.max(0, deadline - now())));
    }
  };
  const goto = async (app, win, url, opts) => {
    const o = opts ?? {};
    const titleTimeoutMs = duration(o.timeoutMs, 8000, 'timeoutMs');
    const titleIntervalMs = interval(o.intervalMs, 30, 'intervalMs');
    const settleTimeoutMs = duration(o.settleTimeoutMs, 2400, 'settleTimeoutMs');
    const settleIntervalMs = interval(o.settleIntervalMs, 30, 'settleIntervalMs');
    const stableMs = duration(o.stableMs, 450, 'stableMs');
    const contains = o.contains;
    if (contains !== undefined && typeof contains !== 'string') throw new TypeError('skyPace: contains must be a string');
    const started = now();
    const key = keyOf(win);
    const windows = await app.getWindows();
    const info = windows.find((item) => item && item.windowId === win.windowId);
    if (!info || typeof info.title !== 'string') throw new Error('skyPace.goto: window not found: ' + String(win.windowId));
    const oldTitle = info.title;
    const readTitleMs = Math.max(0, now() - started);
    const cached = o.freshBaseline === true ? null : recall(key);
    let baseline, baselineMs;
    if (cached) { baseline = cached; baselineMs = 0; }
    else {
      try { baseline = await snap(win); } catch (error) { forget(key); throw error; }
      baselineMs = baseline.snapMs;
    }
    const steps = [['focus', 'pressKey', ['l', ['ctrl']]], ['type', 'typeText', [url]], ['enter', 'pressKey', ['Enter']]];
    const actionStart = now();
    let dispatched = 0;
    for (const [stage, method, args] of steps) {
      let result;
      try { result = await invoke(win, method, args); } catch (error) { forget(key); throw error; }
      if (notDispatched(result)) {
        if (dispatched === 0) remember(key, baseline); else forget(key);
        const end = now();
        return { ok: false, stage, reason: 'not_dispatched', timeout: false, url, windowId: win.windowId, previousTitle: oldTitle, title: oldTitle, titleChanged: false, image: baseline.image, hash: baseline.hash, titleReceipt: null, settleReceipt: null, metrics: { readTitleMs, baselineMs, actionMs: Math.max(0, end - actionStart), titleWaitMs: 0, settleWaitMs: 0, totalMs: Math.max(0, end - started), polls: 0 } };
      }
      dispatched += 1;
    }
    const titleStart = now();
    let titleReceipt;
    try { titleReceipt = await title(app, win.windowId, oldTitle, { timeoutMs: titleTimeoutMs, intervalMs: titleIntervalMs, contains }); } catch (error) { forget(key); throw error; }
    const titleEnd = now();
    const titleWaitMs = Math.max(0, titleEnd - titleStart);
    const actionMs = Math.max(0, titleStart - actionStart);
    if (!titleReceipt.ok) {
      forget(key);
      return { ok: false, stage: 'title', reason: 'timeout', timeout: true, url, windowId: win.windowId, previousTitle: oldTitle, title: titleReceipt.title, titleChanged: false, image: baseline.image, hash: baseline.hash, titleReceipt, settleReceipt: null, metrics: { readTitleMs, baselineMs, actionMs, titleWaitMs, settleWaitMs: 0, totalMs: Math.max(0, now() - started), polls: titleReceipt.polls } };
    }
    const settleStart = now();
    let settleReceipt;
    try { settleReceipt = await waitStable(win, baseline.contentHash, settleTimeoutMs, stableMs, settleIntervalMs); } catch (error) { forget(key); throw error; }
    remember(key, settleReceipt);
    const settleEnd = now();
    const settleWaitMs = Math.max(0, settleEnd - settleStart);
    const metrics = { readTitleMs, baselineMs, actionMs, titleWaitMs, settleWaitMs, totalMs: Math.max(0, settleEnd - started), polls: titleReceipt.polls + settleReceipt.polls };
    return settleReceipt.ok
      ? { ok: true, stage: 'done', reason: 'completed', timeout: false, url, windowId: win.windowId, previousTitle: oldTitle, title: titleReceipt.title, titleChanged: titleReceipt.changed, image: settleReceipt.image, hash: settleReceipt.hash, titleReceipt, settleReceipt, metrics }
      : { ok: false, stage: 'settle', reason: 'timeout', timeout: true, url, windowId: win.windowId, previousTitle: oldTitle, title: titleReceipt.title, titleChanged: titleReceipt.changed, image: settleReceipt.image, hash: settleReceipt.hash, titleReceipt, settleReceipt, metrics };
  };
  return Object.freeze({ snap, act, title, goto });
})();`

type DurationName = 'timeoutMs' | 'stableMs' | 'settleTimeoutMs' | 'intervalMs' | 'settleIntervalMs'

function duration(value: number | undefined, fallback: number, name: DurationName): number {
  const n = value ?? fallback
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) {
    throw new RangeError(`skyPace: ${name} must be a finite number >= 0`)
  }
  return n
}

function interval(value: number | undefined, fallback: number, name: DurationName): number {
  const n = duration(value, fallback, name)
  if (n <= 0) throw new RangeError(`skyPace: ${name} must be > 0`)
  return Math.min(SKY_PACE_DEFAULTS.maxIntervalMs, Math.max(1, Math.floor(n)))
}

function assertContains(contains: string | undefined): void {
  if (contains !== undefined && typeof contains !== 'string') {
    throw new TypeError('skyPace: contains must be a string')
  }
}

function notDispatched(result: unknown): boolean {
  if (result === null || typeof result !== 'object') return false
  const receipt = result as { readonly dispatched?: unknown; readonly dipatched?: unknown }
  return typeof receipt.dispatched === 'boolean' ? receipt.dispatched === false : receipt.dipatched === false
}

/**
 * Decode a non-interlaced 8-bit RGB/RGBA PNG and hash only RGB content pixels
 * below the top chrome band. Alpha is intentionally excluded: DWM transparency
 * normalization can change it globally and below the chrome band without a
 * visible state change. Returns `null` for unsupported/corrupt PNG data so the
 * caller can fall back to the raw file hash. The band is 10% of the height,
 * with a 32 px floor for small dialogs.
 */
export function contentHashOfPng(bytes: Uint8Array): string | null {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(4) !== 0x0d0a1a0a) return null
  let width = 0
  let height = 0
  let colorType = 0
  let sawHeader = false
  let offset = 8
  const idat: Buffer[] = []
  while (offset + 12 <= buf.length) {
    const length = buf.readUInt32BE(offset)
    const type = buf.toString('latin1', offset + 4, offset + 8)
    const start = offset + 8
    const end = start + length
    if (end + 4 > buf.length) return null
    if (type === 'IHDR') {
      if (length !== 13) return null
      width = buf.readUInt32BE(start)
      height = buf.readUInt32BE(start + 4)
      const depth = buf[start + 8]
      const kind = buf[start + 9]
      if (depth !== 8 || (kind !== 2 && kind !== 6) || buf[start + 10] !== 0 || buf[start + 11] !== 0 || buf[start + 12] !== 0) {
        return null
      }
      colorType = kind
      sawHeader = true
    } else if (type === 'IDAT') {
      idat.push(buf.subarray(start, end))
    } else if (type === 'IEND') {
      break
    }
    offset = end + 4
  }
  if (!sawHeader || idat.length === 0 || width < 1 || height < 1) return null
  const bytesPerPixel = colorType === 6 ? 4 : 3
  const stride = width * bytesPerPixel
  const expected = height * (stride + 1)
  if (expected > 67_108_864) return null
  let inflated: Buffer
  try {
    const joined = idat.length === 1 ? idat[0]! : Buffer.concat(idat)
    inflated = inflateSync(joined)
  } catch {
    return null
  }
  if (inflated.length !== expected) return null
  const pixels = Buffer.allocUnsafe(height * stride)
  for (let y = 0; y < height; y += 1) {
    const filter = inflated[y * (stride + 1)]!
    if (filter > 4) return null
    const source = y * (stride + 1) + 1
    const destination = y * stride
    const previous = (y - 1) * stride
    for (let x = 0; x < stride; x += 1) {
      const left = x >= bytesPerPixel ? pixels[destination + x - bytesPerPixel]! : 0
      const up = y > 0 ? pixels[previous + x]! : 0
      const upperLeft = y > 0 && x >= bytesPerPixel ? pixels[previous + x - bytesPerPixel]! : 0
      let predictor = 0
      if (filter === 1) predictor = left
      else if (filter === 2) predictor = up
      else if (filter === 3) predictor = (left + up) >> 1
      else if (filter === 4) {
        const p = left + up - upperLeft
        const pa = Math.abs(p - left)
        const pb = Math.abs(p - up)
        const pc = Math.abs(p - upperLeft)
        predictor = pa <= pb && pa <= pc ? left : pb <= pc ? up : upperLeft
      }
      pixels[destination + x] = (inflated[source + x]! + predictor) & 255
    }
  }
  const chromeRows = Math.min(height - 1, Math.max(32, Math.round(height * 0.1)))
  const digest = createHash('sha1')
  digest.update(`rgb8:${colorType}:${width}x${height}:top=${chromeRows}:`)
  const rgbRow = bytesPerPixel === 4 ? Buffer.allocUnsafe(width * 3) : null
  for (let y = chromeRows; y < height; y += 1) {
    const row = y * stride
    if (!rgbRow) {
      digest.update(pixels.subarray(row, row + stride))
    } else {
      for (let x = 0; x < width; x += 1) {
        const pixel = row + x * 4
        const target = x * 3
        rgbRow[target] = pixels[pixel]!
        rgbRow[target + 1] = pixels[pixel + 1]!
        rgbRow[target + 2] = pixels[pixel + 2]!
      }
      digest.update(rgbRow)
    }
  }
  return digest.digest('hex')
}

const defaultDigest = async (path: string): Promise<SkyDigest> => {
  const bytes = await readFile(path)
  const hash = createHash('sha1').update(bytes).digest('hex')
  return { hash, contentHash: contentHashOfPng(bytes) ?? hash }
}

/**
 * Build a reference helper with optional injected time, sleep and file hashing.
 * The virtual-clock tests and synthetic benchmark use this boundary; the
 * exported source string implements the same contract with real Node built-ins.
 */
export function createSkyPace(env: SkyPaceEnvironment = {}): SkyPaceApi {
  const now = env.now ?? ((): number => performance.now())
  const sleep = env.sleep ?? ((ms: number): Promise<void> => new Promise((resolve) => {
    setTimeout(resolve, Math.max(0, ms))
  }))
  const digest = env.digest ?? defaultDigest

  const snap = async (win: SkyWindow): Promise<SkySnap> => {
    const started = now()
    const image = await win.getScreenshot()
    const result = await digest(image.path)
    const hash = typeof result === 'string' ? result : result.hash
    const contentHash = typeof result === 'string' ? result : (result.contentHash ?? result.hash)
    return { image, hash, contentHash, snapMs: Math.max(0, now() - started) }
  }

  type CachedSnap = Pick<SkySnap, 'image' | 'hash' | 'contentHash'>
  const cache = new Map<string, CachedSnap>()
  const handleKeys = new WeakMap<object, string>()
  const keyOf = (win: SkyWindow): string | null => {
    const id = typeof win.windowId === 'string' && win.windowId.length > 0 ? win.windowId : null
    const old = handleKeys.get(win)
    if (old && old !== id) cache.delete(old)
    if (id) handleKeys.set(win, id)
    return id
  }
  const recall = (key: string | null): CachedSnap | undefined => key ? cache.get(key) : undefined
  const remember = (key: string | null, shot: CachedSnap): void => {
    if (key) cache.set(key, { image: shot.image, hash: shot.hash, contentHash: shot.contentHash })
  }
  const forget = (key: string | null): void => {
    if (key) cache.delete(key)
  }

  const invoke = async (win: SkyWindow, action: SkyAction, args: readonly unknown[]): Promise<unknown> => {
    if (typeof action === 'function') return await action(win)
    if (typeof action !== 'string' || action.length === 0) {
      throw new TypeError('skyPace: action must be a function or window method name')
    }
    const method = win[action]
    if (typeof method !== 'function') throw new TypeError(`skyPace: window has no method ${action}`)
    return await Reflect.apply(method as (...values: unknown[]) => unknown, win, args)
  }

  /**
   * With a baseline content hash, require a non-baseline content hash. With `null`, the first
   * screenshot seeds the stability candidate. A candidate is trusted only
   * after two further unchanged resamples, and its elapsed stability is
   * measured between sample starts so screenshot latency cannot inflate it.
   * Any later hash switch or return to baseline resets stabilization.
   */
  const waitStable = async (
    win: SkyWindow,
    baselineHash: string | null,
    timeoutMs: number,
    stableMs: number,
    intervalMs: number,
  ): Promise<SkySettleReceipt> => {
    const started = now()
    const deadline = started + timeoutMs
    let polls = 0
    let changed = false
    let candidate: string | null = null
    let candidateAt = 0
    let confirmations = 0
    for (;;) {
      const sampledAt = now()
      const shot = await snap(win)
      polls += 1
      const t = now()
      const differs = baselineHash === null || shot.contentHash !== baselineHash
      if (differs) {
        if (baselineHash !== null) changed = true
        if (candidate !== shot.contentHash) {
          candidate = shot.contentHash
          candidateAt = sampledAt
          confirmations = 1
        } else {
          confirmations += 1
        }
        if (confirmations >= 3 && sampledAt - candidateAt >= stableMs) {
          return {
            ok: true, stable: true, changed, timeout: false, image: shot.image, hash: shot.hash, contentHash: shot.contentHash,
            polls, waitMs: Math.max(0, now() - started),
          }
        }
      } else {
        candidate = null
        confirmations = 0
      }
      if (t >= deadline) {
        return {
          ok: false, stable: false, changed, timeout: true, image: shot.image, hash: shot.hash, contentHash: shot.contentHash,
          polls, waitMs: Math.max(0, now() - started),
        }
      }
      const pause = Math.min(intervalMs, Math.max(0, deadline - now()))
      if (pause > 0) await sleep(pause)
    }
  }

  const act = async (win: SkyWindow, action: SkyAction, opts?: SkyActOptions): Promise<SkyActReceipt> => {
    const o = opts ?? {}
    const timeoutMs = duration(o.timeoutMs, SKY_PACE_DEFAULTS.actTimeoutMs, 'timeoutMs')
    const stableMs = duration(o.stableMs, SKY_PACE_DEFAULTS.stableMs, 'stableMs')
    const intervalMs = interval(o.intervalMs, SKY_PACE_DEFAULTS.intervalMs, 'intervalMs')
    const started = now()
    const key = keyOf(win)
    const cached = o.freshBaseline === true ? undefined : recall(key)
    let baseline: SkySnap
    if (cached) baseline = { ...cached, snapMs: 0 }
    else {
      try {
        baseline = await snap(win)
      } catch (error) {
        forget(key)
        throw error
      }
    }
    const actionStart = now()
    let result: unknown
    try {
      result = await invoke(win, action, o.args ?? [])
    } catch (error) {
      forget(key)
      throw error
    }
    const actionEnd = now()
    const actionMs = Math.max(0, actionEnd - actionStart)
    if (notDispatched(result)) {
      remember(key, baseline)
      return {
        ok: false, dispatched: false, changed: false, stable: false, timeout: false,
        reason: 'not_dispatched', image: baseline.image, hash: baseline.hash,
        metrics: { polls: 0, actionMs, waitMs: 0, totalMs: Math.max(0, now() - started) },
      }
    }
    let settled: SkySettleReceipt
    try {
      settled = await waitStable(win, baseline.contentHash, timeoutMs, stableMs, intervalMs)
    } catch (error) {
      forget(key)
      throw error
    }
    remember(key, settled)
    const metrics: SkyMetrics = {
      polls: settled.polls,
      actionMs,
      waitMs: settled.waitMs,
      totalMs: Math.max(0, now() - started),
    }
    return settled.ok
      ? {
          ok: true, dispatched: true, changed: settled.changed, stable: true, timeout: false,
          reason: 'changed_and_stable', image: settled.image, hash: settled.hash, metrics,
        }
      : {
          ok: false, dispatched: true, changed: settled.changed, stable: false, timeout: true,
          reason: 'timeout', image: settled.image, hash: settled.hash, metrics,
        }
  }

  const title = async (
    app: SkyApp,
    windowId: string,
    oldTitle: string,
    opts?: SkyTitleOptions,
  ): Promise<SkyTitleReceipt> => {
    const o = opts ?? {}
    const timeoutMs = duration(o.timeoutMs, SKY_PACE_DEFAULTS.titleTimeoutMs, 'timeoutMs')
    const intervalMs = interval(o.intervalMs, SKY_PACE_DEFAULTS.titleIntervalMs, 'intervalMs')
    const contains = o.contains
    assertContains(contains)
    const started = now()
    const deadline = started + timeoutMs
    let polls = 0
    for (;;) {
      const windows = await app.getWindows()
      polls += 1
      const found = windows.find((item) => item && item.windowId === windowId)
      const current = found && typeof found.title === 'string' ? found.title : null
      const changed = current !== null && current !== oldTitle
      const hit = current !== null && contains !== undefined && current.includes(contains)
      const t = now()
      if (changed || hit) {
        return {
          ok: true, timeout: false, found: true, changed, matchedContains: hit,
          reason: hit ? (changed ? 'changed+contains' : 'contains') : 'changed',
          windowId, previousTitle: oldTitle, title: current, polls, elapsedMs: Math.max(0, t - started),
        }
      }
      if (t >= deadline) {
        return {
          ok: false, timeout: true, found: current !== null, changed: false, matchedContains: false,
          reason: 'timeout', windowId, previousTitle: oldTitle, title: current, polls,
          elapsedMs: Math.max(0, t - started),
        }
      }
      await sleep(Math.min(intervalMs, Math.max(0, deadline - now())))
    }
  }

  const goto = async (
    app: SkyApp,
    win: SkyNamedWindow,
    url: string,
    opts?: SkyGotoOptions,
  ): Promise<SkyGotoReceipt> => {
    const o = opts ?? {}
    const titleTimeoutMs = duration(o.timeoutMs, SKY_PACE_DEFAULTS.titleTimeoutMs, 'timeoutMs')
    const titleIntervalMs = interval(o.intervalMs, SKY_PACE_DEFAULTS.titleIntervalMs, 'intervalMs')
    const settleTimeoutMs = duration(o.settleTimeoutMs, SKY_PACE_DEFAULTS.actTimeoutMs, 'settleTimeoutMs')
    const settleIntervalMs = interval(o.settleIntervalMs, SKY_PACE_DEFAULTS.intervalMs, 'settleIntervalMs')
    const stableMs = duration(o.stableMs, SKY_PACE_DEFAULTS.stableMs, 'stableMs')
    const contains = o.contains
    assertContains(contains)
    const started = now()
    const key = keyOf(win)
    const windows = await app.getWindows()
    const info = windows.find((item) => item && item.windowId === win.windowId)
    if (!info || typeof info.title !== 'string') {
      throw new Error(`skyPace.goto: window not found: ${String(win.windowId)}`)
    }
    const oldTitle = info.title
    const readTitleMs = Math.max(0, now() - started)
    const cached = o.freshBaseline === true ? undefined : recall(key)
    let baseline: SkySnap
    if (cached) baseline = { ...cached, snapMs: 0 }
    else {
      try {
        baseline = await snap(win)
      } catch (error) {
        forget(key)
        throw error
      }
    }
    const baselineMs = baseline.snapMs
    const steps: readonly (readonly ['focus' | 'type' | 'enter', string, readonly unknown[]])[] = [
      ['focus', 'pressKey', ['l', ['ctrl']]],
      ['type', 'typeText', [url]],
      ['enter', 'pressKey', ['Enter']],
    ]
    const actionStart = now()
    let dispatched = 0
    for (const [stage, method, args] of steps) {
      let result: unknown
      try {
        result = await invoke(win, method, args)
      } catch (error) {
        forget(key)
        throw error
      }
      if (notDispatched(result)) {
        if (dispatched === 0) remember(key, baseline)
        else forget(key)
        const end = now()
        return {
          ok: false, stage, reason: 'not_dispatched', timeout: false, url, windowId: win.windowId,
          previousTitle: oldTitle, title: oldTitle, titleChanged: false,
          image: baseline.image, hash: baseline.hash, titleReceipt: null, settleReceipt: null,
          metrics: {
            readTitleMs, baselineMs, actionMs: Math.max(0, end - actionStart),
            titleWaitMs: 0, settleWaitMs: 0, totalMs: Math.max(0, end - started), polls: 0,
          },
        }
      }
      dispatched += 1
    }
    const titleStart = now()
    let titleReceipt: SkyTitleReceipt
    try {
      titleReceipt = await title(app, win.windowId, oldTitle, {
        timeoutMs: titleTimeoutMs,
        intervalMs: titleIntervalMs,
        contains,
      })
    } catch (error) {
      forget(key)
      throw error
    }
    const titleEnd = now()
    const titleWaitMs = Math.max(0, titleEnd - titleStart)
    const actionMs = Math.max(0, titleStart - actionStart)
    if (!titleReceipt.ok) {
      forget(key)
      return {
        ok: false, stage: 'title', reason: 'timeout', timeout: true, url, windowId: win.windowId,
        previousTitle: oldTitle, title: titleReceipt.title, titleChanged: false,
        image: baseline.image, hash: baseline.hash, titleReceipt, settleReceipt: null,
        metrics: {
          readTitleMs, baselineMs, actionMs, titleWaitMs, settleWaitMs: 0,
          totalMs: Math.max(0, now() - started), polls: titleReceipt.polls,
        },
      }
    }
    const settleStart = now()
    let settleReceipt: SkySettleReceipt
    try {
      settleReceipt = await waitStable(win, baseline.contentHash, settleTimeoutMs, stableMs, settleIntervalMs)
    } catch (error) {
      forget(key)
      throw error
    }
    remember(key, settleReceipt)
    const settleEnd = now()
    const settleWaitMs = Math.max(0, settleEnd - settleStart)
    const metrics: SkyGotoMetrics = {
      readTitleMs,
      baselineMs,
      actionMs,
      titleWaitMs,
      settleWaitMs,
      totalMs: Math.max(0, settleEnd - started),
      polls: titleReceipt.polls + settleReceipt.polls,
    }
    return settleReceipt.ok
      ? {
          ok: true, stage: 'done', reason: 'completed', timeout: false, url, windowId: win.windowId,
          previousTitle: oldTitle, title: titleReceipt.title, titleChanged: titleReceipt.changed,
          image: settleReceipt.image, hash: settleReceipt.hash, titleReceipt, settleReceipt, metrics,
        }
      : {
          ok: false, stage: 'settle', reason: 'timeout', timeout: true, url, windowId: win.windowId,
          previousTitle: oldTitle, title: titleReceipt.title, titleChanged: titleReceipt.changed,
          image: settleReceipt.image, hash: settleReceipt.hash, titleReceipt, settleReceipt, metrics,
        }
  }

  return { snap, act, title, goto }
}

const reference = createSkyPace()

/** Reference snapshot helper using real SHA-1 on the screenshot file. */
export const snap: SkyPaceApi['snap'] = reference.snap
/** Reference adaptive action helper. */
export const act: SkyPaceApi['act'] = reference.act
/** Reference title poller. */
export const title: SkyPaceApi['title'] = reference.title
/** Reference keyboard-navigation helper. */
export const goto: SkyPaceApi['goto'] = reference.goto

export interface SkyPaceBenchmarkRow {
  readonly name: string
  readonly changeDelayMs: number | null
  readonly transientDelayMs: number | null
  readonly oldFixedWaitMs: number
  readonly adaptiveMs: number
  readonly adaptiveOk: boolean
  readonly adaptiveChanged: boolean
  readonly adaptiveTimeout: boolean
  readonly savedMs: number
  readonly speedup: number
  readonly polls: number
  readonly sleeps: readonly number[]
}

interface VirtualClock {
  now(): number
  sleep(ms: number): Promise<void>
  advance(ms: number): void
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

/**
 * Deterministic synthetic backtest, not a desktop measurement. Each scenario
 * charges the old `action + sleep(2500) + final screenshot` path and a new
 * adaptive `act` path for the same modeled dispatch, capture and paint delay.
 * The `focus-transient` row includes a short-lived focus frame before paint.
 */
export async function benchmarkSkyPace(): Promise<readonly SkyPaceBenchmarkRow[]> {
  const scenarios: readonly {
    readonly name: string
    readonly changeDelayMs: number | null
    readonly transientDelayMs: number | null
  }[] = [
    { name: 'fast-paint', changeDelayMs: 40, transientDelayMs: null },
    { name: 'slow-paint', changeDelayMs: 600, transientDelayMs: null },
    { name: 'focus-transient', changeDelayMs: 350, transientDelayMs: 40 },
    { name: 'no-change', changeDelayMs: null, transientDelayMs: null },
  ]
  const actionMs = 8
  const captureMs = 24
  const readMs = 1
  const rows: SkyPaceBenchmarkRow[] = []
  for (const { name, changeDelayMs, transientDelayMs } of scenarios) {
    const makeWindow = (clock: VirtualClock): SkyWindow & { click(): Promise<{ dispatched: true }> } => {
      let readyAt = Number.POSITIVE_INFINITY
      let transientAt = Number.POSITIVE_INFINITY
      return {
        windowId: 'w-bench',
        getScreenshot: async (): Promise<SkyImage> => {
          clock.advance(captureMs)
          const t = clock.now()
          return {
            path: t >= readyAt ? 'changed' : t >= transientAt ? 'focus' : 'initial',
            width: 1280, height: 720, attachmentId: 'bench',
          }
        },
        click: async (): Promise<{ dispatched: true }> => {
          clock.advance(actionMs)
          if (transientDelayMs !== null) transientAt = clock.now() + transientDelayMs
          if (changeDelayMs !== null) readyAt = clock.now() + changeDelayMs
          return { dispatched: true }
        },
      }
    }

    const oldClock = virtualClock()
    const oldWin = makeWindow(oldClock)
    const oldStart = oldClock.now()
    await oldWin.click()
    await oldClock.sleep(2500)
    await oldWin.getScreenshot()
    const oldFixedWaitMs = oldClock.now() - oldStart

    const newClock = virtualClock()
    const newWin = makeWindow(newClock)
    const pace = createSkyPace({
      now: newClock.now,
      sleep: newClock.sleep,
      digest: async (path: string): Promise<string> => {
        newClock.advance(readMs)
        return `synthetic-sha1:${path}`
      },
    })
    const receipt = await pace.act(newWin, () => newWin.click())
    const adaptiveMs = newClock.now()
    rows.push({
      name,
      changeDelayMs,
      transientDelayMs,
      oldFixedWaitMs,
      adaptiveMs,
      adaptiveOk: receipt.ok,
      adaptiveChanged: receipt.changed,
      adaptiveTimeout: receipt.timeout,
      savedMs: oldFixedWaitMs - adaptiveMs,
      speedup: oldFixedWaitMs / adaptiveMs,
      polls: receipt.metrics.polls,
      sleeps: newClock.sleeps,
    })
  }
  return rows
}
