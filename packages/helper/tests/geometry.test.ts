import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  BALL_SIZE,
  BALL_WINDOW_HEIGHT,
  BALL_WINDOW_WIDTH,
  CAPSULE_HEIGHT,
  CHROME_INSET,
  CLUSTER_WIDTH,
  COLLAPSED_WINDOW_HEIGHT,
  COLLAPSED_WINDOW_WIDTH,
  DOCK_MARGIN,
  DROPDOWN_MAX_HEIGHT,
  DROPDOWN_MAX_WORKAREA_RATIO,
  EXPANDED_BOTTOM_INSET,
  EXPANDED_WINDOW_WIDTH,
  FloatingPlacement,
  SNAP_DURATION_MS,
  STAGE_WIDTH,
  easeOutCubic,
  INDICATOR_PIXELS,
  INDICATOR_SIZES,
  INPUT_GAP,
  PANEL_WIDTH,
  PANEL_WINDOW_WIDTH,
  PILL_EXTRA_WIDTH,
  TOP_INSET,
  anchorCenterForDock,
  barTopFor,
  clusterLeftFor,
  collapsedLayout,
  defaultIndicatorOrigin,
  dockFromCenter,
  expandedBaseHeightFor,
  indicatorLayout,
  indicatorLeftFor,
  indicatorPixelsFor,
  initialWindowBounds,
  normalizeAnnotationDurationMs,
  normalizeDock,
  normalizeIndicatorSize,
  panelHeightFor,
  panelMaxHeightFor,
  panelTopFor,
  type DisplayPair,
  type DockSide,
  type IndicatorLayout,
  type LayoutMode,
  type Point,
  type Rect,
} from '../src/geometry.ts'

const work: Rect = { x: 0, y: 0, width: 1920, height: 1080 }

type FakeWindow = {
  getBounds(): Rect
  setBounds(bounds: Rect): void
}

function makePlacement(
  display: Rect | (() => Rect),
  options: { dock?: DockSide; mode?: LayoutMode; height?: number; onChange?: (dock: DockSide) => void } = {},
): { placement: FloatingPlacement; win: FakeWindow; bounds(): Rect; calls(): Rect[]; displayAt: (point: Point) => DisplayPair } {
  const displayAt = (point: Point): DisplayPair => {
    const workArea = typeof display === 'function' ? display() : display
    // One display whose origin includes its position offset; the window is on it.
    return { bounds: { x: workArea.x, y: workArea.y, width: workArea.width, height: workArea.height + 40 }, workArea }
  }
  const initial = initialWindowBounds(typeof display === 'function' ? display() : display)
  let bounds: Rect = { ...initial }
  const setCalls: Rect[] = []
  const win: FakeWindow = {
    getBounds: () => ({ ...bounds }),
    setBounds(next) { bounds = { ...next }; setCalls.push({ ...next }) },
  }
  const placement = new FloatingPlacement(win, displayAt, options.onChange)
  if (options.dock) placement.restoreDock(options.dock)
  if (options.mode === 'expanded') placement.setExpanded(true, options.height)
  return { placement, win, bounds: () => ({ ...bounds }), calls: () => setCalls, displayAt }
}

function markCenter(placement: FloatingPlacement): Point {
  const layout = placement.current()
  return { x: layout.bounds.x + layout.indicatorLeft + layout.indicatorSize / 2, y: layout.bounds.y + TOP_INSET + layout.indicatorSize / 2 }
}

function dragWith(placement: FloatingPlacement, from: Point, to: Point): IndicatorLayout {
  placement.press(from)
  placement.beginDrag()
  placement.dragTo(to)
  return placement.current()
}

