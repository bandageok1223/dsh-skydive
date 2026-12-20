import { describe, expect, it } from 'vitest'
import {
  SKY_NATIVE_WINDOWS_DEFAULT_MAX_WINDOWS,
  SKY_NATIVE_WINDOWS_DEFAULT_TIMEOUT_MS,
  SKY_NATIVE_WINDOWS_RAW_LIMIT,
  WINDOWS_ENUM_WINDOWS_SCRIPT,
  createWindowsNativeRawEnumerator,
  createWindowsNativeWindowsExecutor,
  executeSkyNativeWindows,
  normalizeSkyNativeWindows,
  normalizeSkyNativeWindowsQuery,
  parseNativeWindowRect,
  resolveNativeWindowOwnership,
  type SkyNativeWindowsExecutor,
  type SkyNativeWindowsRawEnumerator,
  type SkyNativeWindowsSpawnLike,
  type SkyNativeWindowsSpawnResult,
  type SkyNativeWindowsSuccess,
} from '../src/sky-native-windows.ts'

const QUERY = { maxWindows: 10, timeoutMs: 500 } as const

function hwnd(value: number): string {
  return `0x${value.toString(16).toUpperCase().padStart(16, '0')}`
}

function rawWindow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    hwnd: hwnd(0x1010),
    className: 'Qt5QWindowIcon',
    title: 'Main',
    processId: 4242,
    processName: 'qtapp',
    rect: { left: 100, top: 120, right: 500, bottom: 420 },
    clientRect: { left: 104, top: 145, right: 496, bottom: 416 },
    ownerHwnd: null,
    rootOwnerHwnd: null,
    isForeground: false,
    visible: true,
    cloaked: false,
    minimized: false,
    popup: false,
    toolWindow: false,
    dpi: 96,
    zOrder: 0,
    ...overrides,
  }
}

function spawnResult(overrides: Partial<SkyNativeWindowsSpawnResult> = {}): SkyNativeWindowsSpawnResult {
  return { stdout: '', stderr: '', timedOut: false, code: 0, ...overrides }
}

function transportExecutor(spawnImpl: SkyNativeWindowsSpawnLike): SkyNativeWindowsExecutor {
  return createWindowsNativeWindowsExecutor(createWindowsNativeRawEnumerator(spawnImpl), { platform: 'win32' })
}

