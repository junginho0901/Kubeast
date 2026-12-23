import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// The legend rules around an override's hideFrom, in react-dom with a few DOM parts (fakeDom.ts):
// - a point click or a Ctrl name click that turns the last legend row on again draws every series again, those the legend
//   leaves out too (time series, XY chart and trend);
// - the row of a series hidden from the drawing (hideFrom.viz) does nothing when clicked, and says why;
// - a trend and a candlestick read hideFrom.viz and hideFrom.tooltip as an XY chart does;
// - an XY chart's focus on a row and a candlestick's hideFrom.legend.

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
import CandlestickPanel from './CandlestickPanel'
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

async function show(Kind: typeof TimeseriesPanel, panel: Panel, frames: unknown[]) {
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  const node = createElement(Kind, { panel, title: 'x', result: { frames, moreSeries: 0, logs: [], logsTruncated: false }, fromMs: 0, toMs: 300000 } as never)
  await act(async () => {
    root!.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, node))))
  })
  await act(async () => { FakeResizeObserver.all[0]?.([{ contentRect: { width: 400, height: 200 } }]) })
}
const all = (id: string) => walk(container).filter((n) => n.attributes['data-testid'] === id)
const pressed = (id: string) => all(id).map((n) => n.attributes['aria-pressed'])
const click = async (n: FakeNode, e: object = {}) => { await act(async () => { propsOf(n).onClick(e) }) }
const shownOf = (k: number) => seen.set.filter((c) => c.index === k + 1 && 'show' in c.opts).at(-1)?.opts.show ?? seen.built[k + 1]?.show ?? true

describe('turning the last legend row on again, by a point click or a Ctrl name click', () => {
  it('time series: every series is drawn again, the one left out of the legend too', async () => {
    await show(TimeseriesPanel, tsPanel([hideFrom('s0', { legend: true })]), series(3))
    await click(all('timeseries-legend-name')[0])
    expect(shownOf(0)).toBe(false)
    await click(all('timeseries-legend-dot')[1])
    expect(pressed('timeseries-legend-name')).toEqual(['true', 'true'])
    expect([0, 1, 2].map(shownOf)).toEqual([true, true, true])
  })

  it('time series: the Ctrl name click does the same', async () => {
    await show(TimeseriesPanel, tsPanel([hideFrom('s0', { legend: true })]), series(3))
    await click(all('timeseries-legend-name')[0])
    await click(all('timeseries-legend-name')[1], { ctrlKey: true })
    expect([0, 1, 2].map(shownOf)).toEqual([true, true, true])
  })

  const frames = [{ refId: 'A', name: 'x', labels: {}, times: [1, 2, 3], values: [1, 2, 3] }, ...series(3)]
  for (const [kind, Kind, drawn] of [['trend', TrendPanel, 'trend-line'], ['xychart', XYChartPanel, 'xychart-series']] as const) {
    it(`${kind}: every series is drawn again`, async () => {
      await show(Kind as typeof TimeseriesPanel, { kind, queries, overrides: [hideFrom('s0', { legend: true })] } as Panel, frames)
      await click(all('xy-legend-name')[0])
      expect(all(drawn)).toHaveLength(1)
      await click(all('xy-legend-dot')[1])
      expect(all(drawn)).toHaveLength(3)
    })
  }
})

describe('the row of a series hidden from the drawing', () => {
  it('time series: a name click and a point click do nothing, and the row says it is hidden in the panel settings', async () => {
    await show(TimeseriesPanel, tsPanel([hideFrom('s1', { viz: true })]), series(3))
    const before = [0, 1, 2].map(shownOf)
    await click(all('timeseries-legend-name')[1])
    await click(all('timeseries-legend-name')[1], { ctrlKey: true })
    await click(all('timeseries-legend-dot')[1])
    expect([0, 1, 2].map(shownOf)).toEqual(before)
    expect(pressed('timeseries-legend-name')).toEqual(['true', 'false', 'true'])
    expect(all('timeseries-legend-name')[1].attributes['aria-disabled']).toBe('true')
    expect(all('timeseries-legend-name')[0].attributes['aria-disabled']).toBeUndefined()
    expect(all('timeseries-legend-name')[1].attributes['aria-label']).toBe('s1: hidden in the panel settings')
  })

  const frames = [{ refId: 'A', name: 'x', labels: {}, times: [1, 2, 3], values: [1, 2, 3] }, ...series(3)]
  for (const [kind, Kind, drawn] of [['trend', TrendPanel, 'trend-line'], ['xychart', XYChartPanel, 'xychart-series']] as const) {
    it(`${kind}: a name click and a point click do nothing, and the row says it is hidden in the panel settings`, async () => {
      await show(Kind as typeof TimeseriesPanel, { kind, queries, overrides: [hideFrom('s1', { viz: true })] } as Panel, frames)
      const before = all(drawn).length
      await click(all('xy-legend-name')[1])
      await click(all('xy-legend-name')[1], { ctrlKey: true })
      await click(all('xy-legend-dot')[1])
      expect(all(drawn)).toHaveLength(before)
      expect(pressed('xy-legend-name')).toEqual(['true', 'false', 'true'])
      expect(all('xy-legend-name')[1].attributes['aria-disabled']).toBe('true')
      expect(all('xy-legend-name')[0].attributes['aria-disabled']).toBeUndefined()
    })
  }
})

