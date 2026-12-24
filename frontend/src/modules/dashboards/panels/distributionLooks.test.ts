import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import type { Panel } from '../model'
import type { Frame } from '../queries'
import {
  barLookOf, barModelOf, barRangeOf, barSpansOf, catStrideOf, cutTick, heatColumnBars, heatLegendOf, heatScalePercent, histLookOf, histStackOf,
  lazyLines, pieTotalOf, selectionFromText, selectionText, slicesOf, strideWith, tickStride, type HeatGrid,
} from './distribution'
import { clearSelectionParams, dragEnd, selectionKeyOf, setSelectionParam, tickTop } from './heatmapSelect'
import BarChartPanel from './BarChartPanel'
import HeatmapPanel from './HeatmapPanel'
import HeatmapTooltip from './HeatmapTooltip'
import HistogramPanel from './HistogramPanel'
import PieChartPanel from './PieChartPanel'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const fr = (name: string, value: number, refId = 'A'): Frame => ({ refId, name, labels: {}, times: [0], values: [value] })
const frames = [fr('a-long-category-name', 3), fr('b', -5), fr('c', 8)]
const panelOf = (kind: string, options: Record<string, unknown> = {}, custom?: Record<string, unknown>): Panel => ({ kind, options, ...(custom ? { ext: { 'fieldConfig.defaults.custom': custom } } : {}) } as unknown as Panel)
const draw = (Comp: unknown, panel: Panel, fs: Frame[] = frames) =>
  renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(Comp as never, { title: 'My Heat', fromMs: 0, toMs: 120_000, result: { frames: fs, moreSeries: 0, logs: [], logsTruncated: false }, panel } as never)))

describe('bar chart looks', () => {
  it('cuts a long name, and spaces the names by the room each gets', () => {
    expect(cutTick('abcdefghij', 5)).toBe('abcd…')
    expect(cutTick('abc', 5)).toBe('abc')
    expect(cutTick('abcdefghij', null)).toBe('abcdefghij')
    expect(tickStride(100, 40)).toBe(3)
    expect(tickStride(0, 40)).toBe(1)
    const html = draw(BarChartPanel, panelOf('barchart', { xTickLabelMaxLength: 6, orientation: 'vertical' }))
    expect(html).toContain('a-lon…')
    expect(html).toContain('title="a-long-category-name"')
  })
  it('lights the whole group only when asked, and not for a stack', () => {
    // the bar groups' own tags: the legend's rows light on hover with the same colour
    const lit = (o: Record<string, unknown>) => (draw(BarChartPanel, panelOf('barchart', o)).match(/<li[^>]*data-testid="barchart-group"[^>]*>/g) ?? []).join('').includes('hover:bg-bg-neutral-weak/40')
    expect(lit({})).toBe(false)
    expect(lit({ fullHighlight: true })).toBe(true)
    expect(lit({ fullHighlight: true, stacking: 'normal' })).toBe(false)
  })
  it('thins the fill and outlines the bar from the field custom options', () => {
    const plain = draw(BarChartPanel, panelOf('barchart'))
    expect(plain).not.toContain('color-mix')
    expect(plain).not.toContain('border:')
    const styled = draw(BarChartPanel, panelOf('barchart', {}, { fillOpacity: 30, lineWidth: 2 }))
    expect(styled).toContain('color-mix(in srgb')
    expect(styled).toContain('30%')
    expect(styled).toContain('border:2px solid')
  })
  it('turns the values with the transform', () => {
    const value = (t?: string) => barModelOf(panelOf('barchart', {}, t ? { transform: t } : {}), frames).cells.map((r) => r[0]?.value)
    expect(value()).toEqual([3, -5, 8])
    expect(value('negative-Y')).toEqual([-3, 5, -8])
    expect(value('constant')).toEqual([3, 3, 3])
  })
  it('reaches the axis out to its soft ends and centres the zero', () => {
    const range = (custom: Record<string, unknown>) => {
      const p = panelOf('barchart', {}, custom)
      const m = barModelOf(p, [fr('a', 3), fr('b', 8)])
      return barRangeOf(m, barSpansOf(m), barLookOf(p))
    }
    expect(range({})).toEqual({ min: 0, max: 8 })
    expect(range({ axisSoftMax: 20, axisSoftMin: -4 })).toEqual({ min: -4, max: 20 })
    expect(range({ axisSoftMax: 2 })).toEqual({ min: 0, max: 8 })
    expect(range({ axisCenteredZero: true })).toEqual({ min: -8, max: 8 })
  })
})

