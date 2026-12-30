import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// The parts of the panels a person reaches with the pointer or the keyboard, run in react-dom with a few DOM parts
// (fakeDom.ts) and uPlot stood in by a class that keeps what it was given: the values the plot is drawn from, the
// pointer hook, the J and K keys of the log lines and the option boxes of the panel editor.

await vi.hoisted(async () => (await import('./fakeDom')).installFakeDom())

const plots = vi.hoisted(() => ({ made: [] as { opts: Record<string, unknown>; data: unknown[]; set: unknown[][] }[] }))
vi.mock('uplot', () => {
  class FakeUPlot {
    static paths = {}
    static pxRatio = 1
    static tzDate = (d: Date) => d
    over = { addEventListener() {}, removeEventListener() {} }
    scales = {}
    cursor = {}
    record: { opts: Record<string, unknown>; data: unknown[]; set: unknown[][] }
    constructor(opts: Record<string, unknown>, data: unknown[]) {
      this.record = { opts, data, set: [] }
      plots.made.push(this.record)
    }
    setData(data: unknown[]) { this.record.set.push(data) }
    setScale() {}
    setSeries() {}
    setSize() {}
    destroy() {}
    posToVal() { return 0 }
    valToPos() { return 0 }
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
import { panelForm, type PanelForm } from '../edit/draft'
import KindOptions from '../edit/panel/KindOptionControls'
import { OPTION_DEFS } from '../edit/panel/optionTable'
import { byTestId, FakeNode, propsOf, walk } from './fakeDom'
import LogsPanel from './LogsPanel'
import TimeseriesPanel from './TimeseriesPanel'
import OverridesEditor from '../edit/panel/OverridesEditor'
import { TraceWaterfall } from '../traces/TraceWaterfall'
import { BY_NAME_MODE, consistentToken, tokenColor } from '../format'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

let root: Root | null = null
let container: FakeNode
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  plots.made.length = 0
})

async function show(node: ReturnType<typeof createElement>) {
  container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await act(async () => {
    root!.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, node))))
  })
}
const call = (node: FakeNode, handler: string, event: object) => act(async () => { propsOf(node)[handler](event) })
const frames = [
  { refId: 'A', name: 'a', labels: {}, times: [1, 2], values: [1, 3] },
  { refId: 'B', name: 'b', labels: {}, times: [1, 2], values: [2, 4] },
]
const series = (panel: Panel) => createElement(TimeseriesPanel, { panel, title: 'x', result: { frames, moreSeries: 0, logs: [], logsTruncated: false }, fromMs: 0, toMs: 3000 })
const stacked = (mode: string): Panel => ({ kind: 'timeseries', ext: { 'fieldConfig.defaults.custom': { stacking: { mode } } } })
const hover = (idx: number) => {
  const hooks = (plots.made[0].opts.hooks as { setCursor: ((u: unknown) => void)[] }).setCursor
  return act(async () => hooks[0]({ cursor: { idx, top: 5 }, posToVal: () => 0 }))
}
const readout = () => byTestId(container, 'timeseries-readout')?.textContent ?? ''

describe('the plot is drawn from the values the options make', () => {
  it('hands uPlot the stacked values, and the read ones when nothing is stacked', async () => {
    await show(series(stacked('normal')))
    expect(plots.made).toHaveLength(1)
    expect(plots.made[0].data).toEqual([[1, 2], [1, 3], [3, 7]])
    await act(async () => root!.unmount())
    root = null
    plots.made.length = 0
    await show(series({ kind: 'timeseries' }))
    expect(plots.made[0].data).toEqual([[1, 2], [1, 3], [2, 4]])
  })
})

describe('the tooltip options reach the readout', () => {
  it('orders the series by value, descending as drawn by default and ascending when asked', async () => {
    await show(series({ kind: 'timeseries' }))
    await hover(1)
    const desc = readout()
    expect(desc.indexOf('b')).toBeLessThan(desc.indexOf('a'))
    await act(async () => root!.unmount())
    root = null
    plots.made.length = 0
    await show(series({ kind: 'timeseries', options: { tooltip: { mode: 'multi', sort: 'asc' } } }))
    await hover(1)
    const asc = readout()
    expect(asc.indexOf('a')).toBeLessThan(asc.indexOf('b'))
  })
})