describe('Sky native windows query and coordinate parsing', () => {
  it('compiles bounded optional arguments with defaults', () => {
    expect(normalizeSkyNativeWindowsQuery()).toEqual({
      maxWindows: SKY_NATIVE_WINDOWS_DEFAULT_MAX_WINDOWS,
      timeoutMs: SKY_NATIVE_WINDOWS_DEFAULT_TIMEOUT_MS,
    })
    expect(normalizeSkyNativeWindowsQuery({ maxWindows: 12, timeoutMs: 250 })).toEqual({
      maxWindows: 12,
      timeoutMs: 250,
    })
    expect(normalizeSkyNativeWindowsQuery({ maxWindows: 256, timeoutMs: 15_000 })).toEqual({
      maxWindows: 256,
      timeoutMs: 15_000,
    })
    expect(() => normalizeSkyNativeWindowsQuery(null)).toThrow(/arguments must be an object/)
    expect(() => normalizeSkyNativeWindowsQuery([])).toThrow(/arguments must be an object/)
    expect(() => normalizeSkyNativeWindowsQuery({ maxWindows: 0 })).toThrow(/maxWindows/)
    expect(() => normalizeSkyNativeWindowsQuery({ maxWindows: 257 })).toThrow(/maxWindows/)
    expect(() => normalizeSkyNativeWindowsQuery({ maxWindows: 1.5 })).toThrow(/maxWindows/)
    expect(() => normalizeSkyNativeWindowsQuery({ timeoutMs: 249 })).toThrow(/timeoutMs/)
    expect(() => normalizeSkyNativeWindowsQuery({ timeoutMs: 15_001 })).toThrow(/timeoutMs/)
    expect(() => normalizeSkyNativeWindowsQuery({ timeoutMs: '500' })).toThrow(/timeoutMs/)
    expect(() => normalizeSkyNativeWindowsQuery({ hidden: true })).toThrow(/unknown argument/)
  })

  it('parses Win32 edge rects and normalized boxes, including negative multi-monitor origins', () => {
    expect(parseNativeWindowRect({ left: -1800, top: 40, right: -1000, bottom: 540 })).toEqual({
      x: -1800, y: 40, width: 800, height: 500,
    })
    expect(parseNativeWindowRect({ left: '-18', top: '20', right: '42', bottom: '70' })).toEqual({
      x: -18, y: 20, width: 60, height: 50,
    })
    expect(parseNativeWindowRect({ x: 12, y: -7, width: 640, height: 480 })).toEqual({
      x: 12, y: -7, width: 640, height: 480,
    })
    expect(parseNativeWindowRect({ x: '12', y: '-7', width: '640', height: '480' })).toEqual({
      x: 12, y: -7, width: 640, height: 480,
    })
  })

  it('rejects zero-size, inverted, non-finite, fractional, and incomplete rects', () => {
    expect(parseNativeWindowRect(null)).toBeUndefined()
    expect(parseNativeWindowRect([])).toBeUndefined()
    expect(parseNativeWindowRect({ left: 10, top: 10, right: 10, bottom: 50 })).toBeUndefined()
    expect(parseNativeWindowRect({ left: 50, top: 10, right: 10, bottom: 50 })).toBeUndefined()
    expect(parseNativeWindowRect({ left: 0, top: 0, right: 10, bottom: 0 })).toBeUndefined()
    expect(parseNativeWindowRect({ x: 0, y: 0, width: 0, height: 10 })).toBeUndefined()
    expect(parseNativeWindowRect({ x: 0, y: 0, width: 10, height: -1 })).toBeUndefined()
    expect(parseNativeWindowRect({ left: Number.NaN, top: 0, right: 10, bottom: 10 })).toBeUndefined()
    expect(parseNativeWindowRect({ left: 0, top: 0, right: Infinity, bottom: 10 })).toBeUndefined()
    expect(parseNativeWindowRect({ left: 0.5, top: 0, right: 10, bottom: 10 })).toBeUndefined()
    expect(parseNativeWindowRect({ left: '0x10', top: 0, right: 10, bottom: 10 })).toBeUndefined()
    expect(parseNativeWindowRect({ left: 0, top: 0, right: 10 })).toBeUndefined()
    expect(parseNativeWindowRect({ x: 0, y: 0, width: 10 })).toBeUndefined()
  })
})

describe('owner-chain resolution', () => {
  it('resolves unowned, direct-owned, nested-owned, missing-owner fallback, and cyclic chains', () => {
    const a = hwnd(0x10)
    const b = hwnd(0x20)
    const c = hwnd(0x30)
    const orphan = hwnd(0x40)
    const missing = hwnd(0x99)
    const nativeRoot = hwnd(0x77)
    const x = hwnd(0x50)
    const y = hwnd(0x60)
    const map = resolveNativeWindowOwnership([
      { hwnd: a, ownerHwnd: null },
      { hwnd: b, ownerHwnd: a },
      { hwnd: c, ownerHwnd: b },
      { hwnd: orphan, ownerHwnd: missing, rootOwnerHwnd: nativeRoot },
      { hwnd: x, ownerHwnd: y },
      { hwnd: y, ownerHwnd: x },
    ])
    expect(map.get(a)).toEqual({ rootOwnerHwnd: a, isTopLevel: true, ownerDepth: 0, ownerCycle: false })
    expect(map.get(b)).toEqual({ rootOwnerHwnd: a, isTopLevel: false, ownerDepth: 1, ownerCycle: false })
    expect(map.get(c)).toEqual({ rootOwnerHwnd: a, isTopLevel: false, ownerDepth: 2, ownerCycle: false })
    expect(map.get(orphan)).toEqual({ rootOwnerHwnd: nativeRoot, isTopLevel: false, ownerDepth: 1, ownerCycle: false })
    expect(map.get(x)).toEqual({ rootOwnerHwnd: x, isTopLevel: false, ownerDepth: 2, ownerCycle: true })
    expect(map.get(y)).toEqual({ rootOwnerHwnd: y, isTopLevel: false, ownerDepth: 2, ownerCycle: true })
  })

  it('canonicalizes decimal/raw handles, ignores zero owners, deduplicates, and stops at an unenumerated owner', () => {
    const decimal = String(0x20)
    const missing = hwnd(0x999)
    const map = resolveNativeWindowOwnership([
      { hwnd: decimal, ownerHwnd: '0x0' },
      { hwnd: hwnd(0x20), ownerHwnd: '0xffff' },
      { hwnd: hwnd(0x30), ownerHwnd: missing },
    ])
    expect(map.size).toBe(2)
    expect(map.get(hwnd(0x20))).toEqual({
      rootOwnerHwnd: hwnd(0x20), isTopLevel: true, ownerDepth: 0, ownerCycle: false,
    })
    expect(map.get(hwnd(0x30))).toEqual({
      rootOwnerHwnd: missing, isTopLevel: false, ownerDepth: 1, ownerCycle: false,
    })
  })
})

