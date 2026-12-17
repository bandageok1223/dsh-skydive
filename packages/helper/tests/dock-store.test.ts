import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DOCK_STORE_NAME, readStoredDock, writeStoredDock } from '../src/dock-store.ts'

const root = mkdtempSync(join(tmpdir(), 'skydive-dock-store-'))
after(() => rmSync(root, { recursive: true, force: true }))

function fresh(name: string): string {
  const dir = join(root, name)
  mkdirSync(dir, { recursive: true })
  return join(dir, DOCK_STORE_NAME)
}

describe('widget dock persistence', () => {
  it('uses a tiny per-profile presentation file name', () => {
    assert.equal(DOCK_STORE_NAME, 'widget-dock.json')
  })

  it('falls back to top-center when the file is missing, corrupt, non-object or has an unknown dock', () => {
    const dir = join(root, 'missing')
    mkdirSync(dir, { recursive: true })
    assert.equal(readStoredDock(join(dir, DOCK_STORE_NAME)), 'center')
    const file = fresh('invalid')
    for (const content of ['', 'not json', '{', 'null', '42', '"left"', '[]', '{}', '{"dock":"middle"}', '{"dock":42}', '{"dock":null}']) {
      writeFileSync(file, content)
      assert.equal(readStoredDock(file), 'center', JSON.stringify(content))
    }
    writeFileSync(file, JSON.stringify({ dock: 'left', extra: true }))
    assert.equal(readStoredDock(file), 'left')
  })

  it('writes a normalized JSON dock atomically, creating the parent directory and replacing old state', () => {
    const file = join(root, 'nested', 'profile', DOCK_STORE_NAME)
    writeStoredDock(file, 'left')
    assert.equal(existsSync(file), true)
    assert.equal(readFileSync(file, 'utf8'), '{"dock":"left"}\n')
    assert.equal(readStoredDock(file), 'left')
    writeStoredDock(file, 'right')
    assert.equal(readFileSync(file, 'utf8'), '{"dock":"right"}\n')
    assert.equal(readStoredDock(file), 'right')
    writeStoredDock(file, 'center')
    assert.equal(readStoredDock(file), 'center')
    // No temporary files are left behind next to the store.
    assert.deepEqual(readdirSync(join(root, 'nested', 'profile')), [DOCK_STORE_NAME])
    // The value is normalized defensively even if an untyped caller passes garbage.
    writeStoredDock(file, 'elsewhere' as never)
    assert.equal(readFileSync(file, 'utf8'), '{"dock":"center"}\n')
  })

  it('stays best-effort when the destination cannot be written', () => {
    // A directory where the store file should be makes rename fail; persistence must not throw.
    const dirPath = join(root, 'blocked', DOCK_STORE_NAME)
    mkdirSync(dirPath, { recursive: true })
    assert.doesNotThrow(() => writeStoredDock(dirPath, 'right'))
    assert.equal(readStoredDock(dirPath), 'center')
  })
})
