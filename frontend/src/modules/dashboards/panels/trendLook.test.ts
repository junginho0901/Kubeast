import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { mount, type FakeNode, type Mounted } from '@/testing/renderTest'

vi.mock('../api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../strings', () => ({}))

import type { Panel } from '../model'
import TrendPanel from './TrendPanel'
import XYPlot from './XYPlot'
import BarValueLabels from './BarValueLabels'
import { strideKeepingHoles, xySeries } from './xy'
import { areaPath, bandPath, barBox, drawnYs, runsOf, scaleMapper, shapedPath, trendLookOf, visibleBarValues, yRangeOf } from './trendLook'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

describe('trendLookOf', () => {
  it('reads the time series draw options', () => {
    const look = trendLookOf({ fillOpacity: 40, lineInterpolation: 'stepAfter', lineStyle: { fill: 'dash' }, pointSize: 8, showPoints: 'always', drawStyle: 'bars', barWidthFactor: 0.5, barAlignment: -1, spanNulls: 3000 })
    expect(look).toMatchObject({ shape: 'stepAfter', dash: '10 10', pointSize: 8, dots: true, bars: true, barWidth: 0.5, barAlign: -1, spanNulls: 3000 })
    expect(look.fill).toBeCloseTo(0.4)
  })

  it('keeps the old defaults when nothing is set, and does not cut the point size as the time series does not', () => {
    expect(trendLookOf({})).toMatchObject({ fill: 0, shape: 'linear', dash: undefined, pointSize: 5, width: 1.5, pointsOnly: false, dots: false, bars: false, barWidth: 0.6, barAlign: 0, spanNulls: false })
    expect(trendLookOf({ pointSize: 30 }).pointSize).toBe(30)
    expect(trendLookOf({ pointSize: 1 }).pointSize).toBe(1)
  })
})

describe('the shaped paths', () => {
  const pts = [{ x: 0, y: 50 }, { x: 50, y: 20 }, { x: 100, y: 80 }]
  it('draws a straight line, steps and a smooth curve differently', () => {
    expect(shapedPath(pts, 'linear')).toBe('M0.00 50.00L50.00 20.00L100.00 80.00')
    expect(shapedPath(pts, 'stepAfter')).toBe('M0.00 50.00L50.00 50.00L50.00 20.00L100.00 20.00L100.00 80.00')
    expect(shapedPath(pts, 'stepBefore')).toBe('M0.00 50.00L0.00 20.00L50.00 20.00L50.00 80.00L100.00 80.00')
    expect(shapedPath(pts, 'smooth')).toBe('M0.00 50.00C25.00 50.00 25.00 20.00 50.00 20.00C75.00 20.00 75.00 80.00 100.00 80.00')
  })
  it('closes the area down to the floor of the plot, and between two lines', () => {
    expect(areaPath(pts, 'linear')).toBe('M0.00 50.00L50.00 20.00L100.00 80.00L100.00 100L0.00 100Z')
    expect(areaPath([], 'linear')).toBe('')
    expect(bandPath([{ x: 0, y: 10 }, { x: 100, y: 20 }], [{ x: 0, y: 60 }, { x: 100, y: 70 }])).toBe('M0.00 10.00L100.00 20.00L100.00 70.00L0.00 60.00Z')
  })
  it('cuts a line at a hole along time, unless the series spans nulls', () => {
    const p = [{ x: 1, y: 1 }, { x: 3, y: 1, gapBefore: true as const }, { x: 4, y: 1 }]
    expect(runsOf(p, false, true).map((r) => r.length)).toEqual([1, 2])
    expect(runsOf(p, true, true).map((r) => r.length)).toEqual([3])
    expect(runsOf(p, 3000, true).map((r) => r.length)).toEqual([3])
    expect(runsOf(p, 1000, true).map((r) => r.length)).toEqual([1, 2])
    expect(runsOf(p, false, false).map((r) => r.length)).toEqual([3])
  })
  it('stands a bar by its alignment', () => {
    expect(barBox(50, 10, { barWidth: 0.5, barAlign: 0 })).toEqual({ left: 47.5, width: 5 })
    expect(barBox(50, 10, { barWidth: 0.5, barAlign: -1 })).toEqual({ left: 45, width: 5 })
    expect(barBox(50, 10, { barWidth: 0.5, barAlign: 1 })).toEqual({ left: 50, width: 5 })
  })
})

