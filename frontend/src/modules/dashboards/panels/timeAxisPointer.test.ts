import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { mount, type Mounted } from '@/testing/renderTest'

vi.mock('../api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))
// the page's i18n needs a document the stand-in lacks: a text is its key with the values it was given
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: object) => (o ? `${key}${JSON.stringify(o)}` : key) }) }))
vi.mock('../strings', () => ({}))
// the menu's own list needs DOM parts the stand-in lacks; what is held here is that it opens and for which header
const seen = vi.hoisted(() => ({ header: null as unknown }))
vi.mock('./ValueMenu', async (importActual) => {
  const { createElement: h } = await import('react')
  return {
    ...(await importActual<Record<string, unknown>>()),
    ValueMenu: (props: { header?: unknown; listTestId?: string }) => { seen.header = props.header; return h('div', { 'data-testid': props.listTestId ?? 'value-menu' }) },
  }
})

import uPlot from 'uplot'
import type { Panel } from '../model'
import TrendPanel from './TrendPanel'
import XYChartPanel from './XYChartPanel'
import StateTimelinePanel from './StateTimelinePanel'
import { useSharedCursor } from './useSharedCursor'

// What a pointer does on the trend plot (the point read under it, the menu of its series) and on the state timeline
// (a drag that zooms, the cursor shared with the graphs), sent as events to the nodes react holds, and the uPlot contract
// the shared cursor stands on.

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  seen.header = null
})

const link = { title: 'open ${__field.labels.pod}', url: 'https://example.com/p?x=${__field.labels.pod}' }
const env = () => ({ cluster: 'c1', rowEnv: { write: (s: string) => s, choose: () => {}, current: () => [], variableNames: [] } })
const frame = (name: string, pod: string, values: number[]) => ({ refId: 'A', name, labels: { pod }, times: [1, 2, 3], values })
const q = [{ refId: 'A', store: 'prometheus' as const, expr: 'up' }]
const show = async (el: ReturnType<typeof createElement>) => {
  mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, null, el)))
  await mounted.settle()
  return mounted
}
const box = (width: number, height: number, left = 0, top = 0) => ({ left, top, width, height })
const ev = (clientX: number, clientY: number, b = box(1000, 100), buttons = 0) => ({ clientX, clientY, buttons, button: 0, pointerId: 1, currentTarget: { getBoundingClientRect: () => b, setPointerCapture() {}, querySelector: () => ({ getBoundingClientRect: () => b }) }, preventDefault() {}, stopPropagation() {} })
const act = async (f: () => void) => { const { act: a } = await import('react'); await a(async () => { f() }) }

