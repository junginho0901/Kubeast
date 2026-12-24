import { afterEach, describe, expect, it, vi } from 'vitest'
import uPlot from 'uplot'

import type { Panel } from '../model'
import { clickOrDouble, pannedRange, panByAxis } from '../zoom'
import { axisGroupsOf, pathsOf, plotOptions, sampleUnderPointer, thresholdBounds, TOOLTIP_EXT_KEY, tooltipOf, zonesOf, zoneTicks, type Custom, type PlotArgs } from './timeseries'
import { cursorMetaOf, HOVER_PROXIMITY_PX, nearbyRows, pinTooltip, publishCursor, readoutTotal, releaseTooltip, seriesAtPointer, sharedRows, stackedOrder, withinReach } from './seriesDraw'

// The time series panel's own axes per unit and side (P-R3), its range reaching the thresholds (P8), the tooltip that reads
// nearby samples and series (P10, P-7), pins (P-8, P14, P44) and the double click that zooms out (SS-3).

const field = (extra = {}) => ({ name: 'a', token: 'series-1', unit: 'none', ...extra })
const args = (custom: Custom, fields = [field(), field()], more: Partial<PlotArgs> = {}): PlotArgs => ({
  width: 300, height: 100, fields, colors: fields.map(() => 'red'), fills: fields.map(() => undefined), axis: 'grey', grid: 'grey',
  custom, hidden: new Set(), forced: false, fromSec: 0, toSec: 100, ...more,
})
type Ranger = { range: (u: unknown, a: number, b: number) => [number, number] }

describe('an axis for each unit and side', () => {
  it('gives series with one unit and side one axis, as before', () => {
    const o = plotOptions(args({}))
    expect(Object.keys(o.scales ?? {})).toEqual(['x'].concat(Object.keys(o.scales ?? {}).filter((k) => k !== 'x')))
    expect(o.axes).toHaveLength(2)
    expect(o.series?.[1].scale).toBe('y')
    expect(o.series?.[2].scale).toBe('y')
  })

  it('starts a second scale and a right-hand axis for a series with another unit placed right, with its own label and ticks', () => {
    const fields = [field({ unit: 'bytes' }), field({ unit: 'percent', over: { axisPlacement: 'right', axisLabel: 'cpu' } })]
    const o = plotOptions(args({}, fields as never))
    expect(o.series?.[1].scale).toBe('y')
    expect(o.series?.[2].scale).toBe('y2')
    expect(o.axes).toHaveLength(3)
    const [, left, right] = o.axes as (uPlot.Axis & { values: (u: unknown, s: number[]) => string[] })[]
    expect(left.side).toBe(3)
    expect(right.side).toBe(1)
    expect(right.scale).toBe('y2')
    expect(right.label).toBe('cpu')
    expect(right.grid?.show).toBe(false)
    expect(right.values(null, [50])).toEqual(['50%'])
    expect(left.values(null, [1024])).not.toEqual(right.values(null, [1024]))
  })

  it('keeps the soft range of each series to its own scale', () => {
    const fields = [field({ unit: 'bytes' }), field({ unit: 'percent', over: { axisSoftMax: 100 } })]
    const o = plotOptions(args({}, fields as never))
    expect((o.scales?.y2 as Ranger).range(null, 0, 10)).toEqual([0, 100])
    expect(o.scales?.y).toEqual({})
  })

  it('puts the first unit on the left and the units that follow on the right where the placement is auto', () => {
    const groups = axisGroupsOf([field({ unit: 'Bps' }), field({ unit: 'percentunit' }), field({ unit: 'Bps' })] as never, { axisPlacement: 'auto' })
    expect(groups.map((g) => [g.unit, g.side])).toEqual([['Bps', 'left'], ['percentunit', 'right']])
    const set = axisGroupsOf([field({ unit: 'a', over: { axisPlacement: 'left' } }), field({ unit: 'b', over: { axisPlacement: 'left' } })] as never, {})
    expect(set.map((g) => g.side)).toEqual(['left', 'left'])
  })

  it('groups by the series reading, not the panel', () => {
    const groups = axisGroupsOf([field({ unit: 'a' }), field({ unit: 'b' }), field({ unit: 'a' })] as never, {})
    expect(groups.map((g) => g.members)).toEqual([[0, 2], [1]])
  })
})

