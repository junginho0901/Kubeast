import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// What the panel does while the window is resized and the pointer moves: the plot is made once and resized in place, the
// pointer moving up and down over a tooltip of all series draws the panel no more, and a tooltip of fifteen series lists nine.
// Run in react-dom with a few DOM parts (fakeDom.ts) and uPlot stood in by a class that counts its constructions.

await vi.hoisted(async () => (await import('./fakeDom')).installFakeDom())

const seen = vi.hoisted(() => ({ made: 0, sized: [] as { width: number; height: number }[], opts: null as null | { hooks?: { setCursor?: ((u: unknown) => void)[] } }, cursor: { idx: 0, top: 10, left: 10 } as { idx: number; top: number; left: number }, y: 1, renders: 0, clicks: [] as ((e: unknown) => void)[] }))
vi.mock('uplot', () => {
  class FakeUPlot {
    static paths = {}
    static pxRatio = 1
    static tzDate = (d: Date) => d
    over = { addEventListener(kind: string, fn: (e: unknown) => void) { if (kind === 'click') seen.clicks.push(fn) }, removeEventListener() {} }
    scales = {}
    cursor = seen.cursor
    constructor(opts: typeof seen.opts) {
      seen.made++
      seen.opts = opts
    }
    setData() {}
    setScale() {}
    setSeries() {}
    setSize(s: { width: number; height: number }) { seen.sized.push(s) }
    redraw() {}
    destroy() {}
    posToVal() { return seen.y }
    // a value is drawn 20px below the top for each unit, in a plot 200px high
    bbox = { left: 0, top: 0, width: 400, height: 200 }
    valToPos(v: number) { return v * 20 }
  }
  return { default: FakeUPlot }
})
vi.mock('uplot/dist/uPlot.min.css', () => ({}))
vi.mock('../screenHooks', () => ({ resolveColor: (c: string) => c, useForcedColors: () => false }))
vi.mock('../api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))
vi.mock('./timeseries', async (original) => {
  const m = await original<typeof import('./timeseries')>()
  return { ...m, legendOf: (p: Parameters<typeof m.legendOf>[0]) => { seen.renders++; return m.legendOf(p) } }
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
  seen.made = 0
  seen.sized = []
  seen.renders = 0
  seen.clicks = []
})

const frames = (n: number, times = [100, 200]) => Array.from({ length: n }, (_, i) => ({ refId: 'A', name: `s${i}`, labels: { pod: `s${i}` }, times, values: [i + 1, i + 2] }))
const panel = (tooltip: Record<string, unknown> = {}): Panel => ({
  kind: 'timeseries',
  queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }],
  options: { legend: { showLegend: false }, tooltip },
})
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
async function show(n: number, tooltip: Record<string, unknown> = {}, overrides: Panel['overrides'] = [], ext: Record<string, unknown> = {}, withZoom = false) {
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  drawn = (times) => createElement(TimeseriesPanel, { panel: { ...panel(tooltip), overrides, ext }, title: 'x', result: { frames: frames(n, times), moreSeries: 0, logs: [], logsTruncated: false }, fromMs: 0, toMs: 300000, ...(withZoom ? { onZoom: () => {} } : {}) } as never)
  await draw()
}
// the panel as it is drawn for these times, and drawn again for others (a refresh that moves the window)
let drawn: (times?: number[]) => ReturnType<typeof createElement> = () => createElement('div')
const draw = async (times?: number[]) => act(async () => {
  root!.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, drawn(times)))))
})
const resize = async (width: number, height: number) => act(async () => { FakeResizeObserver.all[0]?.([{ contentRect: { width, height } }]) })
const move = async (idx: number, y: number) => {
  seen.cursor.idx = idx
  seen.cursor.top = 10
  seen.y = y
  await act(async () => { seen.opts?.hooks?.setCursor?.[0]({ cursor: seen.cursor, posToVal: () => y }) })
}
const rowsOfReadout = () => {
  const box = byTestId(container, 'timeseries-readout')
  return box ? walk(box).filter((n) => n.attributes['class']?.includes('whitespace-nowrap')).length : -1
}

