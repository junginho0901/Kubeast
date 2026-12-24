import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import type { Panel } from '../model'
import type { Frame } from '../queries'

// every list of lines an "all" tooltip asks for is counted here, as the panels make it
const built = vi.hoisted(() => ({ keys: [] as number[] }))
vi.mock('./distribution', async (importOriginal) => {
  const real = await importOriginal<typeof import('./distribution')>()
  return { ...real, lazyLines: (mode: Parameters<typeof real.lazyLines>[0], build: (k: number) => string[]) => real.lazyLines(mode, (k) => { built.keys.push(k); return build(k) }) }
})

const { default: BarChartPanel } = await import('./BarChartPanel')
const { default: HeatmapPanel } = await import('./HeatmapPanel')
const { default: HistogramPanel } = await import('./HistogramPanel')
const { default: PieChartPanel } = await import('./PieChartPanel')

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})
beforeEach(() => { built.keys.length = 0 })

const panelOf = (kind: string, options: Record<string, unknown> = {}): Panel => ({ kind, options } as unknown as Panel)
const draw = (Comp: unknown, panel: Panel, frames: Frame[]) =>
  renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(Comp as never, { title: 't', fromMs: 0, toMs: 180_000, result: { frames, moreSeries: 0, logs: [], logsTruncated: false }, panel } as never)))
const les = ['0.1', '1', '+Inf'].map((le): Frame => ({ refId: 'A', name: le, labels: { le }, times: [0, 60, 120], values: [1, 2, 3] }))
const series = [{ refId: 'A', name: 'x', labels: {}, times: [0], values: [3] }, { refId: 'B', name: 'y', labels: {}, times: [0], values: [5] }] as Frame[]

describe('the panels make the lines of an all tooltip only for that mode', () => {
  it.each([
    ['heatmap', HeatmapPanel, les, {}, 3],
    ['barchart', BarChartPanel, series, {}, 2],
    // the two values stand in two of the four bins, and only a bin with a bar has a tooltip
    ['histogram', HistogramPanel, series, { bucketCount: 4 }, 2],
    ['piechart', PieChartPanel, series, {}, 1],
  ] as const)('%s: none for a single or hidden tooltip, one a column, category, bin or pie for an all one', (kind, Comp, frames, options, count) => {
    draw(Comp, panelOf(kind, options), [...frames])
    draw(Comp, panelOf(kind, { ...options, tooltip: { mode: 'none' } }), [...frames])
    expect(built.keys).toEqual([])
    draw(Comp, panelOf(kind, { ...options, tooltip: { mode: 'multi' } }), [...frames])
    expect(new Set(built.keys).size).toBe(count)
    // a key is made once however many cells or bars ask
    expect(built.keys.length).toBe(count)
  })
})

describe('the heatmap box with the histogram or the colour scale is the single tooltip only', () => {
  const titles = (html: string) => (html.match(/<title>/g) ?? []).length
  it('leaves the cell titles to the box in single mode, and keeps them in the all mode', () => {
    expect(titles(draw(HeatmapPanel, panelOf('heatmap', { tooltip: { yHistogram: true } }), les))).toBe(0)
    expect(titles(draw(HeatmapPanel, panelOf('heatmap', { tooltip: { showColorScale: true } }), les))).toBe(0)
    expect(titles(draw(HeatmapPanel, panelOf('heatmap', { tooltip: { mode: 'multi', yHistogram: true } }), les))).toBeGreaterThan(0)
  })
})