describe('a trend reads hideFrom.viz and hideFrom.tooltip', () => {
  const frames = [{ refId: 'A', name: 'x', labels: {}, times: [1, 2, 3], values: [1, 2, 3] }, ...series(3)]
  const panel = (where: Record<string, boolean>) => ({ kind: 'trend', queries, overrides: [hideFrom('s0', where)] }) as Panel

  it('draws no line for a series hidden from the drawing, and fits the axes to the others', async () => {
    await show(TrendPanel as typeof TimeseriesPanel, panel({ viz: true }), frames)
    expect(all('trend-line')).toHaveLength(2)
    expect(pressed('xy-legend-name')).toEqual(['false', 'true', 'true'])
  })

  it('draws every line for a series hidden from the tooltip only', async () => {
    await show(TrendPanel as typeof TimeseriesPanel, panel({ tooltip: true }), frames)
    expect(all('trend-line')).toHaveLength(3)
  })
})

describe('the pointer readout of a trend and its hideFrom.tooltip', () => {
  const frame = (name: string, values: number[]) => ({ refId: 'A', name, labels: { pod: name }, times: [1, 2, 3], values })
  const plot = () => walk(container).find((n) => 'data-track' in n.attributes)!
  const hover = async (left: number, top: number) => {
    await act(async () => { propsOf(plot()).onPointerMove({ clientX: left, clientY: top, currentTarget: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 200 }) } }) })
  }
  const tip = () => all('xy-probe-tip')[0]?.textContent
  const answer = [frame('x', [1, 2, 3]), frame('alpha', [10, 20, 30]), frame('beta', [10, 25, 35])]

  it('lists no row and reads no point for a series hidden from the tooltip', async () => {
    await show(TrendPanel as typeof TimeseriesPanel, { kind: 'trend', queries, overrides: [hideFrom('beta', { tooltip: true })] } as Panel, answer)
    await hover(0, 200)
    expect(tip()).toContain('alpha')
    expect(tip()).not.toContain('beta')
  })

  it('reads no point of a series hidden from the drawing', async () => {
    await show(TrendPanel as typeof TimeseriesPanel, { kind: 'trend', queries, overrides: [hideFrom('alpha', { viz: true })] } as Panel, answer)
    await hover(0, 200)
    expect(tip()).not.toContain('alpha')
  })
})

describe('an XY chart legend', () => {
  const frames = [{ refId: 'A', name: 'x', labels: {}, times: [1, 2, 3], values: [1, 2, 3] }, ...series(3)]

  it('leaves the other series undimmed on a focus on a row hidden from the drawing, and dims them on a focus on a drawn row', async () => {
    await show(XYChartPanel as typeof TimeseriesPanel, { kind: 'xychart', queries, overrides: [hideFrom('s1', { viz: true })] } as Panel, frames)
    const opacities = () => all('xychart-series').map((n) => n.attributes.opacity)
    const row = (i: number) => all('xy-legend-name')[i].parentNode!
    await act(async () => { propsOf(row(1)).onMouseEnter({}) })
    expect(opacities().every((o) => o === '1')).toBe(true)
    await act(async () => { propsOf(row(1)).onMouseLeave({}) })
    await act(async () => { propsOf(row(0)).onMouseEnter({}) })
    expect(opacities().some((o) => o === '0.3')).toBe(true)
  })

  it('judges a Ctrl name click on its own rows: the series the legend leaves out stays hidden after "show only", and comes back with the last row', async () => {
    await show(XYChartPanel as typeof TimeseriesPanel, { kind: 'xychart', queries, overrides: [hideFrom('s0', { legend: true })] } as Panel, frames)
    await click(all('xy-legend-name')[1])
    expect(all('xychart-series')).toHaveLength(1)
    await click(all('xy-legend-name')[0], { ctrlKey: true })
    expect(all('xychart-series')).toHaveLength(3)
  })
})