describe('the log lines keys', () => {
  const line = (ts: string, text: string) => ({ ts, line: text, namespace: 'ns', pod: 'p', container: 'c' })
  const logs = [line('2026-12-09T10:00:03Z', 'one'), line('2026-12-09T10:00:02Z', 'two'), line('2026-12-09T10:00:01Z', 'three')]
  const marked = () => walk(container).filter((n) => n.attributes['data-testid'] === 'logs-panel-line').map((n) => n.attributes['data-marked'])
  const list = () => walk(container).find((n) => n.nodeName === 'OL') as FakeNode
  // the key is the list's own
  const own = { contains: () => true }
  const key = (k: string) => ({ key: k, ctrlKey: false, metaKey: false, altKey: false, preventDefault() {}, target: own, currentTarget: own })

  it('moves the mark down with J and up with K, and leaves other keys alone', async () => {
    await show(createElement(LogsPanel, { panel: { kind: 'logs' }, title: 'x', result: { frames: [], moreSeries: 0, logs, logsTruncated: false }, fromMs: 0, toMs: 1 }))
    expect(marked()).toEqual(['false', 'false', 'false'])
    await call(list(), 'onKeyDown', key('j'))
    expect(marked()).toEqual(['true', 'false', 'false'])
    await call(list(), 'onKeyDown', key('J'))
    expect(marked()).toEqual(['false', 'true', 'false'])
    await call(list(), 'onKeyDown', key('k'))
    expect(marked()).toEqual(['true', 'false', 'false'])
    await call(list(), 'onKeyDown', key('x'))
    expect(marked()).toEqual(['true', 'false', 'false'])
  })

  it('starts from the line an address named', async () => {
    await show(createElement(LogsPanel, { panel: { kind: 'logs' }, title: 'x', result: { frames: [], moreSeries: 0, logs, logsTruncated: false }, fromMs: 0, toMs: 1, focusLine: '2026-12-09T10:00:02Z' }))
    expect(marked()).toEqual(['false', 'true', 'false'])
    await call(list(), 'onKeyDown', key('j'))
    expect(marked()).toEqual(['false', 'false', 'true'])
  })
})

describe('the option boxes of the panel editor', () => {
  const def = (id: string) => OPTION_DEFS.find((d) => d.id === id)!
  const blank = (): PanelForm => panelForm({ kind: 'timeseries' })
  let changes: Partial<PanelForm>[] = []
  const editor = (id: string, form: PanelForm = blank(), more: string[] = []) => createElement(KindOptions, { form, defs: [id, ...more].map(def), update: (c: Partial<PanelForm>) => { changes.push(c) } })
  const type = (id: string, text: string) => call(byTestId(container, `opt-${id}`) as FakeNode, 'onChange', { target: { value: text } })

  it('writes a typed number into the draw settings', async () => {
    changes = []
    await show(editor('axis.softMin'))
    await type('axis.softMin', '5')
    expect(changes).toEqual([{ custom: { axisSoftMin: 5 } }])
  })

  it('writes a switch into the options the panel keeps', async () => {
    changes = []
    await show(editor('draw.partial'))
    await call(byTestId(container, 'opt-draw.partial') as FakeNode, 'onClick', {})
    expect(changes.length).toBe(1)
    expect(JSON.parse(changes[0].options as string)).toEqual({ showPartialData: false })
  })

  it('takes "-5" and "0.5" typed one letter at a time, writing only what is a whole number', async () => {
    changes = []
    await show(editor('axis.softMin', blank(), ['axis.softMax']))
    for (const text of ['-', '-5']) await type('axis.softMin', text)
    expect(changes).toEqual([{ custom: { axisSoftMin: -5 } }])
    expect(propsOf(byTestId(container, 'opt-axis.softMin') as FakeNode).value).toBe('-5')
    changes = []
    await type('axis.softMax', '0')
    await type('axis.softMax', '0.')
    await type('axis.softMax', '0.5')
    expect(changes).toEqual([{ custom: { axisSoftMax: 0 } }, { custom: { axisSoftMax: 0.5 } }])
  })

  it('applies the range when the box is left, not while typing', async () => {
    changes = []
    await show(editor('draw.lineWidth'))
    await type('draw.lineWidth', '1.8')
    expect(changes).toEqual([{ custom: { lineWidth: 1.8 } }])
    changes = []
    await type('draw.lineWidth', '9')
    expect(changes).toEqual([])
    await call(byTestId(container, 'opt-draw.lineWidth') as FakeNode, 'onBlur', {})
    expect(changes).toEqual([{ custom: { lineWidth: 2 } }])
  })
})

