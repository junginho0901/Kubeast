import { createElement, type ComponentType } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('./api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))

import en from '@/i18n/locales/en.json'
import own from './locales/en.json'
import ko from './locales/ko.json'
import { addDashboardsStrings } from './strings'
import { DRAWN_KINDS, type Panel } from './model'
import type { Frame } from './queries'
import type { PanelProps, PanelResult } from './panels/common'
import HeatmapPanel from './panels/HeatmapPanel'
import HistogramPanel from './panels/HistogramPanel'
import BarChartPanel from './panels/BarChartPanel'
import PieChartPanel from './panels/PieChartPanel'
import { PANEL_BODIES } from './panels/bodies'
import { BAR_MAX_X, barItemsOf, barModelOf, barRangeOf, barSpansOf, extentOf, heatColorOf, heatmapGrid, heatStrength, histogramOf, HEAT_MAX_COLS, HEAT_MAX_ROWS, orientationOf, partsOf, pieLabelPlan, pieLabelsFit, slicesOf } from './panels/distribution'
import { panelShown } from './panelState'
import { suggestKinds, shapeOfFrames } from './edit/viz/suggest'
import { getAt, parseOptions, setAt, withLabel } from './edit/panel/kindValues'
import { NUMERIC_KINDS } from './queries'

// The heatmap, histogram, bar chart and pie chart kinds: what each draws from the series already read, in which token,
// the options by Grafana's names, what the chat is told, and where the editor suggests them.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const frame = (name: string, values: (number | null)[], labels: Record<string, string> = {}): Frame => ({
  refId: 'A', name, labels, times: values.map((_, i) => 1_000 + i * 30), values,
})
const result = (frames: Frame[]): PanelResult => ({ frames, moreSeries: 0, logs: [], logsTruncated: false })
const draw = (Kind: ComponentType<PanelProps>, panel: Panel, res: PanelResult) =>
  renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(Kind, { panel, title: '', result: res, fromMs: 0, toMs: 600_000 })))
const attr = (html: string, name: string) => [...html.matchAll(new RegExp(`${name}="([^"]*)"`, 'g'))].map((m) => m[1])

describe('registration', () => {
  it('the four kinds are drawn, have a body and read numbers', () => {
    for (const k of ['heatmap', 'histogram', 'barchart', 'piechart']) {
      expect(DRAWN_KINDS).toContain(k)
      expect(PANEL_BODIES[k]).toBeTypeOf('function')
      expect(NUMERIC_KINDS).toContain(k)
      expect(own.dashboards.edit.wb.kind[k as 'heatmap']).toBeTruthy()
      expect(ko.dashboards.edit.wb.kind[k as 'heatmap']).toBeTruthy()
    }
  })
})

