import { describe, expect, it } from 'vitest'

import type { Panel } from '../../model'
import type { Frame } from '../../queries'
import { barLookOf, heatAxisOf, heatLegendOf, pieTotalOf, slicesOf } from '../../panels/distribution'
import { barLayout } from '../../panels/barGauge'
import { capOf, segmentsOf } from '../../panels/gauge'
import { barGaugeFlagsOf, gaugeFlagsOf, orientationOf, sizePx, statFlagsOf, valueSet } from '../../panels/valueOptions'
import { percentChangeToken, usesWideLayout } from '../../panels/statLayout'
import { active, blank, checkCase, choose, notOffered, offered, shown, writtenOf, type Case } from './leditKit'

// L, distribution kinds and value kinds: heatmap axis, filter and legend, bar chart ticks, pie limit and total, and the stat, gauge
// and bar gauge options that E added. Each is changed as the pane changes it and read by the drawing code's own reader.

const frames = (...values: number[]): Frame[] => values.map((v, i) => ({ refId: 'A', name: `s${i}`, labels: { n: String(i) }, times: [1, 2], values: [0, v] }) as Frame)
const opts = (p: Panel) => (p.options ?? {}) as Record<string, unknown>

const CASES: Case[] = [
  { id: 'bar.tickMax', kinds: ['barchart'], chosen: '12', written: 12, read: (p) => barLookOf(p).tickMax, got: 12, dflt: null },
  { id: 'bar.tickSpacing', kinds: ['barchart'], chosen: '40', written: 40, read: (p) => barLookOf(p).tickSpacing, got: 40, dflt: 0 },
  { id: 'bar.fullHighlight', kinds: ['barchart'], chosen: true, written: true, read: (p) => barLookOf(p).fullHighlight, got: true, dflt: false },
  { id: 'heat.yMin', kinds: ['heatmap'], chosen: '5', written: 5, read: (p) => heatAxisOf(p).min, got: 5, dflt: null },
  { id: 'heat.yMax', kinds: ['heatmap'], chosen: '50', written: 50, read: (p) => heatAxisOf(p).max, got: 50, dflt: null },
  { id: 'heat.scale', kinds: ['heatmap'], chosen: 'log', written: 'log', read: (p) => heatAxisOf(p).scale, got: 'log', dflt: 'ordinal' },
  { id: 'heat.hideLE', kinds: ['heatmap'], chosen: '1', written: 1, read: (p) => heatAxisOf(p).hideLE, got: 1, dflt: null },
  { id: 'heat.hideGE', kinds: ['heatmap'], chosen: '99', written: 99, read: (p) => heatAxisOf(p).hideGE, got: 99, dflt: null },
  { id: 'heat.legendPlacement', kinds: ['heatmap'], chosen: 'right', written: 'right', read: (p) => heatLegendOf(p).placement, got: 'right', dflt: 'bottom' },
  { id: 'heat.legendWidth', kinds: ['heatmap'], chosen: '120', written: 120, read: (p) => heatLegendOf(p).width, got: 120, dflt: null },
  { id: 'pie.showTotal', kinds: ['piechart'], chosen: true, written: true, read: (p) => opts(p).showTotal, got: true, dflt: undefined },
  { id: 'value.orientation', kinds: ['stat', 'gauge', 'bargauge'], chosen: 'vertical', written: 'vertical', read: (p) => orientationOf(opts(p).orientation), got: 'vertical', dflt: 'auto' },
  { id: 'stat.wide', kinds: ['stat'], chosen: false, written: false, read: (p) => usesWideLayout(opts(p).wideLayout, 'value_and_name'), got: false, dflt: true },
  { id: 'stat.percentChangeColor', kinds: ['stat'], chosen: 'inverted', written: 'inverted', read: (p) => percentChangeToken(5, opts(p).percentChangeColorMode, 'v'), got: 'state-crit', dflt: 'state-ok' },
  { id: 'gauge.barShape', kinds: ['gauge'], chosen: 'flat', written: 'flat', read: (p) => capOf(opts(p).barShape), got: 'butt', dflt: 'round' },
  { id: 'gauge.segments', kinds: ['gauge'], chosen: '10', written: 10, read: (p) => segmentsOf(opts(p).segmentCount, opts(p).segmentSpacing).count, got: 10, dflt: 1 },
  { id: 'gauge.segmentSpacing', kinds: ['gauge'], chosen: '0.5', written: 0.5, read: (p) => segmentsOf(opts(p).segmentCount, opts(p).segmentSpacing).spacing, got: 0.5, dflt: 0.1 },
  { id: 'gauge.minWidth', kinds: ['gauge'], chosen: '120', written: 120, read: (p) => sizePx(opts(p).minVizWidth, 75), got: 120, dflt: 75 },
  { id: 'gauge.minHeight', kinds: ['gauge'], chosen: '90', written: 90, read: (p) => sizePx(opts(p).minVizHeight, 75), got: 90, dflt: 75 },
  { id: 'bargauge.minWidth', kinds: ['bargauge'], chosen: '30', written: 30, read: (p) => sizePx(opts(p).minVizWidth, 8), got: 30, dflt: 8 },
  { id: 'bargauge.minHeight', kinds: ['bargauge'], chosen: '30', written: 30, read: (p) => sizePx(opts(p).minVizHeight, 16), got: 30, dflt: 16 },
  { id: 'bargauge.namePlacement', kinds: ['bargauge'], chosen: 'top', written: 'top', read: (p) => barLayout('auto', opts(p).namePlacement).name, got: 'top', dflt: 'left' },
]

