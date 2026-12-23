import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// A legend's value columns are reduced once per answer however often the panel draws again: a legend row under the pointer
// draws the panel (the other series go faint), and doing the reductions at each of those would put the cost of the series
// times the calculations on every move. The panels are drawn here with the reduction counted; a panel that gives the
// hook an array made anew each draw (not memoised) fails these where the hook's own test does not. Run in react-dom with a
// few DOM parts (fakeDom.ts). On a one-series panel `P L` shows the legend again as it hides it.

await vi.hoisted(async () => (await import('./fakeDom')).installFakeDom())
vi.mock('../api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))
vi.mock('uplot', () => ({ default: class {} }))
vi.mock('uplot/dist/uPlot.min.css', () => ({}))
const counted = vi.hoisted(() => ({ reduce: 0 }))
vi.mock('../format', async (original) => {
  const real = await original<typeof import('../format')>()
  return { ...real, reduce: (values: (number | null)[], calc?: string) => { counted.reduce++; return real.reduce(values, calc) } }
})

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import type { Panel } from '../model'
import { legendOfPanelTo, withQuick, type Quick } from '../quickView'
import { propsOf, walk, type FakeNode } from './fakeDom'
import BarChartPanel from './BarChartPanel'
import CandlestickPanel from './CandlestickPanel'
import HistogramPanel from './HistogramPanel'
import TrendPanel from './TrendPanel'
import XYChartPanel from './XYChartPanel'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

let root: Root | null = null
let container: FakeNode
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
})

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
const q = [{ refId: 'A', store: 'prometheus' as const, expr: 'up' }]
async function show(Kind: typeof BarChartPanel, panel: Panel, frames: object[]) {
  container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  await draw(Kind, panel, frames)
}
async function draw(Kind: typeof BarChartPanel, panel: Panel, frames: object[]) {
  const node = createElement(Kind, { panel, title: 'x', result: { frames, moreSeries: 0, logs: [], logsTruncated: false }, fromMs: 0, toMs: 40000 } as never)
  await act(async () => {
    root!.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, node))))
  })
}
const byId = (id: string) => walk(container).filter((n) => n.attributes['data-testid'] === id)

const frame = (refId: string, name: string, values: number[]) => ({ refId, name, labels: { pod: name }, times: values.map((_, i) => i + 1), values })
const calcs = { legend: { calcs: ['max', 'mean'], displayMode: 'table' }, tooltip: { mode: 'none' } }

describe.each([
  ['barchart', BarChartPanel, 'barchart', { kind: 'barchart', queries: q, options: { ...calcs, orientation: 'vertical' } }, [frame('A', 'a', [1, 5]), frame('B', 'b', [2, 3]), frame('C', 'c', [9, 4])]],
  ['histogram', HistogramPanel, 'histogram', { kind: 'histogram', queries: q, options: calcs }, [frame('A', 'a', [1, 5]), frame('A', 'b', [2, 3]), frame('A', 'c', [9, 4])]],
  ['trend', TrendPanel, 'xy', { kind: 'trend', queries: q, options: calcs }, [frame('A', 'x', [1, 2, 3]), frame('A', 'a', [1, 5, 2]), frame('A', 'b', [2, 3, 1])]],
  ['xychart', XYChartPanel, 'xy', { kind: 'xychart', queries: q, options: calcs }, [frame('A', 'x', [1, 2, 3]), frame('A', 'a', [1, 5, 2]), frame('A', 'b', [2, 3, 1])]],
  ['candlestick', CandlestickPanel, 'xy', { kind: 'candlestick', queries: q, options: calcs }, [frame('A', 'a', [1, 5, 2, 4, 3, 6])]],
] as const)('the %s legend values', (_kind, Kind, prefix, panel, frames) => {
  it('are reduced once per answer, however often a legend row draws the panel again', async () => {
    counted.reduce = 0
    await show(Kind as typeof BarChartPanel, panel as unknown as Panel, [...frames])
    const first = counted.reduce
    expect(first).toBeGreaterThan(0)
    const rows = byId(`${prefix}-legend-row`)
    expect(rows.length).toBeGreaterThan(0)
    // forty moves of the pointer over the rows: each draws the panel
    for (let i = 0; i < 40; i++) {
      await act(async () => { propsOf(rows[i % rows.length]).onMouseEnter({}) })
      await act(async () => { propsOf(rows[i % rows.length]).onMouseLeave({}) })
    }
    expect(counted.reduce).toBe(first)
  })
})

describe.each([
  ['barchart', BarChartPanel, 'barchart', { kind: 'barchart', queries: q, options: { orientation: 'vertical', tooltip: { mode: 'none' } } }, [frame('A', 'a', [1])]],
  ['histogram', HistogramPanel, 'histogram', { kind: 'histogram', queries: q }, [frame('A', 'a', [1, 2, 3])]],
  ['trend', TrendPanel, 'xy', { kind: 'trend', queries: q }, [frame('A', 'a', [1, 2, 3])]],
  ['xychart', XYChartPanel, 'xy', { kind: 'xychart', queries: q }, [frame('A', 'x', [1, 2, 3]), frame('A', 'a', [1, 5, 2])]],
] as const)('the legend of a %s panel of one series', (_kind, Kind, prefix, panel, frames) => {
  it('is drawn by default, goes with one P L and comes back with the second', async () => {
    const p = panel as unknown as Panel
    await show(Kind as typeof BarChartPanel, p, [...frames])
    expect(byId(`${prefix}-legend-name`)).toHaveLength(1)
    // the keys' own path: each P L turns over what the toggles hold, and the panel is drawn as withQuick gives it
    const press = (quicks: Record<string, Quick>) => legendOfPanelTo({ a: p }, quicks, 'a') as Record<string, Quick>
    const once = press({})
    await draw(Kind as typeof BarChartPanel, withQuick(p, once.a), [...frames])
    expect(byId(`${prefix}-legend-name`)).toHaveLength(0)
    const twice = press(once)
    await draw(Kind as typeof BarChartPanel, withQuick(p, twice.a), [...frames])
    expect(byId(`${prefix}-legend-name`)).toHaveLength(1)
  })
})
