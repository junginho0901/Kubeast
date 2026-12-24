import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// What the time series panel hands uPlot for series with a hole and with a longer step, and what its tooltip says where a
// series has no sample, run in react-dom with a few DOM parts (fakeDom.ts).

await vi.hoisted(async () => (await import('./fakeDom')).installFakeDom())

const seen = vi.hoisted(() => ({
  data: [] as unknown[][],
  opts: null as null | { hooks?: { setCursor?: ((u: unknown) => void)[] } },
  cursor: { idx: 0, top: 10, left: 10 },
}))
vi.mock('uplot', () => {
  class FakeUPlot {
    static paths = {}
    static pxRatio = 1
    static tzDate = (d: Date) => d
    over = { addEventListener() {}, removeEventListener() {} }
    scales = {}
    cursor = seen.cursor
    constructor(opts: typeof seen.opts, data: unknown[][]) {
      seen.opts = opts
      seen.data = data
    }
    setData(data: unknown[][]) { seen.data = data }
    setScale() {}
    setSeries() {}
    setSize() {}
    setCursor() {}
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
import { byTestId, type FakeNode } from './fakeDom'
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

const T = 1_700_000_000
const frames = [
  { refId: 'A', name: 's0', labels: { pod: 's0' }, times: [T, T + 60, T + 600], values: [1, 2, 3], step: 60 },
  { refId: 'A', name: 's1', labels: { pod: 's1' }, times: [T, T + 300, T + 600], values: [4, 5, 6], step: 300 },
]

async function show() {
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  const panel = { kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }], options: { legend: { showLegend: false }, tooltip: { mode: 'multi' } }, ext: { 'kubeast.tooltip': { showTotal: true } } } as unknown as Panel
  const node = createElement(TimeseriesPanel, { panel, title: 'x', result: { frames, moreSeries: 0, logs: [], logsTruncated: false }, fromMs: 0, toMs: 600000 } as never)
  await act(async () => {
    root!.render(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, node))))
  })
  await act(async () => { FakeResizeObserver.all[0]?.([{ contentRect: { width: 400, height: 200 } }]) })
}
const at = (t: number) => (seen.data[0] as number[]).indexOf(T + t)
const move = async (idx: number) => {
  seen.cursor.idx = idx
  await act(async () => { seen.opts?.hooks?.setCursor?.[0]({ cursor: seen.cursor, posToVal: () => 1 }) })
}

describe('a time series with a hole and a longer step', () => {
  it('gives the plot a null in the hole and none between the samples of the longer step', async () => {
    await show()
    const [fine, coarse] = [seen.data[1], seen.data[2]] as (number | null | undefined)[][]
    expect(at(120)).toBeGreaterThan(0)
    expect(fine[at(120)]).toBeNull()
    expect(coarse[at(60)]).not.toBeNull()
  })

  it('gives no total where a series has no sample, and says why', async () => {
    await show()
    await move(at(0))
    expect(byTestId(container, 'timeseries-readout-no-total')).toBeUndefined()
    expect(byTestId(container, 'timeseries-readout')?.textContent).toContain('Total')
    await move(at(60))
    expect(byTestId(container, 'timeseries-readout-no-total')).toBeDefined()
    expect(byTestId(container, 'timeseries-readout')?.textContent).toContain(i18n.t('dashboards.chart.tooltipNoTotal'))
  })
})
