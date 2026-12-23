import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// An override's `custom.hideFrom.legend` leaves a series out of the legend and the legend's search and count, and leaves it
// drawn; `hideFrom.viz` leaves it undrawn but keeps its legend row, dimmed as a click-hidden one is. Run in react-dom with a
// few DOM parts (fakeDom.ts).

await vi.hoisted(async () => (await import('./fakeDom')).installFakeDom())

const seen = vi.hoisted(() => ({ set: [] as { index: number | null; opts: Record<string, unknown> }[], built: [] as { show?: boolean }[] }))
vi.mock('uplot', () => {
  class FakeUPlot {
    static paths = {}
    static pxRatio = 1
    static tzDate = (d: Date) => d
    over = { addEventListener() {}, removeEventListener() {} }
    scales = {}
    cursor = { idx: 0, top: 10, left: 10 }
    constructor(opts: { series?: { show?: boolean }[] }) { seen.built = opts.series ?? [] }
    setData() {}
    setScale() {}
    setSeries(index: number | null, opts: Record<string, unknown>) { seen.set.push({ index, opts }) }
    setSize() {}
    redraw() {}
    destroy() {}
    posToVal() { return 1 }
    valToPos() { return 0 }
    bbox = { left: 0, top: 0, width: 400, height: 200 }
  }
  return { default: FakeUPlot }
})
vi.mock('uplot/dist/uPlot.min.css', () => ({}))
vi.mock('../screenHooks', () => ({ resolveColor: (c: string) => c, useForcedColors: () => false }))
vi.mock('../api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import type { Panel } from '../model'
import { byTestId, propsOf, walk, type FakeNode } from './fakeDom'
import TimeseriesPanel from './TimeseriesPanel'
import TrendPanel from './TrendPanel'
import XYChartPanel from './XYChartPanel'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

class FakeResizeObserver {
  static all: ((e: { contentRect: { width: number; height: number } }[]) => void)[] = []
  constructor(callback: (e: { contentRect: { width: number; height: number } }[]) => void) { FakeResizeObserver.all.push(callback) }
  observe() {}
  disconnect() {}
}

let root: Root | null = null
let container: FakeNode
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  FakeResizeObserver.all = []
  vi.stubGlobal('ResizeObserver', undefined)
  seen.set = []
  seen.built = []
})

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
const queries = [{ refId: 'A', store: 'prometheus' as const, expr: 'up' }]
const series = (n: number) => Array.from({ length: n }, (_, i) => ({ refId: 'A', name: `s${i}`, labels: { pod: `s${i}` }, times: [100, 200, 300], values: [i + 1, i + 2, i + 3] }))
const hideFrom = (name: string, where: Record<string, boolean>) => ({ matcher: { kind: 'byName', value: name }, set: { 'custom.hideFrom': where } })
const tsPanel = (overrides: unknown[]) => ({ kind: 'timeseries', queries, options: { legend: { showLegend: true, displayMode: 'list' }, tooltip: {} }, overrides }) as Panel

async function show(Kind: typeof TimeseriesPanel, panel: Panel, frames: unknown[], onVisible?: (v: unknown) => void) {
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  const node = createElement(Kind, { panel, title: 'x', result: { frames, moreSeries: 0, logs: [], logsTruncated: false }, fromMs: 0, toMs: 300000, onVisible } as never)
  await act(async () => {
    root!.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, node))))
  })
  await act(async () => { FakeResizeObserver.all[0]?.([{ contentRect: { width: 400, height: 200 } }]) })
}
const all = (id: string) => walk(container).filter((n) => n.attributes['data-testid'] === id)
const names = (id = 'timeseries-legend-name') => all(id).map((n) => n.attributes['aria-label'] ?? '')
const pressed = (id = 'timeseries-legend-name') => all(id).map((n) => n.attributes['aria-pressed'])
const click = async (n: FakeNode, e: object = {}) => { await act(async () => { propsOf(n).onClick(e) }) }
// the last show flag uPlot was given for each series (uPlot's index is the series' place plus one)
// (the plot is built with the show flags, and a later change goes through setSeries)
const shownOf = (k: number) => seen.set.filter((c) => c.index === k + 1 && 'show' in c.opts).at(-1)?.opts.show ?? seen.built[k + 1]?.show ?? true

describe('hideFrom.legend on a time series', () => {
  it('leaves the series out of the legend and keeps it drawn', async () => {
    await show(TimeseriesPanel, tsPanel([hideFrom('s0', { legend: true })]), series(3))
    expect(names()).toHaveLength(2)
    expect(names().some((n) => n.includes('s0'))).toBe(false)
    expect(shownOf(0)).toBe(true)
    expect(shownOf(1)).toBe(true)
  })

  it('takes the series out of the search box and the count: 10 series, one left out, 9 and "9 / 9"', async () => {
    await show(TimeseriesPanel, tsPanel([hideFrom('s0', { legend: true })]), series(10))
    expect(byTestId(container, 'timeseries-legend-search')).toBeDefined()
    expect(byTestId(container, 'timeseries-legend-count')?.textContent).toContain('9 / 9')
  })

  it('draws no search box when the series left in the legend are fewer than the search needs', async () => {
    await show(TimeseriesPanel, tsPanel([hideFrom('s0', { legend: true })]), series(9))
    expect(names()).toHaveLength(8)
    expect(byTestId(container, 'timeseries-legend-search')).toBeUndefined()
  })

  it('draws no legend at all when every series is left out of it', async () => {
    await show(TimeseriesPanel, tsPanel([0, 1, 2].map((i) => hideFrom(`s${i}`, { legend: true }))), series(3))
    expect(byTestId(container, 'timeseries-legend')).toBeUndefined()
    expect(byTestId(container, 'timeseries-legend-box')).toBeUndefined()
    expect(shownOf(1)).toBe(true)
  })

  it('shows only the clicked series on a name click, hiding the ones left out of the legend too, and all again on the second click', async () => {
    await show(TimeseriesPanel, tsPanel([hideFrom('s0', { legend: true })]), series(3))
    await click(all('timeseries-legend-name')[0])
    expect(pressed()).toEqual(['true', 'false'])
    expect(shownOf(0)).toBe(false)
    expect(shownOf(1)).toBe(true)
    expect(shownOf(2)).toBe(false)
    // the one listed row left alone: a second click brings everything back, the series left out of the legend included
    await click(all('timeseries-legend-name')[0])
    expect(pressed()).toEqual(['true', 'true'])
    expect(shownOf(0)).toBe(true)
    expect(shownOf(2)).toBe(true)
  })

  it('judges "one alone, so all again" on the legend\'s rows only: s1 the one listed row left shown brings everything back', async () => {
    await show(TimeseriesPanel, tsPanel([hideFrom('s0', { legend: true })]), series(3))
    await click(all('timeseries-legend-name')[1], { ctrlKey: true })
    expect(pressed()).toEqual(['true', 'false'])
    await click(all('timeseries-legend-name')[0])
    expect(pressed()).toEqual(['true', 'true'])
    expect(shownOf(0)).toBe(true)
    expect(shownOf(2)).toBe(true)
  })
})

