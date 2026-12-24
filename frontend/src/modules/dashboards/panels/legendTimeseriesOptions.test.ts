import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// The time series legend takes the options the other panels' legends take: a filter that also reads label names and values
// (`pod=s3`, a part of a default name written as a selector), a Limit with "Show all", a CSS width on the right and Overflow
// wrap. Run in react-dom with a few DOM parts (fakeDom.ts).

await vi.hoisted(async () => (await import('./fakeDom')).installFakeDom())

vi.mock('uplot', () => {
  class FakeUPlot {
    static paths = {}
    static pxRatio = 1
    static tzDate = (d: Date) => d
    over = { addEventListener() {}, removeEventListener() {} }
    scales = {}
    cursor = { idx: 0, top: 10, left: 10 }
    setData() {}
    setScale() {}
    setSeries() {}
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
import { propsOf, walk, type FakeNode } from './fakeDom'
import TimeseriesPanel from './TimeseriesPanel'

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
})

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
const queries = [{ refId: 'A', store: 'prometheus' as const, expr: 'up' }]
const series = (n: number) => Array.from({ length: n }, (_, i) => ({ refId: 'A', name: `s${i}`, labels: { pod: `s${i}`, zone: i % 2 === 0 ? 'east' : 'west' }, times: [100, 200, 300], values: [i + 1, i + 2, i + 3] }))
const tsPanel = (legend: object) => ({ kind: 'timeseries', queries, options: { legend: { showLegend: true, ...legend }, tooltip: {} } }) as Panel

async function show(panel: Panel, frames: unknown[]) {
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  const node = createElement(TimeseriesPanel, { panel, title: 'x', result: { frames, moreSeries: 0, logs: [], logsTruncated: false }, fromMs: 0, toMs: 300000 } as never)
  await act(async () => {
    root!.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, node))))
  })
  await act(async () => { FakeResizeObserver.all[0]?.([{ contentRect: { width: 400, height: 200 } }]) })
  await act(async () => { FakeResizeObserver.all[1]?.([{ contentRect: { width: 900, height: 200 } }]) })
}
const all = (id: string) => walk(container).filter((n) => n.attributes['data-testid'] === id)
const rows = () => all('timeseries-legend-name').map((n) => n.attributes['aria-label'] ?? '')
const click = async (n: FakeNode) => { await act(async () => { propsOf(n).onClick({}) }) }
const type = async (text: string) => { await act(async () => { propsOf(all('timeseries-legend-search')[0]).onChange({ target: { value: text } }) }) }

describe('the filter of a time series legend', () => {
  it('keeps the series whose label holds the text, as `key=value` or as a bare value', async () => {
    await show(tsPanel({ displayMode: 'list' }), series(12))
    expect(rows()).toHaveLength(12)
    await type('pod=s3')
    expect(rows()).toHaveLength(1)
    expect(rows()[0]).toContain('s3')
    await type('west')
    expect(rows()).toHaveLength(6)
    await type('')
    expect(rows()).toHaveLength(12)
  })
})

describe('the Limit of a time series legend', () => {
  it('lists the first rows of a list legend, and all of them after "Show all"', async () => {
    await show(tsPanel({ displayMode: 'list', limit: 4 }), series(6))
    expect(rows()).toHaveLength(4)
    expect(all('timeseries-legend-more')[0].textContent).toContain('2')
    await click(all('timeseries-legend-more')[0])
    expect(rows()).toHaveLength(6)
    await click(all('timeseries-legend-more')[0])
    expect(rows()).toHaveLength(4)
  })

  it('does the same in the table form', async () => {
    await show(tsPanel({ displayMode: 'table', calcs: ['max'], limit: 2 }), series(5))
    expect(rows()).toHaveLength(2)
    await click(all('timeseries-legend-more')[0])
    expect(rows()).toHaveLength(5)
  })

  it('draws no button where the rows fit under the limit', async () => {
    await show(tsPanel({ displayMode: 'list', limit: 10 }), series(4))
    expect(all('timeseries-legend-more')).toHaveLength(0)
  })
})

describe('the width and the overflow of a time series legend', () => {
  it('takes a CSS width on the right, and wraps a long name where Overflow says wrap', async () => {
    await show(tsPanel({ displayMode: 'table', calcs: ['max'], placement: 'right', width: 'max(200px, 20%)', overflow: 'wrap' }), series(3))
    const legend = all('timeseries-legend')[0]
    // the width is the value as written, whole: a browser drops "max(200px, 20%)px"
    expect(((legend.style ?? {}) as Record<string, string>).width).toBe('max(200px, 20%)')
    expect(walk(legend).some((n) => String(n.attributes.class ?? '').includes('overflow-wrap:anywhere'))).toBe(true)
  })

  it('takes a number of px as px, and keeps its own width for a width that is no CSS (so a bare "200" or "0" does not leave the legend as wide as its names)', async () => {
    const width = async (w: unknown) => {
      FakeResizeObserver.all = []
      await show(tsPanel({ displayMode: 'table', calcs: ['max'], placement: 'right', width: w }), series(3))
      const style = (all('timeseries-legend')[0].style ?? {}) as Record<string, string>
      await act(async () => { root?.unmount() })
      root = null
      return style.width
    }
    expect(await width(180)).toBe('180px')
    expect(await width('200')).toBe('200px')
    for (const bad of ['0', '-5px', '200px 300px']) expect(await width(bad)).toContain('min(')
  })
})
