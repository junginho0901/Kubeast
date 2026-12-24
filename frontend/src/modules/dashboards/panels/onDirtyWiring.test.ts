import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// A body that holds a choice of the viewer's own tells the frame (`onDirty`) while it does: a table's sort, a legend's search.

await vi.hoisted(async () => (await import('./fakeDom')).installFakeDom())

vi.mock('uplot', () => {
  class FakeUPlot {
    static paths = {}
    static pxRatio = 1
    static tzDate = (d: Date) => d
    over = { addEventListener() {}, removeEventListener() {} }
    scales = {}
    cursor = { idx: 0, top: 10, left: 10 }
    setData() {}
    setScale() {}
    setSeries() {}
    setSize() {}
    redraw() {}
    destroy() {}
    posToVal() { return 1 }
    valToPos() { return 0 }
    bbox = { left: 0, top: 0, width: 400, height: 200 }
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
import { runTransforms } from '../transforms'
import type { Table } from '../transforms/types'
import { byTestId, FakeNode, propsOf, walk } from './fakeDom'
import TablePanel from './TablePanel'
import TimeseriesPanel from './TimeseriesPanel'
import TrendPanel from './TrendPanel'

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
})

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
async function show(panel: Panel, frames: unknown[], onDirty: (d: boolean) => void, Body: typeof TablePanel, tables?: unknown[]) {
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  const node = createElement(Body, { panel, title: 'x', result: { frames, moreSeries: 0, logs: [], logsTruncated: false, ...(tables ? { tables } : {}) }, fromMs: 0, toMs: 300000, onDirty } as never)
  await act(async () => {
    root!.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, node))))
  })
  await act(async () => { FakeResizeObserver.all[0]?.([{ contentRect: { width: 400, height: 200 } }]) })
}
const many = (n: number) => Array.from({ length: n }, (_, i) => ({ refId: 'A', name: `s${i}`, labels: { pod: `s${i}` }, times: [100, 200, 300], values: [i + 1, i + 2, i + 3] }))
const queries = [{ refId: 'A', store: 'prometheus' as const, expr: 'up' }]
const lastTold = (f: ReturnType<typeof vi.fn>) => f.mock.calls.at(-1)?.[0]

describe('a body tells the frame what the viewer chose', () => {
  it('a table: false at first, true once a column is sorted', async () => {
    const told = vi.fn()
    await show({ kind: 'table', queries } as Panel, many(3), told, TablePanel)
    expect(lastTold(told)).toBe(false)
    const head = walk(container).find((n) => n.nodeName === 'BUTTON' && typeof propsOf(n).onClick === 'function' && n.parentNode?.nodeName === 'TH')
    expect(head).toBeDefined()
    await act(async () => { propsOf(head!).onClick({ ctrlKey: false, metaKey: false, shiftKey: false }) })
    expect(lastTold(told)).toBe(true)
  })

  it('a time series legend: true while its search holds text, false when it is cleared', async () => {
    const told = vi.fn()
    await show({ kind: 'timeseries', queries, options: { legend: { showLegend: true, displayMode: 'list' }, tooltip: {} } } as Panel, many(10), told, TimeseriesPanel)
    expect(lastTold(told)).toBe(false)
    const search = byTestId(container, 'timeseries-legend-search')
    expect(search).toBeDefined()
    await act(async () => { propsOf(search!).onChange({ target: { value: 's1' } }) })
    expect(lastTold(told)).toBe(true)
    await act(async () => { propsOf(search!).onChange({ target: { value: '' } }) })
    expect(lastTold(told)).toBe(false)
  })

  it('a trend legend: true while its search holds text', async () => {
    const told = vi.fn()
    await show({ kind: 'trend', queries } as Panel, [{ refId: 'A', name: 'x', labels: {}, times: [1, 2, 3], values: [1, 2, 3] }, ...many(10)], told, TrendPanel)
    expect(lastTold(told)).toBe(false)
    const search = byTestId(container, 'xy-legend-search')
    expect(search).toBeDefined()
    await act(async () => { propsOf(search!).onChange({ target: { value: 's1' } }) })
    expect(lastTold(told)).toBe(true)
  })

  it('a time series legend: a click on a column head that orders the rows is the viewer\'s choice', async () => {
    const told = vi.fn()
    await show({ kind: 'timeseries', queries, options: { legend: { showLegend: true, displayMode: 'table', calcs: ['max'] }, tooltip: {} } } as Panel, many(10), told, TimeseriesPanel)
    expect(lastTold(told)).toBe(false)
    const head = walk(container).find((n) => n.attributes['data-testid'] === 'timeseries-legend-sort')
    expect(head).toBeDefined()
    await act(async () => { propsOf(head!).onClick({}) })
    expect(lastTold(told)).toBe(true)
  })
})