describe('a soft range reaches the thresholds', () => {
  const bands = [{ from: null, to: 50, token: 'ok' }, { from: 50, to: 90, token: 'warn' }, { from: 90, to: null, token: 'bad' }]
  it('finds the lowest and highest step', () => {
    expect(thresholdBounds(bands)).toEqual({ lo: 50, hi: 90 })
    expect(thresholdBounds([])).toBeNull()
  })

  it('draws a threshold above the data inside the y range', () => {
    const layer = { shown: 'line' as const, bands, colour: () => 'red' }
    const o = plotOptions(args({}, [field()], { thresholdLayer: layer }))
    expect((o.scales?.y as Ranger).range(null, 0, 20)).toEqual([0, 90])
  })

  it('reaches a percentage step read against the data when the field has no min or max', () => {
    const thresholds = { mode: 'percentage' as const, steps: [{ value: null, color: 'ok' }, { value: 200, color: 'bad' }] }
    const layer = { shown: 'line' as const, bands: [], colour: () => 'red', auto: { thresholds, min: null, max: null } }
    const o = plotOptions(args({}, [field()], { thresholdLayer: layer }))
    // 200 percent of the data's 10 to 30 is 50
    expect((o.scales?.y as Ranger).range(null, 10, 30)).toEqual([10, 50])
    expect((o.scales?.y as Ranger).range(null, 0, 10)).toEqual([0, 20])
  })

  it('leaves the range alone where the thresholds are not shown', () => {
    const layer = { shown: 'off' as const, bands, colour: () => 'red' }
    const o = plotOptions(args({}, [field()], { thresholdLayer: layer }))
    expect(o.scales?.y).toEqual({})
  })
})

describe('the other axis and scale settings', () => {
  it('reads log base 2 and symlog', () => {
    expect(plotOptions(args({ scaleDistribution: { type: 'log', log: 2 } })).scales?.y).toEqual({ distr: 3, log: 2 })
    expect(plotOptions(args({ scaleDistribution: { type: 'symlog', linearThreshold: 10 } })).scales?.y).toEqual({ distr: 4, asinh: 10 })
  })

  it('keeps a width, hides the grid, draws a border and takes the series colour on request', () => {
    const o = plotOptions(args({ axisWidth: 80, axisGridShow: false, axisBorderShow: true, axisColorMode: 'series' }))
    const ax = o.axes?.[1] as uPlot.Axis
    expect(ax.size).toBe(80)
    expect(ax.grid?.show).toBe(false)
    expect(ax.border?.show).toBe(true)
    expect(ax.stroke).toBe('red')
  })

  it('gives the bars the width factor, and 0.6 for one that is not between 0 and 1', () => {
    const bars = vi.spyOn(uPlot.paths, 'bars')
    pathsOf({ drawStyle: 'bars', barWidthFactor: 0.9 })
    pathsOf({ drawStyle: 'bars', barWidthFactor: 1.5 })
    pathsOf({ drawStyle: 'bars' })
    expect(bars.mock.calls.map((c) => c[0]?.size?.[0])).toEqual([0.9, 0.6, 0.6])
    bars.mockRestore()
  })

  it('reads the tooltip size', () => {
    const panel = { options: { tooltip: { maxWidth: 300, maxHeight: 200 } } } as unknown as Panel
    expect(tooltipOf(panel)).toMatchObject({ maxWidth: 300, maxHeight: 200 })
  })
})

describe('the tooltip near the pointer', () => {
  it('reads a sample only within reach of the pointer across', () => {
    expect(withinReach(100, 100 + HOVER_PROXIMITY_PX)).toBe(true)
    expect(withinReach(100, 100 + HOVER_PROXIMITY_PX + 1)).toBe(false)
    expect(withinReach(-10, 500)).toBe(true)
  })

  it('keeps of many series those near the pointer height, a window that narrows as they grow', () => {
    const rows = Array.from({ length: 40 }, (_, i) => ({ i, v: i * 10 }))
    const near = nearbyRows(rows, 200, 400)
    expect(near.length).toBeGreaterThan(0)
    expect(near.length).toBeLessThan(10)
    expect(near.every((r) => Math.abs(r.v - 200) <= 40)).toBe(true)
    expect(nearbyRows(rows, null, 400)).toBe(rows)
    expect(nearbyRows(rows, 5000, 400)).toBe(rows)
  })
})

describe('one pinned tooltip on the page', () => {
  afterEach(() => { releaseTooltip(a); releaseTooltip(b) })
  const a = Symbol('a')
  const b = Symbol('b')
  it('lets go of the one before when another is pinned, unless a key is held', () => {
    const letA = vi.fn()
    const letB = vi.fn()
    pinTooltip(a, letA)
    pinTooltip(b, letB)
    expect(letA).toHaveBeenCalledTimes(1)
    pinTooltip(a, letA, true)
    expect(letB).not.toHaveBeenCalled()
  })
})