describe('the values above bars', () => {
  const item = (width: number) => ({ key: 'k', centre: 50, top: 10, width, text: '1' })
  it('are kept only above a bar at least as wide as the time series\' limit, and all where the width is not known', () => {
    expect(visibleBarValues([item(20)], null).length).toBe(1)
    expect(visibleBarValues([item(20)], 100).length).toBe(0)
    expect(visibleBarValues([item(20)], 140).length).toBe(1)
  })
})

describe('BarValueLabels', () => {
  class Sized {
    cb: (e: { contentRect: { width: number } }[]) => void
    constructor(cb: (e: { contentRect: { width: number } }[]) => void) { this.cb = cb }
    observe() { this.cb([{ contentRect: { width: 100 } }]) }
    disconnect() {}
  }
  it('writes a value only above a bar wide enough for it, and holds it to its bar\'s width', async () => {
    vi.stubGlobal('ResizeObserver', Sized)
    mounted = await mount(createElement(BarValueLabels, { items: [{ key: 'a', centre: 25, top: 10, width: 40, text: 'wide' }, { key: 'b', centre: 75, top: 10, width: 10, text: 'thin' }] }))
    await mounted.settle()
    const spans = mounted.findAll((n) => n.attributes['data-testid'] === 'trend-bar-value')
    vi.stubGlobal('ResizeObserver', undefined)
    expect(spans.map((n) => n.textContent)).toEqual(['wide'])
    expect(String(spans[0].style.maxWidth)).toBe('40%')
  })
})

describe('BarValueLabels, first frame', () => {
  it('measures the layer before the first paint, so a narrow bar\'s value is not drawn for a frame', async () => {
    const create = (document as unknown as { createElement: (n: string) => object }).createElement.bind(document)
    const proto = Object.getPrototypeOf(create('div')) as { getBoundingClientRect?: () => { width: number } }
    proto.getBoundingClientRect = () => ({ width: 100 })
    try {
      mounted = await mount(createElement(BarValueLabels, { items: [{ key: 'a', centre: 25, top: 10, width: 40, text: 'wide' }, { key: 'b', centre: 75, top: 10, width: 10, text: 'thin' }] }))
      await mounted.settle()
      const spans = mounted.findAll((n) => n.attributes['data-testid'] === 'trend-bar-value')
      expect(spans.map((n) => n.textContent)).toEqual(['wide'])
    } finally {
      delete proto.getBoundingClientRect
    }
  })
})

describe('the y axis', () => {
  it('lets the field\'s hard min and max win over the soft ones, which only widen the data\'s range', () => {
    expect(yRangeOf({ values: [5, 30], hardMax: 50, softMax: 100 })).toEqual({ min: 5, max: 50 })
    expect(yRangeOf({ values: [5, 30], hardMin: 10, softMin: 0 })).toEqual({ min: 10, max: 30 })
    expect(yRangeOf({ values: [5, 30], softMin: 0, softMax: 100 })).toEqual({ min: 0, max: 100 })
    expect(yRangeOf({ values: [5, 30], softMin: 10, softMax: 20 })).toEqual({ min: 5, max: 30 })
  })
  it('reaches as far below zero as above with centred zero, and widens a collapsed range', () => {
    expect(yRangeOf({ values: [-5, 30], centered: true })).toEqual({ min: -30, max: 30 })
    const flat = yRangeOf({ values: [7, 7] })
    expect(flat.max).toBeGreaterThan(flat.min)
  })
  it('lays a log axis over the positive values only, and reads no hard or soft bound there, as the time series does not', () => {
    expect(yRangeOf({ values: [-3, 0, 1, 100], log: true })).toEqual({ min: 1, max: 100 })
    expect(yRangeOf({ values: [2, 100], log: true, hardMin: 5, softMax: 1000 })).toEqual({ min: 2, max: 100 })
    const log = scaleMapper({ type: 'log', log: 10 })
    expect(log(100)).toBeCloseTo(2)
    expect(log(0)).toBe(-Infinity)
    expect(scaleMapper({ type: 'log', log: 2 })(8)).toBeCloseTo(3)
    expect(scaleMapper({ type: 'symlog', linearThreshold: 1 })(0)).toBe(0)
    expect(scaleMapper(undefined)(7)).toBe(7)
  })
})