async function rerender(node: ReturnType<typeof createElement>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await act(async () => {
    root!.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, node))))
  })
}
const timeseriesOf = (panel: Panel, fs = frames) => createElement(TimeseriesPanel, { panel, title: 'x', result: { frames: fs, moreSeries: 0, logs: [], logsTruncated: false }, fromMs: 0, toMs: 3000 })
const customOf = (custom: object): Panel => ({ kind: 'timeseries', ext: { 'fieldConfig.defaults.custom': custom } })
type Opts = { series?: Record<string, unknown>[]; axes?: Record<string, unknown>[]; bands?: unknown[]; hooks?: { draw?: ((u: unknown) => void)[] } }
const lastOpts = () => plots.made[plots.made.length - 1].opts as Opts

describe('the colour mode "Classic palette (by series name)"', () => {
  const strokes = () => Object.fromEntries((lastOpts().series ?? []).slice(1).map((s) => [s.label, s.stroke]))
  const named = (mode?: string): Panel => ({ kind: 'timeseries', ...(mode ? { fieldDefaults: { color: { mode } } } : {}) })
  const swapped = [frames[1], frames[0]]

  it('gives a series the colour of its name wherever it stands among the series', async () => {
    await show(timeseriesOf(named(BY_NAME_MODE)))
    const first = strokes()
    await show(timeseriesOf(named(BY_NAME_MODE), swapped))
    const second = strokes()
    expect(first.a).toBe(tokenColor(consistentToken('a')))
    expect(second.a).toBe(first.a)
    expect(second.b).toBe(first.b)
  })

  it('keeps the colours by place in the plain classic palette', async () => {
    await show(timeseriesOf(named('palette-classic')))
    const first = strokes()
    await show(timeseriesOf(named('palette-classic'), swapped))
    expect(strokes().a).not.toBe(first.a)
  })
})

describe('the options of the later batch reach the plot', () => {
  it('fills the area of a series down to the one an override names', async () => {
    const fill: Panel = { kind: 'timeseries', overrides: [{ matcher: { kind: 'byName', value: 'a' }, set: { 'custom.fillBelowTo': 'b' } }] }
    await show(timeseriesOf(fill))
    expect(lastOpts().bands).toEqual([expect.objectContaining({ series: [1, 2] })])
    await show(timeseriesOf({ kind: 'timeseries' }))
    expect(lastOpts().bands ?? []).toEqual([])
  })

  it('makes the plot again when the point size, the line style or the axis label changes, with the new setting in it', async () => {
    const base = { showPoints: 'always' }
    await show(timeseriesOf(customOf(base)))
    const was = plots.made.length
    await rerender(timeseriesOf(customOf({ ...base, pointSize: 9 })))
    expect(plots.made.length).toBe(was + 1)
    expect((lastOpts().series?.[1].points as { size?: number }).size).toBe(9)
    await rerender(timeseriesOf(customOf({ ...base, pointSize: 9, lineStyle: { fill: 'dash' } })))
    expect(plots.made.length).toBe(was + 2)
    expect(lastOpts().series?.[1].dash).toBeDefined()
    await rerender(timeseriesOf(customOf({ ...base, pointSize: 9, lineStyle: { fill: 'dash' }, axisLabel: 'requests/s' })))
    expect(plots.made.length).toBe(was + 3)
    expect(lastOpts().axes?.[1].label).toBe('requests/s')
  })

  describe('the shading of the span still filling', () => {
    const now = Math.floor(Date.now() / 1000)
    const filling = [{ refId: 'A', name: 'a', labels: {}, times: [now - 10, now - 1], values: [1, 3] }]
    // runs the plot's draw hooks on a fake canvas and counts the rectangles filled
    const shaded = () => {
      const rects: number[][] = []
      const u = {
        data: plots.made[plots.made.length - 1].data, bbox: { left: 0, top: 0, width: 1000, height: 10 }, select: { left: 0, width: 0 },
        valToPos: (v: number) => v - (now - 100), posToVal: () => 0, scales: {}, cursor: {},
        ctx: { save() {}, restore() {}, fillRect: (...r: number[]) => rects.push(r), beginPath() {}, arc() {}, fill() {}, stroke() {}, setLineDash() {}, moveTo() {}, lineTo() {} },
      }
      for (const hook of lastOpts().hooks?.draw ?? []) hook(u)
      return rects
    }

    it('shades the span after the newest data point, and nothing when the option is off', async () => {
      await show(timeseriesOf({ kind: 'timeseries' }, filling))
      expect(shaded()).toHaveLength(1)
      await show(timeseriesOf({ kind: 'timeseries', options: { showPartialData: false } }, filling))
      expect(shaded()).toHaveLength(0)
    })
  })
})