describe('a double click on the graph', () => {
  afterEach(() => { vi.useRealTimers() })

  it('waits before a click, and cancels it when a second comes', () => {
    vi.useFakeTimers()
    const run = vi.fn()
    const gate = clickOrDouble<number>(run, () => true)
    gate.click(1)
    expect(run).not.toHaveBeenCalled()
    expect(gate.double()).toBe(true)
    vi.advanceTimersByTime(1000)
    expect(run).not.toHaveBeenCalled()
    gate.click(2)
    vi.advanceTimersByTime(300)
    expect(run).toHaveBeenCalledWith(2)
  })

  it('does not zoom for a slow double click whose first click already acted', () => {
    vi.useFakeTimers()
    const run = vi.fn()
    const gate = clickOrDouble<number>(run, () => true)
    gate.click(1)
    vi.advanceTimersByTime(350)
    expect(run).toHaveBeenCalledTimes(1)
    gate.click(2)
    expect(gate.double()).toBe(false)
    vi.advanceTimersByTime(1000)
    expect(run).toHaveBeenCalledTimes(1)
    // a fast double click after it zooms again
    gate.click(3)
    gate.click(4)
    expect(gate.double()).toBe(true)
  })

  it('runs a click at once where the range cannot change', () => {
    const run = vi.fn()
    const gate = clickOrDouble<number>(run, () => false)
    gate.click(1)
    expect(run).toHaveBeenCalledWith(1)
    expect(gate.double()).toBe(false)
  })

  it('moves the range with the axis dragged: right shows the earlier time', () => {
    expect(pannedRange({ fromMs: 1000, toMs: 2000 }, 100, 400)).toEqual({ fromMs: 750, toMs: 1750 })
    expect(pannedRange({ fromMs: 1000, toMs: 2000 }, 0, 400)).toEqual({ fromMs: 1000, toMs: 2000 })
  })
})

describe('the tooltip content', () => {
  it('lists the top of a stack first when the order is as drawn, and leaves any other order alone', () => {
    expect(stackedOrder(['a', 'b', 'c'], true, 'none')).toEqual(['c', 'b', 'a'])
    expect(stackedOrder(['a', 'b', 'c'], true, 'desc')).toEqual(['a', 'b', 'c'])
    expect(stackedOrder(['a', 'b', 'c'], false, 'none')).toEqual(['a', 'b', 'c'])
  })

  it('totals rows of one unit and gives each its share, and none for rows that cannot be added', () => {
    const t = readoutTotal([{ v: 1, unit: 'b' }, { v: 3, unit: 'b' }])
    expect(t?.total).toBe(4)
    expect(t?.shares).toEqual([25, 75])
    expect(readoutTotal([{ v: 1, unit: 'b' }, { v: 3, unit: 'ms' }])).toBeNull()
    expect(readoutTotal([{ v: -1, unit: 'b' }, { v: 3, unit: 'b' }])).toBeNull()
    expect(readoutTotal([{ v: 1, unit: 'b' }])).toBeNull()
  })

  it('reads the total and share options and the shared mode', () => {
    const panel = { options: {}, ext: { [TOOLTIP_EXT_KEY]: { showTotal: true, showPercent: true, sharedMode: 'filtered' } } } as unknown as Panel
    expect(tooltipOf(panel)).toMatchObject({ showTotal: true, showPercent: true, sharedMode: 'filtered' })
    expect(tooltipOf({ options: {} } as unknown as Panel)).toMatchObject({ showTotal: false, showPercent: false, sharedMode: 'all' })
  })

  it('keeps Kubeast tooltip settings out of Grafana tooltip options: those are not read from there', () => {
    const panel = { options: { tooltip: { showTotal: true, showPercent: true, sharedMode: 'filtered' } } } as unknown as Panel
    expect(tooltipOf(panel)).toMatchObject({ showTotal: false, showPercent: false, sharedMode: 'all' })
  })

  it('reads Grafana hover proximity, and 30 pixels where it sets none', () => {
    expect(tooltipOf({ options: { tooltip: { hoverProximity: 80 } } } as unknown as Panel).hoverProximity).toBe(80)
    expect(tooltipOf({ options: {} } as unknown as Panel).hoverProximity).toBe(30)
  })

  it('reaches only as far from a sample as the proximity says', () => {
    const u = { cursor: { idx: 0, left: 100 }, data: [[0]], valToPos: () => 150 } as unknown as uPlot
    expect(sampleUnderPointer(u)).toBeNull()
    expect(sampleUnderPointer(u, 60)).toBe(0)
  })
})

