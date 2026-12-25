import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import type { Panel } from '../model'
import type { Frame } from '../queries'
import { heatAxisOf, heatHidden, heatmapGrid, heatTickRows, heatTipOf, rowSpansOf, tipModeOf, tipText } from './distribution'
import { rowAt, rowFloor, selectionBox, selectionOf } from './heatmapSelect'
import BarChartPanel from './BarChartPanel'
import HeatmapPanel from './HeatmapPanel'
import HistogramPanel from './HistogramPanel'
import PieChartPanel from './PieChartPanel'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const les = ['0.001', '0.01', '0.1', '1', '10', '+Inf']
const leFrame = (le: string): Frame => ({ refId: 'A', name: le, labels: { le }, times: [0, 60], values: [1, 2] })
const heat = (options: Record<string, unknown> = {}): Panel => ({ kind: 'heatmap', options } as unknown as Panel)
const frames = les.map(leFrame)
const heatCustom = (custom: Record<string, unknown>): Panel => ({ kind: 'heatmap', options: {}, ext: { 'fieldConfig.defaults.custom': custom } } as unknown as Panel)

describe('tooltip mode', () => {
  it('reads multi/all and none/hidden, else single', () => {
    expect(tipModeOf({ options: {} } as unknown as Panel)).toBe('single')
    expect(tipModeOf({ options: { tooltip: { mode: 'multi' } } } as unknown as Panel)).toBe('multi')
    expect(tipModeOf({ options: { tooltip: { mode: 'none' } } } as unknown as Panel)).toBe('none')
    expect(tipText('none', 'a', ['a', 'b'])).toBeNull()
    expect(tipText('single', 'a', ['h', 'a', 'b'])).toBe('a')
    expect(tipText('multi', 'a', ['h', 'a', 'b'])).toBe('h\na\nb')
    expect(tipText('multi', 'a', ['a'])).toBe('a')
  })
})

const common = { title: 't', fromMs: 0, toMs: 120_000 }
const result = { frames: [{ refId: 'A', name: 'x', labels: {}, times: [0], values: [3] }, { refId: 'B', name: 'y', labels: {}, times: [0], values: [5] }], moreSeries: 0, logs: [], logsTruncated: false }
const draw = (kind: string, Comp: (p: never) => unknown, tooltip?: unknown, extra: Record<string, unknown> = {}) =>
  renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(Comp as never, { ...common, result, panel: { kind, options: { ...(tooltip ? { tooltip } : {}), ...extra } } } as never)))
