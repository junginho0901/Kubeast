import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// A graph reading a shared cursor on a Filtered tooltip lists the rows of the series the sending graph points at, and lists
// those of another series once the sender moves to it at the same place: the sender's labels are the only thing that changes.

await vi.hoisted(async () => (await import('./fakeDom')).installFakeDom())

const seen = vi.hoisted(() => ({ cursor: { idx: 1, top: 10, left: 10 } as { idx: number; top: number; left: number }, opts: null as null | { hooks?: { setCursor?: ((u: unknown) => void)[] } } }))
vi.mock('uplot', () => {
  class FakeUPlot {
    static paths = {}
    static pxRatio = 1
    static tzDate = (d: Date) => d
    // the group a graph joins to share a cursor: the panel under test is one client of it
    static sync = () => ({ sub() {}, unsub() {}, pub() {} })
    over = { addEventListener() {}, removeEventListener() {} }
    scales = {}
    cursor = seen.cursor
    bbox = { left: 0, top: 0, width: 400, height: 200 }
    constructor(opts: typeof seen.opts) { seen.opts = opts }
    setData() {}
    setScale() {}
    setSeries() {}
    setSize() {}
    redraw() {}
    destroy() {}
    posToVal() { return 1 }
    valToPos(v: number) { return v }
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
import { byTestId, walk, type FakeNode } from './fakeDom'
import { publishCursor } from './seriesDraw'
import { TOOLTIP_EXT_KEY } from './timeseries'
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
const KEY = 'shared-filtered-test'
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  FakeResizeObserver.all = []
  vi.stubGlobal('ResizeObserver', undefined)
  publishCursor(KEY, null)
})

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
const frame = (pod: string, base: number) => ({ refId: 'A', name: pod, labels: { pod }, times: [1000, 1010, 1020], values: [base, base + 1, base + 2] })

async function mountPanel(sharedMode: 'all' | 'filtered'): Promise<void> {
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  const panel = { kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }], options: { legend: { showLegend: false }, tooltip: {} }, ext: { [TOOLTIP_EXT_KEY]: { sharedMode } } } as unknown as Panel
  await act(async () => {
    root!.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(TimeseriesPanel, { panel, title: 'x', syncKey: KEY, result: { frames: [frame('a', 10), frame('b', 20)], moreSeries: 0, logs: [], logsTruncated: false }, fromMs: 1000000, toMs: 1020000 } as never)))))
  })
  await act(async () => { FakeResizeObserver.all[0]?.([{ contentRect: { width: 400, height: 200 } }]) })
}

const listed = (): number[] => {
  const readout = byTestId(container, 'timeseries-readout')
  return readout ? walk(readout).filter((n) => n.attributes['data-series'] !== undefined).map((n) => Number(n.attributes['data-series'])).sort((a, b) => a - b) : []
}

describe('a Filtered tooltip on a shared cursor', () => {
  it('lists the rows of the series the sender points at, and moves to another series when the sender does', async () => {
    await mountPanel('filtered')
    publishCursor(KEY, { labels: { pod: 'a' }, unit: undefined })
    await act(async () => { seen.opts?.hooks?.setCursor?.[0]({ cursor: seen.cursor, posToVal: () => 1 }) })
    expect(listed()).toEqual([0])
    // the sender moves to the other series at the same place: only its labels change
    await act(async () => { publishCursor(KEY, { labels: { pod: 'b' }, unit: undefined }) })
    expect(listed()).toEqual([1])
  })

  it('lists every series on an All tooltip whoever the sender points at', async () => {
    await mountPanel('all')
    publishCursor(KEY, { labels: { pod: 'a' }, unit: undefined })
    await act(async () => { seen.opts?.hooks?.setCursor?.[0]({ cursor: seen.cursor, posToVal: () => 1 }) })
    expect(listed()).toEqual([0, 1])
  })
})