describe('the axes of a trend and an XY chart fit the series drawn, as the time series does', () => {
  const x = { refId: 'A', name: 'x', labels: {}, times: [1, 2, 3], values: [1, 2, 3] }
  const small = { refId: 'A', name: 's0', labels: { pod: 's0' }, times: [1, 2, 3], values: [1, 2, 3] }
  const big = { refId: 'A', name: 's1', labels: { pod: 's1' }, times: [1, 2, 3], values: [1000, 2000, 3000] }
  for (const [kind, Kind, id] of [['trend', TrendPanel, 'trend-panel'], ['xychart', XYChartPanel, 'xychart-panel']] as const) {
    it(`${kind}: a series hidden from the drawing leaves the axes' range as the others alone give it`, async () => {
      const text = () => byTestId(container, id)!.textContent
      await show(Kind as typeof TimeseriesPanel, { kind, queries } as Panel, [x, small])
      const alone = text()
      await act(async () => { root?.unmount() })
      await show(Kind as typeof TimeseriesPanel, { kind, queries, overrides: [hideFrom('s1', { viz: true })] } as Panel, [x, small, big])
      expect(text()).toBe(alone)
      await act(async () => { root?.unmount() })
      // the same two series with nothing hidden reach the large values
      await show(Kind as typeof TimeseriesPanel, { kind, queries } as Panel, [x, small, big])
      expect(text()).not.toBe(alone)
    })
  }
})

describe('a trend\'s pointer reads no point of a series hidden from the tooltip', () => {
  const frame = (name: string, values: number[]) => ({ refId: 'A', name, labels: { pod: name }, times: [1, 2, 3], values })
  const plot = () => walk(container).find((n) => 'data-track' in n.attributes)!
  const hover = async (left: number, top: number) => {
    await act(async () => { propsOf(plot()).onPointerMove({ clientX: left, clientY: top, currentTarget: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 200 }) } }) })
  }
  const answer = [frame('x', [1, 2, 3]), frame('alpha', [10, 20, 30]), frame('beta', [10, 25, 35])]

  it('on the point only that series has, and in the rows the tooltip lists at a point', async () => {
    await show(TrendPanel as typeof TimeseriesPanel, { kind: 'trend', queries, overrides: [hideFrom('beta', { tooltip: true })] } as Panel, answer)
    // beta's own point at the middle sample: nothing of beta is read there
    await hover(200, 80)
    expect(all('xy-probe-tip')[0]?.textContent ?? '').not.toContain('beta')
    expect(all('xy-probe-dot')).toHaveLength(0)
    // alpha's point at the last sample: the rows listed beside it leave beta out
    await hover(400, 0)
    expect(all('xy-probe-tip')[0]?.textContent ?? '').not.toContain('beta')
  })
})

describe('a candlestick', () => {
  const link = { title: 'open ${__field.labels.pod}', url: 'https://example.com/p?x=${__field.labels.pod}' }
  const price = { refId: 'A', name: 'price', labels: { pod: 'price' }, times: Array.from({ length: 30 }, (_, i) => i + 1), values: Array.from({ length: 30 }, (_, i) => 1 + i) }
  const panel = (where?: Record<string, boolean>) => ({ kind: 'candlestick', queries, fieldDefaults: { links: [link] }, overrides: where ? [hideFrom('price', where)] : [] }) as Panel
  const rowEnv = { write: (s: string) => s, choose: () => {}, current: () => [], variableNames: [] }
  const withEnv = async (p: Panel) => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    container = (document as unknown as { container: () => FakeNode }).container()
    root = createRoot(container as unknown as Element)
    const node = createElement(CandlestickPanel, { panel: p, title: 'x', result: { frames: [price], moreSeries: 0, logs: [], logsTruncated: false }, fromMs: 0, toMs: 40000, rowEnv, cluster: 'c1' } as never)
    await act(async () => {
      root!.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, node))))
    })
  }

  it('draws the legend of its one series, and none when an override leaves it out of the legend (the candles stay)', async () => {
    await withEnv(panel())
    expect(byTestId(container, 'xy-legend')).toBeDefined()
    const candles = all('candle').length
    expect(candles).toBeGreaterThan(0)
    await act(async () => { root?.unmount() })
    await withEnv(panel({ legend: true }))
    expect(byTestId(container, 'xy-legend')).toBeUndefined()
    expect(all('candle')).toHaveLength(candles)
  })

  it('draws no candle for a series hidden from the drawing', async () => {
    await withEnv(panel({ viz: true }))
    expect(all('candle')).toHaveLength(0)
  })

  it('reads no title on a candle for a series hidden from the tooltip', async () => {
    await withEnv(panel())
    expect(walk(container).some((n) => n.localName === 'title')).toBe(true)
    await act(async () => { root?.unmount() })
    await withEnv(panel({ tooltip: true }))
    expect(all('candle').length).toBeGreaterThan(0)
    expect(walk(container).some((n) => n.localName === 'title')).toBe(false)
  })
})
