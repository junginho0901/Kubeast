import { readFileSync } from 'node:fs'
import { createElement, type ComponentType } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('../api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import type { Panel } from '../model'
import type { PanelProps } from './common'
import HistogramPanel from './HistogramPanel'
import CandlestickPanel from './CandlestickPanel'
import GeomapPanel from './GeomapPanel'
import CanvasPanel from './CanvasPanel'
import { candleFrame, canvasFrame, frameItems, histogramFrame } from './chartMenus'
import { opensMenu, rovingTarget } from './roving'
import { itemCount, NO_VALUE_LINKS, valueItemsOf, type ItemsFor } from './valueItems'
import { FILTER_KINDS } from './valueFilters'

// The value menu on the marks of a histogram, candlestick, geomap and canvas panel: a click on a bar, a candle, a marker
// or an element, and a ⋯ or a focusable mark for the keyboard, drawn only in the dashboard's environment and only for a
// mark that has something to list.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})
const qc = new QueryClient()
const draw = (Kind: ComponentType<PanelProps>, panel: Panel, res: object, extra: Partial<PanelProps> = {}) =>
  renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(Kind, { panel, title: 'x', result: { frames: [], moreSeries: 0, logs: [], logsTruncated: false, ...res } as never, fromMs: 0, toMs: 4000, ...extra })))))
const count = (html: string, part: string) => html.split(part).length - 1
const env = () => ({ cluster: 'c1', rowEnv: { write: (s: string) => s, choose: () => {}, current: () => [], variableNames: [] } })
const link = { title: 'open ${__field.labels.pod}', url: 'https://example.com/p?x=${__field.labels.pod}' }
const q = [{ refId: 'A', store: 'prometheus' as const, expr: 'up' }]
const series = (name: string, labels: Record<string, string>, values: number[]) => ({ refId: 'A', name, labels, times: values.map((_, i) => i + 1), values })

describe('a histogram panel with data links', () => {
  const linked: Panel = { kind: 'histogram', queries: q, fieldDefaults: { links: [link] } }
  const frames = [series('a', { pod: 'a' }, [1, 2, 3, 4]), series('b', { pod: 'b' }, [2, 3, 3, 9])]

  it('makes each bar a click and gives each series a ⋯ in the legend, in the environment only', () => {
    const html = draw(HistogramPanel, linked, { frames }, env())
    expect(count(html, 'data-menu="bar"')).toBe(count(html, 'data-testid="histogram-bar"'))
    expect(count(html, 'data-testid="histogram-bar"')).toBeGreaterThan(0)
    expect(count(html, 'data-testid="histogram-row-menu"')).toBe(2)
    const bare = draw(HistogramPanel, linked, { frames })
    expect(count(bare, 'data-testid="histogram-bar"')).toBeGreaterThan(0)
    expect(count(bare, 'data-menu')).toBe(0)
    expect(count(bare, 'histogram-row-menu')).toBe(0)
  })

  it('opens no menu on the bars of series that were combined, and the one legend entry has no ⋯', () => {
    const html = draw(HistogramPanel, { ...linked, options: { combine: true } }, { frames }, env())
    expect(count(html, 'data-testid="histogram-bar"')).toBeGreaterThan(0)
    expect(count(html, 'data-menu')).toBe(0)
    expect(count(html, 'data-testid="histogram-legend-name"')).toBe(1)
  })

  it('draws nothing for a series with no link', () => {
    const html = draw(HistogramPanel, { ...linked, fieldDefaults: {} }, { frames }, env())
    expect(count(html, 'data-menu')).toBe(0)
    // the legend lists the series without a link too, with no ⋯ in it
    expect(count(html, 'histogram-row-menu')).toBe(0)
  })

  it('names the frame a bar counts, and none when the series were combined', () => {
    expect(histogramFrame(linked, frames, 1)).toBe(frames[1])
    expect(histogramFrame({ ...linked, options: { combine: true } }, frames, 0)).toBeNull()
    expect(histogramFrame(linked, frames, 5)).toBeNull()
    expect(histogramFrame({ ...linked, options: { combine: true } }, [frames[0]], 0)).toBe(frames[0])
  })

  it('keeps the bar menu of one series that was combined', () => {
    const html = draw(HistogramPanel, { ...linked, options: { combine: true } }, { frames: [frames[0]] }, env())
    expect(count(html, 'data-menu="bar"')).toBe(count(html, 'data-testid="histogram-bar"'))
    expect(count(html, 'data-testid="histogram-row-menu"')).toBe(1)
  })
})

