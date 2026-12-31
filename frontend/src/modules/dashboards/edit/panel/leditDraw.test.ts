import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import type { Panel } from '../../model'
import type { Frame } from '../../queries'
import { heatTipOf, histLookOf, barLookOf, tipModeOf } from '../../panels/distribution'
import { stackPlanOf } from '../../panels/seriesDraw'
import { lookOf } from '../../panels/states'
import type { Custom } from '../../panels/timeseries'
import { tooltipOf } from '../../panels/timeseries'
import { scaleMapper, trendLookOf } from '../../panels/trendLook'
import { xyLookFor } from '../../panels/xy'
import { active, blank, checkCase, choose, customOfPanel, defOf, notOffered, offered, shown, writtenOf, type Case } from './leditKit'

// L, draw look, axes and tooltip: each option is changed as the pane changes it, written where the drawing reads it, and read by
// the drawing code's own reader; a panel with nothing written reads as the control says.

const custom = (p: Panel) => customOfPanel(p) as Custom
const trend = (p: Panel) => trendLookOf(custom(p))
const frame: Frame = { refId: 'A', name: 'm', labels: {}, times: [1, 2], values: [1, 2] } as Frame
const xy = (p: Panel) => xyLookFor(p, frame)
const source = (file: string) => readFileSync(new URL(`../../panels/${file}`, import.meta.url), 'utf8')

const TREND: Case[] = [
  { id: 'draw.interpolation', kinds: ['trend'], chosen: 'smooth', written: 'smooth', read: (p) => trend(p).shape, got: 'smooth', dflt: 'linear' },
  { id: 'draw.lineWidth', kinds: ['trend'], chosen: '2', written: 2, read: (p) => trend(p).width, got: 2, dflt: 1.5 },
  { id: 'draw.fill', kinds: ['trend'], chosen: '40', written: 40, read: (p) => trend(p).fill, got: 0.4, dflt: 0 },
  { id: 'draw.pointSize', kinds: ['trend'], chosen: '9', written: 9, read: (p) => trend(p).pointSize, got: 9, dflt: 5 },
  { id: 'draw.lineStyle', kinds: ['trend'], chosen: 'dot', written: 'dot', read: (p) => trend(p).dotted, got: true, dflt: false },
  { id: 'draw.nulls', kinds: ['trend'], chosen: 'always', written: true, read: (p) => trend(p).spanNulls, got: true, dflt: false },
  { id: 'draw.stack', kinds: ['trend'], chosen: 'normal', written: 'normal', read: (p) => stackPlanOf([{}], custom(p).stacking)[0].mode, got: 'normal', dflt: 'none' },
  { id: 'draw.stackGroup', kinds: ['timeseries', 'trend'], chosen: 'g1', written: 'g1', read: (p) => stackPlanOf([{}], custom(p).stacking)[0].group, got: 'g1', dflt: 'A' },
]

const XY: Case[] = [
  { id: 'xy.show', kinds: ['xychart'], chosen: 'points+lines', written: 'points+lines', read: (p) => [xy(p).points, xy(p).lines], got: [true, true], dflt: [true, false] },
  { id: 'xy.pointShape', kinds: ['xychart'], chosen: 'square', written: 'square', read: (p) => xy(p).shape, got: 'square', dflt: 'circle' },
  { id: 'xy.pointSize', kinds: ['xychart'], chosen: '10', written: 10, read: (p) => xy(p).size, got: 10, dflt: 6 },
  { id: 'xy.pointStrokeWidth', kinds: ['xychart'], chosen: '3', written: 3, read: (p) => xy(p).strokeWidth, got: 3, dflt: 0 },
  { id: 'xy.lineWidth', kinds: ['xychart'], chosen: '4', written: 4, read: (p) => xy(p).lineWidth, got: 4, dflt: 1.5 },
  { id: 'xy.fill', kinds: ['xychart'], chosen: '30', written: 30, read: (p) => xy(p).fillOpacity, got: 0.3, dflt: 1 },
  { id: 'draw.lineStyle', kinds: ['xychart'], chosen: 'dash', written: 'dash', read: (p) => xy(p).dash, got: [10, 10], dflt: undefined },
]

