#!/usr/bin/env node
/**
 * Launch the visual harness with the Electron runtime already installed for
 * dsh-skydive. Usage (repo root):
 *   node tools/visual-harness/run.mjs [outDir]
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..', '..')
const candidates = [
  process.env.SKYDIVE_ELECTRON,
  join(process.env.USERPROFILE || '', '.dsh', 'dsh-skydive', 'electron-runtime', 'electron.exe'),
  join(process.env.USERPROFILE || '', '.dsh', 'dsh-skydive', 'electron-runtime', 'electron'),
  'electron',
].filter(Boolean)
const electron = candidates.find((p) => p === 'electron' || existsSync(p))
if (!electron) {
  console.error('No Electron runtime found; set SKYDIVE_ELECTRON to electron(.exe).')
  process.exit(2)
}
const outDir = process.argv[2] ? resolve(process.argv[2]) : join(here, 'out')
const main = join(here, 'main.cjs')
console.log(`[visual-harness] electron: ${electron}`)
console.log(`[visual-harness] output:   ${outDir}`)
const env = { ...process.env, VISUAL_OUT_DIR: outDir }
delete env.ELECTRON_RUN_AS_NODE
const child = spawn(electron, [main], { cwd: repoRoot, env, stdio: 'inherit' })
child.on('exit', (code, signal) => {
  console.log(`[visual-harness] exit code=${code} signal=${signal ?? ''}`)
  process.exit(code ?? 1)
})
child.on('error', (error) => {
  console.error('[visual-harness] failed to start Electron:', error.message)
  process.exit(2)
})