describe('a long series with a hole', () => {
  it('still breaks at the hole once it is thinned to 1,000 points', () => {
    const times = Array.from({ length: 2500 }, (_, i) => i + 1)
    // 2,499 points are thinned to every third one; the point after the hole (time 1002, place 1000) is not one of them
    const values = times.map((t) => (t === 1001 ? null : t))
    const { series } = xySeries({ kind: 'trend' } as unknown as Panel, [{ refId: 'A', name: 'a', labels: {}, times, values }])
    const pts = series[0].points
    expect(pts.length).toBeLessThanOrEqual(1000)
    // the point kept after the hole carries the break
    const marked = pts.filter((p) => p.gapBefore)
    expect(marked.length).toBe(1)
    expect(marked[0].x).toBeGreaterThanOrEqual(1002)
    expect(runsOf(pts, false, true).length).toBe(2)
  })
  it('moves a hole on a dropped point to the next kept one, and leaves a short series alone', () => {
    const pts = Array.from({ length: 6 }, (_, i) => (i === 1 ? { x: i, y: 1, gapBefore: true as const } : { x: i, y: 1 }))
    expect(strideKeepingHoles(pts, 10)).toBe(pts)
    const thin = strideKeepingHoles(pts, 3)
    expect(thin.map((p) => p.x)).toEqual([0, 2, 4])
    expect(thin.map((p) => !!p.gapBefore)).toEqual([false, true, false])
  })
})

describe('what is drawn: transform, then stacking', () => {
  const s = (ys: number[]) => ({ points: ys.map((y, i) => ({ x: i + 1, y })) })
  it('negates, flattens and stacks with the time series\' functions', () => {
    expect(drawnYs([s([1, 2])], ['negative-Y'], [{ mode: 'none', group: 'A' }], new Set())).toEqual([[-1, -2]])
    expect(drawnYs([s([4, 9])], ['constant'], [{ mode: 'none', group: 'A' }], new Set())).toEqual([[4, 4]])
    const plan = [{ mode: 'normal' as const, group: 'A' }, { mode: 'normal' as const, group: 'A' }]
    expect(drawnYs([s([10, 20]), s([5, 5])], [undefined, undefined], plan, new Set())).toEqual([[10, 20], [15, 25]])
    expect(drawnYs([s([10, 20]), s([5, 5])], [undefined, undefined], plan, new Set([0]))).toEqual([[10, 20], [5, 5]])
    const pct = [{ mode: 'percent' as const, group: 'A' }, { mode: 'percent' as const, group: 'A' }]
    expect(drawnYs([s([10, 30]), s([10, 10])], [undefined, undefined], pct, new Set())).toEqual([[50, 75], [100, 100]])
  })
})

const frame = (name: string, values: (number | null)[], refId = 'A') => ({ refId, name, labels: { pod: name }, times: [1, 2, 3], values })
const named = (x: number[], a: (number | null)[], more: (number | null)[][] = []) => [frame('x', x), frame('a', a), ...more.map((v, i) => frame(`b${i}`, v, 'B'))]

async function draw(custom: Record<string, unknown>, frames: ReturnType<typeof named>, extra: Partial<Panel> = {}): Promise<Mounted> {
  const panel: Panel = { kind: 'trend', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }], ext: { 'fieldConfig.defaults.custom': custom }, ...extra } as unknown as Panel
  mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, null,
    createElement(TrendPanel, { panel, title: 't', result: { frames, moreSeries: 0, logs: [], logsTruncated: false } as never, fromMs: 0, toMs: 4000 }))))
  await mounted.settle()
  return mounted
}
const byId = (m: Mounted, id: string): FakeNode[] => m.findAll((n) => n.attributes['data-testid'] === id)
const axisText = (m: Mounted): string => byId(m, 'xy-y-axis')[0]?.textContent ?? ''
const dOf = (m: Mounted): string => byId(m, 'trend-path')[0]?.attributes.d ?? ''

