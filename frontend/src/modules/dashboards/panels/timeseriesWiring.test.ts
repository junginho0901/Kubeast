import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// What the time series panel does with the series' overrides, read from what it hands uPlot: the stacked values, the bands, the
// colours, and from what it shows (the tooltip rows, the links it asks for). The functions behind each are held in
// seriesOverrides.test.ts; these hold that the panel calls them. Run in react-dom with a few DOM parts (fakeDom.ts) and uPlot
// stood in by a class that keeps what it was given.

await vi.hoisted(async () => (await import('./fakeDom')).installFakeDom())

type Opts = { bands?: { series: [number, number] }[]; series?: { stroke?: string }[]; hooks?: { setCursor?: ((u: unknown) => void)[] } }
const seen = vi.hoisted(() => ({ opts: null as null | Opts, data: [] as unknown[][], cursor: { idx: 0, top: 10, left: 10 } as { idx: number; top: number; left: number }, y: 1, asked: [] as { name: string; links: unknown }[] }))
vi.mock('uplot', () => {
  class FakeUPlot {
    static paths = {}
    static pxRatio = 1
    static tzDate = (d: Date) => d
    over = { addEventListener() {}, removeEventListener() {} }
    scales = {}
    cursor = seen.cursor
    constructor(opts: Opts, data: unknown[][]) {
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
vi.mock('uplot/dist/uPlot.min.css', () => ({}))
vi.mock('../screenHooks', () => ({ resolveColor: (c: string) => c, useForcedColors: () => false }))
vi.mock('../api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))
// the dashboard's grants are not under test: the items function only notes which links the panel asked for, for which series
vi.mock('./WithValueLinks', async () => {
  const { createElement } = await import('react')
  return {
    default: ({ children }: { children: (f: unknown) => unknown }) => createElement('div', null, children((row: { fieldName?: string }, _labels: unknown, links?: unknown) => {
      seen.asked.push({ name: row.fieldName ?? '', links })
      return { chips: [], links: [] }
    }) as never),
  }
})

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import { tokenColor } from '../format'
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
  seen.opts = null
  seen.data = []
  seen.asked = []
})

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
type Rows = Record<string, (number | null)[]>
const framesOf = (rows: Rows) => Object.entries(rows).map(([name, values]) => ({ refId: 'A', name, labels: { pod: name }, times: values.map((_, i) => 100 + i * 100), values }))
interface Shape { custom?: Record<string, unknown>; overrides?: Panel['overrides']; tooltip?: Record<string, unknown>; fieldDefaults?: Record<string, unknown>; color?: Record<string, unknown>; env?: boolean }
async function show(rows: Rows, shape: Shape = {}) {
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  const panel = {
    kind: 'timeseries',
    queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }],
    options: { legend: { showLegend: false }, tooltip: shape.tooltip ?? {} },
    ext: { 'fieldConfig.defaults.custom': shape.custom ?? {}, ...(shape.color ? { 'fieldConfig.defaults.color': shape.color } : {}) },
    ...(shape.fieldDefaults ? { fieldDefaults: shape.fieldDefaults } : {}),
    overrides: shape.overrides ?? [],
  } as Panel
  const props = { panel, title: 'x', result: { frames: framesOf(rows), moreSeries: 0, logs: [], logsTruncated: false }, fromMs: 0, toMs: 300000, ...(shape.env ? { rowEnv: {}, cluster: 'c' } : {}) }
  await act(async () => {
    root!.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(TimeseriesPanel, props as never)))))
  })
  await act(async () => { FakeResizeObserver.all[0]?.([{ contentRect: { width: 400, height: 200 } }]) })
}
const move = async (idx: number, y: number) => {
  seen.cursor.idx = idx
  seen.y = y
  await act(async () => { seen.opts?.hooks?.setCursor?.[0]({ cursor: seen.cursor, posToVal: () => y }) })
}
const readout = () => byTestId(container, 'timeseries-readout')?.textContent ?? ''
const byName = (name: string, set: Record<string, unknown>) => ({ matcher: { kind: 'byName', value: name }, set })
const stacked = { stacking: { mode: 'normal', group: 'A' }, fillOpacity: 10 }

