import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// What the table works out from its answer (its view, its filtered and sorted rows) is not worked out again while a column's width
// is dragged: the table draws again for every move of the drag, and these counts say the work is not repeated with it.
// Run in react-dom with a few DOM parts (fakeDom.ts), as timeseriesMotion.test.ts does.

await vi.hoisted(async () => (await import('./fakeDom')).installFakeDom())

const seen = vi.hoisted(() => ({ views: 0, sorts: 0, filters: 0, drawn: 0, splits: 0, footers: 0, questions: 0, counts: 0, nested: 0, bodies: [] as unknown[] }))
vi.mock('./valueItems', async (original) => {
  const m = await original<typeof import('./valueItems')>()
  return { ...m, itemCount: (...a: Parameters<typeof m.itemCount>) => { seen.counts++; return m.itemCount(...a) } }
})
vi.mock('../transforms/nested', async (original) => {
  const m = await original<typeof import('../transforms/nested')>()
  return { ...m, nestedOfKey: (...a: Parameters<typeof m.nestedOfKey>) => { seen.nested++; return m.nestedOfKey(...a) } }
})
// the rows a draw hands the body: the same array while the page is the same
vi.mock('./TableRows', async (original) => {
  const m = await original<typeof import('./TableRows')>()
  return { default: (p: Parameters<typeof m.default>[0]) => { seen.bodies.push(p.shown); return m.default(p) } }
})
vi.mock('./rowQuestions', async (original) => {
  const m = await original<typeof import('./rowQuestions')>()
  return { ...m, rowQuestionsOf: (...a: Parameters<typeof m.rowQuestionsOf>) => { seen.questions++; return m.rowQuestionsOf(...a) } }
})
vi.mock('./table', async (original) => {
  const m = await original<typeof import('./table')>()
  return {
    ...m,
    splitRowItems: (...a: Parameters<typeof m.splitRowItems>) => { seen.splits++; return m.splitRowItems(...a) },
    footerOf: (...a: Parameters<typeof m.footerOf>) => { seen.footers++; return m.footerOf(...a) },
    tableViewOf: (...a: Parameters<typeof m.tableViewOf>) => { seen.views++; return m.tableViewOf(...a) },
    sortRowsBy: (...a: Parameters<typeof m.sortRowsBy>) => { seen.sorts++; return m.sortRowsBy(...a) },
    filterRows: (...a: Parameters<typeof m.filterRows>) => { seen.filters++; return m.filterRows(...a) },
  }
})
vi.mock('./tableLayout', async (original) => {
  const m = await original<typeof import('./tableLayout')>()
  return { ...m, columnStyle: (...a: Parameters<typeof m.columnStyle>) => { seen.drawn++; return m.columnStyle(...a) } }
})

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import type { Panel } from '../model'
import type { Table } from '../transforms/types'
import { byTestId, propsOf, type FakeNode } from './fakeDom'
import TablePanel from './TablePanel'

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
  seen.views = 0
  seen.sorts = 0
  seen.filters = 0
  seen.drawn = 0
  seen.splits = 0
  seen.footers = 0
  seen.questions = 0
  seen.counts = 0
  seen.nested = 0
  seen.bodies = []
})

const table: Table = { fields: [{ name: 'pod', type: 'string', values: ['a', 'b', 'c'] }, { name: 'cpu', type: 'number', values: [1, 2, 3] }] }
const panel = { kind: 'table', queries: [], options: {}, ext: { 'fieldConfig.defaults.custom': {} } } as Panel
const result = { frames: [], moreSeries: 0, logs: [], logsTruncated: false, tables: [table] }

