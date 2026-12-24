import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// A click on a point of the plot opens a menu whose links are written from that point's value and time, not from the
// series' last value; the legend's ⋯ keeps the last value. Run in react-dom with a few DOM parts (fakeDom.ts) and uPlot
// stood in by a class that hands the plot's click listener back to the test.

await vi.hoisted(async () => (await import('./fakeDom')).installFakeDom())

const plots = vi.hoisted(() => ({ clicks: [] as Array<(e: unknown) => void>, y: 1, cursor: { idx: 0, top: 10, left: 10 } as { idx: number; top: number; left: number } }))
vi.mock('uplot', () => {
  class FakeUPlot {
    static paths = {}
    static pxRatio = 1
    static tzDate = (d: Date) => d
    over = { addEventListener(kind: string, fn: (e: unknown) => void) { if (kind === 'click') plots.clicks.push(fn) }, removeEventListener() {} }
    scales = {}
    cursor = plots.cursor
    setData() {}
    setScale() {}
    setSeries() {}
    setSize() {}
    redraw() {}
    destroy() {}
    posToVal() { return plots.y }
    valToPos() { return 0 }
  }
  return { default: FakeUPlot }
})
vi.mock('uplot/dist/uPlot.min.css', () => ({}))
vi.mock('../screenHooks', () => ({ resolveColor: (c: string) => c, useForcedColors: () => false }))
vi.mock('../api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))
// the menu itself is drawn into a real document; here it only lists the addresses it was given
vi.mock('./ValueMenu', async () => {
  const react = await import('react')
  type Links = { links: Array<{ target: { kind: string; href?: string; path?: string } }> }
  const ValueMenu = (props: { items: Links; header?: string; listTestId?: string }) =>
    react.createElement('div', { 'data-testid': props.listTestId }, react.createElement('span', { 'data-testid': 'value-menu-header' }, props.header), props.items.links.map((l, i) => react.createElement('a', { key: i, href: l.target.href ?? l.target.path })))
  // the legend's ⋯: its addresses are marked so the test tells them from a click's
  const ValueMenuButton = (props: { items: Links }) => react.createElement('div', null, props.items.links.map((l, i) => react.createElement('a', { key: i, href: l.target.href ?? l.target.path, 'data-legend': 'yes' })))
  return { ValueMenu, ValueMenuButton }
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

let root: Root | null = null
let container: FakeNode
let body: FakeNode
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  plots.clicks.length = 0
})

const one = [{ refId: 'A', name: 'a', labels: { pod: 'a' }, times: [100, 200], values: [1, 5] }]
const two = [...one, { refId: 'B', name: 'b', labels: { pod: 'b' }, times: [100, 200], values: [2, 9] }]
const panel: Panel = {
  kind: 'timeseries',
  queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }],
  fieldDefaults: { links: [{ title: 'open', url: 'https://example.com/?v=${__value.raw}&t=${__value.time}&n=${__field.displayName}' }] },
  options: { legend: { showLegend: true, displayMode: 'table', placement: 'bottom', calcs: ['last'] } },
}
const rowEnv = { write: (s: string) => s, choose: () => {}, current: () => [], variableNames: [] }

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
async function draw(frames: typeof one) {
  const node = createElement(TimeseriesPanel, { panel, title: 'x', result: { frames, moreSeries: 0, logs: [], logsTruncated: false }, fromMs: 0, toMs: 300000, rowEnv, cluster: 'c1' } as never)
  await act(async () => {
    root!.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, node))))
  })
}
async function show(frames: typeof one = one) {
  container = (document as unknown as { container: () => FakeNode }).container()
  // the menu is drawn into the document's body
  body = (document as unknown as { container: () => FakeNode }).container()
  ;(document as unknown as { body: FakeNode }).body = body
  root = createRoot(container as unknown as Element)
  plots.y = 1
  await draw(frames)
}

const links = (legend: boolean) => [...walk(container), ...walk(body)].filter((n) => n.nodeName === 'A' && n.attributes['href']?.startsWith('https://example.com/') && (n.attributes['data-legend'] === 'yes') === legend).map((n) => n.attributes['href'])
const hrefs = () => links(false)
const click = async (idx: number, y: number) => {
  plots.cursor.idx = idx
  plots.y = y
  await act(async () => { plots.clicks.at(-1)?.({ clientX: 10, clientY: 10 }) })
}

describe('the menu of a click on a point', () => {
  it('writes its links from the point that was clicked', async () => {
    await show()
    plots.cursor.idx = 0
    await act(async () => { plots.clicks.at(-1)?.({ clientX: 10, clientY: 10 }) })
    expect(byTestId(container, 'timeseries-point-menu')).toBeDefined()
    expect(hrefs()).toEqual(['https://example.com/?v=1&t=100000&n=a'])
  })

  it('writes them from the later point when that one is clicked', async () => {
    await show()
    plots.cursor.idx = 1
    await act(async () => { plots.clicks.at(-1)?.({ clientX: 10, clientY: 10 }) })
    expect(hrefs()).toEqual(['https://example.com/?v=5&t=200000&n=a'])
  })

  it('takes the series nearest the pointer when there are several, at the point of the click', async () => {
    await show(two)
    await click(0, 2)
    expect(hrefs()).toEqual(['https://example.com/?v=2&t=100000&n=b'])
  })

  it('takes the first series again at the same point when the pointer is near it', async () => {
    await show(two)
    await click(1, 5)
    expect(hrefs()).toEqual(['https://example.com/?v=5&t=200000&n=a'])
  })

  it('keeps the last value in the legend menus, whichever point is clicked', async () => {
    await show(two)
    expect(links(true)).toEqual(['https://example.com/?v=5&t=&n=a', 'https://example.com/?v=9&t=&n=b'])
    await click(0, 2)
    expect(links(true)).toEqual(['https://example.com/?v=5&t=&n=a', 'https://example.com/?v=9&t=&n=b'])
  })

  it('keeps the header and the links of the click as they were when the data changes under the open menu', async () => {
    await show(one)
    await click(0, 1)
    const header = () => walk(container).concat(walk(body)).filter((n) => n.attributes['data-testid'] === 'value-menu-header').map((n) => n.textContent)
    const before = header()
    expect(before[0]).toContain('1')
    await draw([{ refId: 'A', name: 'a', labels: { pod: 'a' }, times: [100, 200], values: [70, 80] }])
    expect(header()).toEqual(before)
    expect(hrefs()).toEqual(['https://example.com/?v=1&t=100000&n=a'])
  })
})