describe('pie chart limit and total', () => {
  it('keeps the first slices after the sorting, and the shares are of those', () => {
    const fs = [fr('a', 1), fr('b', 5), fr('c', 4)]
    const slices = slicesOf(panelOf('piechart', { sort: 'desc', reduceOptions: { values: true, limit: 2 } }), fs)
    expect(slices.map((s) => s.name)).toEqual(['b', 'c'])
    expect(slices.map((s) => Math.round(s.percent))).toEqual([56, 44])
    expect(slicesOf(panelOf('piechart', { sort: 'desc' }), fs)).toHaveLength(3)
  })
  it('reads the limit only for All values, as Grafana does', () => {
    const fs = [fr('a', 1), fr('b', 5), fr('c', 4)]
    expect(slicesOf(panelOf('piechart', { reduceOptions: { values: false, limit: 2 } }), fs)).toHaveLength(3)
    expect(slicesOf(panelOf('piechart', { reduceOptions: { limit: 2 } }), fs)).toHaveLength(3)
  })
  it('writes the sum in the middle of a donut only', () => {
    expect(pieTotalOf(panelOf('piechart', { showTotal: true }))).toBe(false)
    expect(pieTotalOf(panelOf('piechart', { showTotal: true, pieType: 'donut' }))).toBe(true)
    const fs = [fr('a', 1), fr('b', 5)]
    expect(draw(PieChartPanel, panelOf('piechart', { showTotal: true, pieType: 'donut' }), fs)).toContain('data-testid="piechart-total"')
    expect(draw(PieChartPanel, panelOf('piechart', { pieType: 'donut' }), fs)).not.toContain('piechart-total')
  })
})

describe('histogram stacking and fill', () => {
  const hist = { series: [{ name: 'a', token: 't', counts: [2, 1] }, { name: 'b', token: 'u', counts: [2, 3] }], max: 3 }
  it('stacks the series, or turns them into shares', () => {
    expect(histStackOf(hist, 'none').spans[1][1]).toEqual({ from: 0, to: 3 })
    const normal = histStackOf(hist, 'normal')
    expect(normal.spans[1]).toEqual([{ from: 2, to: 4 }, { from: 1, to: 4 }])
    expect(normal.max).toBe(4)
    const percent = histStackOf(hist, 'percent')
    expect(percent.max).toBe(100)
    expect(percent.spans[0][1].to).toBeCloseTo(25)
  })
  it('reads the stacking from the field custom options, else the options', () => {
    expect(histLookOf(panelOf('histogram', {}, { stacking: { mode: 'percent' } })).stacking).toBe('percent')
    expect(histLookOf(panelOf('histogram', { stacking: 'normal' })).stacking).toBe('normal')
    expect(histLookOf(panelOf('histogram', { stacking: 'normal' }, { stacking: { mode: 'none' } })).stacking).toBe('none')
    expect(histLookOf(panelOf('histogram')).stacking).toBe('none')
  })
  it('draws the fill the custom option asks for', () => {
    const fs = [fr('a', 1), fr('b', 9)]
    expect(draw(HistogramPanel, panelOf('histogram', { bucketCount: 2 }, { fillOpacity: 30 }), fs)).toContain('fill-opacity="0.3"')
    expect(draw(HistogramPanel, panelOf('histogram', { bucketCount: 2 }), fs)).toContain('fill-opacity="0.55"')
  })
})

describe('heatmap legend', () => {
  const les = ['0.1', '1', '+Inf'].map((le): Frame => ({ refId: 'A', name: le, labels: { le }, times: [0, 60], values: [1, 2] }))
  it('reads the placement and the width', () => {
    expect(heatLegendOf(panelOf('heatmap', { legend: { placement: 'right', width: 30 } }))).toEqual({ show: true, placement: 'right', width: 30 })
    expect(heatLegendOf(panelOf('heatmap'))).toEqual({ show: true, placement: 'bottom', width: null })
  })
  it('stands the bar beside the picture, with the width given', () => {
    const right = draw(HeatmapPanel, panelOf('heatmap', { legend: { placement: 'right', width: 30 } }), les)
    expect(right).toContain('data-placement="right"')
    expect(right).toContain('width:30px')
    expect(draw(HeatmapPanel, panelOf('heatmap'), les)).toContain('data-placement="bottom"')
  })
})