describe('a table tells the frame about each choice on its own', () => {
  const grouped: Table = {
    fields: [
      { name: 'pod', type: 'string', values: ['a', 'b', 'a', 'b', 'a'] },
      { name: 'cpu', type: 'number', values: [1, 10, 3, 20, 5] },
      { name: 'node', type: 'string', values: ['n1', 'n2', 'n1', 'n2', 'n1'] },
    ],
  }
  const group = { id: 'groupToNestedTable', options: { fields: { pod: { operation: 'groupby' }, cpu: { operation: 'aggregate', aggregations: ['sum'] } } } }
  const flat: Table = { fields: [{ name: 'pod', type: 'string', values: ['p1', 'p2', 'p3', 'p4', 'p5'] }, { name: 'cpu', type: 'number', values: [1, 2, 3, 4, 5] }] }
  const tablePanel = (options: Record<string, unknown>, custom: Record<string, unknown> = {}) => ({ kind: 'table', queries: [], options, ext: { 'fieldConfig.defaults.custom': custom } }) as Panel

  it('a column filter: true while a box holds text, false when it is cleared', async () => {
    const told = vi.fn()
    await show(tablePanel({}, { filterable: true }), [], told, TablePanel, [flat])
    expect(lastTold(told)).toBe(false)
    const box = byTestId(container, 'table-panel-filter')
    expect(box).toBeDefined()
    // typing opens the suggestions, which are placed by the box's rectangle
    ;(FakeNode.prototype as unknown as { getBoundingClientRect: () => object }).getBoundingClientRect ??= () => ({ top: 0, bottom: 0 })
    vi.stubGlobal('getComputedStyle', () => ({ overflowY: 'visible' }))
    await act(async () => { propsOf(box!).onChange({ target: { value: 'p1' } }) })
    expect(lastTold(told)).toBe(true)
    await act(async () => { propsOf(box!).onChange({ target: { value: '' } }) })
    expect(lastTold(told)).toBe(false)
  })

  it('a page: true on the second page, false when it is back on the first', async () => {
    const told = vi.fn()
    await show(tablePanel({ pageSize: 2 }), [], told, TablePanel, [flat])
    expect(lastTold(told)).toBe(false)
    const buttons = walk(byTestId(container, 'table-panel-pager')!).filter((n) => n.nodeName === 'BUTTON')
    expect(buttons).toHaveLength(2)
    await act(async () => { propsOf(buttons[1]).onClick() })
    expect(lastTold(told)).toBe(true)
    const again = walk(byTestId(container, 'table-panel-pager')!).filter((n) => n.nodeName === 'BUTTON')
    await act(async () => { propsOf(again[0]).onClick() })
    expect(lastTold(told)).toBe(false)
  })

  it('an opened row: true while it is open, false when it is closed', async () => {
    const told = vi.fn()
    await show(tablePanel({}), [], told, TablePanel, runTransforms([grouped], [group]).tables)
    expect(lastTold(told)).toBe(false)
    const toggle = byTestId(container, 'table-nested-toggle')
    expect(toggle).toBeDefined()
    await act(async () => { propsOf(toggle!).onClick() })
    expect(lastTold(told)).toBe(true)
    await act(async () => { propsOf(byTestId(container, 'table-nested-toggle')!).onClick() })
    expect(lastTold(told)).toBe(false)
  })

  it('a nested sort: still true after the row it was made in is closed', async () => {
    const told = vi.fn()
    await show(tablePanel({}), [], told, TablePanel, runTransforms([grouped], [group]).tables)
    await act(async () => { propsOf(byTestId(container, 'table-nested-toggle')!).onClick() })
    const head = byTestId(container, 'table-nested-sort')
    expect(head).toBeDefined()
    await act(async () => { propsOf(head!).onClick() })
    await act(async () => { propsOf(byTestId(container, 'table-nested-toggle')!).onClick() })
    expect(lastTold(told)).toBe(true)
  })

  it('an opened cell: true while its window is open, false when it is closed', async () => {
    const told = vi.fn()
    // the window's close button takes the focus when it opens
    ;(FakeNode.prototype as unknown as { focus: () => void }).focus = () => {}
    // the window is drawn on the page's body and hears Esc on the document
    ;(FakeNode.prototype as unknown as { contains: (n: FakeNode) => boolean }).contains = function (this: FakeNode, n: FakeNode) { return walk(this).includes(n) }
    const page = document as unknown as { body: FakeNode; container: () => FakeNode; addEventListener: (type: string, fn: (e: unknown) => void) => void }
    page.body = page.container()
    const heard: Record<string, (e: unknown) => void> = {}
    page.addEventListener = (type, fn) => { heard[type] = fn }
    await show(tablePanel({}, { inspect: true }), [], told, TablePanel, [flat])
    expect(lastTold(told)).toBe(false)
    const open = byTestId(container, 'table-cell-inspect')
    expect(open).toBeDefined()
    await act(async () => { propsOf(open!).onClick({ stopPropagation() {} }) })
    expect(lastTold(told)).toBe(true)
    expect(byTestId(page.body, 'table-inspect')).toBeDefined()
    await act(async () => { heard.keydown({ key: 'Escape', stopPropagation() {} }) })
    expect(lastTold(told)).toBe(false)
  })
})