describe('dragging a column width', () => {
  it('draws the table again and works its rows out no more than the once', async () => {
    container = (document as unknown as { container: () => FakeNode }).container()
    root = createRoot(container as unknown as Element)
    // one element, rendered again with the same props: the same panel and answer objects the dashboard would hand it
    const node = createElement(I18nextProvider, { i18n }, createElement(TablePanel, { panel, title: 'x', result, fromMs: 0, toMs: 1 } as never))
    await act(async () => { root!.render(node) })
    const handle = byTestId(container, 'table-col-resize')
    expect(handle).toBeTruthy()
    const views = seen.views
    const sorts = seen.sorts
    const filters = seen.filters
    const drawn = seen.drawn
    const key = {
      key: 'ArrowRight', shiftKey: false, preventDefault() {},
      currentTarget: { parentElement: { parentElement: { querySelectorAll: () => [] }, getBoundingClientRect: () => ({ width: 150 }) } },
    }
    for (let k = 0; k < 6; k++) await act(async () => { propsOf(handle as FakeNode).onKeyDown(key) })
    // the table was drawn again for the moves
    expect(seen.drawn).toBeGreaterThan(drawn)
    // and none of what it works out was
    expect(seen.views).toBe(views)
    expect(seen.sorts).toBe(sorts)
    expect(seen.filters).toBe(filters)
  })

  it('does not make the rows\' links, the menu check, the questions or the footer again while the pointer moves', async () => {
    container = (document as unknown as { container: () => FakeNode }).container()
    root = createRoot(container as unknown as Element)
    const footed = { kind: 'table', queries: [], options: { footer: { show: true, reducer: ['sum', 'max'] } }, ext: { 'fieldConfig.defaults.custom': {} } } as Panel
    const rowEnv = { write: (s: string) => s, choose: () => {}, current: () => [], variableNames: [], ask: () => {} }
    const node = createElement(I18nextProvider, { i18n }, createElement(TablePanel, { panel: footed, title: 'x', result, fromMs: 0, toMs: 1, rowEnv } as never))
    await act(async () => { root!.render(node) })
    const handle = byTestId(container, 'table-col-resize')
    expect(handle).toBeTruthy()
    // each was made once for the first draw
    expect(seen.splits).toBeGreaterThan(0)
    expect(seen.footers).toBeGreaterThan(0)
    expect(seen.questions).toBeGreaterThan(0)
    const before = { splits: seen.splits, footers: seen.footers, questions: seen.questions, drawn: seen.drawn }
    const key = {
      key: 'ArrowRight', shiftKey: false, preventDefault() {},
      currentTarget: { parentElement: { parentElement: { querySelectorAll: () => [] }, getBoundingClientRect: () => ({ width: 150 }) } },
    }
    for (let k = 0; k < 6; k++) await act(async () => { propsOf(handle as FakeNode).onKeyDown(key) })
    expect(seen.drawn).toBeGreaterThan(before.drawn)
    expect(seen.splits).toBe(before.splits)
    expect(seen.footers).toBe(before.footers)
    expect(seen.questions).toBe(before.questions)
  })

  // a table of two rows a page, drawn, then six column moves; what the moves changed
  async function dragPaged() {
    container = (document as unknown as { container: () => FakeNode }).container()
    root = createRoot(container as unknown as Element)
    const paged = { kind: 'table', queries: [], options: { pageSize: 2 }, ext: { 'fieldConfig.defaults.custom': {} } } as Panel
    const rowEnv = { write: (s: string) => s, choose: () => {}, current: () => [], variableNames: [], ask: () => {} }
    const node = createElement(I18nextProvider, { i18n }, createElement(TablePanel, { panel: paged, title: 'x', result, fromMs: 0, toMs: 1, rowEnv } as never))
    await act(async () => { root!.render(node) })
    const handle = byTestId(container, 'table-col-resize')
    expect(handle).toBeTruthy()
    const before = { counts: seen.counts, nested: seen.nested, drawn: seen.drawn, bodies: seen.bodies.length }
    const key = {
      key: 'ArrowRight', shiftKey: false, preventDefault() {},
      currentTarget: { parentElement: { parentElement: { querySelectorAll: () => [] }, getBoundingClientRect: () => ({ width: 150 }) } },
    }
    for (let k = 0; k < 6; k++) await act(async () => { propsOf(handle as FakeNode).onKeyDown(key) })
    expect(seen.drawn).toBeGreaterThan(before.drawn)
    return { before, draws: seen.bodies.length - before.bodies, firstBody: seen.bodies.slice(before.bodies - 1) }
  }

  it('does not walk every row for the menu check while the pointer moves', async () => {
    // the first draw walked the rows
    const { before } = await dragPaged()
    expect(before.counts).toBeGreaterThan(0)
    expect(seen.counts).toBe(before.counts)
  })

  it('does not walk every row for the nested check while the pointer moves: only the two rows of the page are looked up, once for each draw of the body', async () => {
    const { before, draws } = await dragPaged()
    expect(before.nested).toBeGreaterThan(0)
    expect(draws).toBeGreaterThan(0)
    expect(seen.nested - before.nested).toBe(draws * 2)
  })

  it('hands the body the same page array while the pointer moves', async () => {
    const { draws, firstBody } = await dragPaged()
    expect(draws).toBeGreaterThan(0)
    expect(new Set(firstBody).size).toBe(1)
  })
})
