import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// Of many series the tooltip lists those nearest the pointer's height. On a drawing cut to a min and max a pixel column, the
// height of a series is the height of the point drawn at the cursor's number, not of the sample the full data holds at that number.

await vi.hoisted(async () => (await import('./fakeDom')).installFakeDom())

const seen = vi.hoisted(() => ({ data: [] as unknown[][], cursor: { idx: 0, top: 10, left: 10 } as { idx: number; top: number; left: number }, opts: null as null | { hooks?: { setCursor?: ((u: unknown) => void)[] } } }))
vi.mock('uplot', () => {
  class FakeUPlot {
    static paths = {}
    static pxRatio = 1
    static tzDate = (d: Date) => d
    over = { addEventListener() {}, removeEventListener() {} }
    scales = {}
    cursor = seen.cursor
    bbox = { left: 0, top: 0, width: 400, height: 200 }
    constructor(opts: typeof seen.opts, data: unknown[][]) {
      seen.opts = opts
      seen.data = data
    }
    setData(data: unknown[][]) { seen.data = data }
    setScale() {}
    setSeries() {}
    setSize() {}
    redraw() {}
    destroy() {}
    posToVal() { return 1 }
    // a value's height in pixels is the value itself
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
  seen.data = []
})

const N = 8641
const SERIES = 12
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

describe('the tooltip of 12 series on a cut drawing', () => {
  it('lists the series nearest the pointer by the heights they are drawn at', async () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    container = (document as unknown as { container: () => FakeNode }).container()
    root = createRoot(container as unknown as Element)
    const panel = { kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }], options: { legend: { showLegend: false }, tooltip: {} } } as Panel
    const times = Array.from({ length: N }, (_, i) => 1000 + i * 10)
    // a rising line: the sample a drawn point shows is far from the sample of the same number in the full data
    const frames = Array.from({ length: SERIES }, (_, k) => ({ refId: 'A', name: `s${k}`, labels: { pod: `s${k}` }, times, values: Array.from({ length: N }, (_, i) => 10 * (k + 1) + i * 0.02) }))
    await act(async () => {
      root!.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(TimeseriesPanel, { panel, title: 'x', result: { frames, moreSeries: 0, logs: [], logsTruncated: false }, fromMs: 0, toMs: 300000 } as never)))))
    })
    await act(async () => { FakeResizeObserver.all[0]?.([{ contentRect: { width: 400, height: 200 } }]) })
    const idx = Math.floor((seen.data[0] as number[]).length / 2)
    const drawnAt = (k: number) => (seen.data[k + 1] as number[])[idx]
    // the pointer is at the height series 5 is drawn at; its neighbours within 25 px are listed, the others are not
    const top = drawnAt(5)
    const expected = Array.from({ length: SERIES }, (_, k) => k).filter((k) => Math.abs(drawnAt(k) - top) <= 25)
    expect(expected.length).toBeGreaterThan(1)
    expect(expected.length).toBeLessThan(SERIES)
    seen.cursor.idx = idx
    seen.cursor.top = top
    await act(async () => { seen.opts?.hooks?.setCursor?.[0]({ cursor: seen.cursor, posToVal: () => 1 }) })
    const readout = byTestId(container, 'timeseries-readout')
    expect(readout).toBeDefined()
    const listed = walk(readout!).filter((n) => n.attributes['data-series'] !== undefined).map((n) => Number(n.attributes['data-series'])).sort((a, b) => a - b)
    expect(listed).toEqual(expected)
  })
})