// a chart of shapes names a spot by an svg <title>, a bar (an HTML element) by its title attribute
const titles = (html: string) => (html.match(/<title>|<span title="[^>]*data-testid="barchart-bar"/g) ?? []).length

describe('the distribution panels follow the tooltip mode', () => {
  it('writes a title a spot by default, none when hidden, every series when all', () => {
    for (const [kind, Comp, extra] of [['piechart', PieChartPanel, {}], ['histogram', HistogramPanel, { bucketCount: 4 }], ['barchart', BarChartPanel, {}]] as const) {
      const single = draw(kind, Comp as never, undefined, extra)
      expect(titles(single), kind).toBeGreaterThan(0)
      expect(titles(draw(kind, Comp as never, { mode: 'none' }, extra)), kind).toBe(0)
      const all = draw(kind, Comp as never, { mode: 'multi' }, extra)
      // a bar chart of one series a category has nothing more to list at a spot
      if (kind !== 'barchart') expect(all.length, kind).toBeGreaterThan(single.length)
      else expect(titles(all)).toBeGreaterThan(0)
    }
  })
  it('writes no <title> outside an svg: React moves one to the head, where it takes the browser tab\'s name', () => {
    for (const [kind, Comp, extra] of [['piechart', PieChartPanel, {}], ['histogram', HistogramPanel, { bucketCount: 4 }], ['barchart', BarChartPanel, {}]] as const) {
      expect(draw(kind, Comp as never, undefined, extra).replace(/<svg[\s\S]*?<\/svg>/g, ''), kind).not.toContain('<title')
    }
    expect(draw('barchart', BarChartPanel)).toMatch(/<span title="[^"]*3"/)
  })
  it('a pie of all lists both slices in each title', () => {
    expect(draw('piechart', PieChartPanel, { mode: 'multi' })).toContain('x · 3 · 37.5%\ny · 5 · 62.5%')
  })
})

describe('the heatmap y axis', () => {
  it('cuts rows at min and max, and stands the rest by their bounds on linear and log axes', () => {
    const plain = heatmapGrid(heat(), frames)
    expect(plain.rows).toHaveLength(6)
    expect(plain.spans).toBeUndefined()
    const clipped = heatmapGrid(heat({ yAxis: { min: 0.05, max: 5 } }), frames)
    expect(clipped.rows.map((r) => r.label)).toEqual(['0.1', '1', '10'])
    const lin = heatmapGrid(heatCustom({ scaleDistribution: { type: 'linear' } }), frames.slice(0, 5))
    expect(lin.spans).toBeUndefined()
    const log = heatmapGrid(heatCustom({ scaleDistribution: { type: 'log', log: 10 } }), frames.slice(0, 5))
    expect(log.spans?.reduce((a, b) => a + b, 0)).toBeCloseTo(1)
    expect((log.spans as number[]).every((s) => Math.abs(s - 0.2) < 1e-9)).toBe(true)
  })
  it('reads the log scale where Grafana keeps it: the calculation when the panel calculates, else the field custom options', () => {
    expect(heatAxisOf(heatCustom({ scaleDistribution: { type: 'log', log: 2 } }))).toMatchObject({ scale: 'log', base: 2 })
    expect(heatAxisOf(heat({ calculate: true, calculation: { yBuckets: { scale: { type: 'log', log: 10 } } } }))).toMatchObject({ scale: 'log', base: 10 })
    expect(heatAxisOf(heat({ calculate: true }))).toMatchObject({ scale: 'ordinal' })
    // a calculating panel's scale is the calculation's, not the field's
    expect(heatAxisOf({ kind: 'heatmap', options: { calculate: true }, ext: { 'fieldConfig.defaults.custom': { scaleDistribution: { type: 'log' } } } } as unknown as Panel)).toMatchObject({ scale: 'ordinal' })
    expect(heatAxisOf(heat({ yAxis: { scale: 'log' } }))).toMatchObject({ scale: 'ordinal' })
  })
  it('leaves rows equal where the bounds cannot place them', () => {
    expect(rowSpansOf([{ label: 'a', upper: null }], { min: null, max: null, scale: 'log', base: 10 })).toBeNull()
    expect(rowSpansOf([{ label: 'a', upper: 0 }, { label: 'b', upper: 1 }], { min: null, max: null, scale: 'log', base: 10 })).toBeNull()
  })
  it('hides cells at or under le and at or over ge', () => {
    const a = heatAxisOf(heat({ filterValues: { le: 1, ge: 5 } }))
    expect([0.5, 1, 2, 5, 6].map((v) => heatHidden(v, a))).toEqual([true, true, false, true, true])
    expect(heatHidden(1, heatAxisOf(heat()))).toBe(false)
  })
  it('picks decade ticks on a log axis, then 1-2-5, else spreads evenly', () => {
    const rows = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].map((u) => ({ label: String(u), upper: u }))
    expect(heatTickRows(rows, { scale: 'log', base: 10 }, 5)).toEqual([0, 3, 6, 9])
    const odd = [1, 1.5, 3, 7, 9].map((u) => ({ label: String(u), upper: u }))
    expect(heatTickRows(odd, { scale: 'log', base: 10 }, 5)).toEqual([0, 1, 2, 3, 4])
  })
  it('finds the row under the pointer by the spans', () => {
    const spans = [0.1, 0.1, 0.8]
    expect(rowAt(0.95, 3, spans)).toBe(0)
    expect(rowAt(0.85, 3, spans)).toBe(1)
    expect(rowAt(0.1, 3, spans)).toBe(2)
    expect(rowFloor(2, 3, spans)).toBeCloseTo(0.2)
    expect(selectionBox({ c0: 0, c1: 0, r0: 2, r1: 2 }, 1, 3, spans).height).toBeCloseTo(80)
    const pt = (y: number) => ({ x: 0, y, fx: 0, fy: y / 100 })
    expect(selectionOf(pt(0), pt(50), 1, 3, spans)).toEqual({ c0: 0, c1: 0, r0: 2, r1: 2 })
  })
})

describe('the heatmap tooltip and zoom', () => {
  const html = (options: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(HeatmapPanel, { title: 't', fromMs: 0, toMs: 120_000, result: { frames, moreSeries: 0, logs: [], logsTruncated: false }, panel: heat(options), ...extra } as never)))
  it('reads the extras', () => {
    expect(heatTipOf(heat({ tooltip: { yHistogram: true } }))).toEqual({ yHistogram: true, colorScale: false })
  })
  it('hides the cell titles, and leaves them off where the tooltip draws its own', () => {
    expect(titles(html({}))).toBeGreaterThan(0)
    expect(titles(html({ tooltip: { mode: 'none' } }))).toBe(0)
    expect(titles(html({ tooltip: { yHistogram: true } }))).toBe(0)
  })
})