describe('Skydive bar geometry: tokens and formulas', () => {
  it('keeps the 40/48/56 setting as 70/86/102 px tiers (two thirds of 104/128/152) with 48→86 as default', () => {
    assert.deepEqual([...INDICATOR_SIZES], [40, 48, 56])
    assert.deepEqual(INDICATOR_PIXELS, { 40: 70, 48: 86, 56: 102 })
    assert.equal(BALL_SIZE, 86)
    assert.equal(normalizeIndicatorSize(40), 40)
    assert.equal(normalizeIndicatorSize(48), 48)
    assert.equal(normalizeIndicatorSize(56), 56)
    assert.equal(normalizeIndicatorSize(49), 48)
    assert.equal(normalizeIndicatorSize('56'), 48)
    assert.equal(normalizeIndicatorSize(undefined), 48)
    assert.equal(indicatorPixelsFor(40), 70)
    assert.equal(indicatorPixelsFor(48), 86)
    assert.equal(indicatorPixelsFor(56), 102)
    assert.equal(indicatorPixelsFor(999), 86)
  })

  it('exposes the new window/cluster constants and legacy aliases', () => {
    assert.equal(COLLAPSED_WINDOW_WIDTH, 620)
    assert.equal(COLLAPSED_WINDOW_HEIGHT, 210)
    assert.equal(EXPANDED_WINDOW_WIDTH, 620)
    assert.equal(CLUSTER_WIDTH, 252)
    assert.equal(CAPSULE_HEIGHT, 52)
    assert.equal(TOP_INSET, 10)
    assert.equal(DOCK_MARGIN, 16)
    assert.equal(INPUT_GAP, 10)
    assert.equal(EXPANDED_BOTTOM_INSET, 14)
    assert.equal(DROPDOWN_MAX_HEIGHT, 560)
    assert.equal(DROPDOWN_MAX_WORKAREA_RATIO, 0.42)
    assert.equal(STAGE_WIDTH, 620)
    assert.equal(SNAP_DURATION_MS, 340)
    assert.equal(easeOutCubic(0), 0)
    assert.equal(easeOutCubic(0.5), 0.875)
    assert.equal(easeOutCubic(1), 1)
    assert.equal(PANEL_WINDOW_WIDTH, 620)
    assert.equal(PANEL_WIDTH, 580)
    assert.equal(BALL_WINDOW_WIDTH, 620)
    assert.equal(BALL_WINDOW_HEIGHT, 210)
    assert.equal(PILL_EXTRA_WIDTH, 166)
    assert.equal(CHROME_INSET, 16)
  })

  it('bar and dropdown vertical formulas follow the mark size', () => {
    assert.equal(barTopFor(), 108)
    assert.equal(panelTopFor(), 170)
    assert.equal(expandedBaseHeightFor(), 174)
    assert.equal(barTopFor(70), 92)
    assert.equal(panelTopFor(70), 154)
    assert.equal(expandedBaseHeightFor(70), 158)
    assert.equal(barTopFor(102), 124)
    assert.equal(panelTopFor(102), 186)
    assert.equal(expandedBaseHeightFor(102), 190)
  })

  it('caps the dropdown at 560px, 42% of the work area and the available bottom space', () => {
    assert.equal(panelMaxHeightFor(work), 453)
    assert.equal(panelMaxHeightFor(work, indicatorPixelsFor(40)), 453)
    assert.equal(panelMaxHeightFor({ x: 0, y: 0, width: 1920, height: 900 }), 378)
    assert.equal(panelMaxHeightFor({ x: 0, y: 0, width: 1920, height: 1440 }), 560)
    assert.equal(panelMaxHeightFor({ x: 0, y: 0, width: 1280, height: 720 }), Math.min(302, 720 - 170 - 14 - 6))
    // Available bottom space wins on a short work area.
    assert.equal(panelMaxHeightFor({ x: 0, y: 0, width: 1366, height: 300 }), 110)
    // A work area shorter than the chrome still returns the safe floor of 1px.
    assert.equal(panelMaxHeightFor({ x: 0, y: 0, width: 800, height: 100 }), 1)
    assert.equal(panelHeightFor(work, indicatorPixelsFor(48), 0), 0)
    assert.equal(panelHeightFor(work, indicatorPixelsFor(48), -10), 0)
    assert.equal(panelHeightFor(work, indicatorPixelsFor(48), Number.NaN), 0)
    assert.equal(panelHeightFor(work, indicatorPixelsFor(48), 150.4), 150)
    assert.equal(panelHeightFor(work, indicatorPixelsFor(48), 150.6), 151)
    assert.equal(panelHeightFor(work, indicatorPixelsFor(48), 9999), 453)
    assert.equal(panelHeightFor({ x: 0, y: 0, width: 1366, height: 300 }, indicatorPixelsFor(48), 999), 110)
  })

  it('normalizes a dock and the legacy annotation duration', () => {
    assert.equal(normalizeDock('left'), 'left')
    assert.equal(normalizeDock('right'), 'right')
    assert.equal(normalizeDock('center'), 'center')
    assert.equal(normalizeDock('top'), 'center')
    assert.equal(normalizeDock(null), 'center')
    assert.equal(normalizeAnnotationDurationMs(undefined), 5000)
    assert.equal(normalizeAnnotationDurationMs(999), 1000)
    assert.equal(normalizeAnnotationDurationMs(30001), 30000)
    assert.equal(normalizeAnnotationDurationMs(2500.6), 2501)
    assert.equal(normalizeAnnotationDurationMs(Number.NaN, 777), 777)
    assert.equal(normalizeAnnotationDurationMs('3000', 777), 777)
    assert.equal(normalizeAnnotationDurationMs(5000, 1234), 5000)
  })
})

