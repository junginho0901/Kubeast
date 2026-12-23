import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// What a viewer does on a time series panel, run in react-dom with a few DOM parts (fakeDom.ts) and uPlot stood in by a class that
// hands the test the listeners the panel put on the plot: the double click that zooms out and cancels the click before it, the
// tooltip a click pins (kept through moves, let go of by a click, Esc or a press outside), a pin held by its time, the receiving
// side of a shared cursor, the keys' cursor, and the plot made again when a default of the panel's axes changes.

await vi.hoisted(async () => (await import('./fakeDom')).installFakeDom())

const seen = vi.hoisted(() => ({
  made: 0,
  opts: null as null | { hooks?: { setCursor?: ((u: unknown) => void)[] } },
  cursor: { idx: 0, top: 10, left: 10 } as { idx: number; top: number; left: number },
  y: 1,
  on: {} as Record<string, ((e: unknown) => void)[]>,
  // the series (by their pod label) that have a data link
  linked: [] as string[],
}))
// the grants the data links need, given as a link on each series named in `seen.linked`
vi.mock('./WithValueLinks', () => ({
  default: ({ children }: { children: (itemsFor: unknown) => unknown }) => children((_row: unknown, labels: Record<string, string>) => ({
    chips: [],
    links: seen.linked.includes(labels?.pod) ? [{ title: 'Open', target: { kind: 'console', path: '/x', cluster: 'c' } }] : [],
  })),
}))
vi.mock('uplot', () => {
  class FakeUPlot {
    static paths = {}
    static pxRatio = 1
    static tzDate = (d: Date) => d
    over = { addEventListener(kind: string, fn: (e: unknown) => void) { (seen.on[kind] ??= []).push(fn) }, removeEventListener() {} }
    scales = {}
    cursor = seen.cursor
    constructor(opts: typeof seen.opts) {
      seen.made++
      seen.opts = opts
    }
    setData() {}
    setScale() {}
    setSeries() {}
    setSize() {}
    setCursor() {}
    redraw() {}
    destroy() {}
    posToVal() { return seen.y }
    bbox = { left: 0, top: 0, width: 400, height: 200 }
    valToPos(v: number) { return v * 20 }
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
import { byTestId, FakeNode, propsOf, walk } from './fakeDom'
import TimeseriesPanel from './TimeseriesPanel'

// the parts of the DOM the pointer's bold row and the press outside read, which the fake leaves out
const proto = FakeNode.prototype as unknown as Record<string, unknown>
proto.querySelectorAll = function (this: FakeNode, selector: string) {
  const m = /^\[([\w-]+)\]$/.exec(selector)
  return m ? walk(this).filter((n) => n !== this && n.attributes[m[1]] !== undefined) : []
}
proto.contains = function (this: FakeNode, other: FakeNode) { return walk(this).includes(other) }
Object.defineProperty(proto, 'classList', {
  get(this: FakeNode) {
    return {
      toggle: (name: string, on: boolean) => {
        const have = new Set((this.attributes['class'] ?? '').split(' ').filter(Boolean))
        if (on) have.add(name)
        else have.delete(name)
        this.attributes['class'] = [...have].join(' ')
      },
    }
  },
})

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

// what the page listens for on the document, which the fake leaves unwired
const onDocument: Record<string, ((e: unknown) => void)[]> = {}
const doc = document as unknown as { addEventListener: (k: string, fn: (e: unknown) => void) => void; removeEventListener: (k: string, fn: (e: unknown) => void) => void }
doc.addEventListener = (k, fn) => { (onDocument[k] ??= []).push(fn) }
doc.removeEventListener = (k, fn) => { onDocument[k] = (onDocument[k] ?? []).filter((f) => f !== fn) }

let root: Root | null = null
let container: FakeNode
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  FakeResizeObserver.all = []
  vi.stubGlobal('ResizeObserver', undefined)
  seen.made = 0
  seen.on = {}
  seen.cursor.idx = 0
  seen.linked = []
  for (const k of Object.keys(onDocument)) onDocument[k] = []
})

interface Cfg { n: number; tooltip?: Record<string, unknown>; ext?: Record<string, unknown>; syncKey?: string; onZoom?: (a: number, b: number) => void; times?: number[]; legendTable?: boolean; overrides?: Panel['overrides'] }
let cfg: Cfg = { n: 2 }
// real epoch seconds, so the tooltip's time header says which sample it is on
const frames = (n: number, times = [1_700_000_000, 1_700_000_060]) => Array.from({ length: n }, (_, i) => ({ refId: 'A', name: `s${i}`, labels: { pod: `s${i}` }, times, values: [i + 1, i + 2] }))
const element = () => createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n },
  createElement(TimeseriesPanel, {
    panel: { kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }], options: { legend: cfg.legendTable ? { showLegend: true, displayMode: 'table', placement: 'bottom', calcs: ['lastNotNull'] } : { showLegend: false }, tooltip: cfg.tooltip ?? {} }, ext: cfg.ext ?? {}, overrides: cfg.overrides ?? [] } as Panel,
    title: 'x', result: { frames: frames(cfg.n, cfg.times), moreSeries: 0, logs: [], logsTruncated: false }, fromMs: 0, toMs: 300000, syncKey: cfg.syncKey, onZoom: cfg.onZoom,
    ...(cfg.legendTable ? { rowEnv: {}, cluster: 'c' } : {}),
  } as never))))
