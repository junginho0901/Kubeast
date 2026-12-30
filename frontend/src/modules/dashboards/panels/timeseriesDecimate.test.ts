import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// R2: a series with more than two samples for each pixel of the plot's width is drawn with each pixel column's lowest and
// highest value, so a drawing of 100 series of 8,641 samples holds a few hundred points a series, and a spike stays. The
// tooltip and legend read the original values; the cut copy is kept while the data and the width stand.

await vi.hoisted(async () => (await import('./fakeDom')).installFakeDom())

const seen = vi.hoisted(() => ({ data: [] as unknown[][], cursor: { idx: 0, top: 10, left: 10 } as { idx: number; top: number; left: number }, opts: null as null | { hooks?: { setCursor?: ((u: unknown) => void)[] } }, cuts: 0, y: 1, click: null as null | ((e: unknown) => void), asked: [] as { valueTime?: string }[] }))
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
// the dashboard's grants and the menu are not under test: the items function notes the row a click asks for, and has one link
vi.mock('./WithValueLinks', async () => {
  const { createElement } = await import('react')
  return {
    default: ({ children }: { children: (f: unknown) => unknown }) => createElement('div', null, children((row: { valueTime?: string }) => {
      seen.asked.push({ valueTime: row.valueTime })
      return { chips: [], links: [{ title: 'x', target: {}, newTab: false }] }
    }) as never),
  }
})
vi.mock('./ValueMenu', () => ({ ValueMenu: () => null, ValueMenuButton: () => null }))
vi.mock('uplot/dist/uPlot.min.css', () => ({}))
vi.mock('../screenHooks', () => ({ resolveColor: (c: string) => c, useForcedColors: () => false }))
vi.mock('../api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))
vi.mock('./seriesDraw', async (original) => {
  const m = await original<typeof import('./seriesDraw')>()
  return { ...m, decimate: (...args: Parameters<typeof m.decimate>) => { seen.cuts++; return m.decimate(...args) } }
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
import { byTestId, type FakeNode } from './fakeDom'
import TimeseriesPanel from './TimeseriesPanel'
import { decimate } from './seriesDraw'
import { isolatedIndexes } from './timeseries'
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
  seen.cuts = 0
  seen.y = 1
  seen.click = null
  seen.asked = []
})

const N = 8641
const times = Array.from({ length: N }, (_, i) => 1000 + i * 10)
// a wave per series with one spike at index 4321 in the first
const wave = (k: number) => times.map((_, i) => Math.sin(i / 40 + k) * 10 + (k === 0 && i === 4321 ? 500 : 0))
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
// series 1 has a spike of its own, at another sample than series 0's
const SPIKE1 = 2000
const wave1 = () => wave(1).map((v, i) => (i === SPIKE1 ? 700 : v))
async function show(series: number, width: number, custom: Record<string, unknown> = {}, env = false) {
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  const frames = Array.from({ length: series }, (_, k) => ({ refId: 'A', name: `s${k}`, labels: { pod: `s${k}` }, times, values: k === 1 ? wave1() : wave(k) }))
  const panel = { kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }], options: { legend: { showLegend: false }, tooltip: {} }, ext: { 'fieldConfig.defaults.custom': custom } } as Panel
  const node = createElement(TimeseriesPanel, { panel, title: 'x', result: { frames, moreSeries: 0, logs: [], logsTruncated: false }, fromMs: 0, toMs: 300000, ...(env ? { rowEnv: {}, cluster: 'c' } : {}) } as never)
  await act(async () => {
    root!.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, node))))
  })
  await act(async () => { FakeResizeObserver.all[0]?.([{ contentRect: { width, height: 200 } }]) })
}
const move = async (idx: number) => {
  seen.cursor.idx = idx
  await act(async () => { seen.opts?.hooks?.setCursor?.[0]({ cursor: seen.cursor, posToVal: () => 1 }) })
}