describe('the series overrides editor', () => {
  it('writes an edit of a row into the form it was given', async () => {
    const form = panelForm({ kind: 'timeseries', overrides: [{ matcher: { kind: 'byName', value: 'a' }, set: {} }] })
    const changes: Partial<PanelForm>[] = []
    await show(createElement(OverridesEditor, { form, update: (c: Partial<PanelForm>) => { changes.push(c) }, problem: () => undefined }))
    expect(walk(container).filter((n) => n.attributes['data-testid'] === 'panel-override')).toHaveLength(1)
    // the list's search box takes the focus as it opens
    ;(FakeNode.prototype as unknown as { focus: () => void }).focus = () => {}
    await call(byTestId(container, 'panel-override-unit') as FakeNode, 'onClick', {})
    await call(byTestId(container, 'panel-override-unit-search') as FakeNode, 'onChange', { target: { value: 'ms' }, currentTarget: { value: 'ms' } })
    // the unit typed exactly is the first row
    await call(byTestId(container, 'panel-override-unit-option') as FakeNode, 'onClick', {})
    expect(changes).toHaveLength(1)
    expect(changes[0].overrides?.[0]).toMatchObject({ value: 'a', unit: 'ms' })
  })
})

describe('the trace span search', () => {
  const at = (name: string, service: string, spanId: string) => ({ spanId, name, service, start: '2026-12-10T00:00:00Z', durationMs: 5 })
  const trace = { traceId: 'abc', spans: [at('GET /orders', 'checkout', 's1'), at('SELECT users', 'postgres', 's2'), at('GET /cart', 'checkout', 's3')], total: 3, hidden: 0, errors: 0, truncated: false }
  const rows = () => walk(container).filter((n) => n.attributes['data-testid'] === 'trace-span-row')
  const cls = (n: FakeNode) => n.attributes.class ?? n.attributes.className ?? ''

  it('marks the rows it finds, counts them, and fades none', async () => {
    await show(createElement(TraceWaterfall, { trace, cluster: 'c' }))
    expect(rows().map((r) => r.attributes['data-match'])).toEqual([undefined, undefined, undefined])
    await call(byTestId(container, 'trace-span-search') as FakeNode, 'onChange', { target: { value: 'postgres' } })
    expect(rows().map((r) => r.attributes['data-match'])).toEqual(['false', 'true', 'false'])
    expect(byTestId(container, 'trace-span-matches')?.textContent).toContain('1')
    expect(rows().map((r) => cls(r).includes('border-l-fg-brand'))).toEqual([false, true, false])
    for (const r of walk(container)) expect(cls(r)).not.toMatch(/(?<!disabled:)opacity-/)
    await call(byTestId(container, 'trace-span-search') as FakeNode, 'onChange', { target: { value: 'checkout' } })
    expect(byTestId(container, 'trace-span-matches')?.textContent).toContain('2')
  })
})