const render = async (patch: Partial<Cfg> = {}) => {
  cfg = { ...cfg, ...patch }
  await act(async () => { root!.render(element()) })
}
async function show(start: Cfg) {
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  cfg = start
  await render()
  await act(async () => { FakeResizeObserver.all[0]?.([{ contentRect: { width: 400, height: 200 } }]) })
}
const move = async (idx: number, y: number) => {
  seen.cursor.idx = idx
  seen.cursor.top = 10
  seen.y = y
  await act(async () => { seen.opts?.hooks?.setCursor?.[0]({ cursor: seen.cursor, posToVal: () => y }) })
}
const plot = () => byTestId(container, 'timeseries-plot') as FakeNode
const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
const click = () => act(async () => { seen.on['click']?.at(-1)?.({ clientX: 10, clientY: 10 }) })
const dblclick = () => act(async () => { seen.on['dblclick']?.at(-1)?.({}) })
const key = (k: string) => act(async () => { propsOf(plot())['onKeyDown']({ key: k, preventDefault() {}, shiftKey: false }) })
const pinnedNote = () => byTestId(container, 'timeseries-pinned-note')
const rows = () => walk(byTestId(container, 'timeseries-readout') as FakeNode).filter((n) => n.attributes['data-series'] !== undefined)
const header = () => (byTestId(container, 'timeseries-readout') as FakeNode).childNodes[0].textContent

describe('a double click on the graph', () => {
  it('zooms the range out to twice its length and the click before it opens nothing', async () => {
    const zoomed: number[][] = []
    await show({ n: 2, onZoom: (a, b) => zoomed.push([a, b]) })
    await move(0, 1)
    // the browser sends the click of each press and then the double click
    await click()
    await click()
    await dblclick()
    await wait(330)
    expect(zoomed).toEqual([[-150000, 450000]])
    expect(pinnedNote()).toBeUndefined()
  })

  it('zooms out with no click before it', async () => {
    const zoomed: number[][] = []
    await show({ n: 2, onZoom: (a, b) => zoomed.push([a, b]) })
    await dblclick()
    expect(zoomed).toEqual([[-150000, 450000]])
  })

  it('is not a zoom out where the first click had already acted (a slow double click)', async () => {
    const zoomed: number[][] = []
    await show({ n: 2, onZoom: (a, b) => zoomed.push([a, b]) })
    await move(0, 1)
    await click()
    await wait(330)
    expect(pinnedNote()).toBeDefined()
    await click()
    await dblclick()
    expect(zoomed).toEqual([])
  })

  it('does nothing where the range cannot be changed, and a click acts at once', async () => {
    await show({ n: 2 })
    await move(0, 1)
    await dblclick()
    await click()
    expect(pinnedNote()).toBeDefined()
  })
})