describe('the trend plot under the pointer', () => {
  const panel: Panel = { kind: 'trend', queries: q, fieldDefaults: { links: [link] } }
  // x = 1, 2, 3; series a rises from the bottom left, series b falls from the top left
  const frames = [frame('x', 'x', [1, 2, 3]), frame('a', 'a', [10, 20, 30]), frame('b', 'b', [30, 20, 10])]
  const draw = () => show(createElement(TrendPanel, { panel, title: 't', result: { frames, moreSeries: 0, logs: [], logsTruncated: false } as never, fromMs: 0, toMs: 4000, ...env() }))
  const svg = (m: Mounted) => m.findAll((n) => typeof m.props(n).onPointerMove === 'function')[0]

  it('reads the nearest point and its series when the pointer is near it', async () => {
    const m = await draw()
    expect(m.find('xy-probe-tip')).toBeNull()
    // the bottom left corner is series a's first point
    await act(() => (m.props(svg(m)).onPointerMove as (e: unknown) => void)(ev(4, 98)))
    expect(m.find('xy-probe-tip')?.textContent).toContain('"name":"a"')
    // the top left corner is series b's first point
    await act(() => (m.props(svg(m)).onPointerMove as (e: unknown) => void)(ev(4, 2)))
    expect(m.find('xy-probe-tip')?.textContent).toContain('"name":"b"')
    // far from any point: nothing is read
    await act(() => (m.props(svg(m)).onPointerMove as (e: unknown) => void)(ev(250, 20)))
    expect(m.find('xy-probe-tip')).toBeNull()
  })

  it('opens the menu of the series of the point clicked, also with several series', async () => {
    const m = await draw()
    await act(() => (m.props(svg(m)).onClick as (e: unknown) => void)(ev(4, 2)))
    expect(m.find('trend-plot-menu')).not.toBeNull()
    expect(String(seen.header)).toContain('"name":"b"')
  })

  it('opens nothing for a click far from every point of a plot of several series', async () => {
    const m = await draw()
    await act(() => (m.props(svg(m)).onClick as (e: unknown) => void)(ev(250, 20)))
    expect(m.find('trend-plot-menu')).toBeNull()
  })

  it('opens the menu of a plot of one series from a click anywhere on it, and none once that series is hidden from the tooltip', async () => {
    const one = [frame('x', 'x', [1, 2, 3]), frame('a', 'a', [10, 20, 30])]
    const drawOne = (p: Panel) => show(createElement(TrendPanel, { panel: p, title: 't', result: { frames: one, moreSeries: 0, logs: [], logsTruncated: false } as never, fromMs: 0, toMs: 4000, ...env() }))
    const m = await drawOne(panel)
    await act(() => (m.props(svg(m)).onClick as (e: unknown) => void)(ev(250, 20)))
    expect(m.find('trend-plot-menu')).not.toBeNull()
    await m.unmount()
    mounted = null
    const hidden = await drawOne({ ...panel, overrides: [{ matcher: { kind: 'byName', value: 'a' }, set: { 'custom.hideFrom': { tooltip: true } } }] } as Panel)
    await act(() => (hidden.props(svg(hidden)).onClick as (e: unknown) => void)(ev(250, 20)))
    expect(hidden.find('trend-plot-menu')).toBeNull()
  })

  it('reads no point of a series the legend hid', async () => {
    const m = await draw()
    // Ctrl-click on the name of series b hides it
    const names = m.findAll((n) => n.attributes['data-testid'] === 'xy-legend-name')
    expect(names.length).toBe(2)
    await act(() => (m.props(names[1]).onClick as (e: unknown) => void)({ ctrlKey: true, metaKey: false }))
    // the top left corner was series b's first point; nothing reads it now, and the click opens nothing
    await act(() => (m.props(svg(m)).onPointerMove as (e: unknown) => void)(ev(4, 2)))
    expect(m.find('xy-probe-tip')?.textContent ?? '').not.toContain('"name":"b"')
    await act(() => (m.props(svg(m)).onClick as (e: unknown) => void)(ev(4, 2)))
    expect(String(seen.header)).not.toContain('"name":"b"')
    // series a still reads
    await act(() => (m.props(svg(m)).onPointerMove as (e: unknown) => void)(ev(4, 98)))
    expect(m.find('xy-probe-tip')?.textContent).toContain('"name":"a"')
  })
})

