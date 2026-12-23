import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// A click on a legend name shows and hides that series, as before the links moved into a menu; it opens no link menu
// (the ⋯ at the row's end does, and the plot's click). Run in react-dom with a few DOM parts (fakeDom.ts) and uPlot
// stood in by a class that keeps what it was told.

await vi.hoisted(async () => (await import('./fakeDom')).installFakeDom())

const plots = vi.hoisted(() => ({ made: [] as { shown: Record<number, boolean>; focus: (number | null)[] }[] }))
vi.mock('uplot', () => {
  class FakeUPlot {
    static paths = {}
    static pxRatio = 1
    static tzDate = (d: Date) => d
    over = { addEventListener() {}, removeEventListener() {} }
    scales = {}
    cursor = {}
    record: { shown: Record<number, boolean>; focus: (number | null)[] } = { shown: {}, focus: [] }
    constructor() { plots.made.push(this.record) }
    setData() {}
    setScale() {}
    setSeries(i: number | null, o: { show?: boolean; focus?: boolean }) {
      if (o.show !== undefined && i !== null) this.record.shown[i] = o.show
      if (o.focus) this.record.focus.push(i)
    }
    setSize() {}
    redraw() {}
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
import { byTestId, propsOf, walk, type FakeNode } from './fakeDom'
import TimeseriesPanel from './TimeseriesPanel'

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

const frames = [
  { refId: 'A', name: 'a', labels: { pod: 'a' }, times: [1, 2], values: [1, 3] },
  { refId: 'B', name: 'b', labels: { pod: 'b' }, times: [1, 2], values: [2, 4] },
]
const link = { title: 'open ${__field.labels.pod}', url: 'https://example.com/p?x=${__field.labels.pod}' }
const panel: Panel = { kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }], fieldDefaults: { links: [link] }, options: { legend: { showLegend: true, displayMode: 'table', placement: 'bottom', calcs: ['last'] } } }
const rowEnv = { write: (s: string) => s, choose: () => {}, current: () => [], variableNames: [] }

async function show(shown: Panel = panel) {
  container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const node = createElement(TimeseriesPanel, { panel: shown, title: 'x', result: { frames, moreSeries: 0, logs: [], logsTruncated: false }, fromMs: 0, toMs: 3000, rowEnv, cluster: 'c1' } as never)
  await act(async () => {
    root!.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, node))))
  })
}
const names = () => walk(container).filter((n) => n.nodeName === 'BUTTON' && n.attributes['aria-pressed'] !== undefined)

describe('the heads of the legend table', () => {
  const heads = () => walk(container).filter((n) => n.attributes['data-testid'] === 'timeseries-legend-sort')
  const order = () => walk(container).filter((n) => n.nodeName === 'BUTTON' && n.attributes['aria-pressed'] !== undefined).map((n) => n.textContent)
  const sorted = () => walk(container).filter((n) => n.nodeName === 'TH' && n.attributes['aria-sort'] !== undefined).map((n) => n.attributes['aria-sort'])

  it('sorts a column descending, then ascending, then back to the answer order, and starts again on another head', async () => {
    await show()
    expect(heads()).toHaveLength(2)
    expect(order()).toEqual(['a', 'b'])
    expect(sorted()).toEqual(['none', 'none'])
    // the last values are 3 for a and 4 for b
    await act(async () => { propsOf(heads()[1]).onClick({}) })
    expect(order()).toEqual(['b', 'a'])
    expect(sorted()).toEqual(['none', 'descending'])
    await act(async () => { propsOf(heads()[1]).onClick({}) })
    expect(order()).toEqual(['a', 'b'])
    expect(sorted()).toEqual(['none', 'ascending'])
    await act(async () => { propsOf(heads()[1]).onClick({}) })
    expect(order()).toEqual(['a', 'b'])
    expect(sorted()).toEqual(['none', 'none'])
    await act(async () => { propsOf(heads()[0]).onClick({}) })
    expect(order()).toEqual(['b', 'a'])
    expect(sorted()).toEqual(['descending', 'none'])
  })

  it('starts in the order the panel options ask for, and a click goes on from there', async () => {
    const asked: Panel = { ...panel, options: { legend: { showLegend: true, displayMode: 'table', placement: 'bottom', calcs: ['lastNotNull'], sortBy: 'Last *', sortDesc: true } } }
    await show(asked)
    expect(order()).toEqual(['b', 'a'])
    expect(sorted()).toEqual(['none', 'descending'])
    await act(async () => { propsOf(heads()[1]).onClick({}) })
    expect(order()).toEqual(['a', 'b'])
    expect(sorted()).toEqual(['none', 'ascending'])
  })

  it('starts in the same order whatever the language of the screen', async () => {
    const asked: Panel = { ...panel, options: { legend: { showLegend: true, displayMode: 'table', placement: 'bottom', calcs: ['lastNotNull'], sortBy: 'Last *', sortDesc: true } } }
    await act(async () => { await i18n.changeLanguage('ko') })
    await show(asked)
    expect(order()).toEqual(['b', 'a'])
    expect(sorted()).toEqual(['none', 'descending'])
    await act(async () => { root?.unmount() })
    root = null
    await act(async () => { await i18n.changeLanguage('en') })
    await show(asked)
    expect(order()).toEqual(['b', 'a'])
    expect(sorted()).toEqual(['none', 'descending'])
  })

  it('leaves the plot and the hidden series as they are', async () => {
    await show()
    await act(async () => { propsOf(names()[0]).onClick({}) })
    expect(names().map((n) => n.attributes['aria-pressed'])).toEqual(['true', 'false'])
    await act(async () => { propsOf(heads()[1]).onClick({}) })
    expect(names().map((n) => n.attributes['aria-pressed'])).toEqual(['false', 'true'])
    expect(plots.made.at(-1)?.shown[1]).toBe(true)
    expect(plots.made.at(-1)?.shown[2]).toBe(false)
  })
})