describe('heatmap tooltip pieces', () => {
  it('sizes the column bars against the column largest', () => {
    expect(heatColumnBars([[1, 4], [2, null], [4, 2]], 0)).toEqual([0.25, 0.5, 1])
    expect(heatColumnBars([[0], [0]], 0)).toEqual([0, 0])
  })
  it('places a count on the colour scale', () => {
    expect(heatScalePercent(5, 0, 10)).toBe(50)
    expect(heatScalePercent(50, 0, 10)).toBe(100)
    expect(heatScalePercent(0, 0, 10)).toBeNull()
    expect(heatScalePercent(5, 3, 3)).toBeNull()
  })
})

describe('the end of a drag', () => {
  const times = [100, 160, 220, 280]
  const area = { c0: 1, c1: 2, r0: 0, r1: 1 }
  it('zooms to the time of a plain drag as the other time panels do, chooses the area on Shift or where the panel cannot zoom, and a click is a click', () => {
    expect(dragEnd(area, false, true, times, 0, 400_000)).toEqual({ kind: 'zoom', range: { fromMs: 160_000, toMs: 280_000 } })
    expect(dragEnd(area, true, true, times, 0, 400_000)).toEqual({ kind: 'select', area })
    expect(dragEnd(area, false, false, times, 0, 400_000)).toEqual({ kind: 'select', area })
    expect(dragEnd(null, false, true, times, 0, 400_000)).toEqual({ kind: 'click' })
  })
})

describe('the chosen area in the address', () => {
  const times = [100, 160, 220, 280]
  it('keeps the area by its moments and finds it again, or none when it left', () => {
    const text = selectionText({ c0: 1, c1: 2, r0: 0, r1: 3 }, times)
    expect(text).toBe('160_220_0_3')
    expect(selectionFromText(text, times, 4)).toEqual({ c0: 1, c1: 2, r0: 0, r1: 3 })
    expect(selectionFromText(text, [220, 280, 340], 4)).toBeNull()
    expect(selectionFromText(text, times, 3)).toBeNull()
    expect(selectionFromText('junk', times, 4)).toBeNull()
    expect(selectionFromText(null, times, 4)).toBeNull()
  })
  it('is kept under the panel name, so panels with titles of the same letters, or Korean ones, do not share it', () => {
    expect(selectionKeyOf('응답 지연')).not.toBe(selectionKeyOf('요청 크기'))
    expect(selectionKeyOf('Latency (p99)')).not.toBe(selectionKeyOf('Latency p99'))
    expect(selectionKeyOf('latency#api')).not.toBe(selectionKeyOf('latency#web'))
    const p = new URLSearchParams()
    setSelectionParam(p, selectionKeyOf('응답 지연'), '160_220_0_3')
    expect(new URLSearchParams(p.toString()).get(selectionKeyOf('응답 지연'))).toBe('160_220_0_3')
    expect(new URLSearchParams(p.toString()).get(selectionKeyOf('요청 크기'))).toBeNull()
  })
  it('stays through the view writes that start from a copy of the parameters, and goes with a zoom or a clear', () => {
    const p = new URLSearchParams('cluster=c&time=1h')
    setSelectionParam(p, selectionKeyOf('a'), '1_2_0_1')
    // the view's setParam copies the parameters, then a variable, a range or a size is written into the copy
    const next = new URLSearchParams(p)
    next.set('from', '1')
    next.set('var-ns', 'web')
    expect(next.get(selectionKeyOf('a'))).toBe('1_2_0_1')
    expect(next.get('cluster')).toBe('c')
    setSelectionParam(next, selectionKeyOf('b'), '3_4_0_0')
    clearSelectionParams(next)
    expect([...next.keys()].sort()).toEqual(['cluster', 'from', 'time', 'var-ns'])
    setSelectionParam(p, selectionKeyOf('a'), null)
    expect(p.has(selectionKeyOf('a'))).toBe(false)
  })
  it('is read at each draw: the address decides the area the panel shows', () => {
    const les = ['0.1', '1', '+Inf'].map((le): Frame => ({ refId: 'A', name: le, labels: { le }, times: [0, 60, 120], values: [1, 2, 3] }))
    const shown = (value: string | null) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(HeatmapPanel, { title: 'x', fromMs: 0, toMs: 180_000, result: { frames: les, moreSeries: 0, logs: [], logsTruncated: false }, panel: panelOf('heatmap'), area: { value, set: () => {} } } as never)))
    expect(shown('0_60_0_1')).toContain('heatmap-selection')
    expect(shown('999_1000_0_1')).not.toContain('heatmap-selection')
    expect(shown(null)).not.toContain('heatmap-selection')
  })
})

