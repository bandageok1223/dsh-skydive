import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  OBSERVATION_FRAME_LABEL,
  OBSERVATION_FRAME_LABEL_TITLED,
  OBSERVATION_FRAME_GAP_PX,
  OBSERVATION_FRAME_GLOW_PX,
  OBSERVATION_FRAME_LINE_PX,
  OBSERVATION_FRAME_OUTSET,
  OBSERVATION_FRAME_STROKE_PX,
  observationFrameCssScript,
  observationFrameLabel,
  observationFramePlacement,
  observationFrameStateScript,
  pointInRect,
  selectionToolbarBounds,

  selectionToolbarMenuLayout,
  SELECTION_TOOLBAR_SIZE,
} from '../src/overlay-geometry.ts'

const work = { x: 0, y: 0, width: 1000, height: 800 }

describe('overlay geometry', () => {
  it('centres the toolbar under a selection rectangle and clamps it to the work area', () => {
    const placed = selectionToolbarBounds({ x: 440, y: 200, width: 120, height: 20 }, SELECTION_TOOLBAR_SIZE, work)
    assert.deepEqual(placed, {
      x: 360,
      y: 228,
      width: 280,
      height: 46,
    })
    const edge = selectionToolbarBounds({ x: 900, y: 40, width: 90, height: 20 }, SELECTION_TOOLBAR_SIZE, work)
    assert.equal(edge.x + edge.width <= work.width, true)
    assert.equal(edge.x, 720)
    // A bare point behaves like an empty rectangle: the bar hangs just below it.
    assert.deepEqual(selectionToolbarBounds({ x: 100, y: 200 }, SELECTION_TOOLBAR_SIZE, work), {
      x: 0,
      y: 208,
      width: 280,
      height: 46,
    })
  })

  it('flips above the selection rather than covering it', () => {
    // A word low on the screen: 8px below the rectangle would leave the work area.
    const rect = { x: 480, y: 760, width: 40, height: 18 }
    const placed = selectionToolbarBounds(rect, SELECTION_TOOLBAR_SIZE, work)
    assert.equal(placed.y + placed.height <= rect.y, true, 'the bar sits entirely above the word')
    assert.equal(placed.x + placed.width / 2, rect.x + rect.width / 2)
  })

  it('opens the language menu sideways, fully inside the window, when no vertical room is left', () => {
    // A selection near the bottom: no room below for the menu, and the bar sits under the text
    // so unfolding upward would cover it.
    const selection = { x: 480, y: 720, width: 40, height: 20 }
    const bar = selectionToolbarBounds(selection, SELECTION_TOOLBAR_SIZE, work)
    const menuSize = { width: 70, height: 108 }
    const layout = selectionToolbarMenuLayout(bar, menuSize, work, true)
    assert.equal(layout.side, 'right')

    // The whole menu fits inside the window — this is the assertion the earlier version was
    // missing, and why a menu that rendered entirely outside the window still passed.
    const menu = layout.menu
    assert.ok(menu !== null)
    assert.equal(menu.left >= 0, true, 'the menu starts inside the window')
    assert.equal(menu.left + menuSize.width <= layout.window.width, true, 'and ends inside it')
    assert.equal(menu.top >= 0 && menu.top + menuSize.height <= layout.window.height, true)

    // The bar keeps its exact screen position, so it cannot creep over the selection.
    assert.equal(layout.window.y + layout.bar.top, bar.y)
    assert.equal(layout.window.x + layout.bar.left, bar.x)
    // And nothing leaves the work area.
    assert.equal(layout.window.x >= work.x && layout.window.x + layout.window.width <= work.x + work.width, true)
    assert.equal(layout.window.y >= work.y && layout.window.y + layout.window.height <= work.y + work.height, true)
  })

  it('picks the side that has room when the bar hugs a screen edge', () => {
    // A selection at the very end of a line: no room to the right at all.
    const bar = { x: work.width - 100, y: 700 }
    const layout = selectionToolbarMenuLayout(bar, { width: 70, height: 108 }, work, true)
    assert.equal(layout.side, 'left', 'the roomier side wins')
    assert.ok(layout.menu !== null)
    assert.equal(layout.menu.left, 0)
    assert.equal(layout.menu.left + 70 <= layout.window.width, true, 'the menu fits inside the window')
    // The bar keeps its screen position even though the window grew to the left of it.
    assert.equal(layout.window.x + layout.bar.left, bar.x)
    assert.equal(layout.window.x >= work.x, true, 'and the window does not leave the screen')
  })

  it('opens the language menu upward when the bar is above the selection', () => {
    const selection = { x: 480, y: 760, width: 40, height: 18 }
    const bar = selectionToolbarBounds(selection, SELECTION_TOOLBAR_SIZE, work)
    assert.equal(bar.y + bar.height <= selection.y, true, 'the bar is above the text here')
    const layout = selectionToolbarMenuLayout(bar, { width: 70, height: 108 }, work, false)
    assert.equal(layout.side, 'above')
    assert.equal(layout.window.y >= work.y, true)
    assert.equal(layout.window.y + layout.window.height <= work.y + work.height, true)
  })

  it('keeps an ordinary menu below the bar without growing sideways', () => {
    const layout = selectionToolbarMenuLayout({ x: 20, y: 40 }, { width: 70, height: 108 }, work, true)
    assert.equal(layout.side, 'below')
    assert.equal(layout.window.y, 40)
    assert.equal(layout.window.width, SELECTION_TOOLBAR_SIZE.width)
    assert.ok(layout.menu !== null)
    assert.equal(layout.menu.top, SELECTION_TOOLBAR_SIZE.height)
  })

  it('puts the visible observation ring 1–4px outside the window and keeps the halo transparent', () => {
    assert.equal(OBSERVATION_FRAME_LINE_PX, 3)
    assert.equal(OBSERVATION_FRAME_GAP_PX, 1)
    assert.equal(OBSERVATION_FRAME_STROKE_PX, 4)
    assert.equal(OBSERVATION_FRAME_GLOW_PX, 28)
    assert.equal(OBSERVATION_FRAME_OUTSET, 32)
    const placed = observationFramePlacement({ x: 100, y: 80, width: 200, height: 150 }, work)
    assert.deepEqual(placed.bounds, { x: 68, y: 48, width: 264, height: 214 })
    assert.deepEqual(placed.glow, { top: 28, right: 28, bottom: 28, left: 28 })
    assert.deepEqual(placed.stroke, { top: 4, right: 4, bottom: 4, left: 4 })
    // #glow (and #ring) start at bounds + glow = region - stroke. The CSS mask
    // paints the outermost line pixels, leaving the 1px gap next to the window.
    const ringLeft = placed.bounds.x + placed.glow.left
    const ringTop = placed.bounds.y + placed.glow.top
    assert.equal(ringLeft, 96)
    assert.equal(ringTop, 76)
    assert.equal(100 - ringLeft, placed.stroke.left, 'ring band starts 4px outside the window edge')
    assert.equal((100 - ringLeft) - OBSERVATION_FRAME_LINE_PX, OBSERVATION_FRAME_GAP_PX)
    assert.equal(ringLeft + OBSERVATION_FRAME_LINE_PX, 99, 'visible line stops 1px short of the edge')
    assert.equal(placed.bounds.x + placed.bounds.width - (100 + 200) - placed.glow.right, OBSERVATION_FRAME_STROKE_PX)
    // Every pixel of the ring box is either visible stroke or transparent halo;
    // the halo (glow) is outside the stroke band so it can bloom away from the window.
    assert.equal(placed.bounds.x + placed.glow.left - placed.bounds.x, 28)
    assert.equal(placed.bounds.x + placed.glow.left - placed.bounds.x - OBSERVATION_FRAME_GLOW_PX, 0)
    const css = observationFrameCssScript(placed.glow, placed.stroke)
    assert.match(css, /--glow-left", "28px"/)
    assert.match(css, /--stroke-left", "4px"/)
  })

  it('clips the halo at work-area edges while keeping the ring band and hit-test bounds valid', () => {
    const clipped = observationFramePlacement({ x: 0, y: 10, width: 40, height: 40 }, work)
    assert.equal(clipped.bounds.x, 0)
    assert.equal(clipped.glow.left, 0)
    assert.equal(clipped.stroke.left, 4)
    // The top edge is only clipped by working-area top minus region top = 10px:
    // 4px of stroke remain visible outside, and 10 - 4 = 6px of halo survive.
    assert.equal(clipped.glow.top, 6)
    assert.equal(clipped.glow.right, 28)
    assert.equal(clipped.glow.bottom, 28)
    for (const placed of [
      observationFramePlacement({ x: 100, y: 80, width: 200, height: 150 }, work),
      clipped,
      observationFramePlacement({ x: 996, y: 796, width: 40, height: 40 }, work),
      observationFramePlacement({ x: 500, y: 400, width: 1, height: 1 }, work),
      observationFramePlacement({ x: 5000, y: -300, width: 20, height: 20 }, work),
    ]) {
      assert.ok(placed.bounds.width >= 1 && placed.bounds.height >= 1, 'never collapses below 1px')
      assert.ok(placed.bounds.x >= work.x && placed.bounds.y >= work.y, 'top-left stays inside the work area')
      assert.ok(placed.bounds.x + placed.bounds.width <= work.x + work.width, 'right stays inside the work area')
      assert.ok(placed.bounds.y + placed.bounds.height <= work.y + work.height, 'bottom stays inside the work area')
      for (const edge of ['top', 'right', 'bottom', 'left'] as const) {
        assert.ok(placed.glow[edge] >= 0)
        assert.equal(placed.stroke[edge], OBSERVATION_FRAME_STROKE_PX)
      }
    }
  })

  it('keeps point hit-testing half-open on every edge', () => {
    const placed = observationFramePlacement({ x: 100, y: 80, width: 200, height: 150 }, work)
    assert.equal(pointInRect({ x: 68, y: 48 }, placed.bounds), true)
    assert.equal(pointInRect({ x: 68 + 264, y: 48 }, placed.bounds), false)
    assert.equal(pointInRect({ x: 68, y: 48 + 214 }, placed.bounds), false)
    assert.equal(pointInRect({ x: 99, y: 100 }, placed.bounds), true, 'ring band stays click-through with the frame')
  })

  it('labels the observation frame DeepSeek 正在操作, or the titled variant when a title exists', () => {
    assert.equal(OBSERVATION_FRAME_LABEL, 'DeepSeek 正在操作')
    assert.equal(OBSERVATION_FRAME_LABEL_TITLED, 'DeepSeek · 正在操作')
    assert.equal(observationFrameLabel(undefined), 'DeepSeek 正在操作')
    assert.equal(observationFrameLabel('   '), 'DeepSeek 正在操作')
    assert.equal(observationFrameLabel('记事本'), 'DeepSeek · 正在操作')
    assert.equal(observationFrameLabel(123), 'DeepSeek 正在操作')
  })

  it('builds a safe frame state script for the stop highlight and label refresh', () => {
    const script = observationFrameStateScript({ title: 'x\'); alert(1); //', stopped: true })
    assert.match(script, /root\.dataset\.stopped = 'true'/)
    assert.match(script, /getElementById\('frame-label'\)/)
    // The title is never interpolated: only the fixed label text is embedded.
    assert.match(script, /DeepSeek · 正在操作/)
    assert.equal(script.includes('alert'), false)
    const active = observationFrameStateScript({ stopped: false })
    assert.match(active, /root\.dataset\.stopped = 'false'/)
    assert.match(active, /DeepSeek 正在操作/)
  })
})
