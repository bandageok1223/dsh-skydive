/**
 * Native Windows window / owned-popup observation for Skydive.
 *
 * Official CUA `getWindows()` can omit transient owned windows such as Qt
 * popup menus, combo boxes, and context menus. This module observes top-level
 * windows directly through a bounded, read-only PowerShell + Win32 bridge:
 *
 *  1. EnumWindows visits every top-level window, including owned popups.
 *  2. The helper ignores invisible, zero-size, and DWM-cloaked windows.
 *  3. Coordinates are physical pixels after enabling per-monitor DPI
 *     awareness for the isolated helper thread.
 *  4. HWNDs are returned as canonical opaque strings, never JS numbers.
 *
 * No input is dispatched and no window is modified. Pure normalization and
 * ownership helpers are exported separately so callers can unit-test them
 * without real desktop windows. All tool-facing entry points resolve to a
 * typed result instead of rejecting.
 */
import { spawn } from 'node:child_process'

export const SKY_NATIVE_WINDOWS_VERSION = 1 as const
export const SKY_NATIVE_WINDOWS_DEFAULT_MAX_WINDOWS = 80
export const SKY_NATIVE_WINDOWS_MAX_WINDOWS = 256
export const SKY_NATIVE_WINDOWS_DEFAULT_TIMEOUT_MS = 5_000
export const SKY_NATIVE_WINDOWS_MIN_TIMEOUT_MS = 250
export const SKY_NATIVE_WINDOWS_MAX_TIMEOUT_MS = 15_000
/** Hard cap on rows emitted by the native helper in one observation. */
export const SKY_NATIVE_WINDOWS_RAW_LIMIT = 512

export interface SkyNativeRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface SkyNativeWindowBounds {
  /** `GetWindowRect`: full outer window rect in physical screen pixels. */
  readonly screen: SkyNativeRect
  /** `ClientToScreen(0,0)` + `GetClientRect`: client area in physical screen pixels. */
  readonly client: SkyNativeRect
}

export interface SkyNativeWindow {
  /** Canonical opaque handle: `0x` + 16 uppercase hex digits. */
  readonly hwnd: string
  readonly className: string
  readonly title: string
  readonly processId: number
  readonly processName?: string
  readonly bounds: SkyNativeWindowBounds
  /** Immediate `GW_OWNER`, or null for an unowned window. */
  readonly ownerHwnd: string | null
  /** Root of the observed owner chain (or the native GA_ROOTOWNER fallback). */
  readonly rootOwnerHwnd: string
  readonly isForeground: boolean
  /** True only when this window has no owner; EnumWindows itself yields top-level windows. */
  readonly isTopLevel: boolean
  /** `WS_POPUP` style bit. */
  readonly isPopup: boolean
  /** `WS_EX_TOOLWINDOW`. Kept visible because Qt popup menus commonly use it. */
  readonly isToolWindow: boolean
  readonly isMinimized: boolean
  readonly dpi?: number
  readonly scale?: number
  /** Zero-based z-order index from EnumWindows (top to bottom) before presentation sorting. */
  readonly zOrder: number
}

export interface SkyNativeWindowsQuery {
  readonly maxWindows: number
  readonly timeoutMs: number
}

export interface SkyNativeWindowsNormalized {
  readonly windows: readonly SkyNativeWindow[]
  /** Total eligible windows before local truncation; includes native overflow when reported. */
  readonly total: number
  readonly truncated: boolean
  readonly foregroundHwnd: string | null
  /** Raw rows rejected as malformed, invisible, cloaked, zero-size, or duplicate. */
  readonly rejected: number
}

export type SkyNativeWindowsStatus = 'ok' | 'unsupported' | 'invalid' | 'timeout' | 'failed'

export interface SkyNativeWindowsSuccess {
  readonly ok: true
  readonly version: typeof SKY_NATIVE_WINDOWS_VERSION
  readonly status: 'ok'
  readonly windows: readonly SkyNativeWindow[]
  readonly count: number
  readonly total: number
  readonly truncated: boolean
  readonly foregroundHwnd: string | null
  readonly metrics: { readonly durationMs: number }
}

export interface SkyNativeWindowsFailure {
  readonly ok: false
  readonly version: typeof SKY_NATIVE_WINDOWS_VERSION
  readonly status: Exclude<SkyNativeWindowsStatus, 'ok'>
  readonly code: string
  readonly message: string
  readonly metrics: { readonly durationMs: number }
}

export type SkyNativeWindowsResult = SkyNativeWindowsSuccess | SkyNativeWindowsFailure

export interface SkyNativeWindowsExecutor {
  observe(query: SkyNativeWindowsQuery): Promise<SkyNativeWindowsResult>
}

/** Injectable raw enumerator used by the real-executor factory in tests. */
export type SkyNativeWindowsRawEnumerator = (query: SkyNativeWindowsQuery) => Promise<unknown>

export interface SkyNativeWindowsSpawnResult {
  readonly stdout: string
  readonly stderr: string
  readonly timedOut: boolean
  readonly code: number | null
  readonly overflowed?: boolean
}

export type SkyNativeWindowsSpawnLike = (
  script: string,
  rawLimit: number,
  timeoutMs: number,
) => Promise<SkyNativeWindowsSpawnResult>

export interface SkyNativeWindowsDeps {
  readonly executor?: SkyNativeWindowsExecutor
  readonly platform?: NodeJS.Platform
}