describe('normalization, filtering, ownership, and sorting', () => {
  it('normalizes coordinates and metadata, filters hidden/cloaked/zero-size rows, and resolves ownership', () => {
    const main = hwnd(0x1010)
    const popup = hwnd(0x2020)
    const nested = hwnd(0x3030)
    const alt = hwnd(0x9090)
    const rows: unknown[] = [
      rawWindow({
        hwnd: main,
        title: '  Qt   Main\nTitle\u0000 ',
        zOrder: 0,
        dpi: 144,
        processName: 'qtapp',
      }),
      rawWindow({
        hwnd: popup,
        className: 'Qt5QMenu',
        title: 'Open with',
        ownerHwnd: main,
        zOrder: 3,
        isForeground: true,
        popup: true,
        toolWindow: true,
        dpi: 120,
        rect: { left: -1800, top: 40, right: -1000, bottom: 540 },
        clientRect: { left: -1792, top: 64, right: -1008, bottom: 492 },
      }),
      rawWindow({
        hwnd: nested,
        title: 'Submenu',
        ownerHwnd: popup,
        zOrder: 1,
        popup: true,
        toolWindow: true,
      }),
      {
        hwnd: String(0x9090),
        className: 'AltWindow',
        processId: '55',
        bounds: {
          screen: { x: 10, y: 20, width: 300, height: 200 },
          client: { x: 12, y: 40, width: 280, height: 160 },
        },
        ownerHwnd: 0,
        zOrder: 2,
        minimized: true,
      },
      rawWindow({ hwnd: hwnd(0x4040), title: 'hidden', visible: false, zOrder: 4 }),
      rawWindow({ hwnd: hwnd(0x5050), title: 'cloaked', cloaked: true, zOrder: 5 }),
      rawWindow({
        hwnd: hwnd(0x6060), title: 'zero-screen', zOrder: 6,
        rect: { left: 10, top: 10, right: 10, bottom: 50 },
      }),
      rawWindow({
        hwnd: hwnd(0x7070), title: 'zero-client', zOrder: 7,
        clientRect: { left: 10, top: 10, right: 50, bottom: 10 },
      }),
      rawWindow({ hwnd: hwnd(0x8080), title: 'bad-pid', processId: 0, zOrder: 8 }),
      rawWindow({ hwnd: main, title: 'duplicate', zOrder: 9 }),
    ]
    const normalized = normalizeSkyNativeWindows(
      { windows: rows, foregroundHwnd: popup, eligibleCount: 4, truncated: false },
      { maxWindows: 10 },
    )
    expect(normalized.total).toBe(4)
    expect(normalized.truncated).toBe(false)
    expect(normalized.foregroundHwnd).toBe(popup)
    expect(normalized.rejected).toBe(6)
    expect(normalized.windows.map(window => window.hwnd)).toEqual([popup, main, nested, alt])
    expect(normalized.windows.map(window => window.zOrder)).toEqual([3, 0, 1, 2])

    const mainWindow = normalized.windows[1]!
    expect(mainWindow).toMatchObject({
      hwnd: main,
      className: 'Qt5QWindowIcon',
      title: 'Qt Main Title',
      processId: 4242,
      processName: 'qtapp',
      bounds: {
        screen: { x: 100, y: 120, width: 400, height: 300 },
        client: { x: 104, y: 145, width: 392, height: 271 },
      },
      ownerHwnd: null,
      rootOwnerHwnd: main,
      isForeground: false,
      isTopLevel: true,
      isPopup: false,
      isToolWindow: false,
      isMinimized: false,
      dpi: 144,
      scale: 1.5,
      zOrder: 0,
    })

    const popupWindow = normalized.windows[0]!
    expect(popupWindow).toMatchObject({
      hwnd: popup,
      className: 'Qt5QMenu',
      title: 'Open with',
      processId: 4242,
      processName: 'qtapp',
      bounds: {
        screen: { x: -1800, y: 40, width: 800, height: 500 },
        client: { x: -1792, y: 64, width: 784, height: 428 },
      },
      ownerHwnd: main,
      rootOwnerHwnd: main,
      isForeground: true,
      isTopLevel: false,
      isPopup: true,
      isToolWindow: true,
      dpi: 120,
      scale: 1.25,
    })
    expect(normalized.windows[2]).toMatchObject({
      hwnd: nested,
      ownerHwnd: popup,
      rootOwnerHwnd: main,
      isTopLevel: false,
      isPopup: true,
      isToolWindow: true,
    })
    const altWindow = normalized.windows[3]!
    expect(altWindow).toMatchObject({
      hwnd: alt,
      title: '',
      processId: 55,
      bounds: {
        screen: { x: 10, y: 20, width: 300, height: 200 },
        client: { x: 12, y: 40, width: 280, height: 160 },
      },
      ownerHwnd: null,
      rootOwnerHwnd: alt,
      isTopLevel: true,
      isMinimized: true,
      zOrder: 2,
    })
    expect(altWindow).not.toHaveProperty('processName')
    expect(altWindow).not.toHaveProperty('dpi')
    expect(altWindow).not.toHaveProperty('scale')
  })

  it('uses native root-owner fallback only when an intermediate owner was not enumerated', () => {
    const child = hwnd(0x1234)
    const missingOwner = hwnd(0x5678)
    const nativeRoot = hwnd(0x9abc)
    const withFallback = normalizeSkyNativeWindows([
      rawWindow({ hwnd: child, ownerHwnd: missingOwner, rootOwnerHwnd: nativeRoot }),
    ])
    expect(withFallback.windows[0]).toMatchObject({
      ownerHwnd: missingOwner,
      rootOwnerHwnd: nativeRoot,
      isTopLevel: false,
    })
    const withoutFallback = normalizeSkyNativeWindows([
      rawWindow({ hwnd: child, ownerHwnd: missingOwner }),
    ])
    expect(withoutFallback.windows[0]).toMatchObject({
      ownerHwnd: missingOwner,
      rootOwnerHwnd: missingOwner,
      isTopLevel: false,
    })
  })

  it('sorts foreground first, then zOrder, then canonical hwnd, stably across repeated calls', () => {
    const rows = [
      rawWindow({ hwnd: hwnd(0x20), title: 'A', zOrder: 2 }),
      rawWindow({ hwnd: hwnd(0x10), title: 'B', zOrder: 1 }),
      rawWindow({ hwnd: hwnd(0x30), title: 'C', zOrder: 0 }),
      rawWindow({ hwnd: hwnd(0x40), title: 'D', zOrder: 3, isForeground: true }),
      rawWindow({ hwnd: hwnd(0x05), title: 'E', zOrder: 1 }),
    ]
    const first = normalizeSkyNativeWindows(rows, { maxWindows: 10 })
    const second = normalizeSkyNativeWindows(rows, { maxWindows: 10 })
    const expected = [hwnd(0x40), hwnd(0x30), hwnd(0x05), hwnd(0x10), hwnd(0x20)]
    expect(first.windows.map(window => window.hwnd)).toEqual(expected)
    expect(second.windows.map(window => window.hwnd)).toEqual(expected)
    expect(first.foregroundHwnd).toBe(hwnd(0x40))
    expect(first.windows[0]?.isForeground).toBe(true)

    const limited = normalizeSkyNativeWindows(rows, { maxWindows: 3 })
    expect(limited.windows.map(window => window.hwnd)).toEqual(expected.slice(0, 3))
    expect(limited.total).toBe(5)
    expect(limited.truncated).toBe(true)

    const exact = normalizeSkyNativeWindows(rows, { maxWindows: 5 })
    expect(exact.windows).toHaveLength(5)
    expect(exact.truncated).toBe(false)
  })

  it('treats metadata-only envelope foreground/truncation/count and explicit null as authoritative', () => {
    const rows = [
      rawWindow({ hwnd: hwnd(1), isForeground: true, zOrder: 0 }),
      rawWindow({ hwnd: hwnd(2), zOrder: 1 }),
    ]
    const inherited = normalizeSkyNativeWindows({ windows: rows, eligibleCount: 10, truncated: false }, { maxWindows: 5 })
    expect(inherited.total).toBe(10)
    expect(inherited.truncated).toBe(true)
    expect(inherited.foregroundHwnd).toBe(hwnd(1))
    expect(inherited.windows[0]?.isForeground).toBe(true)

    const nativeOverflow = normalizeSkyNativeWindows({ windows: rows, eligibleCount: 2, truncated: true }, { maxWindows: 10 })
    expect(nativeOverflow.total).toBe(2)
    expect(nativeOverflow.truncated).toBe(true)

    const explicitNull = normalizeSkyNativeWindows({ windows: rows, foregroundHwnd: null }, { maxWindows: 10 })
    expect(explicitNull.foregroundHwnd).toBeNull()
    expect(explicitNull.windows.every(window => !window.isForeground)).toBe(true)

    const selected = normalizeSkyNativeWindows(
      { windows: rows, foregroundHwnd: null },
      { maxWindows: 10, foregroundHwnd: hwnd(2) },
    )
    expect(selected.foregroundHwnd).toBe(hwnd(2))
    expect(selected.windows[0]?.hwnd).toBe(hwnd(2))
    expect(selected.windows[0]?.isForeground).toBe(true)
  })

  it('rejects malformed envelopes and skips malformed rows without throwing for row-level noise', () => {
    expect(() => normalizeSkyNativeWindows(null)).toThrow(/windows array/)
    expect(() => normalizeSkyNativeWindows({ ok: true })).toThrow(/windows array/)
    expect(() => normalizeSkyNativeWindows({ windows: 'nope' })).toThrow(/windows array/)
    expect(() => normalizeSkyNativeWindows([], { maxWindows: 0 })).toThrow(/maxWindows/)
    const noisy = normalizeSkyNativeWindows([null, 1, 'x', { hwnd: 'bogus' }, {}])
    expect(noisy.windows).toEqual([])
    expect(noisy.total).toBe(0)
    expect(noisy.truncated).toBe(false)
    expect(noisy.rejected).toBe(5)
  })
})

