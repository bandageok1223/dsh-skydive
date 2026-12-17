import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

const here = fileURLToPath(new URL('.', import.meta.url))
const source = (relative: string): string => readFileSync(join(here, relative), 'utf8').replaceAll('\r\n', '\n')

describe('composer hint and lasso lifecycle', () => {
  it('keeps the empty hint on one unclipped line with or without an attachment chip', () => {
    const css = source('../assets/skydive-bar.css')
    const shell = source('../assets/shell.js')
    assert.match(css, /#prompt\.prompt-empty \{\s+white-space: nowrap;\s+overflow: hidden;\s+text-overflow: ellipsis;/s)
    assert.match(shell, /if \(empty && !promptComposing && prompt\.childNodes\.length > 0\) prompt\.replaceChildren\(\)/)
    assert.match(shell, /if \(empty && !promptComposing\) \{\s+prompt\.scrollTop = 0\s+prompt\.scrollLeft = 0\s+\}/s)
    assert.match(shell, /function clearPrompt\(\) \{\s+prompt\.replaceChildren\(\)\s+prompt\.scrollTop = 0\s+prompt\.scrollLeft = 0/s)
    assert.match(shell, /replace\(\/\[\\u200b\\ufeff\]\/g, ''\)/, 'zero-width IME residue counts as empty')
    assert.match(shell, /prompt\.addEventListener\('compositionstart', \(\) => \{ promptComposing = true \}\)/)
    const hints = [...shell.matchAll(/circleHint: '([^']+)'/g)].map((match) => match[1])
    assert.equal(hints.length, 2)
    assert.ok(hints[0] !== undefined && hints[0].length <= 14, 'zh hint stays shorter than the narrowed prompt field')
    assert.ok(hints[1] !== undefined && hints[1].length <= 28, 'en hint stays shorter than the narrowed prompt field')
  })

  it('clears only the matching screenshot chip when the host consumes or drops it', () => {
    const shell = source('../assets/shell.js')
    const preload = source('../preload.cjs')
    const lasso = source('../src/lasso.ts')
    assert.match(preload, /onLassoClear\(callback\) \{\s+ipcRenderer\.on\('skydive:lasso-clear', \(_event, selectionId\) => callback\(selectionId\)\)/s)
    assert.match(lasso, /if \(record\.type === 'lasso-clear'\) \{\s+const id = \(record as \{ id\?: unknown \}\)\.id\s+if \(typeof id === 'string' && id !== ''\) deps\.sendToBall\('skydive:lasso-clear', id\)/s)
    assert.match(shell, /api\.onLassoClear\?\.\(\(selectionId\) => \{[\s\S]{0,600}attachedLasso\?\.selectionId === selectionId[\s\S]{0,120}clearLassoChip\(false\)/s)
  })

  it('renders the durable user screenshot in chat history and falls back to the original if the thumbnail fails', () => {
    const shell = source('../assets/shell.js')
    assert.match(shell, /shot\.className = 'user-shot'/)
    assert.match(shell, /syncUserImage\(node, block\.image\)/)
    assert.match(shell, /let src = await api\.loadImage\?\.\(image, true\)[\s\S]{0,320}src = await api\.loadImage\(image, false\)/)
  })
})
