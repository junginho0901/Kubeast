import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// The tooltip of a time series sits on the window beside the pointer (position: fixed, placed by hand and not by a drawing), a pinned one
// lists every series in a box that scrolls and holds its place on the graph, and the legend of many series has All and Invert.

await vi.hoisted(async () => (await import('./fakeDom')).installFakeDom())

const seen = vi.hoisted(() => ({ cursor: { idx: 0, top: 10, left: 10 } as { idx: number | null; top: number; left: number }, opts: null as null | { hooks?: { setCursor?: ((u: unknown) => void)[] } } }))
vi.mock('uplot', () => {
  class FakeUPlot {
    static paths = {}
    static pxRatio = 1
    static tzDate = (d: Date) => d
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
    // as uPlot does for a place left of the plot: no sample is under the cursor
    setCursor() { this.cursor.idx = null }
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
import type { PanelViewer } from '../panelState'
import { byTestId, FakeNode, propsOf, walk } from './fakeDom'
import { TIP_OFFSET } from './pointerMath'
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

// what the browser would say of places and sizes: the plot's host sits at (100, 100), the tooltip box is 200 x 100
const geometry = { top: 100, width: 200, height: 100 }
const listening = new Map<FakeNode, Map<string, ((e: unknown) => void)[]>>()
const proto = FakeNode.prototype as unknown as Record<string, unknown>
const saved = { add: proto.addEventListener, rect: proto.getBoundingClientRect }
beforeEach(() => {
  geometry.top = 100
  proto.addEventListener = function (this: FakeNode, type: string, fn: (e: unknown) => void) {
    const of = listening.get(this) ?? new Map<string, ((e: unknown) => void)[]>()
    of.set(type, [...(of.get(type) ?? []), fn])
    listening.set(this, of)
  }
  proto.getBoundingClientRect = () => ({ left: 100, top: geometry.top, right: 500, bottom: geometry.top + 200, width: 400, height: 200 })
  Object.defineProperty(proto, 'offsetWidth', { get: () => geometry.width, configurable: true })
  Object.defineProperty(proto, 'offsetHeight', { get: () => geometry.height, configurable: true })
  Object.assign(window, { innerWidth: 1000, innerHeight: 800 })
})
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  listening.clear()
  proto.addEventListener = saved.add
  proto.getBoundingClientRect = saved.rect
  delete proto.offsetWidth
  delete proto.offsetHeight
  FakeResizeObserver.all = []
  vi.stubGlobal('ResizeObserver', undefined)
})

let root: Root | null = null
let container: FakeNode
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
const SERIES = 14

async function mount(options: Record<string, unknown> = {}, onViewer?: (v: PanelViewer | undefined) => void, series = SERIES) {
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  const panel = { kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }], options: { legend: { showLegend: false }, tooltip: {}, ...options } } as Panel
  const times = Array.from({ length: 20 }, (_, i) => 1000 + i * 10)
  const frames = Array.from({ length: series }, (_, k) => ({ refId: 'A', name: `s${k}`, labels: { pod: `s${k}` }, times, values: times.map((_, i) => 10 * (k + 1) + i) }))
  await act(async () => {
    root!.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(TimeseriesPanel, { panel, title: 'x', result: { frames, moreSeries: 0, logs: [], logsTruncated: false }, fromMs: 0, toMs: 300000, onViewer } as never)))))
  })
  await act(async () => { FakeResizeObserver.all[0]?.([{ contentRect: { width: 400, height: 200 } }]) })
}
const host = () => byTestId(container, 'timeseries-plot')!
const readout = () => byTestId(container, 'timeseries-readout')
const rows = () => walk(readout()!).filter((n) => n.attributes['data-series'] !== undefined)
async function hover(at: { x: number; y: number }, idx = 5) {
  await act(async () => { propsOf(host()).onMouseEnter?.() })
  await act(async () => { listening.get(host())?.get('mousemove')?.forEach((fn) => fn({ clientX: at.x, clientY: at.y })) })
  seen.cursor.idx = idx
  seen.cursor.top = 40
  await act(async () => { seen.opts?.hooks?.setCursor?.[0]({ cursor: seen.cursor, posToVal: () => 1 }) })
}
const key = (k: string) => act(async () => { propsOf(host()).onKeyDown?.({ key: k, shiftKey: false, preventDefault() {} }) })
const px = (v: unknown) => Number.parseFloat(String(v))