describe('injectable executor boundary', () => {
  it('passes the compiled query to an injected raw enumerator and returns a typed success', async () => {
    let seen: unknown
    const rawEnumerator: SkyNativeWindowsRawEnumerator = async query => {
      seen = query
      return {
        ok: true,
        foregroundHwnd: hwnd(0x2020),
        eligibleCount: 3,
        truncated: false,
        windows: [
          rawWindow({ hwnd: hwnd(0x1010), zOrder: 1 }),
          rawWindow({
            hwnd: hwnd(0x2020),
            className: 'Qt5QMenu',
            ownerHwnd: hwnd(0x1010),
            popup: true,
            toolWindow: true,
            isForeground: true,
            zOrder: 0,
          }),
          rawWindow({ hwnd: hwnd(0x3030), ownerHwnd: hwnd(0x2020), popup: true, toolWindow: true, zOrder: 2 }),
        ],
      }
    }
    const executor = createWindowsNativeWindowsExecutor(rawEnumerator, { platform: 'win32' })
    const result = await executor.observe({ maxWindows: 2, timeoutMs: 321 })
    expect(seen).toEqual({ maxWindows: 2, timeoutMs: 321 })
    expect(result).toMatchObject({
      ok: true,
      version: 1,
      status: 'ok',
      count: 2,
      total: 3,
      truncated: true,
      foregroundHwnd: hwnd(0x2020),
    })
    if (!result.ok) throw new Error('expected success')
    expect(result.windows.map(window => window.hwnd)).toEqual([hwnd(0x2020), hwnd(0x1010)])
    expect(result.windows[0]).toMatchObject({ rootOwnerHwnd: hwnd(0x1010), isTopLevel: false })
    expect(result.metrics.durationMs).toBeGreaterThanOrEqual(0)
  })

  it('closes raw-enumerator throws, malformed payloads, and hangs into typed failures', async () => {
    const throwing = createWindowsNativeWindowsExecutor(async () => { throw new Error('raw boom') }, { platform: 'win32' })
    await expect(throwing.observe(QUERY)).resolves.toMatchObject({
      ok: false, version: 1, status: 'failed', code: 'NATIVE_WINDOWS_ENUMERATOR_THREW', message: 'raw boom',
    })
    const malformed = createWindowsNativeWindowsExecutor(async () => ({ ok: true }), { platform: 'win32' })
    await expect(malformed.observe(QUERY)).resolves.toMatchObject({
      ok: false, version: 1, status: 'failed', code: 'NATIVE_WINDOWS_PROTOCOL_ERROR',
    })
    const hanging = createWindowsNativeWindowsExecutor(async () => await new Promise<never>(() => {}), { platform: 'win32' })
    await expect(hanging.observe({ maxWindows: 5, timeoutMs: 250 })).resolves.toMatchObject({
      ok: false, version: 1, status: 'timeout', code: 'NATIVE_WINDOWS_HELPER_TIMEOUT',
    })
  })

  it('closes non-Windows before calling an injected raw enumerator', async () => {
    let called = false
    const executor = createWindowsNativeWindowsExecutor(async () => { called = true; return [] }, { platform: 'linux' })
    await expect(executor.observe(QUERY)).resolves.toMatchObject({
      ok: false, version: 1, status: 'unsupported', code: 'UNSUPPORTED_PLATFORM',
    })
    expect(called).toBe(false)
  })
})