describe('Skydive bar geometry: docking and layout', () => {
  it('snaps to the nearest dock anchor, minimizing travel from the drop point', () => {
    assert.equal(dockFromCenter(0, work), 'left')
    // Anchors are 142 / 960 / 1778: the boundaries are their midpoints 551 / 1369.
    assert.equal(dockFromCenter(551, work), 'left')
    assert.equal(dockFromCenter(552, work), 'center')
    assert.equal(dockFromCenter(960, work), 'center')
    assert.equal(dockFromCenter(1369, work), 'center')
    assert.equal(dockFromCenter(1370, work), 'right')
    assert.equal(dockFromCenter(1920, work), 'right')
    // Non-zero screen origins use the work-area bounds, not raw x.
    const second: Rect = { x: 1000, y: 20, width: 1000, height: 800 }
    // Anchors on this display: 1142 / 1500 / 1858; midpoints 1321 / 1679.
    assert.equal(dockFromCenter(1321, second), 'left')
    assert.equal(dockFromCenter(1322, second), 'center')
    assert.equal(dockFromCenter(1679, second), 'center')
    assert.equal(dockFromCenter(1680, second), 'right')
  })

  it('aligns the 252px cluster with a 16px margin and centers the mark over it', () => {
    assert.equal(clusterLeftFor('left', 400), 16)
    assert.equal(clusterLeftFor('center', 400), 74)
    assert.equal(clusterLeftFor('right', 400), 132)
    assert.equal(indicatorLeftFor('left', 400, 128), 78)
    assert.equal(indicatorLeftFor('center', 400, 128), 136)
    assert.equal(indicatorLeftFor('right', 400, 128), 194)
    assert.equal(indicatorLeftFor('left', 400, 104), 90)
    assert.equal(indicatorLeftFor('left', 400, 152), 66)
    assert.equal(anchorCenterForDock('left', work), 142)
    assert.equal(anchorCenterForDock('center', work), 960)
    assert.equal(anchorCenterForDock('right', work), 1778)
    const second: Rect = { x: 1920, y: 0, width: 1280, height: 1024 }
    assert.equal(anchorCenterForDock('left', second), 1920 + 142)
    assert.equal(anchorCenterForDock('center', second), 2560)
    assert.equal(anchorCenterForDock('right', second), 1920 + 1280 - 142)
  })

  it('defaultIndicatorOrigin gives the top-center origin for each tier', () => {
    assert.deepEqual(defaultIndicatorOrigin(work), { x: 917, y: 10 })
    assert.deepEqual(defaultIndicatorOrigin(work, 40), { x: 925, y: 10 })
    assert.deepEqual(defaultIndicatorOrigin(work, 56), { x: 909, y: 10 })
    assert.deepEqual(defaultIndicatorOrigin({ x: 1920, y: 10, width: 1280, height: 1024 }, 'bad'), { x: 1920 + (1280 - 86) / 2, y: 20 })
  })

  it('collapsed layout uses the 620×210 stage at the top of the work area, docked left/center/right', () => {
    const left = indicatorLayout('collapsed', 'left', work)
    assert.equal(left.mode, 'collapsed')
    assert.equal(left.expanded, false)
    assert.equal(left.pill, false)
    assert.equal(left.dock, 'left')
    assert.equal(left.indicatorSize, 86)
    assert.equal(left.indicatorTop, 10)
    assert.equal(left.indicatorLeft, 99)
    assert.equal(left.anchorX, 142)
    assert.equal(left.barTop, 108)
    assert.equal(left.panelTop, 170)
    assert.equal(left.panelHeight, 0)
    assert.equal(left.panelMaxHeight, 453)
    assert.deepEqual(left.bounds, { x: 0, y: 0, width: 620, height: 210 })
    assert.equal(left.anchorCenterX, 142)

    const center = indicatorLayout('collapsed', 'center', work)
    assert.equal(center.indicatorLeft, 267)
    assert.equal(center.anchorX, 310)
    assert.deepEqual(center.bounds, { x: 650, y: 0, width: 620, height: 210 })
    assert.equal(center.anchorCenterX, 960)
    assert.equal(center.snapCenterX, 960)

    const right = indicatorLayout('collapsed', 'right', work)
    assert.equal(right.indicatorLeft, 435)
    assert.equal(right.anchorX, 478)
    assert.deepEqual(right.bounds, { x: 1300, y: 0, width: 620, height: 210 })
    assert.equal(right.anchorCenterX, 1778)
  })

  it('expanded layout is 620 wide with a 174px base window and preserves the same screen anchor', () => {
    for (const dock of ['left', 'center', 'right'] as const) {
      const collapsed = indicatorLayout('collapsed', dock, work)
      const expanded = indicatorLayout('expanded', dock, work)
      assert.equal(expanded.mode, 'expanded')
      assert.equal(expanded.expanded, true)
      assert.equal(expanded.pill, false)
      assert.equal(expanded.bounds.width, 620)
      assert.equal(expanded.bounds.height, 174)
      assert.equal(expanded.panelHeight, 0)
      assert.equal(expanded.barTop, 108)
      assert.equal(expanded.panelTop, 170)
      assert.equal(expanded.anchorCenterX, collapsed.anchorCenterX)
    }
    assert.deepEqual(indicatorLayout('expanded', 'left', work).bounds, { x: 0, y: 0, width: 620, height: 174 })
    assert.deepEqual(indicatorLayout('expanded', 'center', work).bounds, { x: 650, y: 0, width: 620, height: 174 })
    assert.deepEqual(indicatorLayout('expanded', 'right', work).bounds, { x: 1300, y: 0, width: 620, height: 174 })
    assert.equal(indicatorLayout('expanded', 'left', work).indicatorLeft, 99)
    assert.equal(indicatorLayout('expanded', 'center', work).indicatorLeft, 267)
    assert.equal(indicatorLayout('expanded', 'right', work).indicatorLeft, 435)
  })

  it('dropdown height grows the window downward only while expanded, clamped and inside the work area', () => {
    const short = indicatorLayout('expanded', 'center', work, 48, { dropdownHeight: 180 })
    assert.equal(short.panelHeight, 180)
    assert.equal(short.bounds.height, 170 + 180 + 14)
    assert.equal(short.anchorCenterX, 960)
    const tall = indicatorLayout('expanded', 'right', work, 48, { dropdownHeight: 9999 })
    assert.equal(tall.panelHeight, 453)
    assert.equal(tall.bounds.height, 170 + 453 + 14)
    assert.equal(tall.bounds.x, 1300)
    assert.ok(tall.bounds.y + tall.bounds.height <= work.y + work.height)
    // Collapsed ignores dropdownHeight.
    const collapsedWithRequest = indicatorLayout('collapsed', 'center', work, 48, { dropdownHeight: 300 })
    assert.equal(collapsedWithRequest.panelHeight, 0)
    assert.equal(collapsedWithRequest.bounds.height, 210)
    // Short work area clamps to available bottom space.
    const small: Rect = { x: 0, y: 0, width: 1366, height: 300 }
    const fit = indicatorLayout('expanded', 'center', small, 48, { dropdownHeight: 400 })
    assert.equal(fit.panelHeight, 110)
    assert.equal(fit.bounds.height, 170 + 110 + 14)
    assert.ok(fit.bounds.y + fit.bounds.height <= small.height)
  })

  it('size tiers scale the mark and vertical chrome around the same horizontal anchor', () => {
    const s40 = indicatorLayout('collapsed', 'center', work, 40)
    assert.equal(s40.indicatorSize, 70)
    assert.equal(s40.indicatorLeft, 275)
    assert.equal(s40.anchorX, 310)
    assert.equal(s40.anchorCenterX, 960)
    assert.equal(s40.barTop, 92)
    assert.equal(s40.panelTop, 154)
    assert.equal(s40.bounds.height, 210)
    assert.equal(s40.panelMaxHeight, 453)

    const s56 = indicatorLayout('collapsed', 'left', work, 56)
    assert.equal(s56.indicatorSize, 102)
    assert.equal(s56.indicatorLeft, 91)
    assert.equal(s56.anchorX, 142)
    assert.equal(s56.anchorCenterX, 142)
    assert.equal(s56.barTop, 124)
    assert.equal(s56.panelTop, 186)
    assert.equal(s56.bounds.height, 210)
    assert.equal(indicatorLayout('expanded', 'right', work, 56).bounds.height, 190)
    assert.equal(indicatorLayout('collapsed', 'center', work, 48).indicatorSize, 86)
    assert.equal(indicatorLayout('collapsed', 'center', { x: 0, y: 0, width: 1440, height: 900 }, 56).panelMaxHeight, 378)
    const shortWith56: Rect = { x: 0, y: 0, width: 1280, height: 240 }
    const tight = indicatorLayout('expanded', 'center', shortWith56, 56, { dropdownHeight: 999 })
    assert.equal(tight.panelHeight, 34)
    assert.equal(tight.bounds.height, 186 + 34 + 14)
    assert.ok(tight.bounds.y + tight.bounds.height <= shortWith56.height)
  })

  it('collapsedLayout/initialWindowBounds default to centered collapsed geometry', () => {
    const layout = collapsedLayout(work)
    assert.deepEqual(layout, indicatorLayout('collapsed', 'center', work))
    assert.deepEqual(initialWindowBounds(work), layout.bounds)
    assert.deepEqual(initialWindowBounds({ x: 1920, y: 0, width: 1280, height: 1024 }, 40), { x: 1920 + 330, y: 0, width: 620, height: 210 })
  })
})