describe('the tooltip beside the pointer', () => {
  it('is fixed on the window, up and to the right of the pointer, where it was drawn before the pointer moved on', async () => {
    await mount()
    await hover({ x: 300, y: 400 })
    const box = readout()!
    expect(box.attributes.class).toContain('fixed')
    expect(box.attributes.class).not.toContain('right-1')
    expect(px(box.style.left)).toBe(300 + TIP_OFFSET)
    expect(px(box.style.top)).toBe(400 - TIP_OFFSET - geometry.height)
    // a move of the pointer moves the box with no drawing of the panel: the handler writes the place
    await act(async () => { listening.get(host())?.get('mousemove')?.forEach((fn) => fn({ clientX: 320, clientY: 420 })) })
    expect(px(readout()!.style.left)).toBe(320 + TIP_OFFSET)
    expect(px(readout()!.style.top)).toBe(420 - TIP_OFFSET - geometry.height)
  })

  it('turns to the left of the pointer at the right edge of the window and below it at the top', async () => {
    await mount()
    await hover({ x: 950, y: 30 })
    expect(px(readout()!.style.left)).toBe(950 - TIP_OFFSET - geometry.width)
    expect(px(readout()!.style.top)).toBe(30 + TIP_OFFSET)
  })

  it('stays inside a small window', async () => {
    Object.assign(window, { innerWidth: 260, innerHeight: 160 })
    await mount()
    await hover({ x: 130, y: 80 })
    const left = px(readout()!.style.left)
    const top = px(readout()!.style.top)
    expect(left).toBeGreaterThanOrEqual(5)
    expect(left + geometry.width).toBeLessThanOrEqual(255)
    expect(top).toBeGreaterThanOrEqual(5)
    expect(top + geometry.height).toBeLessThanOrEqual(155)
  })

  it('does not take the pointer: it lets a click through to the plot', async () => {
    await mount()
    await hover({ x: 300, y: 400 })
    expect(readout()!.attributes.class).toContain('pointer-events-none')
  })

  it('without a pointer (the keys) hangs from the time of the cursor on the top of the graph', async () => {
    await mount()
    proto.getBoundingClientRect = () => ({ left: 100, top: 100, right: 500, bottom: 300, width: 400, height: 200 })
    // no mouse: the cursor comes by the keys
    seen.cursor.idx = 5
    await act(async () => { seen.opts?.hooks?.setCursor?.[0]({ cursor: seen.cursor, posToVal: () => 1 }) })
    const box = readout()
    expect(box).toBeDefined()
    // the fake plot says nothing of its own place, so the graph's right top is the anchor: the box is up and to the left of it, inside the window
    expect(px(box!.style.left)).toBeGreaterThanOrEqual(5)
    expect(px(box!.style.left) + geometry.width).toBeLessThanOrEqual(995)
  })
})