describe('hideFrom.viz on a time series legend', () => {
  it('keeps the series\' row, dimmed as a hidden one is, and counts it as not shown', async () => {
    const told: unknown[] = []
    await show(TimeseriesPanel, tsPanel([hideFrom('s1', { viz: true })]), series(3), (v) => told.push(v))
    expect(pressed()).toEqual(['true', 'false', 'true'])
    expect(shownOf(1)).toBe(false)
    expect(told.at(-1)).toEqual({ shown: 2, of: 3 })
  })

  it('counts it as not shown in the search box\'s "N / M"', async () => {
    await show(TimeseriesPanel, tsPanel([hideFrom('s1', { viz: true })]), series(10))
    expect(byTestId(container, 'timeseries-legend-count')?.textContent).toContain('9 / 10')
  })

  it('focuses no series for a row of a series that is not drawn, as for one a click hid', async () => {
    await show(TimeseriesPanel, tsPanel([hideFrom('s1', { viz: true })]), series(3))
    const wrapOf = (i: number) => all('timeseries-legend-name')[i].parentNode!
    await act(async () => { propsOf(wrapOf(0)).onMouseEnter({}) })
    expect(seen.set.at(-1)).toMatchObject({ index: 1, opts: { focus: true } })
    await act(async () => { propsOf(wrapOf(0)).onMouseLeave({}) })
    seen.set = []
    await act(async () => { propsOf(wrapOf(1)).onMouseEnter({}) })
    expect(seen.set.filter((c) => c.opts.focus === true).every((c) => c.index === null)).toBe(true)
  })

  it('focuses no series for a row a legend click hid', async () => {
    await show(TimeseriesPanel, tsPanel([]), series(3))
    await click(all('timeseries-legend-dot')[1])
    seen.set = []
    await act(async () => { propsOf(all('timeseries-legend-name')[1].parentNode!).onMouseEnter({}) })
    expect(seen.set.filter((c) => c.opts.focus === true).every((c) => c.index === null)).toBe(true)
  })
})

describe('hideFrom.legend on a trend and an XY chart', () => {
  const frames = [{ refId: 'A', name: 'x', labels: {}, times: [1, 2, 3], values: [1, 2, 3] }, ...series(3).map((s, i) => ({ ...s, name: `s${i}` }))]
  const kinds = [['trend', TrendPanel, 'trend-line'], ['xychart', XYChartPanel, 'xychart-series']] as const

  for (const [kind, Kind, drawn] of kinds) {
    it(`${kind}: leaves the series out of the legend and keeps it drawn`, async () => {
      await show(Kind as typeof TimeseriesPanel, { kind, queries, overrides: [hideFrom('s0', { legend: true })] } as Panel, frames)
      expect(names('xy-legend-name')).toHaveLength(2)
      expect(names('xy-legend-name').some((n) => n.includes('s0'))).toBe(false)
      expect(all(drawn)).toHaveLength(3)
    })

    it(`${kind}: a name click keeps that series alone, the one left out of the legend hidden too`, async () => {
      await show(Kind as typeof TimeseriesPanel, { kind, queries, overrides: [hideFrom('s0', { legend: true })] } as Panel, frames)
      await click(all('xy-legend-name')[0])
      expect(pressed('xy-legend-name')).toEqual(['true', 'false'])
      expect(all(drawn)).toHaveLength(1)
      await click(all('xy-legend-name')[0])
      expect(pressed('xy-legend-name')).toEqual(['true', 'true'])
      expect(all(drawn)).toHaveLength(3)
    })

    it(`${kind}: draws no legend when every series is left out of it`, async () => {
      await show(Kind as typeof TimeseriesPanel, { kind, queries, overrides: [0, 1, 2].map((i) => hideFrom(`s${i}`, { legend: true })) } as Panel, frames)
      expect(byTestId(container, 'xy-legend')).toBeUndefined()
      expect(all(drawn)).toHaveLength(3)
    })
  }

  it('xychart: a series hidden from the drawing keeps its legend row, dimmed', async () => {
    await show(XYChartPanel as typeof TimeseriesPanel, { kind: 'xychart', queries, overrides: [hideFrom('s1', { viz: true })] } as Panel, frames)
    expect(pressed('xy-legend-name')).toEqual(['true', 'false', 'true'])
  })
})