describe('the tooltip lines of an all tooltip', () => {
  it('are made only for that mode, and once a key however often they are asked', () => {
    let made = 0
    const build = (k: number) => { made++; return [`line ${k}`] }
    const single = lazyLines('single', build)
    single(1); single(1); single(2)
    expect(made).toBe(0)
    const none = lazyLines('none', build)
    none(1)
    expect(made).toBe(0)
    const multi = lazyLines('multi', build)
    expect(multi(1)).toEqual(['line 1'])
    multi(1); multi(1); multi(2); multi(2)
    expect(made).toBe(2)
  })
  it('are written into every spot of an all heatmap, bar chart, histogram and pie, and into none of a single one', () => {
    const les = ['0.1', '1', '+Inf'].map((le): Frame => ({ refId: 'A', name: le, labels: { le }, times: [0, 60], values: [1, 2] }))
    const heat = (tooltip?: unknown) => draw(HeatmapPanel, panelOf('heatmap', tooltip ? { tooltip } : {}), les)
    expect(heat({ mode: 'multi' })).toContain('\n')
    expect(heat()).not.toContain('\n0.1')
    expect(draw(PieChartPanel, panelOf('piechart', { tooltip: { mode: 'multi' } }), [fr('a', 1), fr('b', 5)])).toContain('a · 1 · 16.7%\nb · 5 · 83.3%')
  })
})

describe('the heatmap tooltip box', () => {
  const grid = { times: [0, 60], rows: [{ label: '1', upper: 1 }, { label: '2', upper: 2 }], cells: [[1, 2], [4, 0]], max: 4, fromLe: false, turned: false, folded: false, notes: [] } as unknown as HeatGrid
  const box = (over: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(HeatmapTooltip, { at: { c: 0, r: 1, x: 10, y: 10, flip: false }, grid, yHistogram: true, colorScale: true, lo: 0, hi: 8, token: 'series-1', stops: ['red 0%', 'blue 100%'], rowLabel: (r: number) => `row${r}`, cellText: (v: number) => `v${v}`, ...over } as never))
  it('writes the cell, the column as bars and the cell on the colour scale', () => {
    const html = box()
    expect(html).toContain('row1 · v4')
    expect(html).toContain('width:25%')
    expect(html).toContain('width:100%')
    expect(html).toContain('data-testid="heatmap-tooltip-marker"')
    expect(html).toContain('left:50%')
  })
  it('leaves out what was not asked for', () => {
    expect(box({ yHistogram: false })).not.toContain('heatmap-tooltip-histogram')
    expect(box({ colorScale: false })).not.toContain('heatmap-tooltip-scale')
    expect(box({ at: { c: 1, r: 1, x: 0, y: 0, flip: true } })).not.toContain('heatmap-tooltip-marker')
  })
})

describe('the bar chart ticks and highlight on the screen', () => {
  it('skips names only in upright bars, and widens a stride only as far as the room asks', () => {
    expect(catStrideOf(true, 100, 40)).toBe(3)
    expect(catStrideOf(false, 100, 40)).toBe(1)
    expect(strideWith(2, 100, 40)).toBe(3)
    expect(strideWith(5, 100, 40)).toBe(5)
    expect(strideWith(1, 0, 40)).toBe(1)
  })
  it('lights a lying group too', () => {
    const html = draw(BarChartPanel, panelOf('barchart', { fullHighlight: true, orientation: 'horizontal' }))
    expect(html).toContain('grid-cols-[minmax(0,30%)_1fr_auto]')
    const groups = (h: string) => (h.match(/<li[^>]*data-testid="barchart-group"[^>]*>/g) ?? []).join('')
    expect(groups(html)).toContain('hover:bg-bg-neutral-weak/40')
    expect(groups(draw(BarChartPanel, panelOf('barchart', { orientation: 'horizontal' })))).not.toContain('hover:bg-bg-neutral-weak/40')
  })
})

describe('the tick text of a log axis', () => {
  it('stands at the bound the text names, and at the middle of an equal band otherwise', () => {
    const spans = [0.1, 0.2, 0.7]
    expect(tickTop(2, 3, spans)).toBeCloseTo(0)
    expect(tickTop(1, 3, spans)).toBeCloseTo(0.7)
    expect(tickTop(0, 3, spans)).toBeCloseTo(0.9)
    expect(tickTop(0, 4)).toBeCloseTo(0.875)
    expect(tickTop(3, 4)).toBeCloseTo(0.125)
  })
})