describe('a candlestick panel with data links', () => {
  const linked: Panel = { kind: 'candlestick', queries: q, fieldDefaults: { links: [link] } }
  const role = (name: string, base: number) => ({ refId: name, name, labels: { pod: 'a' }, times: [1, 2, 3], values: [base, base + 1, base + 2] })
  const frames = [role('open', 5), role('high', 8), role('low', 3), role('close', 6)]

  it('makes each candle a click and gives the series a ⋯, in the environment only', () => {
    const html = draw(CandlestickPanel, linked, { frames }, env())
    expect(count(html, 'data-testid="candle"')).toBe(3)
    expect(count(html, 'data-menu="candle"')).toBe(3)
    expect(count(html, 'data-testid="xy-row-menu"')).toBe(1)
    const bare = draw(CandlestickPanel, linked, { frames })
    expect(count(bare, 'data-testid="candle"')).toBe(3)
    expect(count(bare, 'data-menu')).toBe(0)
    expect(count(bare, 'xy-row-menu')).toBe(0)
  })

  it('draws nothing for a series with no link', () => {
    const html = draw(CandlestickPanel, { ...linked, fieldDefaults: {} }, { frames }, env())
    expect(count(html, 'data-menu')).toBe(0)
    expect(count(html, 'xy-row-menu')).toBe(0)
  })

  it('reads its candles from the series named close, else from the first', () => {
    expect(candleFrame(linked, frames, true)).toBe(frames[3])
    expect(candleFrame(linked, frames, false)).toBe(frames[0])
    expect(candleFrame(linked, [], false)).toBeNull()
  })
})

describe('a geomap panel with data links', () => {
  const linked: Panel = { kind: 'geomap', queries: q, fieldDefaults: { links: [link] } }
  const frames = [series('seoul', { lat: '37.5', lon: '127', pod: 'a' }, [1]), series('tokyo', { lat: '35.7', lon: '139.7', pod: 'b' }, [2])]

  it('makes each marker a click and the markers one Tab stop, in the environment only', () => {
    const html = draw(GeomapPanel, linked, { frames }, env())
    expect(count(html, 'data-testid="geomap-marker"')).toBe(2)
    expect(count(html, 'data-menu="point"')).toBe(2)
    expect(count(html, 'tabindex="0"')).toBe(1)
    expect(count(html, 'tabindex="-1"')).toBe(1)
    expect(html).toContain('role="group"')
    expect(html).not.toContain('role="img"')
    const bare = draw(GeomapPanel, linked, { frames })
    expect(count(bare, 'data-testid="geomap-marker"')).toBe(2)
    expect(count(bare, 'data-menu')).toBe(0)
    expect(count(bare, 'tabindex')).toBe(0)
    expect(bare).toContain('role="img"')
  })

  it('draws no button on a marker with no link', () => {
    const html = draw(GeomapPanel, { ...linked, fieldDefaults: {} }, { frames }, env())
    expect(count(html, 'data-menu')).toBe(0)
    expect(count(html, 'tabindex')).toBe(0)
    expect(html).toContain('role="img"')
  })

  it('moves the focus among the markers that have a menu, and opens on Enter or Space only', () => {
    const listed = [true, false, true, true]
    expect(rovingTarget(listed, 0, 'ArrowRight')).toBe(2)
    expect(rovingTarget(listed, 3, 'ArrowRight')).toBe(3)
    expect(rovingTarget(listed, 2, 'ArrowLeft')).toBe(0)
    expect(rovingTarget(listed, 0, 'ArrowLeft')).toBe(0)
    expect(rovingTarget(listed, 2, 'Home')).toBe(0)
    expect(rovingTarget(listed, 0, 'End')).toBe(3)
    expect(rovingTarget(listed, 0, 'Enter')).toBeNull()
    expect(rovingTarget([false, false], 0, 'End')).toBeNull()
    expect([opensMenu('Enter'), opensMenu(' '), opensMenu('ArrowDown'), opensMenu('a')]).toEqual([true, true, false, false])
  })
})