describe('FloatingPlacement: dock lifecycle and expansion', () => {
  it('starts centered on the current display; restoreDock moves the window without persisting', () => {
    const changed: DockSide[] = []
    const { placement, bounds } = makePlacement(work, { onChange: (dock) => changed.push(dock) })
    assert.deepEqual(bounds(), { x: 650, y: 0, width: 620, height: 210 })
    const initial = placement.current()
    assert.equal(initial.dock, 'center')
    assert.equal(initial.anchorCenterX, 960)
    assert.equal(initial.mode, 'collapsed')

    const left = placement.restoreDock('left')
    assert.equal(left.dock, 'left')
    assert.deepEqual(bounds(), { x: 0, y: 0, width: 620, height: 210 })
    assert.equal(left.anchorCenterX, 142)
    assert.equal(left.indicatorLeft, 99)

    const bogus = placement.restoreDock('corner')
    assert.equal(bogus.dock, 'center')
    assert.deepEqual(bounds(), { x: 650, y: 0, width: 620, height: 210 })
    assert.deepEqual(changed, [])
  })

  it('setDock snaps and persists only a change', () => {
    const changed: DockSide[] = []
    const { placement, bounds } = makePlacement(work, { onChange: (dock) => changed.push(dock) })
    const right = placement.setDock('right')
    assert.equal(right.dock, 'right')
    assert.deepEqual(bounds(), { x: 1300, y: 0, width: 620, height: 210 })
    assert.equal(right.anchorCenterX, 1778)
    assert.deepEqual(changed, ['right'])
    placement.setDock('right')
    assert.deepEqual(changed, ['right'])
    const centered = placement.setDock('middle')
    assert.equal(centered.dock, 'center')
    assert.deepEqual(changed, ['right', 'center'])
  })

  it('expands without changing the 620px stage or dock anchor, sizes the dropdown and collapses back', () => {
    const changed: DockSide[] = []
    const { placement, bounds } = makePlacement(work, { dock: 'right', onChange: (dock) => changed.push(dock) })
    const base = placement.setExpanded(true)
    assert.equal(base.mode, 'expanded')
    assert.equal(base.expanded, true)
    assert.equal(base.bounds.width, 620)
    assert.equal(base.bounds.height, 174)
    assert.equal(base.panelHeight, 0)
    assert.deepEqual(bounds(), { x: 1300, y: 0, width: 620, height: 174 })
    assert.equal(base.anchorCenterX, 1778)
    assert.equal(base.anchorCenterX, anchorCenterForDock('right', work))

    const measured = placement.setExpanded(true, 300)
    assert.equal(measured.panelHeight, 300)
    assert.equal(measured.bounds.height, 170 + 300 + 14)
    assert.deepEqual(bounds(), measured.bounds)
    // Omitting height while already expanded keeps the previous dropdown height.
    const again = placement.setExpanded(true)
    assert.equal(again.panelHeight, 300)
    assert.equal(again.bounds.height, 484)
    // The request is clamped by the same cap as panelHeightFor.
    const clamped = placement.setExpanded(true, 9999)
    assert.equal(clamped.panelHeight, 453)
    assert.equal(clamped.bounds.height, 170 + 453 + 14)

    const collapsed = placement.setExpanded(false)
    assert.equal(collapsed.mode, 'collapsed')
    assert.equal(collapsed.bounds.width, 620)
    assert.equal(collapsed.bounds.height, 210)
    assert.equal(collapsed.panelHeight, 0)
    assert.deepEqual(bounds(), { x: 1300, y: 0, width: 620, height: 210 })
    assert.equal(collapsed.anchorCenterX, 1778)
    assert.deepEqual(changed, [])
  })

  it('setPill is a legacy no-op: hovering never reshapes the window or moves the anchor', () => {
    const { placement, bounds, calls } = makePlacement(work)
    const before = placement.current()
    const after = placement.setPill(true)
    assert.deepEqual(after, before)
    assert.equal(after.pill, false)
    assert.deepEqual(bounds(), { x: 650, y: 0, width: 620, height: 210 })
    assert.equal(calls().length, 0)
    placement.setPill(false)
    assert.deepEqual(bounds(), { x: 650, y: 0, width: 620, height: 210 })
  })

  it('setIndicatorSize maps tiers to pixels, keeps the dock anchor and re-applies expanded chrome', () => {
    const changed: DockSide[] = []
    const { placement, bounds } = makePlacement(work, { dock: 'left', mode: 'expanded', height: 200, onChange: (dock) => changed.push(dock) })
    assert.equal(placement.current().indicatorSize, 86)
    assert.equal(placement.current().anchorCenterX, 142)
    const big = placement.setIndicatorSize(56)
    assert.equal(big.indicatorSize, 102)
    assert.equal(big.indicatorLeft, 91)
    assert.equal(big.anchorX, 142)
    assert.equal(big.anchorCenterX, 142)
    assert.equal(big.barTop, 124)
    assert.equal(big.panelTop, 186)
    assert.equal(big.panelHeight, 200)
    assert.equal(big.bounds.height, 186 + 200 + 14)
    assert.deepEqual(bounds(), big.bounds)
    assert.equal(big.mode, 'expanded')
    assert.equal(big.dock, 'left')

    const small = placement.setIndicatorSize(40)
    assert.equal(small.indicatorSize, 70)
    assert.equal(small.indicatorLeft, 107)
    assert.equal(small.barTop, 92)
    assert.equal(small.bounds.height, 154 + 200 + 14)
    assert.equal(small.anchorCenterX, 142)
    // Invalid settings fall back to 48, never changing the dock or calling persistence.
    const fallback = placement.setIndicatorSize('huge')
    assert.equal(fallback.indicatorSize, 86)
    assert.equal(fallback.dock, 'left')
    assert.deepEqual(changed, [])
  })

  it('re-clamps an active dock and mode onto a changed work area', async () => {
    let display: Rect = { x: 0, y: 0, width: 1920, height: 1080 }
    const { placement, win, bounds } = makePlacement(() => display, { dock: 'right', mode: 'expanded', height: 500 })
    assert.equal(placement.current().panelHeight, 453)
    assert.deepEqual(bounds(), { x: 1300, y: 0, width: 620, height: 637 })

    // The window is moved onto the smaller second display before the work area changes.
    win.setBounds({ x: 2250, y: 0, width: 620, height: 637 })
    display = { x: 1920, y: 0, width: 1280, height: 720 }
    const clamped = await placement.clamp()
    assert.equal(clamped.dock, 'right')
    assert.equal(clamped.mode, 'expanded')
    assert.equal(clamped.bounds.x, 1920 + 1280 - 620)
    assert.equal(clamped.panelMaxHeight, 302)
    assert.equal(clamped.panelHeight, 302)
    assert.equal(clamped.bounds.height, 170 + 302 + 14)
    assert.ok(clamped.bounds.y + clamped.bounds.height <= 720)
    assert.deepEqual(bounds(), clamped.bounds)
  })
})

