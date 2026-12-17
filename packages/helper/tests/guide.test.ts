import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
// @ts-expect-error - plain browser ESM module without type declarations
import { guidePoint, guideRadius, renderAnnotation } from '../assets/guide-render.js'

const here = fileURLToPath(new URL('.', import.meta.url))
const source = (relative: string): string => readFileSync(join(here, relative), 'utf8').replaceAll('\r\n', '\n')

class FakeNode {
  tagName: string
  children: FakeNode[] = []
  attributes: Record<string, string> = {}
  style: Record<string, string> = {}
  textContent = ''
  className = ''
  offsetWidth = 0
  offsetHeight = 0
  ownerDocument: unknown
  constructor(tag: string, ownerDocument: unknown) {
    this.tagName = tag
    this.ownerDocument = ownerDocument
  }
  appendChild(child: FakeNode) { this.children.push(child); return child }
  append(...nodes: FakeNode[]) { for (const node of nodes) this.appendChild(node) }
  replaceChildren(...nodes: FakeNode[]) { this.children = nodes }
  setAttribute(key: string, value: string) { this.attributes[key] = value }
  get childElementCount() { return this.children.length }
}

function layers() {
  const doc = {
    createElementNS: (_ns: string, tag: string) => new FakeNode(tag, doc),
    createElement: (tag: string) => new FakeNode(tag, doc),
  }
  return { shapeLayer: new FakeNode('g', doc), labels: new FakeNode('div', doc) }
}

describe('guide annotation renderer', () => {
  it('maps 0–1000 ratios onto work-area pixels and clamps out-of-range values', () => {
    assert.equal(guidePoint(500, 1920), 960)
    assert.equal(guidePoint(1000, 1440), 1440)
    assert.equal(guidePoint(0, 1080), 0)
    assert.equal(guidePoint(-50, 1000), 0)
    assert.equal(guidePoint(2000, 1000), 1000)
    assert.equal(guidePoint(undefined, 1000), 0)
    assert.equal(guideRadius(60, 1920, 1080), 64.8)
    assert.equal(guideRadius(60, 1000, 1440), 60)
    assert.equal(guideRadius(-10, 1000, 1000), 0)
  })

  it('renders circle, rect, arrow and label items, skipping invalid ones', () => {
    const view = layers()
    const result = renderAnnotation([
      { kind: 'circle', x: 500, y: 300, radius: 60, label: '点这里' },
      { kind: 'rect', x: 100, y: 120, w: 300, h: 80 },
      { kind: 'arrow', fromX: 300, fromY: 400, toX: 500, toY: 300 },
      { kind: 'label', x: 500, y: 300, text: '先打开设置' },
      { kind: 'unknown' },
      null,
      { kind: 'arrow', fromX: 10, fromY: 10, toX: 10, toY: 10 },
      { kind: 'label', x: 10, y: 10, text: '   ' },
    ], 1920, 1080, view)
    assert.equal(result.count, 4)

    const [circle, rect, line] = view.shapeLayer.children
    assert.equal(circle?.tagName, 'circle')
    assert.equal(circle?.attributes.cx, '960')
    assert.equal(circle?.attributes.cy, '324')
    assert.equal(circle?.attributes.r, '64.8')
    assert.equal(circle?.attributes.class, 'guide-shape')
    assert.equal(rect?.tagName, 'rect')
    assert.equal(rect?.attributes.x, '192')
    assert.equal(rect?.attributes.y, '129.6')
    assert.equal(rect?.attributes.width, '576')
    assert.equal(rect?.attributes.height, '86.4')
    assert.equal(rect?.attributes.rx, '12')
    assert.equal(line?.tagName, 'line')
    assert.equal(line?.attributes.x1, '576')
    assert.equal(line?.attributes.y2, '324')
    assert.equal(line?.attributes['marker-end'], 'url(#guide-arrow-head)')
    assert.equal(line?.attributes.class, 'guide-arrow')

    // Labels: circle label + label item (rect/arrow have none).
    assert.equal(view.labels.children.length, 2)
    assert.equal(view.labels.children[0]?.textContent, '点这里')
    assert.equal(view.labels.children[0]?.className, 'guide-label')
    assert.equal(view.labels.children[1]?.textContent, '先打开设置')
    // Labels stay inside the viewport once measured.
    for (const label of view.labels.children) {
      assert.match(label.style.left ?? '', /px$/)
      assert.match(label.style.top ?? '', /px$/)
    }
  })

  it('returns zero for empty or malformed payloads so the layer clears', () => {
    const view = layers()
    assert.equal(renderAnnotation([], 1920, 1080, view).count, 0)
    assert.equal(renderAnnotation(null, 1920, 1080, view).count, 0)
    assert.equal(renderAnnotation([{ kind: 'circle', x: 1, y: 1, radius: 10 }], 0, 0, view).count, 0)
  })

  it('caps the item count so a huge payload cannot stall the transparent layer', () => {
    const view = layers()
    const many = Array.from({ length: 200 }, (_, index) => ({ kind: 'label', x: index, y: index, text: `l${index}` }))
    const result = renderAnnotation(many, 1920, 1080, view)
    assert.equal(result.count, 64)
    assert.equal(view.labels.children.length, 64)
  })
})