describe('the stacking the panel hands uPlot', () => {
  it('stacks a negative-Y series below zero, apart from the series above (kube-prometheus "Network Utilisation")', async () => {
    await show({ Receive: [100, 100], Transmit: [80, 80] }, { custom: stacked, overrides: [byName('Transmit', { 'custom.transform': 'negative-Y' })] })
    expect(seen.data[1]).toEqual([100, 100])
    expect(seen.data[2]).toEqual([-80, -80])
    // the below-zero series is the first of its side: no band down to the series above it
    expect(seen.opts?.bands).toBeUndefined()
  })

  it('leaves a series out of the stack where its override hides it from the drawing', async () => {
    await show({ a: [1, 1], b: [10, 10], c: [2, 2] }, { custom: stacked, overrides: [byName('b', { 'custom.hideFrom': { viz: true, legend: false, tooltip: false } })] })
    expect(seen.data[2]).toEqual([null, null])
    expect(seen.data[3]).toEqual([3, 3])
  })

  it('fills each stack group down to its own series: a group of one has no band', async () => {
    await show({ a: [1, 1], b: [2, 2], c: [3, 3] }, { custom: stacked, overrides: [byName('c', { 'custom.stacking': { mode: 'normal', group: 'B' } })] })
    expect(seen.opts?.bands).toEqual([{ series: [2, 1], fill: expect.anything() }])
  })

  it('draws a constant series as its first value and a series whose transform is none as it is read', async () => {
    await show({ a: [4, 5, 6], b: [1, 2, 3] }, { overrides: [byName('a', { 'custom.transform': 'constant' })] })
    expect(seen.data[1]).toEqual([4, 4, 4])
    expect(seen.data[2]).toEqual([1, 2, 3])
  })
})

describe('the colour along the value', () => {
  const scheme = { fieldDefaults: { color: { mode: 'continuous-GrYlRd' }, max: 100 }, color: { mode: 'continuous-GrYlRd', seriesBy: 'last' } }

  it('colours each series by where its last value falls (seriesBy)', async () => {
    await show({ hot: [10, 95], cold: [95, 10] }, scheme)
    expect(seen.opts?.series?.[1].stroke).toBe(tokenColor('state-crit'))
    expect(seen.opts?.series?.[2].stroke).toBe(tokenColor('state-ok'))
  })

  it('places the colour among all the panel\'s series where the field has no max (A ends at 10, B at 100)', async () => {
    await show({ a: [0, 10], b: [0, 100] }, { fieldDefaults: { color: { mode: 'continuous-GrYlRd' } }, color: { mode: 'continuous-GrYlRd', seriesBy: 'last' } })
    expect(seen.opts?.series?.[1].stroke).toBe(tokenColor('state-ok'))
    expect(seen.opts?.series?.[2].stroke).toBe(tokenColor('state-crit'))
  })

  it('keeps the colour an override fixed over seriesBy', async () => {
    await show({ hot: [10, 95], cold: [95, 10] }, { ...scheme, overrides: [byName('hot', { color: { mode: 'fixed', fixedColor: 'blue' } })] })
    expect(seen.opts?.series?.[1].stroke).not.toBe(tokenColor('state-crit'))
    expect(seen.opts?.series?.[2].stroke).toBe(tokenColor('state-ok'))
  })
})

describe('the overrides links', () => {
  it('asks the menu for the links an override gives a series, and the panel default for the others', async () => {
    const own = [{ title: 'open', url: 'https://x/own' }]
    await show({ a: [1, 2], b: [3, 4] }, { env: true, fieldDefaults: { links: [{ title: 'all', url: 'https://x/all' }] }, overrides: [byName('b', { links: own })] })
    const links = (name: string) => seen.asked.filter((a) => a.name === name).map((a) => a.links)
    expect(links('a').at(-1)).toEqual([{ title: 'all', url: 'https://x/all' }])
    expect(links('b').at(-1)).toEqual([{ url: 'https://x/own', title: 'open' }])
  })
})

describe('the tooltip', () => {
  const fifteen = (): Rows => Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`s${i}`, [i + 1, i + 2]]))

  it('keeps the series under the pointer among its nine rows', async () => {
    await show(fifteen())
    // the rows go highest first, so s0 (1 at the first sample) is the last of fifteen: the pointer on it keeps it in the nine
    await move(0, 1)
    expect(readout()).toContain('s0')
    expect(readout()).not.toContain('s6')
    expect(byTestId(container, 'timeseries-readout-more')?.textContent).toBe('+6 more')
  })

  it('names the series the pointer is nearest where the tooltip is of one series', async () => {
    await show({ s0: [1, 1], s1: [2, 2] }, { tooltip: { mode: 'single' } })
    await move(0, 1)
    await move(0, 1.05)
    expect(readout()).toContain('s0')
    expect(readout()).not.toContain('s1')
    await move(0, 2)
    await move(0, 1.95)
    expect(readout()).toContain('s1')
    expect(readout()).not.toContain('s0')
  })
})