const STATES: Case[] = [
  { id: 'state.fill', kinds: ['state-timeline', 'status-history'], chosen: '25', written: 25, read: (p) => lookOf(p).fillOpacity, got: 25, dflt: 40 },
  { id: 'state.lineWidth', kinds: ['state-timeline', 'status-history'], chosen: '2', written: 2, read: (p) => lookOf(p).lineWidth, got: 2, dflt: 1 },
  { id: 'state.perPage', kinds: ['state-timeline', 'status-history'], chosen: '8', written: 8, read: (p) => lookOf(p).perPage, got: 8, dflt: 20 },
  { id: 'draw.nulls', kinds: ['state-timeline'], chosen: 'always', written: true, read: (p) => (custom(p) as { spanNulls?: unknown }).spanNulls, got: true, dflt: undefined },
]

const BARS: Case[] = [
  { id: 'bar.lineWidth', kinds: ['barchart'], chosen: '3', written: 3, read: (p) => barLookOf(p).lineWidth, got: 3, dflt: null },
  { id: 'bar.fill', kinds: ['barchart'], chosen: '50', written: 50, read: (p) => barLookOf(p).fillOpacity, got: 50, dflt: null },
  { id: 'bar.transform', kinds: ['barchart'], chosen: 'negative-Y', written: 'negative-Y', read: (p) => barLookOf(p).transform, got: 'negative-Y', dflt: 'none' },
  { id: 'axis.softMin', kinds: ['barchart'], chosen: '-5', written: -5, read: (p) => barLookOf(p).softMin, got: -5, dflt: null },
  { id: 'axis.softMax', kinds: ['barchart'], chosen: '90', written: 90, read: (p) => barLookOf(p).softMax, got: 90, dflt: null },
  { id: 'draw.centerZero', kinds: ['barchart'], chosen: true, written: true, read: (p) => barLookOf(p).centeredZero, got: true, dflt: false },
  { id: 'hist.fill', kinds: ['histogram'], chosen: '60', written: 60, read: (p) => histLookOf(p).fillOpacity, got: 60, dflt: null },
  { id: 'hist.stack', kinds: ['histogram'], chosen: 'percent', written: 'percent', read: (p) => histLookOf(p).stacking, got: 'percent', dflt: 'none' },
]

const TIPS: Case[] = [
  { id: 'tooltip.mode', kinds: ['trend', 'xychart'], chosen: 'single', written: 'single', read: (p) => tooltipOf(p).mode, got: 'single', dflt: 'multi' },
  { id: 'tooltip.maxWidth', kinds: ['timeseries'], chosen: '300', written: 300, read: (p) => tooltipOf(p).maxWidth, got: 300, dflt: undefined },
  { id: 'tooltip.maxHeight', kinds: ['timeseries'], chosen: '200', written: 200, read: (p) => tooltipOf(p).maxHeight, got: 200, dflt: undefined },
  { id: 'tooltip.showTotal', kinds: ['timeseries'], chosen: true, written: true, read: (p) => tooltipOf(p).showTotal, got: true, dflt: false },
  { id: 'tooltip.showPercent', kinds: ['timeseries'], chosen: true, written: true, read: (p) => tooltipOf(p).showPercent, got: true, dflt: false },
  { id: 'tooltip.sharedMode', kinds: ['timeseries'], chosen: 'filtered', written: 'filtered', read: (p) => tooltipOf(p).sharedMode, got: 'filtered', dflt: 'all' },
  { id: 'dist.tooltipMode', kinds: ['barchart', 'histogram', 'piechart', 'heatmap', 'candlestick'], chosen: 'multi', written: 'multi', read: (p) => tipModeOf(p), got: 'multi', dflt: 'single' },
  { id: 'heat.tooltipHistogram', kinds: ['heatmap'], chosen: true, written: true, read: (p) => heatTipOf(p).yHistogram, got: true, dflt: false },
  { id: 'heat.tooltipScale', kinds: ['heatmap'], chosen: true, written: true, read: (p) => heatTipOf(p).colorScale, got: true, dflt: false },
]