describe('decimate', () => {
  it('leaves the data as it is where it has no more than two samples a pixel', () => {
    expect(decimate(times, [wave(0)], N)).toBeNull()
    expect(decimate(times.slice(0, 800), [wave(0).slice(0, 800)], 400)).toBeNull()
  })

  it('keeps each pixel column\'s lowest and highest value, so a spike stays, in at most two points a pixel', () => {
    const out = decimate(times, [wave(0)], 400)
    expect(out).not.toBeNull()
    expect(out!.times.length).toBeLessThanOrEqual(800)
    expect(out!.series[0]).toHaveLength(out!.times.length)
    expect(Math.max(...(out!.series[0] as number[]))).toBe(Math.max(...wave(0)))
    expect(Math.min(...(out!.series[0] as number[]))).toBe(Math.min(...wave(0)))
    // each point of a series says which sample's value it shows: the spike's point shows the spike's own sample
    expect(out!.index[0]).toHaveLength(out!.times.length)
    const top = (out!.series[0] as number[]).indexOf(Math.max(...wave(0)))
    expect(out!.index[0][top]).toBe(4321)
    expect(wave(0)[out!.index[0][top]]).toBe(Math.max(...wave(0)))
  })

  it('keeps a lone sample (nothing on either side of it) as a dot', () => {
    const row: (number | null)[] = times.map(() => null)
    row[4321] = 5
    const out = decimate(times, [row], 400)
    expect(isolatedIndexes(row)).toEqual([4321])
    expect(isolatedIndexes(out!.series[0])).toHaveLength(1)
    expect(out!.index[0][(out!.series[0] as (number | null)[]).findIndex((v) => v === 5)]).toBe(4321)
  })

  it('keeps every lone sample of a pixel column, besides its lowest and highest value', () => {
    // pixel column 200 of 400 holds the samples 4320 to 4341: three lone samples that are neither its lowest nor its highest, and a pair of neighbours that are
    const row: (number | null)[] = times.map(() => null)
    row[4321] = 7
    row[4324] = 8
    row[4327] = 9
    row[4330] = 100
    row[4331] = -100
    expect(isolatedIndexes(row)).toEqual([4321, 4324, 4327])
    const out = decimate(times, [row, wave(1)], 400)
    const drawn = out!.series[0] as (number | null)[]
    const lone = isolatedIndexes(drawn)!
    expect(lone.map((p) => drawn[p])).toEqual([7, 8, 9])
    expect(lone.map((p) => out!.index[0][p])).toEqual([4321, 4324, 4327])
    expect(drawn).toContain(100)
    expect(drawn).toContain(-100)
    // every series has the same points, and each point's time never runs backward
    expect(out!.series[1]).toHaveLength(out!.times.length)
    expect(out!.times.every((t, i, a) => i === 0 || t >= a[i - 1])).toBe(true)
  })

  it('draws the data as it is where the cut copy would be as long as the data (every other sample empty: 9,000 or more points for 8,641)', () => {
    const row = times.map((_, i) => (i % 2 === 0 ? i : null))
    expect(decimate(times, [row, wave(1)], 400)).toBeNull()
  })

  it('keeps a hole where a series has no value in a whole pixel column', () => {
    const row = wave(0).map((v, i) => (i > 4000 && i < 5000 ? null : v))
    const out = decimate(times, [row], 400)
    expect(out!.series[0].some((v) => v === null)).toBe(true)
  })
})

describe('the panel\'s drawing of many samples', () => {
  it('hands uPlot at most two points a pixel of each of 100 series of 8,641 samples', async () => {
    await show(100, 400)
    expect((seen.data[0] as number[]).length).toBeLessThanOrEqual(800)
    for (let k = 1; k <= 100; k++) expect((seen.data[k] as number[]).length).toBe((seen.data[0] as number[]).length)
    expect(Math.max(...(seen.data[1] as number[]))).toBe(Math.max(...wave(0)))
  })

  it('says the spike\'s own value when the pointer is on the spike\'s point, not a neighbour\'s', async () => {
    await show(2, 400)
    const peak = Math.max(...wave(0))
    const at = (seen.data[1] as number[]).indexOf(peak)
    expect(at).toBeGreaterThan(0)
    await move(at)
    expect(byTestId(container, 'timeseries-readout')?.textContent).toContain(formattedText(formatValue(peak, undefined, undefined)))
  })

  it('says the second series\' own spike value too, each series reading its own sample numbers', async () => {
    await show(2, 400)
    const peak = Math.max(...wave1())
    const at = (seen.data[2] as number[]).indexOf(peak)
    expect(at).toBeGreaterThan(0)
    await move(at)
    expect(byTestId(container, 'timeseries-readout')?.textContent).toContain(formattedText(formatValue(peak, undefined, undefined)))
  })

  it('writes a click\'s link time from the sample the point shows, not from its column\'s edge', async () => {
    await show(2, 400, {}, true)
    const peak = Math.max(...wave(0))
    const at = (seen.data[1] as number[]).indexOf(peak)
    seen.y = peak
    seen.cursor.idx = at
    await act(async () => { seen.click?.({ clientX: 0, clientY: 0 }) })
    const clicked = seen.asked.filter((a) => a.valueTime !== undefined).at(-1)
    expect(clicked?.valueTime).toBe(String(Math.round(times[4321] * 1000)))
    // the point itself sits at the first or last sample of its column
    expect((seen.data[0] as number[])[at]).not.toBe(times[4321])
  })

  it('does not cut a panel that draws points', async () => {
    await show(2, 400, { drawStyle: 'points' })
    expect((seen.data[0] as number[]).length).toBe(N)
  })

  it('cuts again for a new width, and not for a pointer that moves', async () => {
    await show(3, 400)
    await move(2)
    const cuts = seen.cuts
    expect(cuts).toBeGreaterThan(0)
    for (const i of [3, 4, 5, 6]) await move(i)
    expect(seen.cuts).toBe(cuts)
    await act(async () => { FakeResizeObserver.all[0]?.([{ contentRect: { width: 500, height: 200 } }]) })
    expect(seen.cuts).toBeGreaterThan(cuts)
  })
})