describe('the state timeline under the pointer', () => {
  const panel: Panel = { kind: 'state-timeline', queries: q }
  const frames = [{ refId: 'A', name: 'pod-a', labels: {}, times: [0, 10, 20, 30], values: [1, 1, 2, 2] }]
  const draw = (extra: object) => show(createElement(StateTimelinePanel, { panel, title: 't', result: { frames, moreSeries: 0, logs: [], logsTruncated: false } as never, fromMs: 0, toMs: 1_000_000, ...extra }))
  const list = (m: Mounted) => m.findAll((n) => typeof m.props(n).onPointerDown === 'function')[0]

  it('zooms to the span dragged and swallows the click that ends the drag', async () => {
    const zoom = vi.fn()
    const m = await draw({ onZoom: zoom })
    const p = m.props(list(m)) as Record<string, (e: unknown) => void>
    await act(() => p.onPointerDown(ev(100, 10, box(400, 100))))
    await act(() => p.onPointerMove(ev(200, 10, box(400, 100))))
    expect(m.find('drag-band')).not.toBeNull()
    await act(() => p.onPointerUp(ev(300, 10, box(400, 100))))
    expect(zoom).toHaveBeenCalledWith(250_000, 750_000)
    expect(m.find('drag-band')).toBeNull()
    const stopped = vi.fn()
    p.onClickCapture({ stopPropagation: stopped, preventDefault() {} })
    expect(stopped).toHaveBeenCalledTimes(1)
  })

  it('zooms nothing for a press and release without a move', async () => {
    const zoom = vi.fn()
    const m = await draw({ onZoom: zoom })
    const p = m.props(list(m)) as Record<string, (e: unknown) => void>
    await act(() => p.onPointerDown(ev(100, 10, box(400, 100))))
    await act(() => p.onPointerUp(ev(100, 10, box(400, 100))))
    expect(zoom).not.toHaveBeenCalled()
  })

  it('binds no drag where the dashboard gives no zoom', async () => {
    const m = await draw({})
    expect(list(m)).toBeUndefined()
  })

  it('draws the cursor of a graph of the same dashboard and moves theirs when the pointer moves', async () => {
    const m = await draw({ syncKey: 'wv-g-timeline' })
    expect(m.find('shared-cursor')).toBeNull()
    // a graph's cursor at 250 s of the 1 000 s range
    await act(() => uPlot.sync('wv-g-timeline').pub('mousemove', { cursor: { sync: { values: [250, null] } } } as unknown as uPlot, 10, 10, 100, 100, 0))
    expect(m.find('shared-cursor')).not.toBeNull()
    expect(m.props(m.find('shared-cursor')).style).toMatchObject({ left: '25%' })
    // the cursor leaving the graph (a time before the range)
    await act(() => uPlot.sync('wv-g-timeline').pub('mousemove', { cursor: { sync: { values: [-5, null] } } } as unknown as uPlot, -10, -10, 100, 100, 0))
    expect(m.find('shared-cursor')).toBeNull()
    // the pointer over the rows moves the graphs' cursor: a fake graph in the group hears it
    const heard = vi.fn()
    const graph = { pub: heard }
    uPlot.sync('wv-g-timeline').sub(graph as unknown as uPlot)
    const p = m.props(list(m) ?? m.findAll((n) => typeof m.props(n).onPointerLeave === 'function')[0]) as Record<string, (e: unknown) => void>
    await act(() => p.onPointerMove(ev(300, 10, box(400, 100))))
    uPlot.sync('wv-g-timeline').unsub(graph as unknown as uPlot)
    expect(heard).toHaveBeenCalled()
    const [type, src, x] = heard.mock.calls[0]
    expect(type).toBe('mousemove')
    expect(x).toBeGreaterThan(0)
    expect((src as { cursor: { sync: { values: number[]; scales: string[] } } }).cursor.sync.values[0]).toBe(750)
    expect((src as { cursor: { sync: { scales: string[] } } }).cursor.sync.scales[0]).toBe('x')
    // a graph that is dragging a selection reads the sender's own drag: the stand-in has one that selects nothing
    expect((src as { cursor: { drag: object } }).cursor.drag).toEqual({ _x: false, _y: false })
  })

  it('sends the graphs nothing while a button is held that this panel did not press, and sends again for its own drag', async () => {
    const m = await draw({ syncKey: 'wv-g-held', onZoom: vi.fn() })
    const heard = vi.fn()
    const graph = { pub: heard }
    uPlot.sync('wv-g-held').sub(graph as unknown as uPlot)
    const p = m.props(list(m)) as Record<string, (e: unknown) => void>
    // a graph's drag carried over the rows: buttons held, no press here
    await act(() => p.onPointerMove(ev(300, 10, box(400, 100), 1)))
    expect(heard).not.toHaveBeenCalled()
    // the pointer with no button held is sent as before
    await act(() => p.onPointerMove(ev(300, 10, box(400, 100), 0)))
    expect(heard).toHaveBeenCalledTimes(1)
    // a press on these rows and a move with it held is this panel's own drag
    await act(() => p.onPointerDown(ev(100, 10, box(400, 100), 1)))
    await act(() => p.onPointerMove(ev(300, 10, box(400, 100), 1)))
    uPlot.sync('wv-g-held').unsub(graph as unknown as uPlot)
    expect(heard).toHaveBeenCalledTimes(2)
  })

  it('tells the graphs nothing when the pointer leaves with a button held that this panel did not press', async () => {
    const m = await draw({ syncKey: 'wv-g-leave', onZoom: vi.fn() })
    const heard = vi.fn()
    const graph = { pub: heard }
    uPlot.sync('wv-g-leave').sub(graph as unknown as uPlot)
    const p = m.props(list(m)) as Record<string, (e: unknown) => void>
    // a graph's drag carried out of these rows: the selection the graphs show stays
    await act(() => p.onPointerLeave(ev(300, 10, box(400, 100), 1)))
    expect(heard).not.toHaveBeenCalled()
    // with no button held the cursor is taken off the graphs
    await act(() => p.onPointerLeave(ev(300, 10, box(400, 100), 0)))
    uPlot.sync('wv-g-leave').unsub(graph as unknown as uPlot)
    expect(heard).toHaveBeenCalledTimes(1)
    expect(heard.mock.calls[0][2]).toBeLessThan(0)
  })

  it('does not take a move of less than the drag threshold for a drag', async () => {
    const zoom = vi.fn()
    const m = await draw({ onZoom: zoom })
    const p = m.props(list(m)) as Record<string, (e: unknown) => void>
    await act(() => p.onPointerDown(ev(100, 10, box(400, 100), 1)))
    await act(() => p.onPointerMove(ev(102, 10, box(400, 100), 1)))
    expect(m.find('drag-band')).toBeNull()
    await act(() => p.onPointerUp(ev(102, 10, box(400, 100))))
    expect(zoom).not.toHaveBeenCalled()
    // the click that follows is the person's click: it is not swallowed
    const stopped = vi.fn()
    p.onClickCapture({ stopPropagation: stopped, preventDefault() {} })
    expect(stopped).not.toHaveBeenCalled()
  })
})