describe('a shared cursor of a Filtered tooltip', () => {
  const series: { labels: Record<string, string>; unit: string | undefined }[] = [
    { labels: { pod: 'a', ns: 'x' }, unit: 'bytes' },
    { labels: { pod: 'b', ns: 'x' }, unit: 'bytes' },
    { labels: { pod: 'a' }, unit: 'percent' },
    { labels: { ns: 'x' }, unit: 'bytes' },
  ]
  const rows = series.map((_, i) => ({ i }))
  afterEach(() => publishCursor('k', null))

  it('lists the series of the sender unit whose labels agree with the sender on the names both carry', () => {
    publishCursor('k', { labels: { pod: 'a', ns: 'x' }, unit: 'bytes' })
    expect(sharedRows(rows, series, cursorMetaOf('k')).map((r) => r.i)).toEqual([0, 3])
  })

  it('lists every row where no graph has told its cursor', () => {
    expect(sharedRows(rows, series, cursorMetaOf('k'))).toBe(rows)
  })
})

describe('the series under the pointer, by where it is drawn', () => {
  const plotSeries = [[10], [1000]]
  it('compares in pixels so a series on another scale is read against its own', () => {
    // series 0 sits at 50px and series 1 at 100px on the screen, whatever their values
    const px = { top: 95, pos: (k: number) => (k === 0 ? 50 : 100) }
    expect(seriesAtPointer(0, 12, plotSeries, new Set(), 'none', px)).toBe(1)
    expect(seriesAtPointer(0, 12, plotSeries, new Set(), 'none')).toBe(0)
  })

  it('picks a negative-Y series by its drawn (negative) value', () => {
    expect(seriesAtPointer(0, -100, [[90], [-100]], new Set(), 'none')).toBe(1)
  })
})

describe('further time zones on the time axis', () => {
  it('takes the first zone as the axis own and lists the others once each', () => {
    const p = (zones: unknown) => ({ options: { timezone: zones } }) as unknown as Panel
    expect(zonesOf(p(['browser', 'utc', 'Asia/Seoul', 'utc']), 'Asia/Tokyo')).toEqual({ main: 'browser', extra: ['utc', 'Asia/Seoul'] })
    expect(zonesOf(p('utc'), 'Asia/Tokyo')).toEqual({ main: 'Asia/Tokyo', extra: [] })
    expect(zonesOf({ options: {} } as Panel, 'utc')).toEqual({ main: 'utc', extra: [] })
  })

  it('writes an empty entry as the dashboard zone and keeps it in the list', () => {
    const p = { options: { timezone: ['', 'utc'] } } as unknown as Panel
    expect(zonesOf(p, 'Asia/Seoul')).toEqual({ main: 'Asia/Seoul', extra: ['utc'] })
    expect(zonesOf({ options: { timezone: ['utc', ''] } } as unknown as Panel, 'Asia/Seoul')).toEqual({ main: 'utc', extra: ['Asia/Seoul'] })
  })

  it('writes the ticks in the zone', () => {
    expect(zoneTicks('utc', [0, 3600])).toEqual(['00:00', '01:00'])
    expect(zoneTicks('Asia/Seoul', [0, 3600])).toEqual(['09:00', '10:00'])
  })

  it('adds a row of time labels on the x scale for each', () => {
    const o = plotOptions({ ...args({}), extraZones: ['utc'] })
    expect(o.axes).toHaveLength(3)
    expect(o.axes?.[1]).toMatchObject({ scale: 'x', side: 2, label: 'UTC' })
    expect(plotOptions(args({})).axes).toHaveLength(2)
  })
})

describe('dragging the time axis', () => {
  afterEach(() => vi.unstubAllGlobals())
  const listeners: Record<string, (e: unknown) => void> = {}
  const setup = (now: number) => {
    vi.stubGlobal('window', { addEventListener: (k: string, f: (e: unknown) => void) => { listeners[k] = f }, removeEventListener: () => {} })
    const axis = { addEventListener: (k: string, f: (e: unknown) => void) => { listeners[`axis-${k}`] = f }, removeEventListener: () => {} }
    const done = vi.fn()
    panByAxis(axis as unknown as HTMLElement, { range: () => ({ fromMs: 0, toMs: 1000 }), width: () => 400, now: () => now, done })
    return done
  }

  it('gives the moved range on release', () => {
    const done = setup(1e12)
    listeners['axis-mousedown']({ button: 0, clientX: 100 })
    listeners['mouseup']({ clientX: 200 })
    expect(done).toHaveBeenCalledWith({ fromMs: -250, toMs: 750 })
  })

  it('moves nothing for a press with no drag, and never past now', () => {
    const none = setup(1e12)
    listeners['axis-mousedown']({ button: 0, clientX: 100 })
    listeners['mouseup']({ clientX: 100 })
    expect(none).not.toHaveBeenCalled()
    const late = setup(800)
    listeners['axis-mousedown']({ button: 0, clientX: 200 })
    listeners['mouseup']({ clientX: 100 })
    expect(late).toHaveBeenCalledWith({ fromMs: -200, toMs: 800 })
  })
})
