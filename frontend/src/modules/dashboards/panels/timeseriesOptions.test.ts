import { describe, expect, it } from 'vitest'
import type uPlot from 'uplot'

import type { Panel } from '../model'
import { customOf, fillBelowBands, lineDashOf, partialSpan, pickSpan, plotClick, plotOptions, thresholdsShownOf, tooltipOf, type Custom, type PlotArgs } from './timeseries'

// The draw settings and options the editor writes (edit/panel/optionTable.ts) reach uPlot's options through plotOptions.

const field = (extra = {}) => ({ name: 'a', token: 'series-1', unit: 'none', ...extra })
const args = (custom: Custom, more: Partial<PlotArgs> = {}): PlotArgs => ({
  width: 300, height: 100, fields: [field(), field()], colors: ['red', 'blue'], fills: ['rgba(255,0,0,.3)', 'rgba(0,0,255,.3)'],
  axis: 'grey', grid: 'grey', custom, hidden: new Set(), forced: false, fromSec: 0, toSec: 100, ...more,
})
type AxisSize = (u: unknown, values: string[] | null, axisIdx: number, cycle: number) => number
const axisWidth = (size: AxisSize, values: string[] | null = null) => size(null, values, 1, 0)
const range = (o: uPlot.Options, min: number, max: number) => ((o.scales?.y as { range: (u: unknown, a: number, b: number) => [number, number] }).range(null, min, max))

describe('stacking', () => {
  it('fills each series down to the one below it and only the first down to the axis', () => {
    const o = plotOptions(args({ stacking: { mode: 'normal' } }, { stack: 'normal' }))
    expect(o.bands).toEqual([{ series: [2, 1], fill: 'rgba(0,0,255,.3)' }])
    expect(o.series?.[1].fill).toBe('rgba(255,0,0,.3)')
    expect(o.series?.[2].fill).toBeUndefined()
  })

  it('draws series on their own with no bands when nothing is stacked', () => {
    const o = plotOptions(args({}))
    expect(o.bands).toBeUndefined()
    expect(o.series?.[2].fill).toBe('rgba(0,0,255,.3)')
  })

  it('takes a stack of shares over 0 to 100 and labels its axis in percent', () => {
    const o = plotOptions(args({}, { stack: 'percent' }))
    expect(range(o, 3, 40)).toEqual([0, 100])
    const ticks = (o.axes?.[1] as { values: (u: unknown, s: number[]) => string[] }).values(null, [0, 50])
    expect(ticks).toEqual(['0%', '50%'])
  })
})

describe('the axes', () => {
  it('widens the range to the soft minimum and maximum and never narrows it', () => {
    const o = plotOptions(args({ axisSoftMin: 0, axisSoftMax: 100 }))
    expect(range(o, 20, 60)).toEqual([0, 100])
    expect(range(o, -5, 140)).toEqual([-5, 140])
  })

  it('lets the field\'s own min and max win over the soft ones', () => {
    const o = plotOptions(args({ axisSoftMax: 100 }, { fields: [field({ max: 10 })] }))
    expect(range(o, 0, 5)).toEqual([0, 10])
  })

  it('uses a logarithmic scale for log and leaves the range to it', () => {
    const o = plotOptions(args({ scaleDistribution: { type: 'log' }, axisSoftMin: 1 }))
    expect(o.scales?.y).toEqual({ distr: 3, log: 10 })
  })

  it('puts the value axis on the right, or takes it away', () => {
    expect((plotOptions(args({ axisPlacement: 'right' })).axes?.[1] as { side: number }).side).toBe(1)
    expect((plotOptions(args({})).axes?.[1] as { side: number }).side).toBe(3)
    expect((plotOptions(args({ axisPlacement: 'hidden' })).axes?.[1] as { show: boolean }).show).toBe(false)
  })
})

describe('the drag', () => {
  it('does not let uPlot swallow the click that ends a drag (a few pixels of movement is still a click for the panel)', () => {
    const drag = plotOptions(args({}, { onSelect: () => {} })).cursor?.drag as { click?: (u: unknown, e: Event) => void }
    const e = { stopPropagation: () => { throw new Error('stopped') }, stopImmediatePropagation: () => { throw new Error('stopped') } } as unknown as Event
    expect(drag.click).toBeTypeOf('function')
    expect(() => drag.click!(null, e)).not.toThrow()
  })
})