describe('guide layer wiring and assets', () => {
  const guide = source('../assets/guide.js')
  const main = source('../src/main.ts')
  const overlays = source('../src/overlays.ts')
  const css = source('../assets/guide.css')
  const html = source('../assets/guide.html')

  it('shows a payload, fades after durationMs, and clears on annotation-clear', () => {
    assert.match(guide, /api\.onAnnotation\(\(payload\) => \{ show\(payload\) \}\)/)
    assert.match(guide, /api\.onClear\(\(\) => \{ clear\(\) \}\)/)
    assert.match(guide, /const DEFAULT_DURATION_MS = 5000/)
    assert.match(guide, /const MAX_DURATION_MS = 60000/)
    assert.match(guide, /const MIN_DURATION_MS = 500/)
    assert.match(guide, /durationTimer = setTimeout\(\(\) => \{[\s\S]*?stage\.classList\.add\('leaving'\)/)
    assert.match(guide, /stage\.classList\.remove\('visible', 'leaving'\)/)
    assert.match(css, /#stage\.visible \{\s+opacity: 1;/)
    assert.match(css, /#stage\.leaving \{\s+opacity: 0;/)
    assert.match(css, /stroke-width: 2\.5;/)
    assert.match(css, /drop-shadow\(0 0 4px var\(--guide-glow\)\)/)
    assert.match(css, /background: rgba\(11, 14, 23, 0\.9\)/)
    // The page never uses innerHTML for host text.
    assert.equal(guide.includes('innerHTML'), false)
    assert.equal(source('../assets/guide-render.js').includes('innerHTML'), false)
  })

  it('opens a full-screen click-through guide window on the primary work area', () => {
    assert.match(overlays, /function openGuide\(\): BrowserWindow/)
    assert.match(overlays, /created\.setIgnoreMouseEvents\(true, \{ forward: true \}\)/)
    assert.match(overlays, /focusable: false/)
    assert.match(overlays, /assets\/guide-preload\.cjs/)
    assert.match(overlays, /created\.setContentProtection\(true\)/)
    assert.match(overlays, /if \(record\.type === 'annotation'\) \{\s+showAnnotation\(record\)/)
    assert.match(overlays, /if \(record\.type === 'annotation-clear'\) \{\s+clearAnnotation\(\)/)
    assert.match(overlays, /const work = primaryWorkArea\(\)\n\s+guide\.setBounds\(\{ x: work\.x, y: work\.y, width: work\.width, height: work\.height \}\)/)
    assert.match(overlays, /guide\.webContents\.send\('guide:annotation', payload\)/)
    assert.match(overlays, /guide\.webContents\.send\('guide:clear'\)/)
    assert.match(overlays, /let display: OverlayDisplay = \{ annotationDurationMs: 5000, observationFrameEnabled: true \}/)
    assert.match(overlays, /Math\.min\(60000, Math\.max\(500, Math\.round\(record\.durationMs\)\)\)/)
    assert.match(overlays, /chromeWindows\(\)[\s\S]{0,200}return \[toolbar, frame, guide, circle\.window\(\), \.\.\.lasso\.chromeWindows\(\)\]/)
  })

  it('mirrors chrome settings and reports annotation-clear on stop', () => {
    assert.match(main, /if \(record\.type === 'chrome'\) \{[\s\S]{0,600}?overlays\?\.setDisplay\(\{[\s\S]{0,200}?annotationDurationMs: chrome\.annotationDurationMs,[\s\S]{0,120}?observationFrameEnabled: chrome\.observationFrameEnabled/)
    assert.match(main, /indicatorSize: normalizeIndicatorSize\(record\.indicatorSize\)/)
    assert.match(main, /annotationDurationMs: normalizeAnnotationDurationMs\(record\.annotationDurationMs\)/)
    assert.match(main, /observationFrameEnabled: record\.observationFrameEnabled !== false/)
    assert.match(main, /ipcMain\.on\('skydive:stop'[\s\S]{0,500}?const cleared = overlays\?\.clearAnnotation\(\) === true\n\s+overlays\?\.markStoppedFrame\(\)\n\s+write\(\{ type: 'stop' \}\)\n\s+if \(cleared\) write\(\{ type: 'annotation-clear' \}\)/)
    assert.match(main, /ipcMain\.on\('skydive:annotation-clear'[\s\S]{0,200}?if \(overlays\?\.clearAnnotation\(\) === true\) write\(\{ type: 'annotation-clear' \}\)/)
    assert.match(main, /overlays\?\.deliver\(message\)\) return/)
  })

  it('ships the guide markup with a strict CSP and an arrow marker', () => {
    assert.match(html, /Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'"/)
    assert.match(html, /id="guide-arrow-head"/)
    assert.match(html, /id="shape-layer"/)
    assert.match(html, /<script type="module" src="guide\.js"><\/script>/)
  })
})

describe('observation frame glacier-light styling', () => {
  const css = source('../assets/observation-frame.css')
  const html = source('../assets/observation-frame.html')
  const overlays = source('../src/overlays.ts')

  it('draws a tight 3px blue/icy gradient line, a 1px luminous core and a 2.6s flow', () => {
    assert.match(css, /--frame-line: 3px;/)
    assert.match(css, /--frame-radius: 14px;/)
    assert.match(css, /--frame-flow-duration: 2\.6s;/)
    assert.match(css, /--frame-breathe-duration: 2\.9s;/)
    assert.match(css, /background: linear-gradient\(108deg,\s+#3F63F5 0%, #4D6BFE 9%, #5E8FFF 17%, #9BD9FF 25%,/)
    assert.match(css, /#E6F8FF 32%, #FFFFFF 36%, #A6F3FF 40%, #6BA8FF 48%,/)
    assert.match(css, /#4D6BFE 59%, #4A8BFF 68%, #70DFFF 79%, #BDEFFF 86%,/)
    assert.match(css, /#EAFBFF 90%, #8CB5FF 94%, #4D6BFE 100%\);/)
    assert.match(css, /background-size: 300% 100%;/)
    // #ring fills #glow (which sits 4px outside the window) and paints only its
    // outermost 3px via padding+exclusion mask: visible line spans 1..4px outside.
    assert.match(css, /#ring \{\s+inset: 0;\s+padding: var\(--frame-line\);/)
    assert.match(css, /animation: sk-frame-flow var\(--frame-flow-duration\) linear infinite;/)
    assert.match(css, /@keyframes sk-frame-flow \{\s+from \{ background-position: 0% 50%; \}\s+to \{ background-position: 150% 50%; \}\s+\}/)
    assert.match(css, /#ring-core \{\s+inset: 2px;\s+padding: 1px;\s+border-radius: calc\(var\(--frame-radius\) - 2px\);/)
    assert.match(css, /rgba\(255, 255, 255, 0\.96\) 32%/)
    assert.match(css, /animation: sk-frame-core-flow var\(--frame-flow-duration\) linear infinite;/)
    assert.match(html, /<div id="ring-core"><\/div>/)
  })

  it('keeps the transparent halo and per-edge placement variables for clipping', () => {
    assert.match(css, /top: var\(--glow-top, 28px\);\s+right: var\(--glow-right, 28px\);\s+bottom: var\(--glow-bottom, 28px\);\s+left: var\(--glow-left, 28px\);/)
    assert.match(css, /drop-shadow\(0 0 1\.5px rgba\(226, 246, 255, 0\.82\)\)/)
    assert.match(css, /drop-shadow\(0 0 5px rgba\(111, 182, 255, 0\.56\)\)/)
    assert.match(css, /drop-shadow\(0 0 11px rgba\(77, 107, 254, 0\.42\)\)/)
    assert.match(css, /drop-shadow\(0 0 21px rgba\(65, 170, 255, 0\.24\)\)/)
    assert.match(css, /animation: sk-frame-breathe var\(--frame-breathe-duration\) ease-in-out infinite;/)
    // Breathing only animates opacity + bloom; the ring box never transforms.
    const breathe = css.slice(css.indexOf('@keyframes sk-frame-breathe'), css.indexOf('@keyframes sk-frame-glint'))
    assert.equal(breathe.includes('transform:'), false)
    // Ring box is the same box as #glow, with no old floating inset.
    assert.match(css, /#glow \{[\s\S]{0,500}?pointer-events: none;/)
    assert.match(css, /body \{\s+position: relative;\s+\}/)
    assert.match(html, /<body>/)
  })

  it('adds four staggered corner glints on the ring', () => {
    assert.equal((html.match(/class="frame-glint /g) || []).length, 4)
    assert.match(css, /\.frame-glint \{\s+position: absolute;\s+width: 7px;\s+height: 7px;\s+border-radius: 50%;\s+pointer-events: none;/)
    assert.match(css, /background: radial-gradient\(circle,\s+#FFFFFF 0%, rgba\(255, 255, 255, 0\.98\) 18%,/)
    assert.match(css, /animation: sk-frame-glint 2\.9s ease-in-out infinite;/)
    for (const corner of ['tl', 'tr', 'br', 'bl']) {
      assert.match(css, new RegExp(`\\.glint-${corner} \\{[^}]*animation-delay: -[0-9.]+s;`))
    }
  })

  it('ships the lighter frosted top-left label and an 8px breathing top-right beacon', () => {
    assert.match(html, /id="frame-label">DeepSeek 正在操作<\/span>/)
    assert.match(html, /id="frame-label-dot"/)
    assert.match(html, /id="frame-state"/)
    assert.match(css, /background: linear-gradient\(180deg, rgba\(31, 47, 86, 0\.68\), rgba\(14, 26, 52, 0\.62\)\);/)
    assert.match(css, /color: #F4F8FF;\s+font-size: 11px;\s+font-weight: 500;/)
    assert.match(css, /-webkit-backdrop-filter: blur\(18px\) saturate\(1\.45\);\s+backdrop-filter: blur\(18px\) saturate\(1\.45\);/)
    // The label sits above the ring, inset 8px from the left edge so it clears title-bar buttons.
    assert.match(css, /#frame-label-wrap \{\s+position: absolute;\s+top: 2px;\s+left: calc\(var\(--glow-left, 28px\) \+ var\(--stroke-left, 4px\) \+ 8px\);/)
    assert.match(css, /height: 22px;/)
    assert.match(css, /#frame-state \{[\s\S]{0,420}?top: max\(5px, calc\(var\(--glow-top, 28px\) - 19px\)\);/)
    assert.match(css, /right: max\(12px, calc\(var\(--glow-right, 28px\) \+ 2px\)\);\s+z-index: 2;\s+width: 8px;\s+height: 8px;/)
    assert.match(css, /animation: sk-frame-dot 2\.2s ease-in-out infinite;/)
  })

  it('turns the whole frame static red with dimmed glow when stopped', () => {
    const stopped = css.slice(css.indexOf('/* Stop requested:'))
    assert.match(stopped, /html\[data-stopped="true"\] #glow \{\s+animation: none;\s+opacity: 0\.86;/)
    assert.match(stopped, /drop-shadow\(0 0 4px rgba\(255, 90, 95, 0\.34\)\)/)
    assert.match(stopped, /html\[data-stopped="true"\] #ring \{\s+animation: none;\s+opacity: 0\.82;\s+background: linear-gradient\(108deg,/)
    assert.match(stopped, /#D8434C 0%, #FF5A5F 16%, #FF7D82 32%, #FFB4B8 43%,/)
    assert.match(stopped, /html\[data-stopped="true"\] #ring-core \{\s+animation: none;\s+opacity: 0\.5;/)
    assert.match(stopped, /html\[data-stopped="true"\] \.frame-glint \{\s+animation: none;\s+opacity: 0\.4;/)
    assert.match(stopped, /html\[data-stopped="true"\] #frame-label-dot \{\s+background-color: #FF5A5F;/)
    assert.match(stopped, /html\[data-stopped="true"\] #frame-state \{\s+background-color: #FF5A5F;/)
    assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s+#glow,\s+#ring,\s+#ring-core,\s+\.frame-glint,\s+#frame-label-dot,\s+#frame-state \{\s+animation: none;/)
  })

  it('honours observationFrameEnabled and optional titles', () => {
    assert.match(overlays, /if \(region === undefined \|\| !display\.observationFrameEnabled\) \{\n\s+target\.hide\(\)\n\s+return\n\s+\}/)
    assert.match(overlays, /observationFrameStateScript\(\{ title, stopped: false \}\)/)
    assert.match(overlays, /if \(!display\.observationFrameEnabled && !frame\.isDestroyed\(\) && frame\.isVisible\(\)\) frame\.hide\(\)/)
  })
})