describe('heatmap', () => {
  // cumulative `le` buckets at two moments: 1, 4, 10 observations by 0.1, 0.5 and +Inf; then 2, 2, 12
  const buckets = [
    frame('b', [1, 2], { le: '0.1' }),
    frame('b', [4, 2], { le: '0.5' }),
    frame('b', [10, 12], { le: '+Inf' }),
  ]

  it('turns le series from running totals into counts per bucket, ordered by bound whatever the series order', () => {
    const grid = heatmapGrid({ kind: 'heatmap' }, [buckets[2], buckets[0], buckets[1]])
    expect(grid.fromLe).toBe(true)
    expect(grid.rows.map((r) => r.label)).toEqual(['0.1', '0.5', '+Inf'])
    expect(grid.cells).toEqual([[1, 2], [3, 0], [6, 10]])
    expect(grid.max).toBe(10)
  })

  it('adds series that differ in other labels together before it reads a bucket against the one below', () => {
    const two = [
      frame('a', [100], { le: '1', instance: 'a' }), frame('a', [120], { le: '+Inf', instance: 'a' }),
      frame('b', [50], { le: '1', instance: 'b' }), frame('b', [60], { le: '+Inf', instance: 'b' }),
    ]
    const grid = heatmapGrid({ kind: 'heatmap' }, two)
    // 100 + 50 by 1; 120 + 60 in all, so 30 above 1
    expect(grid.rows.map((r) => r.label)).toEqual(['1', '+Inf'])
    expect(grid.cells).toEqual([[150], [30]])
  })

  it('reads the layout ge as totals from each bound up, and unknown as one row a series', () => {
    // totals from each bound up shrink with the bound: 10, 4, 1 at the first moment
    const fromAbove = [frame('b', [10], { le: '0.1' }), frame('b', [4], { le: '0.5' }), frame('b', [1], { le: '+Inf' })]
    const ge = heatmapGrid({ kind: 'heatmap', options: { rowsFrame: { layout: 'ge' } } }, fromAbove)
    expect(ge.cells).toEqual([[6], [3], [1]])
    const own = heatmapGrid({ kind: 'heatmap', options: { rowsFrame: { layout: 'unknown' } } }, buckets)
    expect(own.fromLe).toBe(false)
    expect(own.cells).toEqual([[1, 2], [4, 2], [10, 12]])
  })

  it('counts raw values into bins with calculate', () => {
    const grid = heatmapGrid({ kind: 'heatmap', options: { calculate: true } }, [frame('a', [0, 10]), frame('b', [0, 10])])
    expect(grid.rows).toHaveLength(20)
    expect(grid.cells[0]).toEqual([2, null])
    expect(grid.cells[19]).toEqual([null, 2])
  })

  it('folds a crowd into at most 40 rows and 80 columns, so the picture stays small', () => {
    const many = Array.from({ length: 200 }, (_, i) => frame('s', Array.from({ length: 300 }, () => 1), { le: String(i + 1) }))
    const grid = heatmapGrid({ kind: 'heatmap' }, many)
    expect(grid.rows.length).toBeLessThanOrEqual(HEAT_MAX_ROWS)
    expect(grid.times.length).toBeLessThanOrEqual(HEAT_MAX_COLS)
    expect(grid.folded).toBe(true)
    const html = draw(HeatmapPanel, { kind: 'heatmap' }, result(many))
    expect(attr(html, 'data-testid').filter((t) => t === 'heatmap-cell').length).toBeLessThanOrEqual(HEAT_MAX_ROWS * HEAT_MAX_COLS)
  })

  it('draws cells in the series token with strength by count, and says its rows in words', () => {
    const html = draw(HeatmapPanel, { kind: 'heatmap', fieldDefaults: { color: { mode: 'fixed', token: 'state-warn' } } }, result(buckets))
    expect(html).toContain('var(--color-state-warn)')
    expect(html).not.toMatch(/#[0-9a-f]{3,6}/i)
    expect(html).toContain('3 bucket rows.')
    expect(html).toContain('turned into counts per bucket')
    const opacity = attr(html, 'fill-opacity').map(Number)
    expect(Math.max(...opacity)).toBe(1)
  })

  it('reverses the rows with yAxis.reverse', () => {
    const grid = heatmapGrid({ kind: 'heatmap', options: { yAxis: { reverse: true } } }, buckets)
    expect(grid.rows.map((r) => r.label)).toEqual(['+Inf', '0.5', '0.1'])
  })
})

describe('histogram', () => {
  const values = Array.from({ length: 10 }, (_, i) => i)

  it('counts values into bucketCount equal bins and puts the largest in the last', () => {
    const h = histogramOf({ kind: 'histogram', options: { bucketCount: 5 } }, [frame('a', values)])
    expect(h.series[0].counts).toEqual([2, 2, 2, 2, 2])
    expect(h.edges).toHaveLength(6)
    expect(h.edges[0]).toBe(0)
    expect(h.edges[5]).toBe(9)
  })

  it('takes bucketSize and bucketOffset, and combine makes one series', () => {
    const h = histogramOf({ kind: 'histogram', options: { bucketSize: 5, bucketOffset: 0 } }, [frame('a', values), frame('b', [3])])
    expect(h.edges).toEqual([0, 5, 10])
    expect(h.series.map((s) => s.counts)).toEqual([[5, 5], [1, 0]])
    const c = histogramOf({ kind: 'histogram', options: { bucketSize: 5, combine: true } }, [frame('a', values), frame('b', [3])])
    expect(c.series).toHaveLength(1)
    expect(c.series[0].counts).toEqual([6, 5])
  })

  it('never draws more than 100 bins', () => {
    const h = histogramOf({ kind: 'histogram', options: { bucketSize: 1 } }, [frame('a', Array.from({ length: 1000 }, (_, i) => i))])
    expect(h.edges.length - 1).toBeLessThanOrEqual(100)
  })

  it('draws a bar a non-empty bin per series in its colour', () => {
    const html = draw(HistogramPanel, { kind: 'histogram', options: { bucketCount: 5 } }, result([frame('a', values), frame('b', [1, 1])]))
    expect(attr(html, 'data-count').length).toBe(5 + 1)
    expect(html).toContain('var(--color-series-1)')
    expect(html).toContain('var(--color-series-2)')
  })
})

describe('bar chart', () => {
  const res = result([frame('a', [50], { pod: 'web' }), frame('b', [150], { pod: 'db' })])

  it('draws a bar a series, as long as its value between min and max, upright for few bars', () => {
    const html = draw(BarChartPanel, { kind: 'barchart', fieldDefaults: { min: 0, max: 200 } }, res)
    expect(attr(html, 'data-orientation')).toEqual(['vertical'])
    expect(attr(html, 'data-percent')).toEqual(['25.0', '75.0'])
    expect(attr(html, 'data-token')).toEqual(['series-1', 'series-2'])
  })

  it('lies down with orientation horizontal or for many bars, names its bars by xField', () => {
    const horizontal = draw(BarChartPanel, { kind: 'barchart', options: { orientation: 'horizontal', xField: 'pod' }, fieldDefaults: { min: 0, max: 200 } }, res)
    expect(attr(horizontal, 'data-orientation')).toEqual(['horizontal'])
    expect(horizontal).toContain('>web</span>')
    expect(horizontal).toContain('>db</span>')
    expect(orientationOf({ kind: 'barchart' }, 9)).toBe('horizontal')
    expect(orientationOf({ kind: 'barchart', options: { orientation: 'vertical' } }, 30)).toBe('vertical')
    expect(barItemsOf({ kind: 'barchart', options: { xField: 'pod' } }, res.frames).map((b) => b.name)).toEqual(['web', 'db'])
  })

  it('writes no value over the bars with showValue never, only for a screen reader', () => {
    const html = draw(BarChartPanel, { kind: 'barchart', options: { showValue: 'never' } }, res)
    expect(html).toContain('class="sr-only"')
  })
})

describe('pie chart', () => {
  const res = result([frame('a', [1]), frame('b', [3]), frame('c', [0]), frame('d', [null])])

  it('makes a slice of each positive value, with its share', () => {
    const slices = slicesOf({ kind: 'piechart' }, res.frames)
    expect(slices.map((s) => [s.name, s.percent])).toEqual([['a', 25], ['b', 75]])
    expect(slices[1].from).toBeCloseTo(0.25)
    expect(slices[1].to).toBeCloseTo(1)
  })

  it('draws slices in series tokens, a hole for a donut, and the legend values it is asked for', () => {
    const pie = draw(PieChartPanel, { kind: 'piechart' }, res)
    expect(attr(pie, 'data-token')).toEqual(['series-1', 'series-2'])
    expect(attr(pie, 'data-percent')).toEqual(['25.0', '75.0'])
    expect(pie).not.toContain('font-mono')
    const donut = draw(PieChartPanel, { kind: 'piechart', options: { pieType: 'donut', legend: { values: ['percent'] } } }, res)
    expect(donut).toContain('font-mono text-fg-neutral">75.0%')
    expect(donut).toContain('A 22 22')
    expect(pie).not.toContain('A 22 22')
    expect(draw(PieChartPanel, { kind: 'piechart', options: { legend: { showLegend: false } } }, res)).not.toContain('piechart-legend')
  })

  it('says so for no positive value', () => {
    expect(draw(PieChartPanel, { kind: 'piechart' }, result([frame('a', [0])]))).toContain('No positive value')
  })
})

describe('what the chat is told', () => {
  const read = { result: result([frame('b', [1, 2], { le: '1' }), frame('b', [3, 4], { le: '+Inf' })]), readAt: 1, loading: false } as unknown as Parameters<typeof panelShown>[0]

  it('a count of parts and whether the rows are le buckets, never a value or a name', () => {
    expect(partsOf('heatmap', { kind: 'heatmap' }, result([frame('b', [1], { le: '1' }), frame('b', [3], { le: '+Inf' })]))).toEqual({ parts: 2, buckets_from_le: true })
    expect(partsOf('piechart', { kind: 'piechart' }, result([frame('a', [1]), frame('b', [0])]))).toEqual({ parts: 1 })
    expect(partsOf('barchart', { kind: 'barchart' }, result([frame('a', [1]), frame('b', [0])]))).toEqual({ parts: 2 })
    expect(partsOf('histogram', { kind: 'histogram', options: { bucketCount: 4 } }, result([frame('a', [1, 2, 3])]))).toEqual({ parts: 4 })
    expect(partsOf('timeseries', { kind: 'timeseries' }, result([frame('a', [1])]))).toBeNull()
    const shown = panelShown(read, 'Latency', 'heatmap', undefined, { kind: 'heatmap' })
    expect(shown.parts).toBe(2)
    expect(shown.buckets_from_le).toBe(true)
    expect(JSON.stringify(shown)).not.toMatch(/"values"|"b"/)
  })
})

describe('the suggestions', () => {
  const labelled = (le: string, values: number[]) => ({ values, labels: { le } })
  it('suggests a heatmap first for le series over time', () => {
    const shape = shapeOfFrames([labelled('0.1', [1, 2, 3]), labelled('+Inf', [3, 4, 5])])
    expect(shape.buckets).toBe(true)
    expect(suggestKinds(shape)[0]).toMatchObject({ kind: 'heatmap', reason: 'latencyBuckets' })
    expect(suggestKinds(shapeOfFrames([{ values: [1, 2, 3] }, { values: [3, 4, 5] }])).map((k) => k.kind)).not.toContain('heatmap')
  })

  it('suggests a histogram from ten points, and bars and a pie for a few non-negative values at one time', () => {
    expect(suggestKinds(shapeOfFrames([{ values: Array.from({ length: 12 }, (_, i) => i) }])).map((k) => k.kind)).toContain('histogram')
    expect(suggestKinds(shapeOfFrames([{ values: [1, 2, 3] }])).map((k) => k.kind)).not.toContain('histogram')
    expect(suggestKinds(shapeOfFrames([{ values: [1] }, { values: [2] }])).map((k) => k.kind)).toEqual(expect.arrayContaining(['barchart', 'piechart']))
    expect(suggestKinds(shapeOfFrames([{ values: [-1] }, { values: [2] }])).map((k) => k.kind)).not.toContain('piechart')
  })
})

describe('the editor options', () => {
  it('reads and writes Grafana option names by dotted path, and drops what it leaves empty', () => {
    const bag = parseOptions('{"rowsFrame":{"layout":"le"},"other":1}') as Record<string, unknown>
    expect(getAt(bag, 'rowsFrame.layout')).toBe('le')
    expect(JSON.parse(setAt(bag, 'rowsFrame.layout', 'ge'))).toEqual({ rowsFrame: { layout: 'ge' }, other: 1 })
    expect(JSON.parse(setAt(bag, 'rowsFrame.layout', undefined))).toEqual({ other: 1 })
    expect(setAt({ pieType: 'donut' }, 'pieType', undefined)).toBe('')
    expect(parseOptions('{')).toBeNull()
    expect(parseOptions('')).toEqual({})
    expect(withLabel({ displayLabels: ['value'] }, 'percent', true)).toEqual(['value', 'percent'])
    expect(withLabel({ displayLabels: ['name', 'value'] }, 'value', false)).toEqual(['name'])
  })
})

// 210 series of a day at 60 s: 302 thousand values, well past what Math.min(...values) takes on any stack
const day = (n: number, extra: Record<string, string> = {}) => Array.from({ length: n }, (_, s) => ({
  refId: 'A', name: `s${s}`, labels: { ...extra }, times: Array.from({ length: 1440 }, (_, i) => 1_000 + i * 60), values: Array.from({ length: 1440 }, (_, i) => (i * 7 + s) % 500),
} as Frame))

describe('a day of 210 series (KA1)', () => {
  const big = day(210)
  it('counts, bins and measures it without a RangeError', () => {
    expect(extentOf(big.flatMap((f) => f.values))).toEqual({ min: 0, max: 499 })
    const h = histogramOf({ kind: 'histogram' }, big)
    expect(h.series).toHaveLength(210)
    expect(h.max).toBeGreaterThan(0)
    const grid = heatmapGrid({ kind: 'heatmap', options: { calculate: true } }, big)
    expect(grid.rows).toHaveLength(20)
    expect(grid.times.length).toBeLessThanOrEqual(HEAT_MAX_COLS)
    expect(partsOf('histogram', { kind: 'histogram' }, result(big))).toEqual({ parts: 30 })
    expect(barModelOf({ kind: 'barchart', options: { xField: 'time' } }, big).xs.length).toBeLessThanOrEqual(BAR_MAX_X)
    const read = { result: result(big), readAt: 1, loading: false } as unknown as Parameters<typeof panelShown>[0]
    expect(panelShown(read, 'Big', 'histogram', undefined, { kind: 'histogram' }).parts).toBe(30)
    expect(draw(HistogramPanel, { kind: 'histogram' }, result(big))).toContain('histogram-bar')
  })
})

describe('bar chart as Grafana lays it out (KA2)', () => {
  const two = result([
    { ...frame('web', [4]), refId: 'A' }, { ...frame('db', [6]), refId: 'A' },
    { ...frame('web', [1]), refId: 'B' }, { ...frame('db', [2]), refId: 'B' },
  ])
  it('groups one query a value series over the same names, side by side', () => {
    const m = barModelOf({ kind: 'barchart' }, two.frames)
    expect(m.xs).toEqual(['web', 'db'])
    expect(m.series.map((s) => s.name)).toEqual(['A', 'B'])
    expect(m.cells.map((r) => r.map((c) => c?.value))).toEqual([[4, 1], [6, 2]])
    const html = draw(BarChartPanel, { kind: 'barchart', fieldDefaults: { min: 0, max: 10 } }, two)
    expect(attr(html, 'data-percent')).toEqual(['40.0', '10.0', '60.0', '20.0'])
    expect(attr(html, 'data-token')).toEqual(['series-1', 'series-2', 'series-1', 'series-2'])
  })
  it('stacks normal on top of one another and percent as a share of each x', () => {
    const normal = barSpansOf(barModelOf({ kind: 'barchart', options: { stacking: 'normal' } }, two.frames))
    expect(normal[0].map((b) => [b.from, b.to])).toEqual([[0, 4], [4, 5]])
    expect(normal[1].map((b) => [b.from, b.to])).toEqual([[0, 6], [6, 8]])
    const pm = barModelOf({ kind: 'barchart', options: { stacking: 'percent' } }, two.frames)
    expect(barSpansOf(pm)[0].map((b) => [b.from, b.to])).toEqual([[0, 80], [80, 100]])
    expect(barRangeOf(pm, barSpansOf(pm))).toEqual({ min: 0, max: 100 })
    const html = draw(BarChartPanel, { kind: 'barchart', options: { stacking: 'normal' }, fieldDefaults: { min: 0, max: 10 } }, two)
    expect(attr(html, 'data-stacking')).toEqual(['normal'])
    expect(html).toContain('bottom:40%')
  })
  it('puts the moments on the x axis with xField time, and names an option it cannot draw', () => {
    const m = barModelOf({ kind: 'barchart', options: { xField: 'time' } }, [frame('a', [1, 2, 3]), frame('b', [4, 5, 6])])
    expect(m.timeX).toBe(true)
    expect(m.xs).toHaveLength(3)
    expect(m.series.map((s) => s.name)).toEqual(['a', 'b'])
    expect(m.cells[2].map((c) => c?.value)).toEqual([3, 6])
    const html = draw(BarChartPanel, { kind: 'barchart', options: { colorByField: 'x' } }, two)
    expect(html).toContain('Not drawn: the option colorByField.')
  })
  it('starts a negative bar at zero, not at the smallest value', () => {
    const m = barModelOf({ kind: 'barchart' }, [frame('a', [-5]), frame('b', [10])])
    const spans = barSpansOf(m)
    expect(barRangeOf(m, spans)).toEqual({ min: -5, max: 10 })
    expect(spans.flat().map((b) => [b.from, b.to])).toEqual([[0, -5], [0, 10]])
  })
  it('follows the panel shape for orientation auto, and defaults bars to 0.97 wide', () => {
    expect(orientationOf({ kind: 'barchart' }, 3, { width: 200, height: 400 })).toBe('horizontal')
    expect(orientationOf({ kind: 'barchart' }, 30, { width: 400, height: 200 })).toBe('vertical')
    expect(draw(BarChartPanel, { kind: 'barchart' }, result([frame('a', [1])]))).toContain('width:97%')
  })
  it('reduces each series by reduceOptions.calcs', () => {
    const f = frame('a', [1, 2, 9])
    expect(barModelOf({ kind: 'barchart', options: { reduceOptions: { calcs: ['max'] } } }, [f]).cells[0][0]?.value).toBe(9)
    expect(barModelOf({ kind: 'barchart', options: { reduceOptions: { calcs: ['first'] } } }, [f]).cells[0][0]?.value).toBe(1)
    expect(slicesOf({ kind: 'piechart', options: { reduceOptions: { calcs: ['sum'] } } }, [f])[0].value).toBe(12)
    expect(slicesOf({ kind: 'piechart', options: { reduceOptions: { calcs: ['first'] } } }, [f])[0].value).toBe(1)
  })
})

describe('pie labels on the slices (KA3)', () => {
  const res = result([frame('big', [3]), frame('small', [1])])
  it('writes displayLabels on a slice with the legend hidden, in ink with a halo', () => {
    const html = draw(PieChartPanel, { kind: 'piechart', options: { legend: { showLegend: false }, displayLabels: ['name', 'percent'] } }, res)
    expect(html).toContain('>big<')
    expect(html).toContain('75.0%')
    expect(html).toContain('var(--color-ink)')
    expect(html).toContain('var(--color-slate-900)')
    expect(html).not.toMatch(/#[0-9a-f]{3,6}/i)
  })
  it('skips text on a slice under 0.3 radians and writes it below when no legend names it', () => {
    const tiny = result([frame('big', [99]), frame('tiny', [1])])
    const html = draw(PieChartPanel, { kind: 'piechart', options: { legend: { showLegend: false }, displayLabels: ['name'] } }, tiny)
    expect(attr(html, 'data-testid').filter((t) => t === 'piechart-slice-label')).toHaveLength(1)
    expect(html).toContain('data-testid="piechart-narrow">tiny')
  })
  it('names the slices when the legend is hidden and no label is chosen, and sorts by sort', () => {
    expect(draw(PieChartPanel, { kind: 'piechart', options: { legend: { showLegend: false } } }, res)).toContain('75.0%')
    expect(slicesOf({ kind: 'piechart', options: { sort: 'asc' } }, res.frames).map((s) => s.name)).toEqual(['small', 'big'])
    expect(slicesOf({ kind: 'piechart', options: { sort: 'desc' } }, res.frames).map((s) => s.name)).toEqual(['big', 'small'])
  })
})

describe('heatmap rows and colours (KA4, KA5)', () => {
  const lat = [frame('b', [1], { le: '0.005' }), frame('b', [5], { le: '0.5' }), frame('b', [9], { le: '+Inf' })]
  it('writes the row text in yAxis.unit and the cells in cellValues.unit', () => {
    const html = draw(HeatmapPanel, { kind: 'heatmap', options: { yAxis: { unit: 's' }, cellValues: { unit: 'short', decimals: 1 } } }, result(lat))
    expect(html).toContain('5 ms')
    expect(html).toContain('500 ms')
    expect(html).toContain('· 4.0</title>')
  })
  it('colours on the exponential 0.5 scale by default, linear when asked', () => {
    const def = heatColorOf({ kind: 'heatmap' })
    expect(def).toMatchObject({ scale: 'exponential', exponent: 0.5, steps: 64 })
    expect(heatColorOf({ kind: 'heatmap', options: { color: { scale: 'linear', steps: 4 } } })).toMatchObject({ scale: 'linear', steps: 4 })
    const strong = [100, 10, 2, 1].map((v) => heatStrength(v, 100, def))
    expect(strong[1]).toBeGreaterThan(0.25)
    expect(strong[3]).toBeGreaterThan(0.08)
    const lin = heatColorOf({ kind: 'heatmap', options: { color: { scale: 'linear', steps: 128 } } })
    expect(heatStrength(10, 100, lin)).toBeCloseTo(0.1, 1)
    expect(heatStrength(50, 100, { ...def, steps: 2 })).toBe(1)
    expect(heatStrength(10, 100, { ...def, steps: 2 })).toBe(0)
    const fills = (options: Record<string, unknown>) => attr(draw(HeatmapPanel, { kind: 'heatmap', options }, result([frame('a', [100, 1], { le: '1' }), frame('a', [100, 2], { le: '+Inf' })])), 'fill-opacity').map(Number)
    expect(fills({})[1]).toBeGreaterThan(fills({ color: { scale: 'linear' } })[1])
  })
})

describe('heatmap details (G1 to G5)', () => {
  it('cuts calculate by yBuckets count, size and log scale, and xBuckets count', () => {
    const f = [frame('a', [1, 10, 100, 1000, 10, 100])]
    const count = heatmapGrid({ kind: 'heatmap', options: { calculate: true, calculation: { yBuckets: { mode: 'count', value: 4 } } } }, f)
    expect(count.rows).toHaveLength(4)
    const size = heatmapGrid({ kind: 'heatmap', options: { calculate: true, calculation: { yBuckets: { mode: 'size', value: 500 } } } }, f)
    expect(size.rows).toHaveLength(2)
    // a log scale is rows at the powers of its base, as the Create heatmap transformation cuts them
    const log = heatmapGrid({ kind: 'heatmap', options: { calculate: true, calculation: { yBuckets: { scale: { type: 'log', log: 10 } } } } }, f)
    expect(log.rows.map((r) => r.upper)).toEqual([10, 100, 1000, 10000])
    expect(log.notes).toEqual([])
    const symlog = heatmapGrid({ kind: 'heatmap', options: { calculate: true, calculation: { yBuckets: { scale: { type: 'symlog', log: 10 } } } } }, f)
    expect(symlog.rows.map((r) => r.upper)).toEqual([10, 100, 1000, 10000])
    expect(symlog.notes).toEqual([])
    // X Count is how many moments go into a column
    const x = heatmapGrid({ kind: 'heatmap', options: { calculate: true, calculation: { xBuckets: { mode: 'count', value: 2 } } } }, f)
    expect(x.times).toHaveLength(3)
    expect(x.cells.flat().reduce<number>((a, b) => a + (b ?? 0), 0)).toBe(6)
  })
  it('names a folded row range and labels the rows it shows', () => {
    const many = Array.from({ length: 100 }, (_, i) => frame(`s${i}`, [1]))
    const grid = heatmapGrid({ kind: 'heatmap' }, many)
    expect(grid.rows[0].label).toBe('s0 - s2')
    const html = draw(HeatmapPanel, { kind: 'heatmap' }, result(many))
    expect(html).toContain('data-testid="heatmap-ticks"')
    expect(html).toContain('Rows or moments were joined to fit the panel.')
  })
  it('leaves a cell blank when its lower bucket is missing, and reads counts as counts', () => {
    const missing = heatmapGrid({ kind: 'heatmap' }, [frame('b', [1, null], { le: '1' }), frame('b', [2, 5], { le: '2' }), frame('b', [3, 6], { le: '+Inf' })])
    expect(missing.cells).toEqual([[1, null], [1, null], [1, 1]])
    const counts = heatmapGrid({ kind: 'heatmap' }, [frame('b', [5, 1], { le: '1' }), frame('b', [2, 4], { le: '2' })])
    expect(counts.turned).toBe(false)
    expect(counts.cells).toEqual([[5, 1], [2, 4]])
  })
  it('sums folded rows and averages folded columns', () => {
    const rows = Array.from({ length: 80 }, (_, i) => frame('s', Array.from({ length: 160 }, () => 2), { le: String(i + 1) }))
    const g = heatmapGrid({ kind: 'heatmap', options: { rowsFrame: { layout: 'unknown' } } }, rows)
    expect(g.cells[0][0]).toBe(4)
    expect(g.times).toHaveLength(80)
  })
})

describe('histogram details (G6)', () => {
  it('rounds the edges', () => {
    const h = histogramOf({ kind: 'histogram', options: { bucketSize: 0.1 } }, [frame('a', [0.1, 0.2, 0.3, 0.4])])
    expect(h.edges.every((e) => Number.isInteger(e * 10 + 1e-9) || Math.abs(e * 10 - Math.round(e * 10)) < 1e-9)).toBe(true)
    expect(h.edges).toContain(0.3)
  })
  it('moves the first edge with bucketOffset', () => {
    const h = histogramOf({ kind: 'histogram', options: { bucketSize: 5, bucketOffset: 2 } }, [frame('a', [3, 8])])
    expect(h.edges[0]).toBe(2)
  })
})

describe('the legend and value switches', () => {
  it('writes legend.values in the pie legend, and shows nothing in it by default', () => {
    const res = result([frame('a', [1]), frame('b', [3])])
    expect(draw(PieChartPanel, { kind: 'piechart', options: { legend: { values: ['value'] } } }, res)).toContain('font-mono text-fg-neutral">3')
    expect(draw(PieChartPanel, { kind: 'piechart', options: { legend: { values: ['value', 'percent'] } } }, res)).toContain('font-mono text-fg-neutral">25.0%')
  })
  it('keeps showValue never to a screen reader, showValue always past twelve bars', () => {
    const many = result(Array.from({ length: 14 }, (_, i) => frame(`n${i}`, [i + 1])))
    expect(draw(BarChartPanel, { kind: 'barchart', options: { orientation: 'vertical' } }, many)).not.toContain('font-mono text-fg-neutral')
    expect(draw(BarChartPanel, { kind: 'barchart', options: { orientation: 'vertical', showValue: 'always' } }, many)).toContain('font-mono text-fg-neutral')
    expect(draw(BarChartPanel, { kind: 'barchart', options: { showValue: 'never' } }, many)).not.toContain('font-mono text-fg-neutral')
  })
})

describe('running totals with a pair the wrong way round (KB1)', () => {
  // le 0.1 grows 4, 5, 6; le 0.5 dips to 4.99 at the second moment, below the 5 of the bucket under it
  const dip = [frame('b', [4, 5, 6], { le: '0.1' }), frame('b', [10, 4.99, 12], { le: '0.5' }), frame('b', [20, 21, 22], { le: '+Inf' })]
  it('stays turned into counts with a +Inf bucket, and cuts only that cell to 0', () => {
    const grid = heatmapGrid({ kind: 'heatmap' }, dip)
    expect(grid.turned).toBe(true)
    expect(grid.cells[0]).toEqual([4, 5, 6])
    expect(grid.cells[1]).toEqual([6, 0, 6])
    expect(grid.cells[2][1]).toBeCloseTo(16.01)
    expect(draw(HeatmapPanel, { kind: 'heatmap' }, result(dip))).toContain('turned into counts per bucket')
  })
  it('without +Inf, reads running totals when 95% of the moments grow and counts when fewer do', () => {
    const noInf = (middle: number[]) => [frame('b', [4, 5, 6], { le: '1' }), frame('b', middle, { le: '2' })]
    expect(heatmapGrid({ kind: 'heatmap' }, noInf([10, 4.99, 12])).turned).toBe(false)
    const long = Array.from({ length: 80 }, (_, i) => i + 1)
    const grid = heatmapGrid({ kind: 'heatmap' }, [frame('b', long, { le: '1' }), frame('b', long.map((v, i) => (i === 40 ? v - 5 : v + 10)), { le: '2' })])
    expect(grid.turned).toBe(true)
    expect(grid.cells[1][40]).toBe(0)
  })
})

describe('what the first review left to a test (G11)', () => {
  it('averages the columns it folds, and caps the bins', () => {
    const alternating = frame('a', Array.from({ length: 160 }, (_, i) => (i % 2 === 0 ? 2 : 4)))
    const grid = heatmapGrid({ kind: 'heatmap', options: { rowsFrame: { layout: 'unknown' } } }, [alternating])
    expect(grid.cells[0][0]).toBe(3)
    expect(histogramOf({ kind: 'histogram', options: { bucketCount: 500 } }, [frame('a', Array.from({ length: 1000 }, (_, i) => i))]).edges).toHaveLength(101)
    const calc = heatmapGrid({ kind: 'heatmap', options: { calculate: true, calculation: { yBuckets: { mode: 'count', value: 500 } } } }, [frame('a', Array.from({ length: 200 }, (_, i) => i))])
    expect(calc.rows).toHaveLength(34)
  })
  it('writes no value on a few bars with showValue never', () => {
    const three = result([frame('a', [1]), frame('b', [2]), frame('c', [3])])
    expect(draw(BarChartPanel, { kind: 'barchart', options: { orientation: 'vertical' } }, three)).toContain('font-mono text-fg-neutral')
    expect(draw(BarChartPanel, { kind: 'barchart', options: { orientation: 'vertical', showValue: 'never' } }, three)).not.toContain('font-mono text-fg-neutral')
  })
  it('reads colour reverse, max and exponent', () => {
    const def = heatColorOf({ kind: 'heatmap' })
    expect(heatStrength(100, 100, { ...def, reverse: true })).toBe(0)
    expect(heatStrength(50, 100, heatColorOf({ kind: 'heatmap', options: { color: { scale: 'linear', max: 50 } } }))).toBe(1)
    expect(heatStrength(25, 100, heatColorOf({ kind: 'heatmap', options: { color: { exponent: 1, steps: 128 } } }))).toBeCloseTo(0.25, 1)
    expect(heatStrength(25, 100, def)).toBeGreaterThan(0.45)
  })
  it('writes the cell values in cellValues.unit and the row text with yAxis.decimals', () => {
    const lat = [frame('b', [1], { le: '0.5' }), frame('b', [5], { le: '+Inf' })]
    expect(draw(HeatmapPanel, { kind: 'heatmap', options: { cellValues: { unit: 'percent' } } }, result(lat))).toMatch(/4 ?%<\/title>/)
    expect(draw(HeatmapPanel, { kind: 'heatmap', options: { yAxis: { unit: 's', decimals: 1 } } }, result(lat))).toContain('500.0 ms')
  })
  it('stacks a negative below zero, and averages the moments joined into one bar', () => {
    const three = [{ ...frame('x', [3]), refId: 'A' }, { ...frame('x', [-2]), refId: 'B' }, { ...frame('x', [-3]), refId: 'C' }]
    const spans = barSpansOf(barModelOf({ kind: 'barchart', options: { stacking: 'normal' } }, three))
    expect(spans[0].map((b) => [b.from, b.to])).toEqual([[0, 3], [0, -2], [-2, -5]])
    const long = frame('a', Array.from({ length: 120 }, (_, i) => (i % 2 === 0 ? 0 : 10)))
    const model = barModelOf({ kind: 'barchart', options: { xField: 'time' } }, [long])
    expect(model.xs).toHaveLength(60)
    expect(model.cells[0][0]?.value).toBe(5)
    expect(model.notes).toEqual([{ key: 'joined', option: '2' }])
  })
  it('keeps a log scale to positive values, and sizes a group by groupWidth', () => {
    const grid = heatmapGrid({ kind: 'heatmap', options: { calculate: true, calculation: { yBuckets: { mode: 'count', value: 3, scale: { type: 'log' } } } } }, [frame('a', [0, 5, 10])])
    expect(grid.notes).toEqual(['logPositive'])
    // the value of 0 has no row on a log scale: it is left out, the others are counted
    expect(grid.cells.flat().reduce<number>((a, b) => a + (b ?? 0), 0)).toBe(2)
    const two = result([{ ...frame('a', [5]), refId: 'A' }, { ...frame('a', [5]), refId: 'B' }])
    const html = draw(BarChartPanel, { kind: 'barchart', options: { groupWidth: 0.5, barWidth: 1, orientation: 'vertical' }, fieldDefaults: { min: 0, max: 10 } }, two)
    expect(html).toContain('left:25%;width:25%')
    expect(html).toContain('left:50%;width:25%')
  })
})

describe('pie text under a size floor (G14)', () => {
  const slices = slicesOf({ kind: 'piechart' }, [frame('big', [99]), frame('tiny', [1])])
  it('keeps 10px text on the slices only in a picture wide enough, else writes it under the pie', () => {
    expect(pieLabelsFit(0)).toBe(true)
    expect(pieLabelsFit(240)).toBe(true)
    expect(pieLabelsFit(200)).toBe(false)
    expect(pieLabelPlan(slices, true, true, true)).toMatchObject({ onSlice: [{ name: 'big' }], below: [] })
    expect(pieLabelPlan(slices, true, true, false).below.map((s) => s.name)).toEqual(['tiny'])
    const small = pieLabelPlan(slices, true, false, true)
    expect(small.onSlice).toEqual([])
    expect(small.below.map((s) => s.name)).toEqual(['big', 'tiny'])
    expect(pieLabelPlan(slices, false, false, false)).toEqual({ onSlice: [], below: [] })
    // a legend that writes every part the labels would says it once: nothing under the pie
    expect(pieLabelPlan(slices, true, false, true, true)).toEqual({ onSlice: [], below: [] })
    expect(pieLabelPlan(slices, true, false, true, false).below).toHaveLength(2)
  })
})