export interface NormalizeSkyNativeWindowsOptions {
  readonly maxWindows?: number
  readonly foregroundHwnd?: string | number | bigint | null
}

export interface NativeWindowOwnerNode {
  readonly hwnd: string
  readonly ownerHwnd?: string | null
  readonly rootOwnerHwnd?: string | null
}

export interface NativeWindowOwnerResolution {
  readonly rootOwnerHwnd: string
  readonly isTopLevel: boolean
  readonly ownerDepth: number
  readonly ownerCycle: boolean
}

type NativeWindowBase = Omit<SkyNativeWindow, 'rootOwnerHwnd' | 'isTopLevel'>
type FailureStatus = Exclude<SkyNativeWindowsStatus, 'ok'>

class NativeWindowsOperationError extends Error {
  readonly status: FailureStatus
  readonly code: string

  constructor(status: FailureStatus, code: string, message: string) {
    super(message)
    this.name = 'NativeWindowsOperationError'
    this.status = status
    this.code = code
  }
}

const CONTROL_WHITESPACE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/gu
const MAX_TITLE_CHARS = 512
const MAX_CLASS_CHARS = 256
const MAX_PROCESS_NAME_CHARS = 260

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function elapsed(started: number): number {
  return Math.max(0, Math.round(performance.now() - started))
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return (message || 'Native window enumeration failed').slice(0, 800)
}

function failureResult(
  status: FailureStatus,
  code: string,
  message: string,
  started: number,
): SkyNativeWindowsFailure {
  return {
    ok: false,
    version: SKY_NATIVE_WINDOWS_VERSION,
    status,
    code,
    message: message.slice(0, 800),
    metrics: { durationMs: elapsed(started) },
  }
}

function failureFromError(error: unknown, started: number, fallbackCode = 'NATIVE_WINDOWS_ENUMERATOR_THREW'): SkyNativeWindowsFailure {
  if (error instanceof NativeWindowsOperationError) {
    return failureResult(error.status, error.code, error.message, started)
  }
  return failureResult('failed', fallbackCode, errorMessage(error), started)
}

function successResult(normalized: SkyNativeWindowsNormalized, started: number): SkyNativeWindowsSuccess {
  return {
    ok: true,
    version: SKY_NATIVE_WINDOWS_VERSION,
    status: 'ok',
    windows: normalized.windows,
    count: normalized.windows.length,
    total: normalized.total,
    truncated: normalized.truncated,
    foregroundHwnd: normalized.foregroundHwnd,
    metrics: { durationMs: elapsed(started) },
  }
}

function parseInteger(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isSafeInteger(value) ? value : undefined
  if (typeof value === 'string') {
    const text = value.trim()
    if (!/^-?\d+$/u.test(text)) return undefined
    const parsed = Number(text)
    return Number.isSafeInteger(parsed) ? parsed : undefined
  }
  return undefined
}

/** Canonicalize a nonzero HWND-like value to `0x` + 16 uppercase hex digits. */
function normalizeHandle(value: unknown): string | null {
  let raw: bigint
  if (typeof value === 'bigint') {
    raw = value
  } else if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value <= 0) return null
    raw = BigInt(value)
  } else if (typeof value === 'string') {
    const text = value.trim()
    if (!text) return null
    try {
      if (/^0[xX][0-9a-fA-F]+$/u.test(text)) raw = BigInt(text)
      else if (/^\d+$/u.test(text)) raw = BigInt(text)
      else return null
    } catch {
      return null
    }
  } else {
    return null
  }
  if (raw <= 0n || raw > 0xffffffffffffffffn) return null
  return `0x${raw.toString(16).toUpperCase().padStart(16, '0')}`
}

function sanitizeText(value: unknown, maxChars: number): string {
  if (typeof value !== 'string') return ''
  const cleaned = value.replace(CONTROL_WHITESPACE, ' ').replace(/\s+/gu, ' ').trim()
  return cleaned.length > maxChars ? cleaned.slice(0, maxChars) : cleaned
}

/**
 * Parse one raw rectangle. Accepts Win32 edge rects `{left,top,right,bottom}`
 * or already-normalized rects `{x,y,width,height}`. Numeric strings are
 * tolerated because PowerShell JSON can surface integers as strings. Invalid,
 * non-finite, or non-positive-size rects return undefined.
 */
export function parseNativeWindowRect(value: unknown): SkyNativeRect | undefined {
  if (!isRecord(value)) return undefined
  const hasEdges = ['left', 'top', 'right', 'bottom'].every(key => Object.prototype.hasOwnProperty.call(value, key))
  if (hasEdges) {
    const left = parseInteger(value.left)
    const top = parseInteger(value.top)
    const right = parseInteger(value.right)
    const bottom = parseInteger(value.bottom)
    if (left === undefined || top === undefined || right === undefined || bottom === undefined) return undefined
    const width = right - left
    const height = bottom - top
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) return undefined
    return { x: left, y: top, width, height }
  }
  const hasBox = ['x', 'y', 'width', 'height'].every(key => Object.prototype.hasOwnProperty.call(value, key))
  if (!hasBox) return undefined
  const x = parseInteger(value.x)
  const y = parseInteger(value.y)
  const width = parseInteger(value.width)
  const height = parseInteger(value.height)
  if (x === undefined || y === undefined || width === undefined || height === undefined) return undefined
  if (width <= 0 || height <= 0) return undefined
  return { x, y, width, height }
}