describe('PowerShell transport and helper script', () => {
  it('pins the read-only native script and passes only the bounded integer limit/timeout', async () => {
    expect(WINDOWS_ENUM_WINDOWS_SCRIPT).toContain('EnumWindows')
    expect(WINDOWS_ENUM_WINDOWS_SCRIPT).toContain('IsWindowVisible')
    expect(WINDOWS_ENUM_WINDOWS_SCRIPT).toContain('DwmGetWindowAttribute(hWnd, 14')
    expect(WINDOWS_ENUM_WINDOWS_SCRIPT).toContain('GetWindowRect')
    expect(WINDOWS_ENUM_WINDOWS_SCRIPT).toContain('GetClientRect')
    expect(WINDOWS_ENUM_WINDOWS_SCRIPT).toContain('ClientToScreen')
    expect(WINDOWS_ENUM_WINDOWS_SCRIPT).toContain('SetThreadDpiAwarenessContext(new IntPtr(-4))')
    expect(WINDOWS_ENUM_WINDOWS_SCRIPT).toContain('GetDpiForWindow')
    expect(WINDOWS_ENUM_WINDOWS_SCRIPT).toContain('GetWindow(hWnd, 4)')
    expect(WINDOWS_ENUM_WINDOWS_SCRIPT).toContain('GetWindowThreadProcessId')
    expect(WINDOWS_ENUM_WINDOWS_SCRIPT).toContain('GetWindowLongPtrW')
    expect(WINDOWS_ENUM_WINDOWS_SCRIPT).toContain('0x80000000UL')
    expect(WINDOWS_ENUM_WINDOWS_SCRIPT).toContain('0x00000080UL')
    expect(WINDOWS_ENUM_WINDOWS_SCRIPT).toContain('Process.GetProcessById')
    expect(WINDOWS_ENUM_WINDOWS_SCRIPT).toContain('SKY_NATIVE_WINDOWS_LIMIT')
    expect(WINDOWS_ENUM_WINDOWS_SCRIPT).not.toContain('SendInput')
    expect(WINDOWS_ENUM_WINDOWS_SCRIPT).not.toContain('SetWindowPos')
    expect(WINDOWS_ENUM_WINDOWS_SCRIPT).not.toContain('ShowWindow')
    expect(WINDOWS_ENUM_WINDOWS_SCRIPT).not.toContain('PostMessage')
    expect(WINDOWS_ENUM_WINDOWS_SCRIPT).not.toContain('SendMessage')
  })

  it('parses one JSON envelope from the final stdout line and normalizes it', async () => {
    let captured: { script: string; limit: number; timeoutMs: number } | undefined
    const envelope = {
      ok: true,
      foregroundHwnd: hwnd(0x1),
      eligibleCount: 1,
      truncated: false,
      windows: [rawWindow({ hwnd: hwnd(0x1), isForeground: true, title: 'Smoke' })],
    }
    const executor = transportExecutor(async (script, limit, timeoutMs) => {
      captured = { script, limit, timeoutMs }
      return spawnResult({ stdout: `noise line\r\n${JSON.stringify(envelope)}\r\n` })
    })
    const result = await executor.observe({ maxWindows: 5, timeoutMs: 321 })
    expect(captured).toEqual({ script: WINDOWS_ENUM_WINDOWS_SCRIPT, limit: SKY_NATIVE_WINDOWS_RAW_LIMIT, timeoutMs: 321 })
    expect(result).toMatchObject({
      ok: true, version: 1, status: 'ok', count: 1, total: 1, truncated: false, foregroundHwnd: hwnd(0x1),
    })
  })

  it('maps timeout, overflow, exit, empty/malformed output, helper failure, and spawn errors to typed failures', async () => {
    await expect(transportExecutor(async () => spawnResult({ timedOut: true })).observe(QUERY)).resolves.toMatchObject({
      ok: false, status: 'timeout', code: 'NATIVE_WINDOWS_HELPER_TIMEOUT',
    })
    await expect(transportExecutor(async () => spawnResult({ overflowed: true })).observe(QUERY)).resolves.toMatchObject({
      ok: false, status: 'failed', code: 'NATIVE_WINDOWS_OUTPUT_LIMIT',
    })
    await expect(transportExecutor(async () => spawnResult({ code: 1, stderr: 'boom' })).observe(QUERY)).resolves.toMatchObject({
      ok: false, status: 'failed', code: 'NATIVE_WINDOWS_HELPER_EXIT', message: 'boom',
    })
    await expect(transportExecutor(async () => spawnResult({ stdout: '   \r\n' })).observe(QUERY)).resolves.toMatchObject({
      ok: false, status: 'failed', code: 'NATIVE_WINDOWS_EMPTY_RESPONSE',
    })
    await expect(transportExecutor(async () => spawnResult({ stdout: 'not-json' })).observe(QUERY)).resolves.toMatchObject({
      ok: false, status: 'failed', code: 'NATIVE_WINDOWS_PROTOCOL_ERROR',
    })
    await expect(transportExecutor(async () => spawnResult({ stdout: '{"ok":true,"windows":{}}' })).observe(QUERY)).resolves.toMatchObject({
      ok: false, status: 'failed', code: 'NATIVE_WINDOWS_PROTOCOL_ERROR',
    })
    await expect(transportExecutor(async () => spawnResult({
      stdout: JSON.stringify({ ok: false, code: 'NATIVE_WINDOWS_HELPER_ERROR', message: 'Add-Type failed' }),
    })).observe(QUERY)).resolves.toMatchObject({
      ok: false, status: 'failed', code: 'NATIVE_WINDOWS_HELPER_ERROR', message: 'Add-Type failed',
    })
    await expect(transportExecutor(async () => { throw new Error('spawn ENOENT') }).observe(QUERY)).resolves.toMatchObject({
      ok: false, status: 'failed', code: 'NATIVE_WINDOWS_PROCESS_START_FAILED', message: 'spawn ENOENT',
    })
  })
})