describe('the legend entry under the pointer', () => {
  it('has the plot focus that series, and none when the pointer leaves', async () => {
    await show()
    const entries = walk(container).filter((n) => n.attributes['data-testid'] === 'timeseries-legend-name').map((n) => n.parentNode as FakeNode)
    expect(entries).toHaveLength(2)
    await act(async () => { propsOf(entries[1]).onMouseEnter({}) })
    expect(plots.made.at(-1)?.focus.at(-1)).toBe(2)
    await act(async () => { propsOf(entries[1]).onMouseLeave({}) })
    expect(plots.made.at(-1)?.focus.at(-1)).toBeNull()
    await act(async () => { propsOf(entries[0]).onFocus({}) })
    expect(plots.made.at(-1)?.focus.at(-1)).toBe(1)
    await act(async () => { propsOf(entries[0]).onBlur({}) })
    expect(plots.made.at(-1)?.focus.at(-1)).toBeNull()
  })

  it('has the plot focus nothing for an entry that is hidden', async () => {
    await show()
    const entries = () => walk(container).filter((n) => n.attributes['data-testid'] === 'timeseries-legend-name').map((n) => n.parentNode as FakeNode)
    // a click on the second name keeps that series alone: the first is hidden
    await act(async () => { propsOf(names()[1]).onClick({}) })
    expect(names().map((n) => n.attributes['aria-pressed'])).toEqual(['false', 'true'])
    await act(async () => { propsOf(entries()[0]).onMouseEnter({}) })
    expect(plots.made.at(-1)?.focus.at(-1)).toBeNull()
    await act(async () => { propsOf(entries()[0]).onMouseLeave({}) })
    await act(async () => { propsOf(entries()[1]).onMouseEnter({}) })
    expect(plots.made.at(-1)?.focus.at(-1)).toBe(2)
  })
})

describe('the legend name of a series with links', () => {
  it('hides and shows the series when clicked, and opens no menu', async () => {
    await show()
    expect(names()).toHaveLength(2)
    expect(names().map((n) => n.attributes['aria-pressed'])).toEqual(['true', 'true'])
    // the ⋯ is a separate button that only offers the menu
    expect(walk(container).filter((n) => n.attributes['data-testid'] === 'timeseries-row-menu')).toHaveLength(2)
    expect(names().every((n) => n.attributes['aria-haspopup'] === undefined)).toBe(true)

    // a click on a name keeps that series alone; the second click brings the other back
    await act(async () => { propsOf(names()[0]).onClick({}) })
    expect(names().map((n) => n.attributes['aria-pressed'])).toEqual(['true', 'false'])
    expect(plots.made.at(-1)?.shown[2]).toBe(false)
    expect(byTestId(container, 'timeseries-point-menu')).toBeUndefined()
    expect(byTestId(container, 'value-menu')).toBeUndefined()
    expect(walk(container).filter((n) => n.attributes['role'] === 'menu')).toHaveLength(0)

    await act(async () => { propsOf(names()[0]).onClick({}) })
    expect(names().map((n) => n.attributes['aria-pressed'])).toEqual(['true', 'true'])
    expect(plots.made.at(-1)?.shown[2]).toBe(true)
  })
})
