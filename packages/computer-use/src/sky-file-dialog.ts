/**
 * Typed Windows native-dialog adapter for the single operation that caused the
 * dominant latency in real browser uploads: choosing one existing local file
 * in a standard Win32 Open dialog.
 *
 * This is deliberately not a general keyboard/mouse bypass. It only:
 *  1. observes top-level `#32770` dialogs with an allow-listed title;
 *  2. identifies one visible, enabled filename Edit control;
 *  3. sets its literal value on the calibrated single visible native Edit HWND
 *     with WM_SETTEXT and reads it back with WM_GETTEXT;
 *  4. posts BM_CLICK only to the single enabled standard Open button (control ID 1); and
 *  5. reports whether the dialog closed.
 * Any ambiguity or unsupported control fails closed with zero input dispatched.
 *
 * Canary: default off. Only the Skydive computer-use preset may register it.
 */
import { spawn } from 'node:child_process'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { basename, isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'

export const name = 'tool-sky-file-dialog'
export const inject = ['tools'] as const
export const SKY_FILE_DIALOG_TOOL_NAME = 'sky_file_dialog'
export const SKY_FILE_DIALOG_ENABLE_ENV = 'DSH_SKYDIVE_SKY_FILE_DIALOG'
export const SKY_FILE_DIALOG_TOOL_VERSION = 1 as const

export interface SkyFileDialogConfig {
  /** Canary switch. Omitted/false keeps the tool unregistered. */
  readonly enabled?: boolean
}

export function resolveSkyFileDialogEnabled(
  config?: SkyFileDialogConfig | null,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const raw = env[SKY_FILE_DIALOG_ENABLE_ENV]
  if (raw !== undefined) {
    const value = raw.trim().toLowerCase()
    if (['1', 'true', 'yes', 'on'].includes(value)) return true
    if (['0', 'false', 'no', 'off'].includes(value)) return false
  }
  return config?.enabled === true
}

export interface CompiledChooseFile {
  readonly version: typeof SKY_FILE_DIALOG_TOOL_VERSION
  readonly op: 'choose'
  /** Canonical absolute path of one existing non-empty regular file. */
  readonly path: string
  /** Exact title allow-list. Defaults to the common Chinese/English Open titles. */
  readonly dialogTitles: readonly string[]
  readonly timeoutMs: number
}

export interface NativeDialogRawSuccess {
  readonly ok: true
  readonly status: 'submitted'
  readonly dialogTitle: string
  readonly processId: number
  readonly processName?: string
  readonly filenameVerified: true
  readonly invoked: true
  readonly dialogClosed: boolean
}

export interface NativeDialogRawFailure {
  readonly ok: false
  readonly status: 'not_found' | 'ambiguous' | 'unsupported' | 'failed' | 'timeout'
  readonly code: string
  readonly message: string
  /** No input was sent for every failure emitted before Invoke. */
  readonly dispatched?: number
  readonly mayHaveSideEffects?: boolean
  readonly candidates?: readonly { readonly title?: string; readonly processId?: number; readonly processName?: string }[]
  readonly dialogClosed?: boolean
}

export type NativeDialogRaw = NativeDialogRawSuccess | NativeDialogRawFailure

export interface SkyFileDialogExecutor {
  choose(request: CompiledChooseFile): Promise<NativeDialogRaw>
}

export interface SkyFileDialogSuccess {
  readonly ok: true
  readonly version: 1
  readonly status: 'selected'
  readonly fileName: string
  readonly sizeBytes: number
  readonly dialog: { readonly title: string; readonly processId: number; readonly processName?: string }
  readonly verified: { readonly filenameBeforeInvoke: true; readonly dialogClosed: true }
  readonly metrics: { readonly durationMs: number }
}

export interface SkyFileDialogFailure {
  readonly ok: false
  readonly version: 1
  readonly status: 'unavailable' | 'invalid' | 'not_found' | 'ambiguous' | 'unsupported' | 'failed' | 'unconfirmed'
  readonly code: string
  readonly message: string
  readonly dispatched: number
  readonly mayHaveSideEffects: boolean
  readonly candidates?: readonly { readonly title?: string; readonly processId?: number; readonly processName?: string }[]
  readonly metrics: { readonly durationMs: number }
}

export type SkyFileDialogReceipt = SkyFileDialogSuccess | SkyFileDialogFailure

const CONTROL = /[\x00-\x1f\x7f\u2028\u2029]/u
const MAX_PATH_CHARS = 32_767
const MAX_TITLE_CHARS = 96

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function failure(
  status: SkyFileDialogFailure['status'],
  code: string,
  message: string,
  started: number,
  dispatched = 0,
  extra: Partial<Pick<SkyFileDialogFailure, 'candidates' | 'mayHaveSideEffects'>> = {},
): SkyFileDialogFailure {
  return {
    ok: false,
    version: SKY_FILE_DIALOG_TOOL_VERSION,
    status,
    code,
    message: message.slice(0, 800),
    dispatched,
    mayHaveSideEffects: extra.mayHaveSideEffects ?? dispatched > 0,
    ...(extra.candidates === undefined ? {} : { candidates: extra.candidates }),
    metrics: { durationMs: Math.max(0, Math.round(performance.now() - started)) },
  }
}

/**
 * Validate model arguments and resolve exactly one existing local file.
 * Paths and titles stay literal data; none of these strings are interpolated
 * into the PowerShell program (the request crosses a base64 JSON env var).
 */
export function compileChooseFile(
  input: unknown,
  options: { readonly platform?: NodeJS.Platform; readonly exists?: (path: string) => boolean; readonly realpath?: (path: string) => string; readonly stat?: (path: string) => { isFile(): boolean; size: number } } = {},
): CompiledChooseFile {
  if (!isRecord(input)) throw new Error('INVALID_ARGUMENT: arguments must be an object')
  for (const key of Object.keys(input)) {
    if (!['op', 'path', 'dialogTitle', 'timeoutMs'].includes(key)) throw new Error(`INVALID_ARGUMENT: unknown argument ${key}`)
  }
  if (input.op !== 'choose') throw new Error('INVALID_ARGUMENT: op must be "choose"')
  const platform = options.platform ?? process.platform
  if (platform !== 'win32') throw new Error('UNSUPPORTED_PLATFORM: sky_file_dialog currently targets Windows UI Automation only')
  if (typeof input.path !== 'string' || input.path.length === 0 || input.path.length > MAX_PATH_CHARS || CONTROL.test(input.path)) {
    throw new Error('INVALID_ARGUMENT: path must be one literal absolute file path')
  }
  if (!isAbsolute(input.path)) throw new Error('INVALID_ARGUMENT: path must be absolute')
  if (input.path.includes('"')) throw new Error('INVALID_ARGUMENT: path contains a double quote')
  const exists = options.exists ?? existsSync
  if (!exists(input.path)) throw new Error('FILE_NOT_FOUND: path does not exist')
  const realpath = options.realpath ?? ((value: string) => realpathSync.native(value))
  const path = realpath(input.path)
  const stat = options.stat ?? ((value: string) => statSync(value))
  const info = stat(path)
  if (!info.isFile()) throw new Error('NOT_A_FILE: path must identify one regular file')
  if (info.size <= 0) throw new Error('EMPTY_FILE: refusing to select an empty file')

  let dialogTitles: readonly string[] = ['打开', 'Open']
  if (input.dialogTitle !== undefined) {
    if (typeof input.dialogTitle !== 'string' || !input.dialogTitle.trim() || input.dialogTitle.length > MAX_TITLE_CHARS || CONTROL.test(input.dialogTitle)) {
      throw new Error('INVALID_ARGUMENT: dialogTitle must be one literal line')
    }
    dialogTitles = [input.dialogTitle.trim().normalize('NFC')]
  }
  let timeoutMs = 8_000
  if (input.timeoutMs !== undefined) {
    if (!Number.isInteger(input.timeoutMs) || (input.timeoutMs as number) < 1_000 || (input.timeoutMs as number) > 15_000) {
      throw new Error('INVALID_ARGUMENT: timeoutMs must be an integer in 1000..15000')
    }
    timeoutMs = input.timeoutMs as number
  }
  return { version: SKY_FILE_DIALOG_TOOL_VERSION, op: 'choose', path, dialogTitles, timeoutMs }
}

/**
 * Static Windows PowerShell 5.1 program. UIAutomation discovers the approved
 * top-level Open dialog; a tiny in-memory Win32 bridge then inspects the real
 * child HWNDs (`Edit` / `Button`). This split is deliberate: the common Win32
 * file dialog's filename control is exposed as a native child HWND but is not
 * consistently present in the UIA control view (only its search box is).
 * No caller text is evaluated: path/titles/timeout arrive as base64 JSON in an
 * environment variable. The hidden short-lived process prints one JSON object.
 */
export const WINDOWS_UIA_OPEN_DIALOG_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$WarningPreference = 'SilentlyContinue'
Remove-Item Env:LIB -ErrorAction SilentlyContinue
Remove-Item Env:INCLUDE -ErrorAction SilentlyContinue
Remove-Item Env:LIBPATH -ErrorAction SilentlyContinue
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
function Reply($value) { $value | ConvertTo-Json -Compress -Depth 5; exit 0 }
$dispatched = 0
$invoked = $false
try {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class SkyOpenDialogNativeBridge {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, EnumProc callback, IntPtr lParam);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hWnd, StringBuilder text, int max);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr hWnd);
  [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "SendMessageW")] static extern IntPtr SendMessageText(IntPtr hWnd, uint msg, IntPtr wParam, string lParam);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "SendMessageW")] static extern IntPtr SendMessageBuffer(IntPtr hWnd, uint msg, IntPtr wParam, StringBuilder lParam);
  [DllImport("user32.dll", EntryPoint = "SendMessageW")] static extern IntPtr SendMessageNumber(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll", EntryPoint = "PostMessageW")] static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
  static string ClassOf(IntPtr h) { var b = new StringBuilder(160); GetClassName(h, b, b.Capacity); return b.ToString(); }
  public static IntPtr[] VisibleEnabledByClass(IntPtr parent, string wanted) {
    var found = new List<IntPtr>();
    EnumChildWindows(parent, (h, l) => { if (ClassOf(h) == wanted && IsWindowVisible(h) && IsWindowEnabled(h)) found.Add(h); return true; }, IntPtr.Zero);
    return found.ToArray();
  }
  public static string DescribeEdits(IntPtr parent) {
    var rows = new List<string>();
    EnumChildWindows(parent, (h, l) => { if (ClassOf(h) == "Edit") rows.Add("handle=0x" + h.ToInt64().ToString("X") + ",visible=" + IsWindowVisible(h) + ",enabled=" + IsWindowEnabled(h) + ",textLength=" + TextOf(h).Length); return true; }, IntPtr.Zero);
    return string.Join("; ", rows.ToArray());
  }
  public static string TextOf(IntPtr hWnd) {
    long raw = SendMessageNumber(hWnd, 0x000E, IntPtr.Zero, IntPtr.Zero).ToInt64();
    if (raw <= 0) return "";
    int n = raw > 32767 ? 32767 : (int)raw;
    var b = new StringBuilder(n + 2);
    SendMessageBuffer(hWnd, 0x000D, (IntPtr)(n + 1), b);
    return b.ToString();
  }
  public static bool SetText(IntPtr hWnd, string value) { return SendMessageText(hWnd, 0x000C, IntPtr.Zero, value) != IntPtr.Zero; }
  public static int ControlId(IntPtr hWnd) { return GetDlgCtrlID(hWnd); }
  public static bool Click(IntPtr hWnd) { return PostMessage(hWnd, 0x00F5, IntPtr.Zero, IntPtr.Zero); }
  public static bool Present(IntPtr hWnd) { return IsWindow(hWnd) && IsWindowVisible(hWnd); }
}
'@
  $AE = [System.Windows.Automation.AutomationElement]
  $TS = [System.Windows.Automation.TreeScope]
  $CT = [System.Windows.Automation.ControlType]
  $Bridge = [SkyOpenDialogNativeBridge]
  $request = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:SKY_FILE_DIALOG_REQUEST)) | ConvertFrom-Json
  $wantedPath = [string]$request.path
  $titles = @($request.dialogTitles | ForEach-Object { [string]$_ })
  $timeoutMs = [int]$request.timeoutMs
  $winCondition = New-Object System.Windows.Automation.AndCondition(
    (New-Object System.Windows.Automation.PropertyCondition($AE::ControlTypeProperty, $CT::Window)),
    (New-Object System.Windows.Automation.PropertyCondition($AE::ClassNameProperty, '#32770'))
  )
  $root = $AE::RootElement
  $deadline = [DateTime]::UtcNow.AddMilliseconds($timeoutMs)
  $found = @()
  while ($true) {
    $all = $root.FindAll($TS::Children, $winCondition)
    foreach ($candidate in $all) {
      try {
        if ($candidate.Current.IsOffscreen) { continue }
        $title = [string]$candidate.Current.Name
        if ($titles -notcontains $title) { continue }
        $pidValue = [int]$candidate.Current.ProcessId
        $processName = ''
        try { $processName = [string](Get-Process -Id $pidValue -ErrorAction Stop).ProcessName } catch {}
        $found += [pscustomobject]@{ Element = $candidate; Title = $title; ProcessId = $pidValue; ProcessName = $processName }
      } catch {}
    }
    if ($found.Count -gt 0) { break }
    if ([DateTime]::UtcNow -ge $deadline) { Reply ([ordered]@{ ok = $false; status = 'not_found'; code = 'DIALOG_NOT_FOUND'; message = 'No visible standard Open dialog with an approved title was found before the deadline'; dispatched = 0 }) }
    Start-Sleep -Milliseconds 120
  }
  if ($found.Count -gt 1) {
    $views = @($found | ForEach-Object { [ordered]@{ title = $_.Title; processId = $_.ProcessId; processName = $_.ProcessName } })
    Reply ([ordered]@{ ok = $false; status = 'ambiguous'; code = 'DIALOG_AMBIGUOUS'; message = 'More than one visible Open dialog matches the approved title'; dispatched = 0; candidates = $views })
  }
  $dialog = $found[0].Element
  $dialogHwnd = [IntPtr]$dialog.Current.NativeWindowHandle
  $filenames = @($Bridge::VisibleEnabledByClass($dialogHwnd, 'Edit'))
  if ($filenames.Count -ne 1) {
    $detail = $Bridge::DescribeEdits($dialogHwnd)
    Reply ([ordered]@{ ok = $false; status = 'unsupported'; code = 'FILENAME_EDIT_AMBIGUOUS'; message = "Expected exactly one visible enabled native Edit child; found $($filenames.Count). [$detail]"; dispatched = 0; dialogTitle = $found[0].Title; processId = $found[0].ProcessId; processName = $found[0].ProcessName })
  }
  $filenameHandle = $filenames[0]
  $wasSet = $Bridge::SetText($filenameHandle, $wantedPath)
  if (-not $wasSet) {
    Reply ([ordered]@{ ok = $false; status = 'failed'; code = 'WM_SETTEXT_FAILED'; message = 'The native filename control did not acknowledge WM_SETTEXT'; dispatched = 0; dialogTitle = $found[0].Title; processId = $found[0].ProcessId; processName = $found[0].ProcessName })
  }
  $dispatched = 1
  Start-Sleep -Milliseconds 180
  $actual = [string]$Bridge::TextOf($filenameHandle)
  if ($actual -cne $wantedPath) {
    Reply ([ordered]@{ ok = $false; status = 'failed'; code = 'FILENAME_MISMATCH'; message = 'The filename readback did not equal the requested canonical path'; dispatched = 1; mayHaveSideEffects = $true; dialogTitle = $found[0].Title; processId = $found[0].ProcessId; processName = $found[0].ProcessName })
  }
  $buttons = @($Bridge::VisibleEnabledByClass($dialogHwnd, 'Button'))
  $openCandidates = @($buttons | Where-Object { $Bridge::ControlId($_) -eq 1 })
  if ($openCandidates.Count -ne 1) {
    Reply ([ordered]@{ ok = $false; status = 'unsupported'; code = 'OPEN_BUTTON_UNAVAILABLE'; message = "Filename was verified but found $($openCandidates.Count) enabled buttons with standard ID 1; no key was sent"; dispatched = 1; mayHaveSideEffects = $true; dialogTitle = $found[0].Title; processId = $found[0].ProcessId; processName = $found[0].ProcessName })
  }
  $openButton = $openCandidates[0]
  $posted = $Bridge::Click($openButton)
  if (-not $posted) {
    Reply ([ordered]@{ ok = $false; status = 'failed'; code = 'CLICK_NOT_POSTED'; message = 'Filename was verified but the native Open button did not accept BM_CLICK'; dispatched = 1; mayHaveSideEffects = $true; dialogTitle = $found[0].Title; processId = $found[0].ProcessId; processName = $found[0].ProcessName })
  }
  $invoked = $true
  $dispatched = 2
  $closeDeadline = [DateTime]::UtcNow.AddMilliseconds([Math]::Min($timeoutMs, 3000))
  $closed = $false
  while ([DateTime]::UtcNow -lt $closeDeadline) {
    Start-Sleep -Milliseconds 90
    if (-not $Bridge::Present($dialogHwnd)) { $closed = $true; break }
  }
  Reply ([ordered]@{ ok = $true; status = 'submitted'; dialogTitle = $found[0].Title; processId = $found[0].ProcessId; processName = $found[0].ProcessName; filenameVerified = $true; invoked = $true; dialogClosed = $closed })
} catch {
  $message = [string]$_.Exception.Message
  if ($message.Length -gt 500) { $message = $message.Substring(0, 500) }
  Reply ([ordered]@{ ok = $false; status = 'failed'; code = 'NATIVE_BRIDGE_ERROR'; message = $message; dispatched = $dispatched; mayHaveSideEffects = ($invoked -or $dispatched -gt 0) })
}
`.trim()

interface SpawnResult { readonly stdout: string; readonly stderr: string; readonly timedOut: boolean; readonly code: number | null }
type SpawnLike = (script: string, requestBase64: string, timeoutMs: number) => Promise<SpawnResult>

function defaultSpawn(script: string, requestBase64: string, timeoutMs: number): Promise<SpawnResult> {
  return new Promise((resolve, reject) => {
    const encoded = Buffer.from(script, 'utf16le').toString('base64')
    const childEnv: NodeJS.ProcessEnv = { ...process.env, SKY_FILE_DIALOG_REQUEST: requestBase64 }
    // Inherited compiler variables (for example an unrelated GTK LIB path) make
    // Windows PowerShell's Add-Type emit warnings; the tiny bridge needs no SDK.
    delete childEnv.LIB
    delete childEnv.INCLUDE
    delete childEnv.LIBPATH
    const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', encoded], {
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let size = 0
    let timedOut = false
    const maxBytes = 64 * 1024
    const timer = setTimeout(() => { timedOut = true; child.kill() }, timeoutMs + 4_000)
    child.stdout.on('data', (chunk: Buffer) => { size += chunk.length; if (size <= maxBytes) stdout.push(chunk); else child.kill() })
    child.stderr.on('data', (chunk: Buffer) => { if (size <= maxBytes) stderr.push(chunk) })
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('close', code => {
      clearTimeout(timer)
      resolve({ stdout: Buffer.concat(stdout).toString('utf8').trim(), stderr: Buffer.concat(stderr).toString('utf8').trim().slice(0, 1_000), timedOut, code })
    })
  })
}

function validateRaw(value: unknown): NativeDialogRaw {
  if (!isRecord(value) || typeof value.ok !== 'boolean' || typeof value.status !== 'string') throw new Error('UIA returned a malformed response')
  if (value.ok) {
    if (value.status !== 'submitted' || value.filenameVerified !== true || value.invoked !== true
      || typeof value.dialogTitle !== 'string' || !Number.isInteger(value.processId)) throw new Error('UIA success response is missing verification evidence')
    return value as unknown as NativeDialogRawSuccess
  }
  if (!['not_found', 'ambiguous', 'unsupported', 'failed', 'timeout'].includes(value.status)
    || typeof value.code !== 'string' || typeof value.message !== 'string') throw new Error('UIA failure response is malformed')
  return value as unknown as NativeDialogRawFailure
}

export function createWindowsUiaFileDialogExecutor(spawnImpl: SpawnLike = defaultSpawn): SkyFileDialogExecutor {
  return {
    async choose(request) {
      const payload = Buffer.from(JSON.stringify({ path: request.path, dialogTitles: request.dialogTitles, timeoutMs: request.timeoutMs }), 'utf8').toString('base64')
      let raw: SpawnResult
      try { raw = await spawnImpl(WINDOWS_UIA_OPEN_DIALOG_SCRIPT, payload, request.timeoutMs) }
      catch (error) {
        return { ok: false, status: 'unsupported', code: 'UIA_PROCESS_START_FAILED', message: error instanceof Error ? error.message : String(error), dispatched: 0 }
      }
      if (raw.timedOut) return { ok: false, status: 'timeout', code: 'UIA_HELPER_TIMEOUT', message: 'The Windows UI Automation helper exceeded its bounded deadline', dispatched: 0 }
      if (raw.code !== 0) return { ok: false, status: 'failed', code: 'UIA_HELPER_EXIT', message: raw.stderr || raw.stdout || `PowerShell exited with code ${String(raw.code)}`, dispatched: 0 }
      const lines = raw.stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
      const last = lines.at(-1)
      if (!last) return { ok: false, status: 'failed', code: 'UIA_EMPTY_RESPONSE', message: raw.stderr || 'The Windows UI Automation helper returned no JSON', dispatched: 0 }
      try { return validateRaw(JSON.parse(last)) }
      catch (error) { return { ok: false, status: 'failed', code: 'UIA_PROTOCOL_ERROR', message: error instanceof Error ? error.message : String(error), dispatched: 0 } }
    },
  }
}

/**
 * Execute the typed choose operation. Pure boundary apart from the injected
 * executor, so unit tests can verify the full receipt contract without UIA.
 */
export async function executeSkyFileDialog(
  input: unknown,
  deps: { readonly executor?: SkyFileDialogExecutor; readonly platform?: NodeJS.Platform } = {},
): Promise<SkyFileDialogReceipt> {
  const started = performance.now()
  if (deps.platform !== undefined && deps.platform !== 'win32') {
    return failure('unsupported', 'UNSUPPORTED_PLATFORM', 'sky_file_dialog currently targets Windows UI Automation only', started)
  }
  let request: CompiledChooseFile
  try { request = compileChooseFile(input, deps.platform === undefined ? {} : { platform: deps.platform }) }
  catch (error) {
    const text = error instanceof Error ? error.message : String(error)
    const [code, ...rest] = text.split(':')
    const status = code === 'UNSUPPORTED_PLATFORM' ? 'unsupported' : code === 'FILE_NOT_FOUND' ? 'not_found' : 'invalid'
    return failure(status, code || 'INVALID_ARGUMENT', rest.join(':').trim() || text, started)
  }
  const executor = deps.executor ?? createWindowsUiaFileDialogExecutor()
  let raw: NativeDialogRaw
  try { raw = await executor.choose(request) }
  catch (error) {
    return failure('failed', 'EXECUTOR_THREW', error instanceof Error ? error.message : String(error), started)
  }
  if (!isRecord(raw) || typeof raw.ok !== 'boolean') return failure('failed', 'UIA_PROTOCOL_ERROR', 'Executor returned a malformed response', started)
  if (!raw.ok) {
    const status = raw.status === 'not_found' || raw.status === 'ambiguous' || raw.status === 'unsupported' ? raw.status : 'failed'
    return failure(status, typeof raw.code === 'string' ? raw.code : 'UIA_FAILED', typeof raw.message === 'string' ? raw.message : 'Native dialog operation failed', started, Number.isInteger(raw.dispatched) ? raw.dispatched as number : 0, {
      ...(Array.isArray(raw.candidates) ? { candidates: raw.candidates.slice(0, 8) } : {}),
      ...(typeof raw.mayHaveSideEffects === 'boolean' ? { mayHaveSideEffects: raw.mayHaveSideEffects } : {}),
    })
  }
  if ((raw as NativeDialogRawSuccess).status !== 'submitted' || (raw as NativeDialogRawSuccess).filenameVerified !== true) {
    return failure('unconfirmed', 'UIA_UNVERIFIED_RESPONSE', 'Native dialog helper did not provide verified filename evidence', started)
  }
  const info = statSync(request.path)
  const success = raw as NativeDialogRawSuccess
  if (success.dialogClosed !== true) {
    return failure('unconfirmed', 'DIALOG_STILL_OPEN', 'Filename was written and verified, and Open was invoked, but the dialog did not close before the deadline; re-observe the browser before any retry', started, 2, { mayHaveSideEffects: true })
  }
  return {
    ok: true,
    version: SKY_FILE_DIALOG_TOOL_VERSION,
    status: 'selected',
    fileName: basename(request.path),
    sizeBytes: info.size,
    dialog: {
      title: success.dialogTitle,
      processId: success.processId,
      ...(success.processName ? { processName: success.processName } : {}),
    },
    verified: { filenameBeforeInvoke: true, dialogClosed: true },
    metrics: { durationMs: Math.max(0, Math.round(performance.now() - started)) },
  }
}

const DESCRIPTION = 'Skydive typed adapter for choosing ONE existing local file in an already-open standard Windows native Open dialog (#32770), typically after an upload button opened the system file picker. Use only when that dialog is visibly blocking a browser/web upload; pass the canonical absolute file path from the user or project. It discovers the dialog with UI Automation, requires exactly one visible enabled native Edit HWND, writes the filename with WM_SETTEXT, reads it back with WM_GETTEXT, posts BM_CLICK only to the single standard Open button (control ID 1), and verifies the dialog closed. It never types keys, clicks coordinates, pastes clipboard, selects directories, handles secrets/passwords, or clicks arbitrary buttons. If status is not selected, or candidates are ambiguous, do not retry blindly: re-observe the desktop with official CUA. After selected, continue with official CUA / sky_batch for the web form and verify upload completed before publishing.'

/** Create the model-visible typed tool. Registration is opt-in/canary. */
export function createSkyFileDialogTool(deps: { readonly executor?: SkyFileDialogExecutor } = {}): ToolDefinition {
  const tool = defineTool({
    name: SKY_FILE_DIALOG_TOOL_NAME,
    description: DESCRIPTION,
    parameters: {
      op: { type: 'string', const: 'choose', required: true, description: 'Only choose is supported.' },
      path: { type: 'string', required: true, description: 'Canonical absolute path of one existing, non-empty local regular file to select.' },
      dialogTitle: { type: 'string', description: 'Optional exact visible title of the one matching dialog. Defaults to 打开 or Open.' },
      timeoutMs: { type: 'integer', description: 'Bounded wait for the dialog and its close acknowledgement, 1000..15000 ms; default 8000.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          version: { type: 'integer', const: 1, required: true },
          status: { type: 'string', required: true, enum: ['selected', 'unavailable', 'invalid', 'not_found', 'ambiguous', 'unsupported', 'failed', 'unconfirmed'] },
          code: { type: 'string' },
          message: { type: 'string' },
          fileName: { type: 'string' },
          sizeBytes: { type: 'integer' },
          dispatched: { type: 'integer' },
          mayHaveSideEffects: { type: 'boolean' },
          dialog: { type: 'object', additionalProperties: false, properties: { title: { type: 'string', required: true }, processId: { type: 'integer', required: true }, processName: { type: 'string' } } },
          verified: { type: 'object', additionalProperties: false, properties: { filenameBeforeInvoke: { type: 'boolean', required: true }, dialogClosed: { type: 'boolean', required: true } } },
          candidates: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { title: { type: 'string' }, processId: { type: 'integer' }, processName: { type: 'string' } } } },
          metrics: { type: 'object', required: true, additionalProperties: false, properties: { durationMs: { type: 'number', required: true } } },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    timeoutMs: 20_000,
    isConcurrencySafe: () => false,
    presentCall: args => ({ card: 'generic', title: 'Sky file dialog', kind: 'execute', rawInput: args }),
    async execute(args) {
      return await executeSkyFileDialog(args, deps) as never
    },
  })
  // defineTool compiles an open implicit parameter root. Project a closed root
  // to the model, like sky_batch does; execute still uses defineTool validation.
  return {
    ...tool,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        op: { type: 'string', const: 'choose' },
        path: { type: 'string' },
        dialogTitle: { type: 'string' },
        timeoutMs: { type: 'integer', minimum: 1000, maximum: 15000 },
      },
      required: ['op', 'path'],
    } as Record<string, unknown>,
  }
}

/** Cordis entry: only registers when explicitly enabled by config/env. */
export function apply(ctx: Context, config: SkyFileDialogConfig = {}): void {
  if (!resolveSkyFileDialogEnabled(config)) return
  ctx.tools.register(createSkyFileDialogTool())
}