/** Validate and compile the optional tool arguments. Throws a typed internal error. */
export function normalizeSkyNativeWindowsQuery(input?: unknown): SkyNativeWindowsQuery {
  if (input === undefined) {
    return {
      maxWindows: SKY_NATIVE_WINDOWS_DEFAULT_MAX_WINDOWS,
      timeoutMs: SKY_NATIVE_WINDOWS_DEFAULT_TIMEOUT_MS,
    }
  }
  if (!isRecord(input)) {
    throw new NativeWindowsOperationError('invalid', 'INVALID_ARGUMENT', 'arguments must be an object')
  }
  for (const key of Object.keys(input)) {
    if (key !== 'maxWindows' && key !== 'timeoutMs') {
      throw new NativeWindowsOperationError('invalid', 'INVALID_ARGUMENT', `unknown argument: ${key}`)
    }
  }
  let maxWindows = SKY_NATIVE_WINDOWS_DEFAULT_MAX_WINDOWS
  if (input.maxWindows !== undefined) {
    if (
      !Number.isInteger(input.maxWindows)
      || (input.maxWindows as number) < 1
      || (input.maxWindows as number) > SKY_NATIVE_WINDOWS_MAX_WINDOWS
    ) {
      throw new NativeWindowsOperationError(
        'invalid',
        'INVALID_ARGUMENT',
        `maxWindows must be an integer in 1..${SKY_NATIVE_WINDOWS_MAX_WINDOWS}`,
      )
    }
    maxWindows = input.maxWindows as number
  }
  let timeoutMs = SKY_NATIVE_WINDOWS_DEFAULT_TIMEOUT_MS
  if (input.timeoutMs !== undefined) {
    if (
      !Number.isInteger(input.timeoutMs)
      || (input.timeoutMs as number) < SKY_NATIVE_WINDOWS_MIN_TIMEOUT_MS
      || (input.timeoutMs as number) > SKY_NATIVE_WINDOWS_MAX_TIMEOUT_MS
    ) {
      throw new NativeWindowsOperationError(
        'invalid',
        'INVALID_ARGUMENT',
        `timeoutMs must be an integer in ${SKY_NATIVE_WINDOWS_MIN_TIMEOUT_MS}..${SKY_NATIVE_WINDOWS_MAX_TIMEOUT_MS}`,
      )
    }
    timeoutMs = input.timeoutMs as number
  }
  return { maxWindows, timeoutMs }
}

/**
 * Resolve owner chains for already-normalized or raw handle strings.
 * Missing intermediate owners stop at the last known owner; a raw
 * `rootOwnerHwnd` from GA_ROOTOWNER is used when that owner was not enumerated.
 * Cycles never loop: the cycle start is returned as its own root and
 * `ownerCycle` is true. `isTopLevel` is true only when no direct owner exists.
 */
export function resolveNativeWindowOwnership(
  nodes: readonly NativeWindowOwnerNode[],
): ReadonlyMap<string, NativeWindowOwnerResolution> {
  const byHwnd = new Map<string, { readonly ownerHwnd: string | null; readonly rawRootOwnerHwnd: string | null }>()
  for (const node of nodes) {
    if (!isRecord(node)) continue
    const hwnd = normalizeHandle(node.hwnd)
    if (hwnd === null || byHwnd.has(hwnd)) continue
    byHwnd.set(hwnd, {
      ownerHwnd: normalizeHandle(node.ownerHwnd),
      rawRootOwnerHwnd: normalizeHandle(node.rootOwnerHwnd),
    })
  }
  const resolved = new Map<string, NativeWindowOwnerResolution>()
  for (const [hwnd, node] of byHwnd) {
    if (node.ownerHwnd === null) {
      resolved.set(hwnd, {
        rootOwnerHwnd: hwnd,
        isTopLevel: true,
        ownerDepth: 0,
        ownerCycle: false,
      })
      continue
    }
    let current = node.ownerHwnd
    let depth = 1
    let cycle = false
    let unresolved = false
    const seen = new Set<string>([hwnd, current])
    while (true) {
      const ownerNode = byHwnd.get(current)
      if (ownerNode === undefined) {
        unresolved = true
        break
      }
      if (ownerNode.ownerHwnd === null) break
      const next = ownerNode.ownerHwnd
      depth++
      if (seen.has(next)) {
        cycle = true
        break
      }
      seen.add(next)
      current = next
    }
    let rootOwnerHwnd = cycle ? hwnd : current
    if (!cycle && unresolved && node.rawRootOwnerHwnd !== null) {
      rootOwnerHwnd = node.rawRootOwnerHwnd
    }
    resolved.set(hwnd, {
      rootOwnerHwnd,
      isTopLevel: false,
      ownerDepth: depth,
      ownerCycle: cycle,
    })
  }
  return resolved
}

function validateMaxWindows(value: number | undefined): number {
  const maxWindows = value ?? SKY_NATIVE_WINDOWS_DEFAULT_MAX_WINDOWS
  if (!Number.isInteger(maxWindows) || maxWindows < 1 || maxWindows > SKY_NATIVE_WINDOWS_MAX_WINDOWS) {
    throw new NativeWindowsOperationError(
      'invalid',
      'INVALID_ARGUMENT',
      `maxWindows must be an integer in 1..${SKY_NATIVE_WINDOWS_MAX_WINDOWS}`,
    )
  }
  return maxWindows
}