describe('the tooltip a click pins', () => {
  it('stays at its sample while the pointer moves on, and the next click lets go of it', async () => {
    await show({ n: 2 })
    await move(0, 1)
    await click()
    const readout = byTestId(container, 'timeseries-readout') as FakeNode
    expect(readout.attributes['data-pinned']).toBe('true')
    const at = header()
    await move(1, 1)
    expect(header()).toBe(at)
    await click()
    expect(pinnedNote()).toBeUndefined()
    expect(header()).not.toBe(at)
  })

  it('is let go of by Esc and by a press outside the plot, and not by a press inside it', async () => {
    await show({ n: 2 })
    await move(0, 1)
    await click()
    await act(async () => { onDocument['mousedown']?.forEach((f) => f({ target: plot() })) })
    expect(pinnedNote()).toBeDefined()
    await act(async () => { onDocument['mousedown']?.forEach((f) => f({ target: new FakeNode(1, 'DIV', document) })) })
    expect(pinnedNote()).toBeUndefined()
    await click()
    expect(pinnedNote()).toBeDefined()
    await act(async () => { onDocument['keydown']?.forEach((f) => f({ key: 'Escape' })) })
    expect(pinnedNote()).toBeUndefined()
  })

  it('is pinned by the p key', async () => {
    await show({ n: 2 })
    await move(0, 1)
    await key('p')
    expect(pinnedNote()).toBeDefined()
  })

  it('is held by the time of its sample, so a refresh that moves the window leaves it on the same time', async () => {
    await show({ n: 2 })
    await move(0, 1)
    await click()
    const at = header()
    await render({ times: [1_699_999_940, 1_700_000_000] })
    expect(pinnedNote()).toBeDefined()
    expect(header()).toBe(at)
  })

  it('is no pin where the tooltip is hidden, which a later change to a shown one would show as pinned', async () => {
    await show({ n: 2, tooltip: { mode: 'none' } })
    await move(0, 1)
    await click()
    await render({ tooltip: { mode: 'multi' } })
    await move(0, 1)
    expect(pinnedNote()).toBeUndefined()
  })
})

describe('the cursor of another graph and the keys', () => {
  it('bolds no row on the side that receives a shared cursor, and does on the side the pointer is over', async () => {
    await show({ n: 3, syncKey: 'sync-gap' })
    await move(0, 3)
    await move(0, 3)
    expect(rows().filter((n) => n.attributes['data-pointed'] === 'true')).toHaveLength(0)
    expect(rows().filter((n) => (n.attributes['class'] ?? '').includes('font-semibold'))).toHaveLength(0)
    await act(async () => { propsOf(plot())['onMouseEnter']() })
    await move(0, 3)
    expect(rows().filter((n) => n.attributes['data-pointed'] === 'true').map((n) => n.attributes['data-series'])).toEqual(['2'])
  })

  it('lists one series of a tooltip of one series for the keys cursor, and all of them for another graphs', async () => {
    await show({ n: 3, syncKey: 'sync-gap', tooltip: { mode: 'single' } })
    await move(0, 3)
    expect(rows()).toHaveLength(3)
    await key('ArrowRight')
    expect(rows()).toHaveLength(1)
  })
})

describe('the legend\'s column of data links', () => {
  const hidden = [{ matcher: { kind: 'byName', value: 's1' }, set: { 'custom.hideFrom': { tooltip: false, viz: false, legend: true } } }] as Panel['overrides']
  const linksHead = () => walk(container).filter((n) => n.nodeName === 'TH' && n.textContent === 'Data links').length

  it('is drawn where a series the legend lists has a link', async () => {
    seen.linked = ['s0']
    await show({ n: 2, legendTable: true, overrides: hidden })
    expect(linksHead()).toBe(1)
  })

  it('is not drawn for the link of a series the legend leaves out', async () => {
    seen.linked = ['s1']
    await show({ n: 2, legendTable: true, overrides: hidden })
    expect(byTestId(container, 'timeseries-legend')).toBeDefined()
    expect(linksHead()).toBe(0)
  })
})

describe('the plot is made again for a change of the panel defaults of its axes', () => {
  const cases: [string, Record<string, unknown>, Record<string, unknown>][] = [
    ['axisWidth', { axisWidth: 40 }, { axisWidth: 60 }],
    ['axisGridShow', { axisGridShow: true }, { axisGridShow: false }],
    ['axisBorderShow', { axisBorderShow: false }, { axisBorderShow: true }],
    ['axisColorMode', { axisColorMode: 'text' }, { axisColorMode: 'series' }],
    ['barWidthFactor', { barWidthFactor: 0.5 }, { barWidthFactor: 0.9 }],
    ['scaleDistribution.log', { scaleDistribution: { type: 'log', log: 2 } }, { scaleDistribution: { type: 'log', log: 10 } }],
    ['linearThreshold', { scaleDistribution: { type: 'symlog', linearThreshold: 1 } }, { scaleDistribution: { type: 'symlog', linearThreshold: 10 } }],
  ]
  for (const [name, a, b] of cases) {
    it(`for ${name}`, async () => {
      await show({ n: 2, ext: { 'fieldConfig.defaults.custom': a } })
      const before = seen.made
      await render({ ext: { 'fieldConfig.defaults.custom': b } })
      expect(seen.made).toBe(before + 1)
    })
  }
})