describe('the tooltip mode of a trend and an XY chart', () => {
  const frames = [frame('x', 'x', [1, 2, 3]), frame('a', 'a', [10, 20, 30]), frame('b', 'b', [30, 20, 10])]
  const draw = (kind: 'trend' | 'xychart', mode?: string) => show(createElement(kind === 'trend' ? TrendPanel : XYChartPanel, {
    panel: { kind, queries: q, fieldDefaults: { links: [link] }, ...(mode ? { options: { tooltip: { mode } } } : {}) } as Panel,
    title: 't', result: { frames, moreSeries: 0, logs: [], logsTruncated: false } as never, fromMs: 0, toMs: 4000, ...env(),
  }))
  const svg = (m: Mounted) => m.findAll((n) => typeof m.props(n).onPointerMove === 'function')[0]
  const move = (m: Mounted, x: number, y: number) => act(() => (m.props(svg(m)).onPointerMove as (e: unknown) => void)(ev(x, y)))

  it('reads every series at the point on a trend whose tooltip is All', async () => {
    const m = await draw('trend', 'multi')
    // series a and b meet at the middle (x = 2, y = 20): both are read there
    await move(m, 500, 50)
    const tip = m.find('xy-probe-tip')?.textContent ?? ''
    expect(tip).toContain('"name":"a"')
    expect(tip).toContain('"name":"b"')
  })

  it('reads the one point on a trend whose tooltip is Single', async () => {
    const m = await draw('trend', 'single')
    await move(m, 4, 98)
    const tip = m.find('xy-probe-tip')?.textContent ?? ''
    expect(tip).toContain('"name":"a"')
    expect(tip).not.toContain('"name":"b"')
  })

  it('reads no point of an XY series hidden from the tooltip', async () => {
    mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, null, createElement(XYChartPanel, {
      panel: { kind: 'xychart', queries: q, fieldDefaults: { links: [link] }, overrides: [{ matcher: { kind: 'byName', value: 'a' }, set: { 'custom.hideFrom': { tooltip: true } } }] } as Panel,
      title: 't', result: { frames, moreSeries: 0, logs: [], logsTruncated: false } as never, fromMs: 0, toMs: 4000, ...env(),
    }))))
    await mounted.settle()
    const m = mounted
    // series a's first point is at the bottom left corner and is hidden; none of b's points is within reach there
    await act(() => (m.props(m.findAll((n) => typeof m.props(n).onPointerMove === 'function')[0]).onPointerMove as (e: unknown) => void)(ev(4, 98)))
    expect(m.find('xy-probe-tip')).toBeNull()
  })

  it.each(['trend', 'xychart'] as const)('shows no tooltip on a %s whose tooltip is Hidden, and a click still opens the menu', async (kind) => {
    const m = await draw(kind, 'none')
    await move(m, 4, 98)
    expect(m.find('xy-probe-tip')).toBeNull()
    expect(m.find('xy-probe-dot')).toBeNull()
    await act(() => (m.props(svg(m)).onClick as (e: unknown) => void)(ev(4, 98)))
    expect(m.find(kind === 'trend' ? 'trend-plot-menu' : 'xychart-plot-menu')).not.toBeNull()
  })
})