function compareNativeWindows(left: SkyNativeWindow, right: SkyNativeWindow): number {
  if (left.isForeground !== right.isForeground) return left.isForeground ? -1 : 1
  if (left.zOrder !== right.zOrder) return left.zOrder - right.zOrder
  if (left.hwnd === right.hwnd) return 0
  return left.hwnd < right.hwnd ? -1 : 1
}

/**
 * Normalize a raw enumerator payload (array or `{windows, foregroundHwnd,
 * eligibleCount, truncated}`) into filtered, ownership-annotated windows.
 * Invisible, cloaked, zero-size, duplicate, and malformed rows are skipped.
 * Sort order: foreground first, then EnumWindows zOrder, then canonical hwnd.
 */
export function normalizeSkyNativeWindows(
  raw: unknown,
  options: NormalizeSkyNativeWindowsOptions = {},
): SkyNativeWindowsNormalized {
  const maxWindows = validateMaxWindows(options.maxWindows)
  let rawRows: readonly unknown[]
  let envelope: Record<string, unknown> | undefined
  if (Array.isArray(raw)) {
    rawRows = raw
  } else if (isRecord(raw) && Array.isArray(raw.windows)) {
    rawRows = raw.windows
    envelope = raw
  } else {
    throw new NativeWindowsOperationError(
      'failed',
      'NATIVE_WINDOWS_PROTOCOL_ERROR',
      'Native window enumeration did not return a windows array',
    )
  }

  const optionSpecifiesForeground = options.foregroundHwnd !== undefined
  const envelopeSpecifiesForeground = envelope !== undefined
    && Object.prototype.hasOwnProperty.call(envelope, 'foregroundHwnd')
  const foregroundWasSpecified = optionSpecifiesForeground || envelopeSpecifiesForeground
  const foregroundValue = optionSpecifiesForeground ? options.foregroundHwnd : envelope?.foregroundHwnd
  const explicitForeground = foregroundWasSpecified ? normalizeHandle(foregroundValue) : null
  const envelopeEligibleRaw = parseInteger(envelope?.eligibleCount)
  const envelopeEligible = envelopeEligibleRaw !== undefined && envelopeEligibleRaw >= 0
    ? envelopeEligibleRaw
    : undefined
  const envelopeTruncated = envelope?.truncated === true

  let rejected = 0
  const seenHwnd = new Set<string>()
  const baseWindows: NativeWindowBase[] = []
  const rawRoots = new Map<string, string>()

  for (let index = 0; index < rawRows.length; index++) {
    const row = rawRows[index]
    if (!isRecord(row)) {
      rejected++
      continue
    }
    const hwnd = normalizeHandle(row.hwnd)
    if (hwnd === null || seenHwnd.has(hwnd)) {
      rejected++
      continue
    }
    if (row.visible === false || row.isVisible === false || row.cloaked === true || row.isCloaked === true) {
      rejected++
      continue
    }
    const screenRaw = row.rect ?? row.screenRect ?? row.screen
      ?? (isRecord(row.bounds) ? row.bounds.screen : undefined)
    const clientRaw = row.clientRect ?? row.client
      ?? (isRecord(row.bounds) ? row.bounds.client : undefined)
    const screen = parseNativeWindowRect(screenRaw)
    const client = parseNativeWindowRect(clientRaw)
    if (screen === undefined || client === undefined) {
      rejected++
      continue
    }
    const processId = parseInteger(row.processId ?? row.pid)
    if (processId === undefined || processId <= 0) {
      rejected++
      continue
    }

    const ownerHwnd = normalizeHandle(row.ownerHwnd)
    const rawRoot = normalizeHandle(row.rootOwnerHwnd ?? row.rootOwner)
    if (rawRoot !== null) rawRoots.set(hwnd, rawRoot)

    const isForeground = foregroundWasSpecified
      ? explicitForeground !== null && hwnd === explicitForeground
      : row.isForeground === true
    const isPopup = row.isPopup === true || row.popup === true
    const isToolWindow = row.isToolWindow === true || row.toolWindow === true
    const isMinimized = row.isMinimized === true || row.minimized === true || row.iconic === true
    const parsedDpi = parseInteger(row.dpi)
    const dpi = parsedDpi !== undefined && parsedDpi >= 48 && parsedDpi <= 1_536 ? parsedDpi : undefined
    const parsedZOrder = parseInteger(row.zOrder)
    const zOrder = parsedZOrder !== undefined && parsedZOrder >= 0 ? parsedZOrder : index
    const processName = sanitizeText(row.processName, MAX_PROCESS_NAME_CHARS)
    const className = sanitizeText(row.className ?? row.class, MAX_CLASS_CHARS)
    const title = sanitizeText(row.title, MAX_TITLE_CHARS)

    const base: NativeWindowBase = {
      hwnd,
      className,
      title,
      processId,
      ...(processName ? { processName } : {}),
      bounds: { screen, client },
      ownerHwnd,
      isForeground,
      isPopup,
      isToolWindow,
      isMinimized,
      ...(dpi === undefined ? {} : { dpi, scale: Math.round((dpi / 96) * 1_000) / 1_000 }),
      zOrder,
    }
    baseWindows.push(base)
    seenHwnd.add(hwnd)
  }

  const ownership = resolveNativeWindowOwnership(baseWindows.map(base => ({
    hwnd: base.hwnd,
    ownerHwnd: base.ownerHwnd,
    ...(rawRoots.has(base.hwnd) ? { rootOwnerHwnd: rawRoots.get(base.hwnd)! } : {}),
  })))

  const windows: SkyNativeWindow[] = baseWindows.map(base => {
    const resolved = ownership.get(base.hwnd)!
    return {
      ...base,
      rootOwnerHwnd: resolved.rootOwnerHwnd,
      isTopLevel: resolved.isTopLevel,
    }
  })
  const sorted = [...windows].sort(compareNativeWindows)
  const eligibleCount = sorted.length
  const total = envelopeEligible !== undefined && envelopeEligible > eligibleCount
    ? envelopeEligible
    : eligibleCount
  const truncated = envelopeTruncated || total > maxWindows || eligibleCount > maxWindows
  const foregroundHwnd = foregroundWasSpecified
    ? explicitForeground
    : sorted.find(window => window.isForeground)?.hwnd ?? null

  return {
    windows: sorted.slice(0, maxWindows),
    total,
    truncated,
    foregroundHwnd,
    rejected,
  }
}