describe('tool-facing executeSkyNativeWindows', () => {
  const sampleWindow = () => normalizeSkyNativeWindows([rawWindow()], { maxWindows: 1 }).windows[0]!

  it('returns typed unsupported/invalid failures without calling an injected executor', async () => {
    let called = false
    const executor: SkyNativeWindowsExecutor = {
      async observe() { called = true; throw new Error('must not run') },
    }
    await expect(executeSkyNativeWindows({ maxWindows: 5 }, { platform: 'darwin', executor })).resolves.toMatchObject({
      ok: false, version: 1, status: 'unsupported', code: 'UNSUPPORTED_PLATFORM',
    })
    await expect(executeSkyNativeWindows({ maxWindows: 999 }, { platform: 'win32', executor })).resolves.toMatchObject({
      ok: false, version: 1, status: 'invalid', code: 'INVALID_ARGUMENT',
    })
    await expect(executeSkyNativeWindows({ maxWindows: 5, extra: true }, { platform: 'win32', executor })).resolves.toMatchObject({
      ok: false, version: 1, status: 'invalid', code: 'INVALID_ARGUMENT',
    })
    expect(called).toBe(false)
  })

  it('forwards compiled defaults to an injected executor and accepts a well-formed success', async () => {
    let seen: unknown
    const success: SkyNativeWindowsSuccess = {
      ok: true,
      version: 1,
      status: 'ok',
      windows: [sampleWindow()],
      count: 1,
      total: 1,
      truncated: false,
      foregroundHwnd: null,
      metrics: { durationMs: 2 },
    }
    const executor: SkyNativeWindowsExecutor = {
      async observe(query) { seen = query; return success },
    }
    const result = await executeSkyNativeWindows(undefined, { platform: 'win32', executor })
    expect(seen).toEqual({ maxWindows: 80, timeoutMs: 5000 })
    expect(result).toEqual(success)
  })

  it('closes executor throws, malformed results, and forwards well-formed typed failures', async () => {
    const throwing: SkyNativeWindowsExecutor = {
      async observe() { throw new Error('executor exploded') },
    }
    await expect(executeSkyNativeWindows(QUERY, { platform: 'win32', executor: throwing })).resolves.toMatchObject({
      ok: false, version: 1, status: 'failed', code: 'EXECUTOR_THREW', message: 'executor exploded',
    })
    const malformed: SkyNativeWindowsExecutor = {
      async observe() { return { ok: false } as never },
    }
    await expect(executeSkyNativeWindows(QUERY, { platform: 'win32', executor: malformed })).resolves.toMatchObject({
      ok: false, version: 1, status: 'failed', code: 'NATIVE_WINDOWS_EXECUTOR_PROTOCOL_ERROR',
    })
    const typedFailure = {
      ok: false as const,
      version: 1 as const,
      status: 'timeout' as const,
      code: 'NATIVE_WINDOWS_HELPER_TIMEOUT',
      message: 'slow',
      metrics: { durationMs: 5 },
    }
    const failing: SkyNativeWindowsExecutor = { async observe() { return typedFailure } }
    await expect(executeSkyNativeWindows(QUERY, { platform: 'win32', executor: failing })).resolves.toEqual(typedFailure)
  })

  it('works end-to-end with the real executor shape over a fake raw enumerator', async () => {
    const raw: SkyNativeWindowsRawEnumerator = async () => [
      rawWindow({ hwnd: hwnd(0x1010), zOrder: 1 }),
      rawWindow({
        hwnd: hwnd(0x2020),
        title: 'Export',
        ownerHwnd: hwnd(0x1010),
        popup: true,
        toolWindow: true,
        isForeground: true,
        zOrder: 0,
      }),
    ]
    const executor = createWindowsNativeWindowsExecutor(raw, { platform: 'win32' })
    const result = await executeSkyNativeWindows({ maxWindows: 1, timeoutMs: 500 }, { platform: 'win32', executor })
    expect(result).toMatchObject({
      ok: true, version: 1, status: 'ok', count: 1, total: 2, truncated: true, foregroundHwnd: hwnd(0x2020),
    })
    if (!result.ok) throw new Error('expected success')
    expect(result.windows[0]).toMatchObject({
      hwnd: hwnd(0x2020),
      title: 'Export',
      ownerHwnd: hwnd(0x1010),
      rootOwnerHwnd: hwnd(0x1010),
      isForeground: true,
      isTopLevel: false,
      isPopup: true,
      isToolWindow: true,
    })
  })
})