describe('a pinned tooltip', () => {
  it('lists every series, not ten, in a box that scrolls and can be reached by the keys', async () => {
    await mount()
    await hover({ x: 300, y: 400 })
    // before: ten rows at most and "+N more"
    expect(rows().length).toBeLessThanOrEqual(10)
    await key('p')
    const box = readout()!
    expect(box.attributes['data-pinned']).toBe('true')
    expect(rows()).toHaveLength(SERIES)
    expect(byTestId(box, 'timeseries-readout-more')).toBeUndefined()
    expect(box.attributes.tabindex).toBe('0')
    expect(box.style.maxHeight).toBe('min(50vh, 320px)')
    expect(box.style.overflowY).toBe('auto')
    expect(box.attributes.class).not.toContain('pointer-events-none')
  })

  it('is pinned by the keys at the sample the tooltip shows, also the first one, which lies a little before the range', async () => {
    await mount()
    await key('ArrowRight')
    expect(seen.cursor.idx).toBeNull()
    expect(readout()!.attributes['data-pinned']).toBeUndefined()
    await key('p')
    expect(readout()!.attributes['data-pinned']).toBe('true')
    expect(rows()).toHaveLength(SERIES)
  })

  it('says the sample for a screen reader with a space after its time', async () => {
    await mount()
    await hover({ x: 300, y: 400 })
    await key('ArrowRight')
    const said = walk(container).find((n) => n.attributes['aria-live'] === 'polite' && n.attributes['class'] === 'sr-only')!
    expect(said.textContent).toMatch(/^At [^;]+?: s\d /)
  })

  it('keeps the panel\'s own tooltip height when it has one', async () => {
    await mount({ tooltip: { maxHeight: 150 } })
    await hover({ x: 300, y: 400 })
    await key('p')
    expect(readout()!.style.maxHeight).toBe('150px')
  })

  it('lists the rows in the order of the panel\'s tooltip sort', async () => {
    await mount({ tooltip: { mode: 'multi', sort: 'desc' } })
    await hover({ x: 300, y: 400 })
    await key('p')
    const names = rows().map((r) => Number(r.attributes['data-series']))
    // values rise with the series number: descending lists the last series first
    expect(names).toEqual(Array.from({ length: SERIES }, (_, k) => SERIES - 1 - k))
  })

  it('holds its place while the pointer moves, and follows the graph when the page scrolls', async () => {
    await mount()
    await hover({ x: 300, y: 400 })
    await key('p')
    const left = readout()!.style.left
    const top = readout()!.style.top
    await act(async () => { listening.get(host())?.get('mousemove')?.forEach((fn) => fn({ clientX: 500, clientY: 600 })) })
    expect(readout()!.style.left).toBe(left)
    expect(readout()!.style.top).toBe(top)
    // the page scrolls 40 px: the graph moved up on the window, and the box with it
    geometry.top = 60
    await act(async () => { window.dispatchEvent(new Event('scroll')) })
    expect(px(readout()!.style.top)).toBe(px(top) - 40)
    expect(readout()!.style.left).toBe(left)
  })

  it('stops listening to the page when it is let go: a scroll then moves nothing, and the pointer moves the box again', async () => {
    await mount()
    await hover({ x: 300, y: 400 })
    await key('p')
    await key('p')
    expect(readout()!.attributes['data-pinned']).toBeUndefined()
    const top = readout()!.style.top
    geometry.top = 20
    await act(async () => { window.dispatchEvent(new Event('scroll')) })
    expect(readout()!.style.top).toBe(top)
    await act(async () => { listening.get(host())?.get('mousemove')?.forEach((fn) => fn({ clientX: 310, clientY: 410 })) })
    expect(px(readout()!.style.left)).toBe(310 + TIP_OFFSET)
  })

  it('keeps the keys that scroll its box to itself', async () => {
    await mount()
    await hover({ x: 300, y: 400 })
    await key('p')
    const stopped: string[] = []
    for (const k of ['ArrowDown', 'End', 'ArrowRight']) {
      propsOf(readout()!).onKeyDown?.({ key: k, stopPropagation: () => stopped.push(k) })
    }
    expect(stopped).toEqual(['ArrowDown', 'End'])
  })

  it('is told to the chat as the time it was pinned at, and nothing once let go', async () => {
    const told: (PanelViewer | undefined)[] = []
    await mount({}, (v) => told.push(v))
    await hover({ x: 300, y: 400 })
    await key('p')
    const last = told[told.length - 1]
    expect(Object.keys(last ?? {})).toEqual(['tooltip_pinned_at'])
    expect(last?.tooltip_pinned_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    await key('p')
    expect(told[told.length - 1]).toBeUndefined()
  })
})

describe('the legend of many series: All and Invert', () => {
  const legend = { legend: { showLegend: true, displayMode: 'list', placement: 'bottom' } }
  const pressed = () => walk(container).filter((n) => n.attributes['data-testid'] === 'timeseries-legend-name').map((n) => n.attributes['aria-pressed'])

  it('sits beside the search box and inverts, then brings all back', async () => {
    await mount(legend, undefined, 10)
    const all = byTestId(container, 'timeseries-legend-all')!
    const invert = byTestId(container, 'timeseries-legend-invert')!
    expect(invert.attributes.disabled ?? 'false').not.toBe('true')
    expect(pressed().every((p) => p === 'true')).toBe(true)
    // with every series shown Invert is not pressable
    expect(invert.attributes.disabled).toBeDefined()
    // hide two by their colour marks
    const dots = walk(container).filter((n) => n.attributes['data-testid'] === 'timeseries-legend-dot')
    await act(async () => { propsOf(dots[0]).onClick?.({}) })
    await act(async () => { propsOf(dots[1]).onClick?.({}) })
    expect(pressed().slice(0, 3)).toEqual(['false', 'false', 'true'])
    const live = byTestId(container, 'timeseries-legend-invert')!
    expect(live.attributes.disabled).toBeUndefined()
    await act(async () => { propsOf(live).onClick?.({}) })
    expect(pressed()).toEqual(['true', 'true', ...Array(8).fill('false')])
    await act(async () => { propsOf(all).onClick?.({}) })
    expect(pressed().every((p) => p === 'true')).toBe(true)
  })

  it('is not there under nine series', async () => {
    await mount(legend, undefined, 8)
    expect(byTestId(container, 'timeseries-legend-all')).toBeUndefined()
  })

  it('tells the chat the order the legend was sorted in, a column and a direction', async () => {
    const told: (PanelViewer | undefined)[] = []
    await mount({ legend: { showLegend: true, displayMode: 'table', placement: 'bottom', calcs: ['max'] } }, (v) => told.push(v), 3)
    const head = walk(container).filter((n) => n.attributes['data-testid'] === 'timeseries-legend-sort')[1]
    await act(async () => { propsOf(head).onClick?.({}) })
    expect(told[told.length - 1]).toEqual({ legend_sorted: 'max desc' })
  })
})