/**
 * Static Windows PowerShell 5.1 program. Only the integer row cap arrives from
 * Node (environment variable); no caller text is evaluated by PowerShell/C#.
 * The in-memory C# bridge is read-only and prints one JSON envelope.
 */
export const WINDOWS_ENUM_WINDOWS_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$WarningPreference = 'SilentlyContinue'
Remove-Item Env:LIB -ErrorAction SilentlyContinue
Remove-Item Env:INCLUDE -ErrorAction SilentlyContinue
Remove-Item Env:LIBPATH -ErrorAction SilentlyContinue
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
function Reply($value) { [Console]::Out.WriteLine([string]$value); exit 0 }
try {
  Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

public static class SkyNativeWindowsBridge {
  private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [StructLayout(LayoutKind.Sequential)] private struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [StructLayout(LayoutKind.Sequential)] private struct POINT { public int X; public int Y; }

  [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr hWnd, StringBuilder text, int maxCount);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int maxCount);
  [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] private static extern bool GetClientRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] private static extern bool ClientToScreen(IntPtr hWnd, ref POINT point);
  [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr hWnd, uint command);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] private static extern IntPtr GetWindowLongPtr64(IntPtr hWnd, int index);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] private static extern int GetWindowLong32(IntPtr hWnd, int index);
  [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] private static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr hWnd);
  [DllImport("shcore.dll")] private static extern int SetProcessDpiAwareness(int awareness);
  [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr hWnd, int attribute, out int value, int size);

  private static readonly Dictionary<int, string> ProcessNames = new Dictionary<int, string>();
  private static int DpiApiState = 0;

  private static void PrepareDpiAwareness() {
    try {
      if (SetThreadDpiAwarenessContext(new IntPtr(-4)) != IntPtr.Zero) return;
    } catch { }
    try { SetProcessDpiAwareness(2); return; } catch { }
    try { SetProcessDPIAware(); } catch { }
  }

  private static bool IsCloaked(IntPtr hWnd) {
    try {
      int cloaked = 0;
      int hr = DwmGetWindowAttribute(hWnd, 14, out cloaked, sizeof(int));
      return hr == 0 && cloaked != 0;
    } catch { return false; }
  }

  private static uint DpiOf(IntPtr hWnd) {
    if (DpiApiState < 0) return 0;
    try {
      uint dpi = GetDpiForWindow(hWnd);
      DpiApiState = 1;
      return dpi;
    } catch {
      DpiApiState = -1;
      return 0;
    }
  }

  private static string ClassOf(IntPtr hWnd) {
    StringBuilder text = new StringBuilder(257);
    int length = GetClassName(hWnd, text, text.Capacity);
    return length > 0 ? text.ToString() : "";
  }

  private static string TitleOf(IntPtr hWnd) {
    int declared = 0;
    try { declared = GetWindowTextLength(hWnd); } catch { declared = 0; }
    if (declared <= 0) return "";
    int capacity = declared + 1;
    if (capacity > 513) capacity = 513;
    StringBuilder text = new StringBuilder(capacity);
    int length = GetWindowText(hWnd, text, capacity);
    return length > 0 ? text.ToString() : "";
  }

  private static string ProcessNameOf(int processId) {
    string cached;
    if (ProcessNames.TryGetValue(processId, out cached)) return cached;
    string name = "";
    try {
      using (Process process = Process.GetProcessById(processId)) { name = process.ProcessName ?? ""; }
    } catch { name = ""; }
    ProcessNames[processId] = name;
    return name;
  }

  private static string HandleHex(IntPtr hWnd) {
    if (hWnd == IntPtr.Zero) return null;
    ulong value = unchecked((ulong)hWnd.ToInt64());
    return "0x" + value.ToString("X16");
  }

  private static IntPtr OwnerOf(IntPtr hWnd) {
    try { return GetWindow(hWnd, 4); } catch { return IntPtr.Zero; }
  }

  private static IntPtr RootOwnerOf(IntPtr hWnd) {
    IntPtr current = hWnd;
    List<IntPtr> seen = new List<IntPtr>();
    seen.Add(hWnd);
    for (int i = 0; i < 64; i++) {
      IntPtr owner = OwnerOf(current);
      if (owner == IntPtr.Zero) break;
      if (seen.Contains(owner)) break;
      seen.Add(owner);
      current = owner;
    }
    return current;
  }

  private static ulong StyleOf(IntPtr hWnd, int index) {
    long raw = IntPtr.Size == 8
      ? GetWindowLongPtr64(hWnd, index).ToInt64()
      : (long)GetWindowLong32(hWnd, index);
    return unchecked((ulong)raw) & 0xFFFFFFFFUL;
  }

  private static void AppendString(StringBuilder sb, string value) {
    if (value == null) { sb.Append("null"); return; }
    sb.Append('"');
    for (int i = 0; i < value.Length; i++) {
      char c = value[i];
      if (c == '"') sb.Append("\\\"");
      else if (c == '\\') sb.Append("\\\\");
      else if (c < 32 || c == '\u2028' || c == '\u2029') sb.Append("\\u").Append(((int)c).ToString("x4"));
      else sb.Append(c);
    }
    sb.Append('"');
  }

  private static void AppendNullableString(StringBuilder sb, string value) {
    if (value == null) sb.Append("null");
    else AppendString(sb, value);
  }

  private static string Bool(bool value) { return value ? "true" : "false"; }

  public static string Enumerate(int maxRawWindows) {
    if (maxRawWindows < 1) maxRawWindows = 1;
    PrepareDpiAwareness();
    IntPtr foreground = GetForegroundWindow();
    List<string> rows = new List<string>();
    int eligibleCount = 0;
    bool enumerated = EnumWindows(delegate(IntPtr hWnd, IntPtr lParam) {
      if (!IsWindowVisible(hWnd)) return true;
      if (IsCloaked(hWnd)) return true;
      RECT rect;
      if (!GetWindowRect(hWnd, out rect)) return true;
      if (rect.Right <= rect.Left || rect.Bottom <= rect.Top) return true;
      RECT client;
      if (!GetClientRect(hWnd, out client)) return true;
      int clientWidth = client.Right - client.Left;
      int clientHeight = client.Bottom - client.Top;
      if (clientWidth <= 0 || clientHeight <= 0) return true;
      POINT origin = new POINT();
      origin.X = 0;
      origin.Y = 0;
      if (!ClientToScreen(hWnd, ref origin)) return true;
      eligibleCount++;
      if (rows.Count >= maxRawWindows) return true;
      uint processId = 0;
      GetWindowThreadProcessId(hWnd, out processId);
      int pid = unchecked((int)processId);
      ulong style = StyleOf(hWnd, -16);
      ulong exStyle = StyleOf(hWnd, -20);
      uint dpi = DpiOf(hWnd);
      StringBuilder row = new StringBuilder();
      row.Append("{\"hwnd\":");
      AppendString(row, HandleHex(hWnd));
      row.Append(",\"className\":");
      AppendString(row, ClassOf(hWnd));
      row.Append(",\"title\":");
      AppendString(row, TitleOf(hWnd));
      row.Append(",\"processId\":").Append(pid);
      row.Append(",\"processName\":");
      AppendString(row, ProcessNameOf(pid));
      row.Append(",\"rect\":{\"left\":").Append(rect.Left)
        .Append(",\"top\":").Append(rect.Top)
        .Append(",\"right\":").Append(rect.Right)
        .Append(",\"bottom\":").Append(rect.Bottom).Append('}');
      row.Append(",\"clientRect\":{\"left\":").Append(origin.X)
        .Append(",\"top\":").Append(origin.Y)
        .Append(",\"right\":").Append(origin.X + clientWidth)
        .Append(",\"bottom\":").Append(origin.Y + clientHeight).Append('}');
      row.Append(",\"ownerHwnd\":");
      AppendNullableString(row, HandleHex(OwnerOf(hWnd)));
      row.Append(",\"rootOwnerHwnd\":");
      AppendNullableString(row, HandleHex(RootOwnerOf(hWnd)));
      row.Append(",\"isForeground\":").Append(Bool(hWnd == foreground && hWnd != IntPtr.Zero));
      row.Append(",\"visible\":true");
      row.Append(",\"cloaked\":false");
      row.Append(",\"minimized\":").Append(Bool(IsIconic(hWnd)));
      row.Append(",\"popup\":").Append(Bool((style & 0x80000000UL) != 0));
      row.Append(",\"toolWindow\":").Append(Bool((exStyle & 0x00000080UL) != 0));
      row.Append(",\"dpi\":").Append(dpi > 0 ? dpi.ToString() : "null");
      row.Append(",\"zOrder\":").Append(rows.Count);
      row.Append('}');
      rows.Add(row.ToString());
      return true;
    }, IntPtr.Zero);
    if (!enumerated) throw new Win32Exception(Marshal.GetLastWin32Error(), "EnumWindows failed");
    StringBuilder result = new StringBuilder();
    result.Append("{\"ok\":true,\"foregroundHwnd\":");
    AppendNullableString(result, HandleHex(foreground));
    result.Append(",\"eligibleCount\":").Append(eligibleCount);
    result.Append(",\"truncated\":").Append(eligibleCount > maxRawWindows ? "true" : "false");
    result.Append(",\"windows\":[");
    for (int i = 0; i < rows.Count; i++) {
      if (i > 0) result.Append(',');
      result.Append(rows[i]);
    }
    result.Append("]}");
    return result.ToString();
  }
}
'@
  $limit = 512
  if ($env:SKY_NATIVE_WINDOWS_LIMIT -match '^\d+$') {
    $parsed = 0
    if ([int]::TryParse($env:SKY_NATIVE_WINDOWS_LIMIT, [ref]$parsed)) {
      if ($parsed -gt 0 -and $parsed -le 2048) { $limit = $parsed }
    }
  }
  $json = [SkyNativeWindowsBridge]::Enumerate($limit)
  Reply $json
} catch {
  $message = [string]$_.Exception.Message
  if ($message.Length -gt 500) { $message = $message.Substring(0, 500) }
  $failure = [ordered]@{ ok = $false; code = 'NATIVE_WINDOWS_HELPER_ERROR'; message = $message } | ConvertTo-Json -Compress
  Reply $failure
}
`.trim()

const MAX_HELPER_STDOUT_BYTES = 2 * 1024 * 1024

function defaultSpawn(
  script: string,
  rawLimit: number,
  timeoutMs: number,
): Promise<SkyNativeWindowsSpawnResult> {
  return new Promise((resolve, reject) => {
    const encoded = Buffer.from(script, 'utf16le').toString('base64')
    const childEnv: NodeJS.ProcessEnv = { ...process.env, SKY_NATIVE_WINDOWS_LIMIT: String(rawLimit) }
    delete childEnv.LIB
    delete childEnv.INCLUDE
    delete childEnv.LIBPATH
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(
        'powershell.exe',
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', encoded],
        { env: childEnv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
      )
    } catch (error) {
      reject(error)
      return
    }
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let totalBytes = 0
    let timedOut = false
    let overflowed = false
    let settled = false
    const timer = setTimeout(() => {
      timedOut = true
      try { child.kill() } catch {}
    }, timeoutMs)
    const consume = (chunk: Buffer, target: Buffer[]): void => {
      if (overflowed) return
      if (totalBytes + chunk.length > MAX_HELPER_STDOUT_BYTES) {
        overflowed = true
        try { child.kill() } catch {}
        return
      }
      totalBytes += chunk.length
      target.push(chunk)
    }
    child.stdout?.on('data', (chunk: Buffer) => consume(chunk, stdout))
    child.stderr?.on('data', (chunk: Buffer) => consume(chunk, stderr))
    child.once('error', error => {
      clearTimeout(timer)
      if (settled) return
      settled = true
      reject(error)
    })
    child.once('close', code => {
      clearTimeout(timer)
      if (settled) return
      settled = true
      resolve({
        stdout: Buffer.concat(stdout).toString('utf8').trim(),
        stderr: Buffer.concat(stderr).toString('utf8').trim().slice(0, 1_000),
        timedOut,
        code,
        overflowed,
      })
    })
  })
}

/**
 * Build the raw enumerator over an injectable spawn function. Spawn failures,
 * timeout, output overflow, non-zero exit, empty output, malformed JSON, and
 * helper-reported failures become typed internal errors consumed by the
 * executor; no untrusted text is interpolated into the script.
 */
export function createWindowsNativeRawEnumerator(
  spawnImpl: SkyNativeWindowsSpawnLike = defaultSpawn,
): SkyNativeWindowsRawEnumerator {
  return async query => {
    let spawned: SkyNativeWindowsSpawnResult
    try {
      spawned = await spawnImpl(WINDOWS_ENUM_WINDOWS_SCRIPT, SKY_NATIVE_WINDOWS_RAW_LIMIT, query.timeoutMs)
    } catch (error) {
      throw new NativeWindowsOperationError(
        'failed',
        'NATIVE_WINDOWS_PROCESS_START_FAILED',
        errorMessage(error),
      )
    }
    if (spawned.timedOut) {
      throw new NativeWindowsOperationError(
        'timeout',
        'NATIVE_WINDOWS_HELPER_TIMEOUT',
        'Windows native window helper exceeded its bounded deadline',
      )
    }
    if (spawned.overflowed === true) {
      throw new NativeWindowsOperationError(
        'failed',
        'NATIVE_WINDOWS_OUTPUT_LIMIT',
        'Windows native window helper exceeded the response size limit',
      )
    }
    if (spawned.code !== 0) {
      const detail = spawned.stderr || spawned.stdout || `PowerShell exited with code ${String(spawned.code)}`
      throw new NativeWindowsOperationError('failed', 'NATIVE_WINDOWS_HELPER_EXIT', detail)
    }
    const lines = spawned.stdout.split(/\r?\n/u).map(line => line.trim()).filter(Boolean)
    const last = lines.at(-1)
    if (!last) {
      throw new NativeWindowsOperationError(
        'failed',
        'NATIVE_WINDOWS_EMPTY_RESPONSE',
        spawned.stderr || 'Windows native window helper returned no JSON',
      )
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(last)
    } catch (error) {
      throw new NativeWindowsOperationError(
        'failed',
        'NATIVE_WINDOWS_PROTOCOL_ERROR',
        `Native window helper returned invalid JSON: ${errorMessage(error)}`,
      )
    }
    if (!isRecord(parsed)) {
      throw new NativeWindowsOperationError(
        'failed',
        'NATIVE_WINDOWS_PROTOCOL_ERROR',
        'Native window helper returned a non-object response',
      )
    }
    if (parsed.ok === false) {
      const code = typeof parsed.code === 'string' && parsed.code.trim()
        ? parsed.code.trim().slice(0, 80)
        : 'NATIVE_WINDOWS_HELPER_ERROR'
      const message = typeof parsed.message === 'string' && parsed.message.trim()
        ? parsed.message.trim().slice(0, 500)
        : 'Native window helper failed'
      throw new NativeWindowsOperationError('failed', code, message)
    }
    if (parsed.ok !== true || !Array.isArray(parsed.windows)) {
      throw new NativeWindowsOperationError(
        'failed',
        'NATIVE_WINDOWS_PROTOCOL_ERROR',
        'Native window helper response is missing an ok/windows payload',
      )
    }
    return parsed
  }
}

export const defaultWindowsNativeRawEnumerator: SkyNativeWindowsRawEnumerator = createWindowsNativeRawEnumerator()

async function runRawWithTimeout(
  enumerateRaw: SkyNativeWindowsRawEnumerator,
  query: SkyNativeWindowsQuery,
): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new NativeWindowsOperationError(
        'timeout',
        'NATIVE_WINDOWS_HELPER_TIMEOUT',
        'Native window enumeration exceeded its bounded deadline',
      ))
    }, query.timeoutMs)
  })
  try {
    return await Promise.race([
      Promise.resolve().then(() => enumerateRaw(query)),
      timeout,
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/**
 * Create the real Windows executor around an injectable raw enumerator.
 * The returned `observe` method always resolves to a typed success/failure.
 */
export function createWindowsNativeWindowsExecutor(
  enumerateRaw: SkyNativeWindowsRawEnumerator = defaultWindowsNativeRawEnumerator,
  options: { readonly platform?: NodeJS.Platform } = {},
): SkyNativeWindowsExecutor {
  const platform = options.platform ?? process.platform
  return {
    async observe(query) {
      const started = performance.now()
      if (platform !== 'win32') {
        return failureResult(
          'unsupported',
          'UNSUPPORTED_PLATFORM',
          'Native window observation is available only on Windows (win32)',
          started,
        )
      }
      let compiled: SkyNativeWindowsQuery
      try {
        compiled = normalizeSkyNativeWindowsQuery(query)
      } catch (error) {
        return failureFromError(error, started)
      }
      try {
        const raw = await runRawWithTimeout(enumerateRaw, compiled)
        const normalized = normalizeSkyNativeWindows(raw, { maxWindows: compiled.maxWindows })
        return successResult(normalized, started)
      } catch (error) {
        return failureFromError(error, started)
      }
    },
  }
}

/**
 * Bounded observation entry point for the tool layer. Never throws/rejects:
 * non-Windows, invalid arguments, timeout, transport errors, malformed
 * responses, and executor throws all become typed failure results.
 */
export async function executeSkyNativeWindows(
  input?: unknown,
  deps: SkyNativeWindowsDeps = {},
): Promise<SkyNativeWindowsResult> {
  const started = performance.now()
  const platform = deps.platform ?? process.platform
  if (platform !== 'win32') {
    return failureResult(
      'unsupported',
      'UNSUPPORTED_PLATFORM',
      'Native window observation is available only on Windows (win32)',
      started,
    )
  }
  let query: SkyNativeWindowsQuery
  try {
    query = normalizeSkyNativeWindowsQuery(input)
  } catch (error) {
    return failureFromError(error, started)
  }
  const executor = deps.executor
    ?? createWindowsNativeWindowsExecutor(defaultWindowsNativeRawEnumerator, { platform })
  let result: unknown
  try {
    result = await executor.observe(query)
  } catch (error) {
    return failureResult('failed', 'EXECUTOR_THREW', errorMessage(error), started)
  }
  if (
    !isRecord(result)
    || result.version !== SKY_NATIVE_WINDOWS_VERSION
    || typeof result.ok !== 'boolean'
    || !isRecord(result.metrics)
  ) {
    return failureResult(
      'failed',
      'NATIVE_WINDOWS_EXECUTOR_PROTOCOL_ERROR',
      'Native window executor returned a malformed result',
      started,
    )
  }
  if (result.ok === true) {
    if (
      result.status !== 'ok'
      || !Array.isArray(result.windows)
      || typeof result.count !== 'number'
      || typeof result.total !== 'number'
      || typeof result.truncated !== 'boolean'
      || !(typeof result.foregroundHwnd === 'string' || result.foregroundHwnd === null)
    ) {
      return failureResult(
        'failed',
        'NATIVE_WINDOWS_EXECUTOR_PROTOCOL_ERROR',
        'Native window executor returned a malformed success result',
        started,
      )
    }
    return result as unknown as SkyNativeWindowsSuccess
  }
  if (
    typeof result.status !== 'string'
    || !['unsupported', 'invalid', 'timeout', 'failed'].includes(result.status)
    || typeof result.code !== 'string'
    || typeof result.message !== 'string'
  ) {
    return failureResult(
      'failed',
      'NATIVE_WINDOWS_EXECUTOR_PROTOCOL_ERROR',
      'Native window executor returned a malformed failure result',
      started,
    )
  }
  return result as unknown as SkyNativeWindowsFailure
}
