import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// The pointer on a drawing cut to a min and max a pixel column (100 series of 8,641 samples, 400 px wide): what a click,
// a pin, the pointed row and the total read go by the drawn point's number, the value by the sample that point shows.

await vi.hoisted(async () => (await import('./fakeDom')).installFakeDom())

const seen = vi.hoisted(() => ({ data: [] as unknown[][], cursor: { idx: 0, top: 10, left: 10 } as { idx: number; top: number; left: number }, opts: null as null | { hooks?: { setCursor?: ((u: unknown) => void)[] } }, y: 1, click: null as null | ((e: unknown) => void), asked: [] as { valueTime?: string; valueRaw?: string; seriesName?: string }[] }))
vi.mock('uplot', () => {
  class FakeUPlot {
    static paths = {}
    static pxRatio = 1
    static tzDate = (d: Date) => d
    over = { addEventListener(type: string, fn: (e: unknown) => void) { if (type === 'click') seen.click = fn }, removeEventListener() {} }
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
    redraw() {}
    destroy() {}
    posToVal() { return seen.y }
    valToPos() { return 0 }
  }
  return { default: FakeUPlot }
})
vi.mock('./WithValueLinks', async () => {
  const { createElement } = await import('react')
  return {
    default: ({ children }: { children: (f: unknown) => unknown }) => createElement('div', null, children((row: { valueTime?: string; valueRaw?: string; seriesName?: string }) => {
      seen.asked.push({ valueTime: row.valueTime, valueRaw: row.valueRaw, seriesName: row.seriesName })
      return { chips: [], links: [{ title: 'x', target: {}, newTab: false }] }
    }) as never),
  }
})
vi.mock('./ValueMenu', () => ({ ValueMenu: () => null, ValueMenuButton: () => null }))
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
import { TOOLTIP_EXT_KEY } from './timeseries'
import { formattedText } from '../format'
import { formatValue } from '@/utils/valueFormat'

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
  seen.y = 1
  seen.click = null
  seen.asked = []
})

const N = 8641
const STEP = 10
const timesFrom = (start: number) => Array.from({ length: N }, (_, i) => start + i * STEP)
const SPIKE0 = 4321
const SPIKE1 = 2000
const wave = (k: number) => Array.from({ length: N }, (_, i) => Math.sin(i / 40 + k) * 10 + (k === 0 && i === SPIKE0 ? 500 : 0) + (k === 1 && i === SPIKE1 ? 700 : 0))
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
let drawnWith: (start: number) => ReturnType<typeof createElement> = () => createElement('div')
const render = async (start: number) => act(async () => {
  root!.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, drawnWith(start)))))
})
async function show(series: number, ext: Record<string, unknown> = {}, env = false) {
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  const panel = { kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }], options: { legend: { showLegend: false }, tooltip: {} }, ext } as Panel
  drawnWith = (start) => {
    const times = timesFrom(start)
    const frames = Array.from({ length: series }, (_, k) => ({ refId: 'A', name: `s${k}`, labels: { pod: `s${k}` }, times, values: wave(k) }))
    return createElement(TimeseriesPanel, { panel, title: 'x', result: { frames, moreSeries: 0, logs: [], logsTruncated: false }, fromMs: 0, toMs: 300000, ...(env ? { rowEnv: {}, cluster: 'c' } : {}) } as never)
  }
  await render(1000)
  await act(async () => { FakeResizeObserver.all[0]?.([{ contentRect: { width: 400, height: 200 } }]) })
}
const move = async (idx: number, y: number) => {
  seen.cursor.idx = idx
  seen.y = y
  await act(async () => { seen.opts?.hooks?.setCursor?.[0]({ cursor: seen.cursor, posToVal: () => y }) })
}
// the drawn point that shows the highest value of series k (the data uPlot holds: the times, then each series)
const peakAt = (k: number): number => (seen.data[k + 1] as number[]).indexOf(Math.max(...(seen.data[k + 1] as number[])))

// each case draws 100 series of 8,641 samples more than once: past the 5 s default when the whole suite runs beside it
describe('the pointer on a cut drawing of 100 series', { timeout: 30_000 }, () => {
  it('clicks the peak of the second series: its own value and the time of the sample the point shows', async () => {
    await show(100, {}, true)
    const at = peakAt(1)
    expect(at).toBeGreaterThan(0)
    seen.y = 700
    seen.cursor.idx = at
    await act(async () => { seen.click?.({ clientX: 0, clientY: 0 }) })
    const row = seen.asked.filter((a) => a.valueTime !== undefined).at(-1)
    expect(row?.seriesName).toBe('s1')
    expect(Number(row?.valueRaw)).toBeCloseTo(wave(1)[SPIKE1], 6)
    expect(row?.valueTime).toBe(String(Math.round(timesFrom(1000)[SPIKE1] * 1000)))
  })

  it('keeps a pin near its time when the data moves, though no drawn point has exactly the pinned time any more', async () => {
    await show(100)
    await move(Math.floor((seen.data[0] as number[]).length / 2), 1)
    await act(async () => {
      seen.click?.({ clientX: 10, clientY: 10 })
      await new Promise((r) => setTimeout(r, 330))
    })
    expect(byTestId(container, 'timeseries-pinned-note')).toBeDefined()
    // 3 s: off the 10 s grid of the samples, so no point of the new drawing is at the pinned time
    await render(1000 + 3)
    expect(byTestId(container, 'timeseries-pinned-note')).toBeDefined()
  })

  it('bolds the row of the series the pointer is on, found by the drawn points', async () => {
    await show(100)
    const at = peakAt(1)
    await move(at, 700)
    const pointed = walk(container).filter((n) => n.attributes['data-pointed'] === 'true')
    expect(pointed.map((n) => n.attributes['data-series'])).toEqual(['1'])
  })

  it('adds a total of one sample: every row and the sum are the values of the pointed series\' sample', async () => {
    await show(2, { [TOOLTIP_EXT_KEY]: { showTotal: true } })
    const at = peakAt(0)
    await move(at, 500)
    const total = byTestId(container, 'timeseries-readout-total')
    expect(total).toBeDefined()
    const sum = wave(0)[SPIKE0] + wave(1)[SPIKE0]
    expect(total?.textContent).toContain(formattedText(formatValue(sum, undefined, undefined)))
  })
})