describe('the uPlot contract the shared cursor stands on', () => {
  it('is the version it was written against', () => {
    // a new version: read again what uPlot 1.6.32 reads of a sender, then change this: the sending side's syncOpts.values[0] (uPlot.esm.js:5651-5657), the receiving side's src.cursor.sync.values and .scales and src.axes[0].side (5742-5749), and, in a receiver that is dragging a selection, src.cursor.drag._x and ._y (5505-5518; src.select, src.scales and src.posToVal only when one is true, which the stand-in's never are)
    const v = JSON.parse(readFileSync('node_modules/uplot/package.json', 'utf8')).version
    expect(v).toBe('1.6.32')
  })

  it('passes an event to the other clients of a group and not to its sender, with the arguments as given', () => {
    const a = { pub: vi.fn() }
    const b = { pub: vi.fn() }
    const group = uPlot.sync('wv-g-contract')
    group.sub(a as unknown as uPlot)
    group.sub(b as unknown as uPlot)
    group.pub('mousemove', a as unknown as uPlot, 1, 2, 3, 4, 5)
    group.unsub(a as unknown as uPlot)
    group.unsub(b as unknown as uPlot)
    expect(a.pub).not.toHaveBeenCalled()
    expect(b.pub).toHaveBeenCalledWith('mousemove', a, 1, 2, 3, 4, 5)
  })

  it('gives a joined client the cursor a graph holds as the scale value of its sender', async () => {
    const seenFrac: (number | null)[] = []
    const Probe = (props: { range: [number, number] }) => {
      const { frac } = useSharedCursor('wv-g-hook', props.range[0], props.range[1])
      seenFrac.push(frac)
      return null
    }
    mounted = await mount(createElement(Probe, { range: [0, 100_000] }))
    await act(() => uPlot.sync('wv-g-hook').pub('mousemove', { cursor: { sync: { values: [25, null] } } } as unknown as uPlot, 5, 5, 10, 10, 0))
    expect(seenFrac[seenFrac.length - 1]).toBe(0.25)
  })
})