describe('distribution and value options: changed in the editor, written in the panel, read by the drawing code', () => {
  for (const c of CASES) it(`${c.id} on ${c.kinds.join(', ')}`, () => checkCase(c))

  it('offers each option to the kinds that read it and to no other', () => {
    for (const c of CASES) notOffered(c.id, c.kinds)
    notOffered('value.values', ['stat', 'gauge', 'bargauge'])
    notOffered('value.fields', ['stat', 'gauge', 'bargauge', 'piechart'])
    notOffered('gauge.sizing', ['gauge'])
    notOffered('bargauge.sizing', ['bargauge'])
    notOffered('pie.values', ['piechart'])
    notOffered('heat.logBase', ['heatmap'])
  })

  it('counts a stat, gauge or bar gauge value at a time, up to the limit, and keeps the series a name or expression picks', () => {
    const base = blank('stat')
    expect(valueSet(base, frames(1, 2, 3)).entries.length).toBe(3)
    const values = choose(blank('stat', { options: {} }), 'value.values', true)
    expect(opts(values).reduceOptions).toEqual({ values: true })
    // each point of each series is a tile, at most 25 where no limit is written
    expect(valueSet(values, [{ ...frames(1)[0], times: [1, 2, 3], values: [1, 2, 3] }]).entries.length).toBe(3)
    const limited = choose(values, 'value.limit', '2')
    expect(opts(limited).reduceOptions).toEqual({ values: true, limit: 2 })
    expect(valueSet(limited, [{ ...frames(1)[0], times: [1, 2, 3], values: [1, 2, 3] }]).entries.length).toBe(2)
    expect(valueSet(limited, [{ ...frames(1)[0], times: [1, 2, 3], values: [1, 2, 3] }]).cut).toBe(1)
    const named = choose(base, 'value.fields', '/s[12]/')
    expect(opts(named).reduceOptions).toEqual({ fields: '/s[12]/' })
    expect(valueSet(named, frames(1, 2, 3)).frames.map((f) => f.name)).toEqual(['s1', 's2'])
    // the limit waits for the switch
    expect(active(base, 'value.limit')).toBe(false)
    expect(active(values, 'value.limit')).toBe(true)
    // taking the switch off takes the whole reduceOptions key with it when nothing else is in it
    expect(choose(values, 'value.values', false).options).toBeUndefined()
    expect(shown(limited, 'value.limit')).toBe('2')
  })

  it('keeps the calculation beside the new reduce options', () => {
    const p = choose(choose(blank('gauge'), 'stat.calcs', 'max'), 'value.values', true)
    expect(opts(p).reduceOptions).toEqual({ calcs: ['max'], values: true })
  })

  it('limits the slices of a pie chart to the limit, once every value is shown, and writes the total of a donut', () => {
    const base = blank('piechart')
    expect(slicesOf(base, frames(1, 2, 3)).length).toBe(3)
    const limited = choose(choose(base, 'pie.values', true), 'pie.limit', '2')
    expect(opts(limited).reduceOptions).toEqual({ values: true, limit: 2 })
    expect(slicesOf(limited, frames(1, 2, 3)).length).toBe(2)
    expect(active(base, 'pie.limit')).toBe(false)
    expect(active(choose(base, 'pie.values', true), 'pie.limit')).toBe(true)
    // the total is written in the middle of a donut only
    const total = choose(base, 'pie.showTotal', true)
    expect(pieTotalOf(total)).toBe(false)
    expect(active(total, 'pie.showTotal')).toBe(false)
    const donut = { ...total, options: { ...opts(total), pieType: 'donut' } }
    expect(pieTotalOf(donut)).toBe(true)
    expect(active(donut, 'pie.showTotal')).toBe(true)
    expect(shown(donut, 'pie.showTotal')).toBe(true)
  })

  it('reads the heatmap log scale from the field when it draws the answer as it is, and from the bins when it counts them', () => {
    const plain = choose(choose(blank('heatmap'), 'heat.scale', 'log'), 'heat.logBase', '2')
    expect(heatAxisOf(plain)).toMatchObject({ scale: 'log', base: 2 })
    expect(active(blank('heatmap'), 'heat.scale')).toBe(true)
    expect(active(blank('heatmap'), 'heat.calcScale')).toBe(false)
    expect(active(plain, 'heat.logBase')).toBe(true)
    const counted = blank('heatmap', { options: { calculate: true } })
    expect(active(counted, 'heat.scale')).toBe(false)
    expect(active(counted, 'heat.calcScale')).toBe(true)
    const log = choose(choose(counted, 'heat.calcScale', 'log'), 'heat.calcLogBase', '2')
    expect(opts(log).calculation).toEqual({ yBuckets: { scale: { type: 'log', log: 2 } } })
    expect(heatAxisOf(log)).toMatchObject({ scale: 'log', base: 2 })
    expect(writtenOf(choose(choose(log, 'heat.calcLogBase', '10'), 'heat.calcScale', 'linear'), 'heat.calcScale')).toBeUndefined()
    expect(choose(choose(log, 'heat.calcLogBase', '10'), 'heat.calcScale', 'linear').options).toEqual({ calculate: true })
  })

  it('shows a log base only for the scale the drawing reads: a log scale left on the field is not read while the bins are counted', () => {
    const stale = choose(blank('heatmap', { options: { calculate: true } }), 'heat.scale', 'log')
    expect(active(stale, 'heat.logBase')).toBe(false)
    expect(active(stale, 'heat.calcLogBase')).toBe(false)
    const calcLinear = choose(blank('heatmap', { options: { calculate: true } }), 'heat.calcLogBase', '2')
    expect(active(calcLinear, 'heat.calcLogBase')).toBe(false)
    const plainStale = blank('heatmap', { options: { calculation: { yBuckets: { scale: { type: 'log' } } } } })
    expect(active(plainStale, 'heat.calcLogBase')).toBe(false)
  })

  it('reads the stat options the stat panel reads inline from the options where it reads them', () => {
    expect(statFlagsOf(opts(blank('stat')))).toEqual({ percentChange: false, justify: 'auto' })
    expect(statFlagsOf(opts(choose(blank('stat'), 'stat.justify', 'center'))).justify).toBe('center')
    expect(statFlagsOf(opts(choose(blank('stat'), 'stat.percentChange', true))).percentChange).toBe(true)
    // the wide layout asks for the text mode "value and name"; the percent change colour for the percent change
    expect(active(blank('stat'), 'stat.wide')).toBe(false)
    expect(active(choose(blank('stat'), 'stat.textMode', 'value_and_name'), 'stat.wide')).toBe(true)
    expect(active(blank('stat'), 'stat.percentChangeColor')).toBe(false)
    expect(active(choose(blank('stat'), 'stat.percentChange', true), 'stat.percentChangeColor')).toBe(true)
    expect(shown(blank('stat'), 'stat.wide')).toBe(true)
  })

  it('reads the gauge and bar gauge options the panels read inline from the options where they read them', () => {
    const dflt = gaugeFlagsOf(opts(blank('gauge')))
    expect(dflt).toMatchObject({ orient: 'auto', manual: false, minW: 0, minH: undefined, sparkOn: true, thresholdLabels: false, neutral: null })
    const p = choose(choose(choose(blank('gauge'), 'gauge.neutral', '-5'), 'gauge.thresholdLabels', true), 'gauge.sparkline', false)
    expect(opts(p)).toEqual({ neutral: -5, showThresholdLabels: true, sparkline: false })
    expect(gaugeFlagsOf(opts(p))).toMatchObject({ sparkOn: false, thresholdLabels: true, neutral: -5 })
    // a gauge sizes by hand only where its direction is not auto: vertical reads the least width, horizontal the least height
    const vertical = choose(choose(choose(blank('gauge'), 'value.orientation', 'vertical'), 'gauge.sizing', 'manual'), 'gauge.minWidth', '120')
    expect(gaugeFlagsOf(opts(vertical))).toMatchObject({ manual: true, minW: 120, minH: undefined })
    const horizontal = choose(choose(choose(blank('gauge'), 'value.orientation', 'horizontal'), 'gauge.sizing', 'manual'), 'gauge.minHeight', '90')
    expect(gaugeFlagsOf(opts(horizontal))).toMatchObject({ manual: true, minH: 90 })
    const auto = choose(choose(blank('gauge'), 'gauge.sizing', 'manual'), 'gauge.minWidth', '120')
    expect(gaugeFlagsOf(opts(auto)).manual).toBe(false)
    expect(active(blank('gauge'), 'gauge.sizing')).toBe(false)
    expect(active(choose(blank('gauge'), 'value.orientation', 'vertical'), 'gauge.sizing')).toBe(true)
    expect(active(choose(blank('gauge'), 'value.orientation', 'vertical'), 'gauge.minWidth')).toBe(false)
    expect(active(vertical, 'gauge.minWidth')).toBe(true)
    expect(active(vertical, 'gauge.minHeight')).toBe(false)
    expect(active(horizontal, 'gauge.minHeight')).toBe(true)
    expect(active(horizontal, 'gauge.minWidth')).toBe(false)
    // the bar gauge
    expect(barGaugeFlagsOf(opts(blank('bargauge')))).toEqual({ unfilled: true, valueHidden: false, minH: 16, maxH: 40, minW: 24 })
    const g = choose(choose(blank('bargauge'), 'bargauge.showUnfilled', false), 'bargauge.valueMode', 'hidden')
    expect(opts(g)).toEqual({ showUnfilled: false, valueMode: 'hidden' })
    expect(barGaugeFlagsOf(opts(g))).toMatchObject({ unfilled: false, valueHidden: true })
    const manual = choose(choose(choose(blank('bargauge'), 'bargauge.sizing', 'manual'), 'bargauge.minHeight', '30'), 'bargauge.minWidth', '12')
    expect(barGaugeFlagsOf(opts(manual))).toMatchObject({ minH: 30, minW: 12 })
    expect(active(manual, 'bargauge.minHeight')).toBe(true)
    expect(active(blank('bargauge'), 'bargauge.minHeight')).toBe(false)
    expect(offered('gauge', 'bargauge.minHeight')).toBe(false)
  })
})