describe('a short drag is a click, a long one a zoom', () => {
  const fake = (width: number) => {
    const calls = { cleared: 0, picked: 0 }
    const u = { select: { left: 10, width }, posToVal: (v: number) => v, setSelect: () => { calls.cleared++ } } as unknown as uPlot
    pickSpan(u, () => { calls.picked++ })
    return calls
  }
  it('clears the box of a 3px drag and zooms nothing; a 6px drag zooms once', () => {
    expect(fake(3)).toEqual({ cleared: 1, picked: 0 })
    expect(fake(6)).toEqual({ cleared: 1, picked: 1 })
  })
  const click = (dx: number, active: string | undefined) => {
    const out: string[] = []
    const h = plotClick({ down: () => ({ x: 100, y: 50 }), trace: () => active, openTrace: () => (id) => out.push(`trace ${id}`), point: () => out.push('menu') })
    h({ clientX: 100 + dx, clientY: 50 } as MouseEvent)
    return out
  }
  it('a click under 5px opens the exemplar trace or the menu; from 5px (the zoom) opens neither', () => {
    expect(click(3, undefined)).toEqual(['menu'])
    expect(click(3, 't1')).toEqual(['trace t1'])
    expect(click(4, undefined)).toEqual(['menu'])
    expect(click(4.99, undefined)).toEqual(['menu'])
    expect(click(5, undefined)).toEqual([])
    expect(click(40, 't1')).toEqual([])
  })
})

describe('null handling and thresholds', () => {
  it('joins every hole only for true; a number is the data\'s own (bridged before drawing), never a join of everything', () => {
    expect(plotOptions(args({ spanNulls: true })).series?.[1].spanGaps).toBe(true)
    expect(plotOptions(args({ spanNulls: 60000 })).series?.[1].spanGaps).toBe(false)
  })

  it('draws the thresholds before the exemplars, only when a style is on', () => {
    const calls: string[] = []
    const layer = { shown: 'line' as const, bands: [{ from: 5, to: null, token: 'state-crit' }], colour: () => 'red' }
    const none = plotOptions(args({}, { thresholdLayer: { ...layer, shown: 'off' as never } }))
    expect(none.hooks?.draw).toBeUndefined()
    const both = plotOptions(args({}, { thresholdLayer: layer, onDraw: () => calls.push('exemplars') }))
    expect(both.hooks?.draw).toHaveLength(2)
  })

  it('reads Grafana\'s threshold style names, the dashed ones as plain lines', () => {
    for (const [mode, shown] of [['off', 'off'], ['line', 'line'], ['dashed', 'line'], ['area', 'area'], ['line+area', 'line+area'], ['dashed+area', 'line+area'], ['series', 'off']] as const) {
      expect(thresholdsShownOf({ thresholdsStyle: { mode } }), mode).toBe(shown)
    }
  })
})

describe('the tooltip option', () => {
  const panel = (tooltip: unknown) => ({ kind: 'timeseries', options: { tooltip } }) as Panel

  it('reads the mode, the order and hide-zeros with Grafana\'s defaults', () => {
    expect(tooltipOf(panel(undefined))).toEqual({ mode: 'multi', sort: 'desc', hideZeros: false, hoverProximity: 30, showTotal: false, showPercent: false, sharedMode: 'all' })
    expect(tooltipOf(panel({ mode: 'single', sort: 'asc', hideZeros: true }))).toMatchObject({ mode: 'single', sort: 'asc', hideZeros: true })
    expect(tooltipOf(panel({ mode: 'none' })).mode).toBe('none')
  })

  it('reads the draw settings kept in ext', () => {
    expect(customOf({ kind: 'timeseries', ext: { 'fieldConfig.defaults.custom': { spanNulls: 5000 } } } as Panel).spanNulls).toBe(5000)
  })
})

describe('fillBelowTo', () => {
  const fields = [field({ name: 'upper', fillBelowTo: 'lower' }), field({ name: 'lower' })]

  it('fills the area between a series and the one it names, and not down to the axis', () => {
    const o = plotOptions(args({}, { fields, fills: [undefined, undefined], colors: ['rgb(255, 0, 0)', 'rgb(0, 0, 255)'] }))
    expect(o.bands).toEqual([{ series: [1, 2], fill: 'color-mix(in srgb, rgb(255, 0, 0) 20%, transparent)' }])
    expect((o.series?.[1] as { fill?: string }).fill).toBeUndefined()
  })

  it('uses the series fill when it has one, and asks for nothing for a name no series has', () => {
    expect(plotOptions(args({}, { fields, fills: ['rgba(1,2,3,.4)', undefined] })).bands).toEqual([{ series: [1, 2], fill: 'rgba(1,2,3,.4)' }])
    expect(fillBelowBands([field({ name: 'a', fillBelowTo: 'zzz' }), field({ name: 'b' })] as never, [undefined, undefined], ['x', 'y'])).toEqual([])
  })
})