describe('FloatingPlacement: drag, release and snap', () => {
  it('does nothing before beginDrag and a press/release without dragging leaves the dock unchanged', async () => {
    const changed: DockSide[] = []
    const { placement, bounds, calls } = makePlacement(work, { onChange: (dock) => changed.push(dock) })
    const before = placement.current()
    assert.deepEqual(placement.dragTo({ x: 200, y: 74 }), before)
    assert.equal(calls().length, 0)

    placement.press({ x: 140, y: 74 })
    placement.beginDrag()
    // …but releasing before beginDrag is never a snap; it stays at the current dock without persisting.
    const fresh = makePlacement(work, { onChange: (dock) => changed.push(dock) })
    fresh.placement.press({ x: 200, y: 74 })
    const notDragged = await fresh.placement.endDrag({ x: 120, y: 74 })
    assert.equal(notDragged.dock, 'center')
    assert.deepEqual(fresh.bounds(), { x: 650, y: 0, width: 620, height: 210 })
    assert.deepEqual(changed, [])
    // beginDrag without a press does nothing.
    fresh.placement.beginDrag()
    assert.equal(fresh.placement.dragTo({ x: 500, y: 74 }).dock, 'center')
    assert.equal(fresh.bounds().x, 650)
  })

  it('dragTo follows the cursor horizontally and clamps the window while the mark tracks to screen edges', () => {
    const { placement, bounds } = makePlacement(work)
    const from = markCenter(placement) // (960, 74) → grab (64, 64)
    placement.press(from)
    placement.beginDrag()

    const left = placement.dragTo({ x: 100, y: 74 })
    assert.equal(left.dock, 'center') // dock only changes on release
    assert.equal(left.bounds.x, 0)
    assert.equal(left.indicatorLeft, 57)
    assert.equal(left.anchorCenterX, 100)
    assert.equal(left.anchorX, 100)
    assert.deepEqual(bounds(), left.bounds)

    const middle = placement.dragTo({ x: 500, y: 500 })
    assert.deepEqual(middle.bounds, { x: 190, y: 0, width: 620, height: 210 })
    assert.equal(middle.indicatorLeft, 267)
    assert.equal(middle.anchorCenterX, 500)

    const pastLeft = placement.dragTo({ x: -500, y: 74 })
    assert.equal(pastLeft.bounds.x, 0)
    assert.equal(pastLeft.indicatorLeft, 0)
    assert.equal(pastLeft.anchorCenterX, 43)
    assert.equal(pastLeft.bounds.width, 620)

    const pastRight = placement.dragTo({ x: 5000, y: 74 })
    assert.equal(pastRight.bounds.x, 1300)
    assert.equal(pastRight.indicatorLeft, 534)
    assert.equal(pastRight.anchorCenterX, 1877)
    assert.equal(pastRight.bounds.x + pastRight.indicatorLeft + 86, 1920)
    assert.deepEqual(bounds(), pastRight.bounds)
  })

  it('endDrag snaps at the nearest-anchor boundaries and persists each change', async () => {
    const changed: DockSide[] = []
    const { placement, bounds } = makePlacement(work, { onChange: (dock) => changed.push(dock) })
    const dragEndAt = async (x: number) => {
      placement.press(markCenter(placement))
      placement.beginDrag()
      placement.dragTo({ x, y: 74 })
      return placement.endDrag({ x, y: 74 })
    }
    // The left/center midpoint is 551: a tie snaps left, one pixel farther centers.
    const left = await dragEndAt(551)
    assert.equal(left.dock, 'left')
    assert.deepEqual(bounds(), { x: 0, y: 0, width: 620, height: 210 })
    assert.equal(left.anchorCenterX, 142)
    const center = await dragEndAt(552)
    assert.equal(center.dock, 'center')
    assert.deepEqual(bounds(), { x: 650, y: 0, width: 620, height: 210 })
    assert.equal(center.anchorCenterX, 960)
    // The center/right midpoint is 1369: a tie stays centered, one pixel farther snaps right.
    assert.equal((await dragEndAt(1369)).dock, 'center')
    const right = await dragEndAt(1370)
    assert.equal(right.dock, 'right')
    assert.deepEqual(bounds(), { x: 1300, y: 0, width: 620, height: 210 })
    assert.equal(right.anchorCenterX, 1778)
    // Releasing on the same dock does not re-persist.
    assert.equal((await dragEndAt(1800)).dock, 'right')
    assert.deepEqual(changed, ['left', 'center', 'right'])
    // A plain click (press then endDrag without beginDrag) never snaps or persists.
    placement.press(markCenter(placement))
    const clicked = await placement.endDrag({ x: 100, y: 74 })
    assert.equal(clicked.dock, 'right')
    assert.equal(clicked.anchorCenterX, 1778)
    assert.deepEqual(changed, ['left', 'center', 'right'])
  })

  it('keeps the grab offset recorded at press through the drag and snap decision', async () => {
    const changed: DockSide[] = []
    const { placement, bounds } = makePlacement(work, { onChange: (dock) => changed.push(dock) })
    // Grab 40px right of the mark center: grab.x = 64 + 40 = 104.
    placement.press({ x: 1000, y: 74 })
    placement.beginDrag()
    // Cursor 500 → released logo left = 396, center = 460 → left dock even though the cursor itself is in the center zone.
    const moved = placement.dragTo({ x: 500, y: 74 })
    assert.equal(moved.anchorCenterX, 460)
    const snapped = await placement.endDrag({ x: 500, y: 74 })
    assert.equal(snapped.dock, 'left')
    assert.equal(snapped.anchorCenterX, 142)
    assert.deepEqual(bounds(), { x: 0, y: 0, width: 620, height: 210 })
    assert.deepEqual(changed, ['left'])
  })

  it('drags and re-docks an expanded window while preserving its dropdown height', async () => {
    const changed: DockSide[] = []
    const { placement, bounds } = makePlacement(work, { dock: 'right', mode: 'expanded', height: 220, onChange: (dock) => changed.push(dock) })
    assert.deepEqual(bounds(), { x: 1300, y: 0, width: 620, height: 404 })
    placement.press(markCenter(placement)) // grab (64, 64)
    placement.beginDrag()
    const moved = placement.dragTo({ x: 300, y: 74 })
    assert.equal(moved.mode, 'expanded')
    assert.equal(moved.bounds.width, 620)
    assert.equal(moved.bounds.height, 404)
    assert.equal(moved.bounds.x, 0) // clamped to work-area left while mark reaches x=300
    assert.equal(moved.indicatorLeft, 257)
    assert.equal(moved.anchorCenterX, 300)
    const snapped = await placement.endDrag({ x: 300, y: 74 })
    assert.equal(snapped.dock, 'left')
    assert.equal(snapped.mode, 'expanded')
    assert.equal(snapped.bounds.width, 620)
    assert.equal(snapped.bounds.height, 404)
    assert.equal(snapped.panelHeight, 220)
    assert.equal(snapped.bounds.x, 0)
    assert.equal(snapped.indicatorLeft, 99)
    assert.equal(snapped.anchorCenterX, 142)
    assert.deepEqual(changed, ['left'])
    // Collapsing after a dragged redock keeps the 620x210 stage and the same dock anchor.
    const collapsed = placement.setExpanded(false)
    assert.deepEqual(collapsed.bounds, { x: 0, y: 0, width: 620, height: 210 })
    assert.equal(collapsed.anchorCenterX, 142)
  })

  it('uses the display under the window (work-area origin and size) for layout and drag math', async () => {
    const first: Rect = { x: 0, y: 0, width: 1920, height: 1080 }
    const secondWork: Rect = { x: 1920, y: 0, width: 1280, height: 1040 }
    let current: Rect = first
    const displayAt = (point: Point): DisplayPair => {
      const workArea = point.x >= 1920 ? secondWork : first
      return { bounds: { x: workArea.x, y: 0, width: workArea.width, height: 1080 }, workArea }
    }
    let bounds: Rect = initialWindowBounds(first)
    const win: FakeWindow = {
      getBounds: () => ({ ...bounds }),
      setBounds(next) { bounds = { ...next } },
    }
    const changed: DockSide[] = []
    const placement = new FloatingPlacement(win, (point) => { current = point.x >= 1920 ? secondWork : first; return displayAt(point) }, (dock) => changed.push(dock))
    // Move the fake window to the second display and ask for the right dock there.
    bounds = { x: 1920 + 1280 - 620, y: 0, width: 620, height: 210 }
    const right = placement.setDock('right')
    assert.equal(current, secondWork)
    assert.equal(right.bounds.x, 2580)
    assert.equal(right.anchorCenterX, 3058)
    assert.equal(right.anchorCenterX, anchorCenterForDock('right', secondWork))
    // Right boundary on the second display is (960 + 1778)/2 = 1369 → screen x 2809;
    // releasing at 2880 is beyond it and docks right.
    placement.press(markCenter(placement))
    placement.beginDrag()
    placement.dragTo({ x: 2880, y: 74 })
    const snappedRight = await placement.endDrag({ x: 2880, y: 74 })
    assert.equal(snappedRight.dock, 'right')
    // Drag onto first display, release in its left zone → left dock on first display.
    bounds = { x: 650, y: 0, width: 620, height: 210 }
    placement.press(markCenter(placement)) // mark center 960 on first display
    placement.beginDrag()
    placement.dragTo({ x: 100, y: 74 })
    const snappedLeft = await placement.endDrag({ x: 100, y: 74 })
    assert.equal(snappedLeft.dock, 'left')
    assert.equal(snappedLeft.bounds.x, 0)
    assert.equal(snappedLeft.anchorCenterX, 142)
    assert.deepEqual(changed, ['right', 'left'])
  })

  it('hands only a released drag to the native snap glider; normal layout changes commit immediately', async () => {
    let bounds: Rect = initialWindowBounds(work)
    const glides: Rect[] = []
    const immediate: Rect[] = []
    const placement = new FloatingPlacement({
      getBounds: () => ({ ...bounds }),
      setBounds(next) {
        bounds = { ...next }
        immediate.push({ ...next })
      },
      snapBounds(next) {
        glides.push({ ...next })
        bounds = { ...next }
      },
    }, (point) => ({ bounds: { ...work, y: point.y }, workArea: work }))
    placement.press(markCenter(placement))
    placement.beginDrag()
    const dragged = placement.dragTo({ x: 500, y: 74 })
    assert.equal(dragged.anchorCenterX, 500)
    assert.equal(glides.length, 0)
    const released = await placement.endDrag({ x: 500, y: 74 })
    assert.equal(released.dock, 'left')
    assert.equal(glides.length, 1)
    assert.deepEqual(glides[0], released.bounds)
    assert.deepEqual(bounds, released.bounds)
    const before = immediate.length
    const right = placement.setDock('right')
    assert.equal(glides.length, 1, 'programmatic docking does not start a second animation')
    assert.equal(immediate.length, before + 1)
    assert.deepEqual(bounds, right.bounds)
  })
})