describe('the window is resized', () => {
  it('makes the plot once and sets its size five more times', async () => {
    await show(2)
    await resize(400, 200)
    expect(seen.made).toBe(1)
    for (const w of [410, 420, 430, 440, 450]) await resize(w, 200)
    expect(seen.made).toBe(1)
    expect(seen.sized).toHaveLength(5)
    expect(seen.sized.at(-1)).toEqual({ width: 450, height: 200 })
  })
})

describe('the pointer moves', () => {
  it('draws the panel no more for a move up or down at the same point of a tooltip of all series', async () => {
    await show(2)
    await resize(400, 200)
    // React renders once more after a state set to the value it holds (its bail-out), so the count is taken after two moves
    await move(0, 1)
    await move(0, 1.05)
    const before = seen.renders
    for (let k = 0; k < 10; k++) await move(0, 1 + (k + 1) * 0.1)
    expect(seen.renders).toBe(before)
  })

  it('draws it again where the tooltip is of one series, whose pick follows the pointer', async () => {
    await show(2, { mode: 'single' })
    await resize(400, 200)
    await move(0, 1)
    const before = seen.renders
    await move(0, 1.9)
    expect(seen.renders).toBeGreaterThan(before)
  })
})

describe('the tooltip', () => {
  it('lists nine of fifteen series and says six more', async () => {
    await show(15)
    await resize(400, 200)
    await move(1, 5)
    expect(rowsOfReadout()).toBe(9)
    expect(byTestId(container, 'timeseries-readout-more')?.textContent).toBe('+6 more')
  })

  it('leaves out a series its override hides from the tooltip, as a hidden limit line, and still reads it into the plot', async () => {
    await show(3, {}, [{ matcher: { kind: 'byName', value: 's1' }, set: { 'custom.hideFrom': { tooltip: true, viz: false, legend: false } } }])
    await resize(400, 200)
    await move(1, 5)
    expect(rowsOfReadout()).toBe(2)
    expect(byTestId(container, 'timeseries-readout')?.textContent).not.toContain('s1')
    expect(byTestId(container, 'timeseries-readout')?.textContent).toContain('s2')
  })

  it('lists ten of ten as they are', async () => {
    await show(10)
    await resize(400, 200)
    await move(1, 5)
    expect(rowsOfReadout()).toBe(10)
    expect(byTestId(container, 'timeseries-readout-more')).toBeUndefined()
  })
})

describe('the series under the pointer', () => {
  const negative = [{ matcher: { kind: 'byName', value: 's0' }, set: { 'custom.transform': 'negative-Y' } }] as Panel['overrides']

  it('is picked by where it is drawn: a negative-Y series is read at its drawn value and shown at its read one', async () => {
    // s0 reads 1 and is drawn at -1; s1 reads 2 and is drawn at 2: a pointer at -1 is on s0, which a pick by read values would not find
    await show(2, { mode: 'single' }, negative)
    await resize(400, 200)
    await move(0, -1)
    const text = byTestId(container, 'timeseries-readout')?.textContent ?? ''
    expect(text).toContain('s0')
    expect(text).not.toContain('s1')
    expect(text).toContain('1')
  })

  it('draws the panel no more for a move up and down on the same series of a tooltip of one series', async () => {
    await show(2, { mode: 'single' })
    await resize(400, 200)
    await move(0, 2)
    const before = seen.renders
    for (let k = 0; k < 10; k++) await move(0, 1.8 + k * 0.05)
    expect(seen.renders).toBe(before)
  })

  it('has its row in bold while the pointer is on it, in a tooltip of all series', async () => {
    await show(3)
    await resize(400, 200)
    await move(0, 3)
    const rows = walk(byTestId(container, 'timeseries-readout') as FakeNode).filter((n) => n.attributes['data-series'] !== undefined)
    const pointed = rows.filter((n) => n.attributes['data-pointed'] === 'true').map((n) => String(n.attributes['data-series']))
    expect(pointed).toEqual(['2'])
  })
})