describe('a trend panel', () => {
  it('draws the line in the shape the options say, filled and dashed', async () => {
    const m = await draw({ fillOpacity: 30, lineInterpolation: 'stepAfter', lineStyle: { fill: 'dash' } }, named([1, 2, 3], [10, 20, 30]))
    expect(byId(m, 'trend-fill')[0].attributes['fill-opacity']).toBe('0.3')
    expect(dOf(m)).toBe('M0.00 100.00L50.00 100.00L50.00 50.00L100.00 50.00L100.00 0.00')
    expect(byId(m, 'trend-path')[0].attributes['stroke-dasharray']).toBe('10 10')
  })

  it('widens the y axis to the soft bounds and lets the field\'s hard max win', async () => {
    const soft = await draw({ axisSoftMax: 100 }, named([1, 2, 3], [10, 20, 30]))
    expect(axisText(soft)).toContain('100')
    await mounted?.unmount()
    const hard = await draw({ axisSoftMax: 100 }, named([1, 2, 3], [10, 20, 30]), { fieldDefaults: { max: 50 } } as Partial<Panel>)
    expect(axisText(hard)).toContain('50')
    expect(axisText(hard)).not.toContain('100')
  })

  it('lays the points out on a log axis', async () => {
    const m = await draw({ scaleDistribution: { type: 'log', log: 10 } }, named([1, 2, 3], [1, 10, 100]))
    expect(dOf(m)).toBe('M0.00 100.00L50.00 50.00L100.00 0.00')
  })

  it('stacks series over the same x, and transforms a series', async () => {
    const stacked = await draw({ stacking: { mode: 'normal', group: 'A' } }, named([1, 2, 3], [10, 20, 30], [[5, 5, 5]]))
    expect(axisText(stacked)).toContain('35')
    await mounted?.unmount()
    const negative = await draw({}, named([1, 2, 3], [10, 20, 30]), { overrides: [{ matcher: { kind: 'byName', value: 'a' }, set: { 'custom.transform': 'negative-Y' } }] } as Partial<Panel>)
    expect(axisText(negative)).toContain('-30')
    await mounted?.unmount()
    // as the time series, a transform set as the panel's default is not read, only an override's
    const byDefault = await draw({ transform: 'negative-Y' }, named([1, 2, 3], [10, 20, 30]))
    expect(axisText(byDefault)).not.toContain('-')
  })

  it('stands a stacked bar on the one under it and fills a stacked area as a band', async () => {
    const bars = await draw({ stacking: { mode: 'normal', group: 'A' }, drawStyle: 'bars' }, named([1, 2, 3], [10, 20, 30], [[5, 5, 5]]))
    const rects = byId(bars, 'trend-bar')
    expect(rects.length).toBe(6)
    const num = (n: FakeNode, key: string) => Number(n.attributes[key])
    // the second series' bar at x = 2 ends where the first one's top is
    expect(num(rects[4], 'y') + num(rects[4], 'height')).toBeCloseTo(num(rects[1], 'y'), 1)
    expect(num(rects[4], 'height')).toBeGreaterThan(0)
    await mounted?.unmount()
    const area = await draw({ stacking: { mode: 'normal', group: 'A' }, fillOpacity: 30 }, named([1, 2, 3], [10, 20, 30], [[5, 5, 5]]))
    const fills = byId(area, 'trend-fill').map((n) => n.attributes.d)
    expect(fills[0]).toContain('L100.00 100L0.00 100Z')
    expect(fills[1]).not.toContain('L100.00 100L')
    expect(fills[1].endsWith('Z')).toBe(true)
  })

  it('cuts the line where a log axis has no place for the value', async () => {
    const m = await draw({ scaleDistribution: { type: 'log', log: 10 } }, [frame('a', [10, 0, 100])])
    expect(dOf(m).match(/M/g)?.length).toBe(2)
  })

  it('reaches the thresholds the time series reaches, and reads percentage steps against the field\'s min and max, else the data', async () => {
    const abs = { mode: 'absolute', steps: [{ color: 'state-ok', value: null }, { color: 'state-crit', value: 80 }] }
    const reach = await draw({ thresholdsStyle: { mode: 'line' } }, named([1, 2, 3], [10, 20, 30]), { fieldDefaults: { thresholds: abs } } as Partial<Panel>)
    expect(axisText(reach)).toContain('80')
    expect(byId(reach, 'trend-threshold-line').length).toBe(1)
    await mounted?.unmount()
    const pct = { mode: 'percentage', steps: [{ color: 'state-ok', value: null }, { color: 'state-crit', value: 80 }] }
    // with no min or max on the field the steps are read against all the series drawn (10 to 30): 80 percent is 26
    const none = await draw({ thresholdsStyle: { mode: 'line' } }, named([1, 2, 3], [10, 20, 30]), { fieldDefaults: { thresholds: pct } } as Partial<Panel>)
    expect(byId(none, 'trend-threshold-line').length).toBe(1)
    await mounted?.unmount()
    const withRange = await draw({ thresholdsStyle: { mode: 'line' } }, named([1, 2, 3], [10, 20, 30]), { fieldDefaults: { thresholds: pct, min: 0, max: 100 } } as Partial<Panel>)
    expect(byId(withRange, 'trend-threshold-line').length).toBe(1)
  })

  it('leaves the plot of a chart that sets no axis as it was', async () => {
    mounted = await mount(createElement(XYPlot, { yTop: '1', yBottom: '0', xLeft: 'a', xRight: 'b', label: 'l', testId: 'plain', children: null }))
    await mounted.settle()
    const cls = byId(mounted, 'xy-y-axis')[0].attributes.class ?? ''
    expect(cls).not.toContain('border')
    expect(cls).not.toContain('pr-1')
  })

  it('draws bars from the floor instead of a line', async () => {
    const m = await draw({ drawStyle: 'bars' }, named([1, 2, 3], [10, 20, 30]))
    expect(byId(m, 'trend-bar').length).toBe(3)
    expect(byId(m, 'trend-path').length).toBe(0)
  })

  it('cuts the line at a hole along time unless it spans nulls', async () => {
    const one = [frame('a', [10, null, 30])]
    const cut = await draw({}, one)
    expect(dOf(cut).match(/M/g)?.length).toBe(2)
    await mounted?.unmount()
    const joined = await draw({ spanNulls: true }, one)
    expect(dOf(joined).match(/M/g)?.length).toBe(1)
  })

  it('shows the thresholds as lines and areas as asked', async () => {
    const thresholds = { mode: 'absolute', steps: [{ color: 'state-ok', value: null }, { color: 'state-crit', value: 20 }] }
    const line = await draw({ thresholdsStyle: { mode: 'line' } }, named([1, 2, 3], [10, 20, 30]), { fieldDefaults: { thresholds } } as Partial<Panel>)
    expect(byId(line, 'trend-threshold-line').length).toBe(1)
    expect(byId(line, 'trend-threshold-area').length).toBe(0)
    await mounted?.unmount()
    const both = await draw({ thresholdsStyle: { mode: 'line+area' } }, named([1, 2, 3], [10, 20, 30]), { fieldDefaults: { thresholds } } as Partial<Panel>)
    expect(byId(both, 'trend-threshold-area').length).toBe(2)
    await mounted?.unmount()
    const off = await draw({}, named([1, 2, 3], [10, 20, 30]), { fieldDefaults: { thresholds } } as Partial<Panel>)
    expect(byId(off, 'trend-threshold-line').length + byId(off, 'trend-threshold-area').length).toBe(0)
  })

  it('sets the y axis out as the axis options say', async () => {
    const hidden = await draw({ axisPlacement: 'hidden' }, named([1, 2, 3], [10, 20, 30]))
    expect(byId(hidden, 'xy-y-axis').length).toBe(0)
    await mounted?.unmount()
    const labelled = await draw({ axisLabel: 'requests', axisPlacement: 'right', axisGridShow: false }, named([1, 2, 3], [10, 20, 30]))
    expect(byId(labelled, 'xy-y-label')[0].textContent).toBe('requests')
    // a right axis stands in the second column, after the plot
    expect(String(byId(labelled, 'xy-y-axis')[0].style.gridColumn)).toBe('2')
  })

  it('writes the value above each bar on request, and not on stacked bars', async () => {
    const m = await draw({ drawStyle: 'bars', showValues: true }, named([1, 2, 3], [10, 20, 30]))
    expect(byId(m, 'trend-bar-value').map((n) => n.textContent)).toEqual(['10', '20', '30'])
    await mounted?.unmount()
    const off = await draw({ drawStyle: 'bars' }, named([1, 2, 3], [10, 20, 30]))
    expect(byId(off, 'trend-bar-value').length).toBe(0)
    await mounted?.unmount()
    const stacked = await draw({ drawStyle: 'bars', showValues: true, stacking: { mode: 'normal', group: 'A' } }, named([1, 2, 3], [10, 20, 30], [[5, 5, 5]]))
    expect(byId(stacked, 'trend-bar-value').length).toBe(0)
  })

  it('gives a series of another unit an axis of its own on the right, read on its own scale', async () => {
    const frames = named([1, 2, 3], [10, 20, 30], [[1, 2, 3]])
    const one = await draw({}, frames)
    expect(byId(one, 'xy-y2-axis').length).toBe(0)
    await mounted?.unmount()
    const two = await draw({}, frames, { overrides: [{ matcher: { kind: 'byName', value: 'b0' }, set: { unit: 'percent' } }] } as Partial<Panel>)
    const second = byId(two, 'xy-y2-axis')[0]
    expect(second).toBeDefined()
    expect(second.textContent).toContain('%')
    // the plot is column 1 and the second axis follows it
    expect(String(second.style.gridColumn)).toBe('3')
    expect(String(byId(two, 'xy-y-axis')[0].style.gridColumn)).toBe('1')
    const paths = byId(two, 'trend-path').map((n) => n.attributes.d)
    // 1..3 on its own axis spans the plot as 10..30 does on the first
    expect(paths[1]).toBe(paths[0])
  })

  it('writes the value of a negative bar under it, and hides the layer of values from assistive technology', async () => {
    const m = await draw({ drawStyle: 'bars', showValues: true }, named([1, 2, 3], [-5, 10, -3]))
    const spans = byId(m, 'trend-bar-value')
    expect(spans.map((n) => n.textContent)).toEqual(['-5', '10', '-3'])
    expect(spans.map((n) => n.attributes['data-below'])).toEqual(['true', undefined, 'true'])
    expect(byId(m, 'trend-bar-values')[0].attributes['aria-hidden']).toBeDefined()
    expect(byId(m, 'xy-overlay')[0].attributes['aria-hidden']).toBeDefined()
  })

  it('gives the second axis its own width and border', async () => {
    const frames = named([1, 2, 3], [10, 20, 30], [[1, 2, 3]])
    const m = await draw({}, frames, { overrides: [{ matcher: { kind: 'byName', value: 'b0' }, set: { unit: 'percent', 'custom.axisWidth': 80, 'custom.axisBorderShow': true } }] } as Partial<Panel>)
    const first = byId(m, 'xy-y-axis')[0]
    const second = byId(m, 'xy-y2-axis')[0]
    expect(String(second.style.width)).toBe('80px')
    expect(first.style.width).toBeUndefined()
    expect(String(second.attributes.class)).toContain('border-stroke-neutral-muted')
    expect(String(first.attributes.class)).not.toContain('border-stroke-neutral-muted')
  })

  it('puts two axes on the same side one after the other, beside the plot', async () => {
    const frames = named([1, 2, 3], [10, 20, 30], [[1, 2, 3]])
    const m = await draw({ axisPlacement: 'right' }, frames, { overrides: [{ matcher: { kind: 'byName', value: 'b0' }, set: { unit: 'percent' } }] } as Partial<Panel>)
    // the plot is column 1, the first axis is column 2 and the second one column 3
    expect(String(byId(m, 'xy-y-axis')[0].style.gridColumn)).toBe('2')
    expect(String(byId(m, 'xy-y2-axis')[0].style.gridColumn)).toBe('3')
  })

  it('reads a third unit on a scale of its own too, though only two axes have their words', async () => {
    const frames = named([1, 2, 3], [10, 20, 30], [[1, 2, 3], [100, 200, 300]])
    const m = await draw({}, frames, { overrides: [
      { matcher: { kind: 'byName', value: 'b0' }, set: { unit: 'percent' } },
      { matcher: { kind: 'byName', value: 'b1' }, set: { unit: 'bytes' } },
    ] } as Partial<Panel>)
    const paths = byId(m, 'trend-path').map((n) => n.attributes.d)
    expect(paths.length).toBe(3)
    expect(paths[1]).toBe(paths[0])
    expect(paths[2]).toBe(paths[0])
    expect(byId(m, 'xy-y2-axis').length).toBe(1)
  })

  it('fills the area down to another series', async () => {
    const m = await draw({}, named([1, 2, 3], [10, 20, 30], [[1, 2, 3]]), {
      overrides: [{ matcher: { kind: 'byName', value: 'a' }, set: { 'custom.fillBelowTo': 'b0' } }],
    } as Partial<Panel>)
    expect(byId(m, 'trend-fill-below').length).toBe(1)
  })
})
