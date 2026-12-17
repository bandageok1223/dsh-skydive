/**
 * Tiny, failure-tolerant persistence for the top bar's horizontal dock. The dock
 * is a presentation preference (left / center / right) kept beside the helper's
 * runtime files so a restart restores the corner the user chose.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync, unlinkSync } from 'node:fs'
import { dirname } from 'node:path'
import { normalizeDock, type DockSide } from './geometry.ts'

export const DOCK_STORE_NAME = 'widget-dock.json'

export function readStoredDock(file: string): DockSide {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (parsed !== null && typeof parsed === 'object') {
      return normalizeDock((parsed as { dock?: unknown }).dock)
    }
  } catch {
    // Missing or corrupt presentation state simply falls back to top-center.
  }
  return 'center'
}

export function writeStoredDock(file: string, dock: DockSide): void {
  const tmp = `${file}.${process.pid}.tmp`
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(tmp, `${JSON.stringify({ dock: normalizeDock(dock) })}\n`, 'utf8')
    renameSync(tmp, file)
  } catch {
    try { unlinkSync(tmp) } catch { /* nothing to clean */ }
  }
}