describe('point size, line style, axis label and the partial span', () => {
  const series = (o: uPlot.Options) => o.series?.[1] as { points: { show: boolean; size?: number }; dash?: number[] }

  it('sets the point size only when one is asked', () => {
    expect(series(plotOptions(args({ showPoints: 'always', pointSize: 9 }))).points).toEqual({ show: true, size: 9 })
    expect(series(plotOptions(args({ showPoints: 'always' }))).points).toEqual({ show: true })
  })

  it('draws dashed and dotted lines, and solid with no dash', () => {
    expect(series(plotOptions(args({ lineStyle: { fill: 'dash' } }))).dash).toEqual([10, 10])
    expect(series(plotOptions(args({ lineStyle: { fill: 'dot' } }))).dash).toEqual([0, 10])
    expect(series(plotOptions(args({ lineStyle: { fill: 'solid' } }))).dash).toBeUndefined()
    expect(lineDashOf({})).toBeUndefined()
  })

  it('keeps forced colours telling series apart by dash whatever the line style', () => {
    expect(series(plotOptions(args({ lineStyle: { fill: 'dash' } }, { forced: true }))).dash).toEqual([])
  })

  it('writes the axis label and leaves its room to labelSize, which uPlot adds to size', () => {
    const y = plotOptions(args({ axisLabel: 'requests' })).axes?.[1] as { label?: string; labelSize?: number; size: AxisSize }
    expect(y.label).toBe('requests')
    expect(y.labelSize).toBe(20)
    expect(axisWidth(y.size, ['0', '0.06'])).toBe(axisWidth((plotOptions(args({})).axes?.[1] as { size: AxisSize }).size, ['0', '0.06']))
    expect((plotOptions(args({})).axes?.[1] as { label?: string }).label).toBeUndefined()
  })

  it('makes the value axis as wide as its widest number, so a long number is not cut at the left', () => {
    // 12-10 demo: 64px held "000000" of a number in the billions
    const size = (plotOptions(args({})).axes?.[1] as { size: AxisSize }).size
    expect(axisWidth(size, ['0', '50'])).toBe(40)
    expect(axisWidth(size, ['0', '0.06'])).toBe(52)
    // 10 characters at the measured 7.55px is 76px, which leaves a gap before the 20px axis name
    expect(axisWidth(size, ['0', '1234567890'])).toBe(100)
    expect(axisWidth(size, ['0', '1,234,567,000,000'])).toBeGreaterThan(64)
    expect(axisWidth(size, ['0', '1,234,567,000,000'])).toBeGreaterThan(axisWidth(size, ['0', '1,234,567,000']))
    expect(axisWidth(size, null)).toBe(40)
  })

  it('finds the newest span only while the data ends within one step of now', () => {
    expect(partialSpan([0, 15, 30], 40)).toEqual({ fromSec: 30, toSec: 45 })
    expect(partialSpan([0, 15, 30], 100)).toBeNull()
    expect(partialSpan([30], 31)).toBeNull()
    expect(partialSpan([0, 15, 30], 20)).toBeNull()
  })

  it('adds a draw hook for the partial span and none without it', () => {
    const hooks = (o: uPlot.Options) => (o.hooks?.draw as unknown[] | undefined)?.length ?? 0
    expect(hooks(plotOptions(args({})))).toBe(0)
    expect(hooks(plotOptions(args({}, { partial: true })))).toBe(1)
  })

  it('shades the span after the data the plot holds at the draw, so a refresh moves it', () => {
    let now = 40
    const o = plotOptions(args({}, { partial: true, nowSec: () => now }))
    const draw = (o.hooks?.draw as ((u: uPlot) => void)[])[0]
    const shaded: [number, number][] = []
    const plot = (times: number[]) => ({
      data: [times], bbox: { left: 0, top: 0, width: 1000, height: 10 }, valToPos: (v: number) => v,
      ctx: { save() {}, restore() {}, fillRect: (x: number, _y: number, w: number) => shaded.push([x, x + w]) },
    }) as unknown as uPlot
    draw(plot([0, 15, 30]))
    now = 80
    draw(plot([45, 60, 75]))
    now = 200
    draw(plot([45, 60, 75]))
    expect(shaded).toEqual([[30, 45], [75, 90]])
  })
})