describe('look, axes and tooltip options: changed in the editor, written in the panel, read by the drawing code', () => {
  for (const [name, cases] of [['trend', TREND], ['XY chart', XY], ['state timeline and status history', STATES], ['bar chart and histogram', BARS], ['tooltips', TIPS]] as const) {
    describe(name, () => {
      for (const c of cases) it(`${c.id} on ${c.kinds.join(', ')}`, () => checkCase(c))
    })
  }

  it('offers each option to the kinds that read it and to no other', () => {
    notOffered('xy.show', ['xychart'])
    notOffered('xy.fill', ['xychart'])
    notOffered('state.fill', ['state-timeline', 'status-history'])
    notOffered('state.perPage', ['state-timeline', 'status-history'])
    notOffered('bar.fill', ['barchart'])
    notOffered('bar.transform', ['barchart'])
    notOffered('hist.fill', ['histogram'])
    notOffered('dist.tooltipMode', ['barchart', 'histogram', 'piechart', 'heatmap', 'candlestick'])
    notOffered('heat.tooltipHistogram', ['heatmap'])
    notOffered('tooltip.maxWidth', ['timeseries'])
    notOffered('tooltip.showTotal', ['timeseries'])
    notOffered('tooltip.mode', ['timeseries', 'trend', 'xychart'])
    notOffered('draw.interpolation', ['timeseries', 'trend'])
    notOffered('draw.lineStyle', ['timeseries', 'trend', 'xychart'])
    notOffered('draw.stack', ['timeseries', 'trend'])
    notOffered('hist.stack', ['histogram'])
    // a status history connects no gaps (its page has no such option)
    expect(offered('status-history', 'draw.nulls')).toBe(false)
  })

  it('keeps the state kinds in the range that stays readable, as the drawing holds them', () => {
    expect(lookOf(choose(blank('state-timeline'), 'state.fill', '90')).fillOpacity).toBe(40)
    expect(writtenOf(choose(blank('state-timeline'), 'state.fill', '90'), 'state.fill')).toBe(40)
    expect(writtenOf(choose(blank('state-timeline'), 'state.perPage', '500'), 'state.perPage')).toBe(50)
  })

  it('reads a log and a symlog axis of a trend chart with the base and the threshold the pane wrote', () => {
    const log = choose(blank('trend'), 'axis.scale', 'log')
    expect(scaleMapper(custom(log).scaleDistribution)(100)).toBeCloseTo(2)
    const two = choose(log, 'axis.logBase', '2')
    expect(custom(two).scaleDistribution).toEqual({ type: 'log', log: 2 })
    expect(scaleMapper(custom(two).scaleDistribution)(8)).toBeCloseTo(3)
    expect(writtenOf(choose(two, 'axis.logBase', '10'), 'axis.logBase')).toBeUndefined()
    const sym = choose(choose(blank('trend'), 'axis.scale', 'symlog'), 'axis.linearThreshold', '10')
    expect(custom(sym).scaleDistribution).toEqual({ type: 'symlog', linearThreshold: 10 })
    expect(scaleMapper(custom(sym).scaleDistribution)(10)).toBeCloseTo(Math.asinh(1))
    expect(scaleMapper(custom(blank('trend')).scaleDistribution)(10)).toBe(10)
    // the base waits for a log scale, the threshold for a symlog one
    expect(active(blank('trend'), 'axis.logBase')).toBe(false)
    expect(active(log, 'axis.logBase')).toBe(true)
    expect(active(log, 'axis.linearThreshold')).toBe(false)
    expect(active(sym, 'axis.linearThreshold')).toBe(true)
    expect(shown(two, 'axis.logBase')).toBe('2')
  })

  it('waits the stacking group and the bar width for the stacking and the draw style they belong to', () => {
    expect(active(blank('timeseries'), 'draw.stackGroup')).toBe(false)
    expect(active(choose(blank('timeseries'), 'draw.stack', 'percent'), 'draw.stackGroup')).toBe(true)
    expect(active(blank('timeseries'), 'draw.barWidth')).toBe(false)
    expect(active(choose(blank('timeseries'), 'draw.style', 'bars'), 'draw.barWidth')).toBe(true)
  })

  it('writes the axis and bar settings of the time series and the trend chart where their panels read them', () => {
    const wanted: [string, string, unknown][] = [
      ['axis.width', 'axisWidth', 120], ['axis.gridShow', 'axisGridShow', false], ['axis.borderShow', 'axisBorderShow', true], ['axis.colorMode', 'axisColorMode', 'series'], ['draw.barWidth', 'barWidthFactor', 0.3],
    ]
    const chosen: Record<string, string | boolean> = { 'axis.width': '120', 'axis.gridShow': false, 'axis.borderShow': true, 'axis.colorMode': 'series', 'draw.barWidth': '0.3' }
    for (const [id, key, value] of wanted) {
      const kinds = id === 'draw.barWidth' ? ['timeseries'] : ['timeseries', 'trend']
      for (const kind of kinds) {
        const p = choose(blank(kind), id, chosen[id])
        expect(custom(p)[key as keyof Custom], `${id} on ${kind}`).toEqual(value)
        // the two panels read the key from the draw settings by its own name
        expect(source(kind === 'trend' ? 'TrendPanel.tsx' : 'timeseries.ts'), `${kind} reads ${key}`).toContain(key)
        expect(shown(p, id)).toEqual(chosen[id])
      }
    }
    for (const id of ['axis.gridShow', 'axis.borderShow', 'axis.colorMode']) notOffered(id, ['timeseries', 'trend'])
    notOffered('axis.width', ['timeseries', 'trend', 'barchart'])
    notOffered('draw.barWidth', ['timeseries'])
    // a grid line is on unless it is written off; the border and the width are off unless written
    expect(defOf('axis.gridShow').fallback).toBe(true)
    expect(writtenOf(choose(choose(blank('trend'), 'axis.gridShow', false), 'axis.gridShow', true), 'axis.gridShow')).toBeUndefined()
  })

  it('writes the soft ends of a trend chart axis where the trend panel reads them', () => {
    const p = choose(choose(blank('trend'), 'axis.softMin', '0'), 'axis.softMax', '100')
    expect(custom(p).axisSoftMin).toBe(0)
    expect(custom(p).axisSoftMax).toBe(100)
    expect(source('TrendPanel.tsx')).toContain('axisSoftMin')
  })

  it('shows the stacking an imported histogram keeps in options.stacking, and takes it out when the control writes', () => {
    const imported = blank('histogram', { options: { stacking: 'normal' } })
    expect(histLookOf(imported).stacking).toBe('normal')
    expect(shown(imported, 'hist.stack')).toBe('normal')
    // chosen none: nothing is stacked and neither place holds a mode
    const none = choose(imported, 'hist.stack', 'none')
    expect(histLookOf(none).stacking).toBe('none')
    expect(none.options).toBeUndefined()
    const pct = choose(imported, 'hist.stack', 'percent')
    expect(histLookOf(pct).stacking).toBe('percent')
    expect(pct.options).toBeUndefined()
    expect(writtenOf(pct, 'hist.stack')).toBe('percent')
  })

  it('keeps the tooltip totals in the panel ext under the Kubeast key and nothing in the options', () => {
    const p = choose(choose(blank('timeseries'), 'tooltip.showTotal', true), 'tooltip.sharedMode', 'filtered')
    expect(p.ext).toEqual({ 'kubeast.tooltip': { showTotal: true, sharedMode: 'filtered' } })
    expect(p.options).toBeUndefined()
    const none = choose(choose(p, 'tooltip.showTotal', false), 'tooltip.sharedMode', 'all')
    expect(none.ext).toBeUndefined()
  })
})
