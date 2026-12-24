import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// Two things a table of a few rows keeps while it is used. The scroll box keeps a focused row clear of the sticky header and
// footer (CSS scroll-padding, measured from them and again when they resize, taken off when the table goes): a short table has no
// window that does it. And the filter boxes' closed suggestion lists make no rows, so a column drag, which draws the table
// again many times a second, makes none either. Run in react-dom with a few DOM parts (fakeDom.ts).

await vi.hoisted(async () => (await import('./fakeDom')).installFakeDom())

const seen = vi.hoisted(() => ({ options: 0 }))
// the suggestion rows the table makes
vi.mock('react/jsx-dev-runtime', async (original) => {
  const m = await original<typeof import('react/jsx-dev-runtime')>()
  return { ...m, jsxDEV: (type: unknown, props: { role?: string }, ...rest: unknown[]) => { if (props?.role === 'option') seen.options++; return (m.jsxDEV as (...a: unknown[]) => unknown)(type, props, ...rest) } }
})

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import type { Panel } from '../model'
import type { Table } from '../transforms/types'
import { byTestId, FakeNode, propsOf, walk } from './fakeDom'
import TablePanel from './TablePanel'

// a header and a footer of a height of their own
const heights = { head: 30, foot: 20 }
Object.defineProperty(FakeNode.prototype, 'offsetHeight', { get(this: FakeNode) { return this.nodeName === 'THEAD' ? heights.head : this.nodeName === 'TFOOT' ? heights.foot : 0 } })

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
  heights.head = 30
  heights.foot = 20
  seen.options = 0
  vi.unstubAllGlobals()
})

const table: Table = { fields: [{ name: 'pod', type: 'string', values: ['web-1', 'web-2', 'db-1'] }, { name: 'cpu', type: 'number', values: [1, 2, 3] }] }
const result = { frames: [], moreSeries: 0, logs: [], logsTruncated: false, tables: [table] }
async function show(options: Record<string, unknown>, custom: Record<string, unknown> = {}) {
  container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  const panel = { kind: 'table', queries: [], options, ext: { 'fieldConfig.defaults.custom': custom } } as Panel
  await act(async () => { root!.render(createElement(I18nextProvider, { i18n }, createElement(TablePanel, { panel, title: 'x', result, fromMs: 0, toMs: 1 } as never))) })
}
const scrollBox = () => walk(container).find((n) => n.nodeName === 'DIV' && n.attributes['data-list-bounded'] !== undefined) as FakeNode

describe('the scroll box of a short table', () => {
  const footed = { footer: { show: true, reducer: ['sum'] } }

  it('keeps a focused row clear of the sticky header and footer, and lets go of that when the table goes', async () => {
    await show(footed)
    expect(scrollBox().style['scrollPaddingTop']).toBe('30px')
    expect(scrollBox().style['scrollPaddingBottom']).toBe('20px')
    const box = scrollBox()
    await act(async () => { root?.unmount() })
    root = null
    expect([box.style['scrollPaddingTop'], box.style['scrollPaddingBottom']]).toEqual(['', ''])
  })

  it('measures the header and the footer again when either resizes', async () => {
    const watching: (() => void)[] = []
    vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { watching.push(cb) } observe() {} disconnect() {} })
    await show(footed)
    expect(scrollBox().style['scrollPaddingTop']).toBe('30px')
    heights.head = 54
    heights.foot = 28
    await act(async () => { watching.forEach((cb) => cb()) })
    expect(scrollBox().style['scrollPaddingTop']).toBe('54px')
    expect(scrollBox().style['scrollPaddingBottom']).toBe('28px')
  })
})

describe('the filter boxes of a table', () => {
  it('make no suggestion rows while closed, not for any move of a column drag', async () => {
    await show({}, { filterable: true })
    expect(walk(container).filter((n) => n.nodeName === 'UL')).toHaveLength(2)
    const handle = byTestId(container, 'table-col-resize') as FakeNode
    const key = { key: 'ArrowRight', shiftKey: false, preventDefault() {}, currentTarget: { parentElement: { parentElement: { querySelectorAll: () => [] }, getBoundingClientRect: () => ({ width: 150 }) } } }
    for (let k = 0; k < 6; k++) await act(async () => { propsOf(handle)['onKeyDown'](key) })
    expect(seen.options).toBe(0)
  })
})