describe('the total and the shares of a tooltip of all series', () => {
  it('adds a total row and a share to each row on the options', async () => {
    await show(2, {}, [], { 'kubeast.tooltip': { showTotal: true, showPercent: true } })
    await resize(400, 200)
    await move(0, 1)
    expect(byTestId(container, 'timeseries-readout-total')?.textContent).toContain('3')
    const shares = walk(byTestId(container, 'timeseries-readout') as FakeNode).filter((n) => n.attributes['data-testid'] === 'timeseries-readout-share').map((n) => n.textContent)
    expect(shares.sort()).toEqual(['33.3%', '66.7%'])
  })

  it('adds up every series of the sample, not only those near the pointer, of twelve series', async () => {
    // values 1 to 12 at the first sample, drawn 20px apart: the pointer at 10px is near the first one or two only
    await show(12, {}, [], { 'kubeast.tooltip': { showTotal: true, showPercent: true } })
    await resize(400, 200)
    await move(0, 1)
    expect(rowsOfReadout()).toBeLessThan(9)
    expect(byTestId(container, 'timeseries-readout-total')?.textContent).toContain('78')
    const shares = walk(byTestId(container, 'timeseries-readout') as FakeNode).filter((n) => n.attributes['data-testid'] === 'timeseries-readout-share').map((n) => n.textContent)
    expect(shares).toContain('1.3%')
  })

  it('takes its width and height from the tooltip options', async () => {
    await show(2, { maxWidth: 300, maxHeight: 200 })
    await resize(400, 200)
    await move(0, 1)
    const style = (byTestId(container, 'timeseries-readout') as FakeNode).style
    expect(style['maxWidth']).toBe('300px')
    expect(style['maxHeight']).toBe('200px')
  })

  it('adds neither by default', async () => {
    await show(2)
    await resize(400, 200)
    await move(0, 1)
    expect(byTestId(container, 'timeseries-readout-total')).toBeUndefined()
  })
})

describe('a click that waits for a second one', () => {
  const clickAndRefresh = async (shifted: number[]) => {
    await show(2, {}, [], {}, true)
    await resize(400, 200)
    await move(0, 1)
    // the pointer is on the first sample (time 100) when the button goes down; a refresh moves the window while the click waits
    await act(async () => {
      seen.clicks.at(-1)?.({ clientX: 10, clientY: 10 })
    })
    await draw(shifted)
    await act(async () => { await new Promise((r) => setTimeout(r, 330)) })
  }

  it('pins the sample it was made on, which is gone after a refresh moved the window past it, and pins nothing else', async () => {
    await clickAndRefresh([200, 300])
    expect(byTestId(container, 'timeseries-pinned-note')).toBeUndefined()
  })

  it('pins that sample where the window still holds it', async () => {
    await clickAndRefresh([100, 200])
    expect(byTestId(container, 'timeseries-pinned-note')).toBeDefined()
  })

  it('lets go of a pin that a refresh moved out of the window, so the next click pins again', async () => {
    await show(2, {}, [], {}, true)
    await resize(400, 200)
    await move(0, 1)
    await act(async () => {
      seen.clicks.at(-1)?.({ clientX: 10, clientY: 10 })
      await new Promise((r) => setTimeout(r, 330))
    })
    expect(byTestId(container, 'timeseries-pinned-note')).toBeDefined()
    await draw([300, 400])
    expect(byTestId(container, 'timeseries-pinned-note')).toBeUndefined()
    await draw([100, 200])
    await move(1, 1)
    await act(async () => {
      seen.clicks.at(-1)?.({ clientX: 10, clientY: 10 })
      await new Promise((r) => setTimeout(r, 330))
    })
    expect(byTestId(container, 'timeseries-pinned-note')).toBeDefined()
  })
})