describe('a canvas panel with data links', () => {
  const element = (name: string, field: string) => ({ type: 'metric-value', name, placement: { left: 0, top: 0, width: 100, height: 50 }, config: { text: { field } } })
  const options = { root: { elements: [element('one', 'a'), element('two', 'zzz'), { type: 'rectangle', name: 'box', placement: { left: 0, top: 60, width: 100, height: 20 } }] } }
  const linked: Panel = { kind: 'canvas', queries: q, options, fieldDefaults: { links: [link] } }
  const frames = [series('a', { pod: 'a' }, [1, 2])]

  it('makes only the element whose field a series carries a focusable click, in the environment only', () => {
    const html = draw(CanvasPanel, linked, { frames }, env())
    expect(count(html, 'data-testid="canvas-element"')).toBe(3)
    expect(count(html, 'data-menu="element"')).toBe(1)
    expect(count(html, 'tabindex="0"')).toBe(1)
    expect(html).toContain('role="group"')
    const bare = draw(CanvasPanel, linked, { frames })
    expect(count(bare, 'data-menu')).toBe(0)
  })

  it('draws no button for a series with no link', () => {
    const html = draw(CanvasPanel, { ...linked, fieldDefaults: {} }, { frames }, env())
    expect(count(html, 'data-menu')).toBe(0)
  })

  it('finds the series of a field by its name, and none for no field', () => {
    expect(canvasFrame(frames, 'a')).toEqual({ frame: frames[0], index: 0 })
    expect(canvasFrame(frames, 'nope')).toBeNull()
    expect(canvasFrame(frames, '')).toBeNull()
  })
})

describe('the items of a mark', () => {
  const frame = series('a', { pod: 'a' }, [1])

  it('are the series labels and the field links written with the mark\'s value, and none without the environment', () => {
    const seen: Array<{ text: string; labels: Record<string, string> }> = []
    const itemsFor = vi.fn((row: { valueText: string }, labels: Record<string, string>) => { seen.push({ text: row.valueText, labels }); return { chips: [], links: [] } })
    frameItems(itemsFor, frame, 'a', '7', 7, [link])
    expect(seen).toEqual([{ text: '7', labels: { pod: 'a' } }])
    expect(itemCount(frameItems(NO_VALUE_LINKS, frame, 'a', '7', 7, [link]))).toBe(0)
  })

  it('give a histogram bar of one series a filter and an exclusion for each label of that series', () => {
    const access = { modules: { known: true, names: ['dashboards'] }, has: () => true, grant: () => null }
    const itemsFor: ItemsFor = (row, labels, links) => valueItemsOf({ row, labels, links, write: (s) => s, cluster: 'c', sameCluster: true, access, filter: { current: [], change: vi.fn() } })
    const items = frameItems(itemsFor, frame, 'a', '7', 7, undefined)
    expect(items.filters?.map((f) => `${f.key}${f.operator}${f.value}`)).toEqual(['pod=a', 'pod!=a'])
    expect(FILTER_KINDS).toContain('histogram')
  })

  it('give the time of a mark to the link row, and none when the mark has none', () => {
    const times: Array<string | undefined> = []
    const itemsFor = vi.fn((row: { valueTime?: string }) => { times.push(row.valueTime); return { chips: [], links: [] } })
    frameItems(itemsFor, frame, 'a', '7', 7, [link], 1700000000000)
    frameItems(itemsFor, frame, 'a', '7', 7, [link])
    expect(times).toEqual(['1700000000000', undefined])
  })

  it('has a candlestick candle pass its time in milliseconds', () => {
    const src = readFileSync(new URL('./CandlestickPanel.tsx', import.meta.url), 'utf8')
    expect(src).toMatch(/seriesItems\(c\.close, text\(c\.close\), c\.t \* 1000\)/)
  })
})
