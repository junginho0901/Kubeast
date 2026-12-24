// The keys of a table panel on a mounted page: which row takes the focus, which row is in the tab order, and that a key or a
// scroll draws the rows again without reading the table again.

import { createElement, act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const views = vi.hoisted(() => vi.fn())
const splits = vi.hoisted(() => vi.fn())
vi.mock('./table', async (original) => {
  const real = await original<typeof import('./table')>()
  return {
    ...real,
    tableViewOf: (...a: Parameters<typeof real.tableViewOf>) => { views(); return real.tableViewOf(...a) },
    splitRowItems: (...a: Parameters<typeof real.splitRowItems>) => { splits(); return real.splitRowItems(...a) },
  }
})

import { mount, type FakeNode, type Mounted } from '@/testing/renderTest'
import type { Panel } from '../model'
import type { Table } from '../transforms/types'
import type { PanelProps, PanelResult } from './common'
import TablePanel from './TablePanel'

const table = (n: number): Table => ({
  fields: [
    { name: 'pod', type: 'string', values: Array.from({ length: n }, (_, i) => `pod-${i + 1}`) },
    { name: 'cpu', type: 'number', values: Array.from({ length: n }, (_, i) => i + 1) },
  ],
})
const propsOf = (n: number): PanelProps => ({
  panel: { kind: 'table', queries: [], options: {}, ext: {} } as unknown as Panel,
  title: 't',
  result: { frames: [], moreSeries: 0, logs: [], logsTruncated: false, tables: [table(n)] } as PanelResult,
  fromMs: 0,
  toMs: 1,
} as unknown as PanelProps)

let mounted: Mounted | null = null
afterEach(async () => { await mounted?.unmount(); mounted = null; views.mockClear(); splits.mockClear() })

const bodyRows = (m: Mounted): FakeNode[] => m.findAll((n) => n.attributes?.['data-testid'] === 'table-panel-row')
const press = async (m: Mounted, at: number, key: string, extra: Record<string, unknown> = {}) => {
  const row = bodyRows(m)[at]
  const onKeyDown = m.props(row).onKeyDown as (e: unknown) => void
  await act(async () => { onKeyDown({ key, target: row, currentTarget: row, altKey: false, ctrlKey: false, metaKey: false, preventDefault() {}, ...extra }) })
}
// the focus calls of any node, counted with the index of the row it was
const watchFocus = (m: Mounted) => {
  const proto = Object.getPrototypeOf(bodyRows(m)[0]) as { focus: () => void }
  const real = proto.focus
  const calls: unknown[] = []
  proto.focus = function (this: unknown) { calls.push(this) }
  return { calls, stop: () => { proto.focus = real } }
}
const stops = (m: Mounted): number[] => bodyRows(m).flatMap((r, i) => (r.attributes.tabindex === '0' ? [i] : []))

describe('the keys of a table panel', () => {
  it('moves the focus and the tab stop one row down', async () => {
    mounted = await mount(createElement(TablePanel, propsOf(30)))
    const f = watchFocus(mounted)
    expect(stops(mounted)).toEqual([0])
    await press(mounted, 0, 'ArrowDown')
    f.stop()
    expect(f.calls).toEqual([bodyRows(mounted)[1]])
    expect(stops(mounted)).toEqual([1])
  })

  it('goes a page, to the last row and back to the first', async () => {
    mounted = await mount(createElement(TablePanel, propsOf(30)))
    const f = watchFocus(mounted)
    await press(mounted, 0, 'PageDown')
    expect(stops(mounted)).toEqual([10])
    await press(mounted, 10, 'End')
    expect(stops(mounted)).toEqual([29])
    await press(mounted, 29, 'Home', { ctrlKey: true })
    f.stop()
    expect(stops(mounted)).toEqual([0])
    expect(f.calls).toHaveLength(3)
  })

  it('leaves a key that is not a move of its own: a key of a button inside the row, alt, meta and ctrl with an arrow', async () => {
    mounted = await mount(createElement(TablePanel, propsOf(30)))
    const f = watchFocus(mounted)
    await press(mounted, 0, 'ArrowDown', { target: {} })
    await press(mounted, 0, 'ArrowDown', { altKey: true })
    await press(mounted, 0, 'ArrowDown', { metaKey: true })
    await press(mounted, 0, 'ArrowDown', { ctrlKey: true })
    await press(mounted, 0, 'a')
    f.stop()
    expect(f.calls).toHaveLength(0)
    expect(stops(mounted)).toEqual([0])
  })

  it('takes no focus later from a key that moved nothing', async () => {
    mounted = await mount(createElement(TablePanel, propsOf(30)))
    const f = watchFocus(mounted)
    await press(mounted, 0, 'ArrowUp')
    await press(mounted, 0, 'Home')
    await press(mounted, 0, 'PageUp')
    // the panel is drawn again for another reason, the way a refresh or a sort draws it
    await mounted.render(createElement(TablePanel, { ...propsOf(30), title: 'again' }))
    const header = mounted.findAll((n) => n.nodeName.toLowerCase() === 'button' && n.textContent === 'cpu')[0]
    await mounted.click(header)
    f.stop()
    expect(f.calls).toHaveLength(0)
  })

  it('does not read the table again for a key, a focus or a draw with the same panel and result', async () => {
    const props = propsOf(30)
    mounted = await mount(createElement(TablePanel, props))
    const first = views.mock.calls.length
    expect(first).toBeGreaterThan(0)
    await press(mounted, 0, 'ArrowDown')
    await press(mounted, 1, 'ArrowDown')
    await press(mounted, 2, 'PageDown')
    await mounted.render(createElement(TablePanel, { ...props }))
    expect(views.mock.calls.length).toBe(first)
  })

  it('makes a row\'s link items once for the same rows, whatever draws the panel again', async () => {
    const props = propsOf(30)
    mounted = await mount(createElement(TablePanel, props))
    const first = splits.mock.calls.length
    expect(first).toBeGreaterThan(0)
    expect(first).toBeLessThanOrEqual(30)
    await press(mounted, 0, 'ArrowDown')
    await mounted.render(createElement(TablePanel, { ...props }))
    await mounted.render(createElement(TablePanel, { ...props, title: 'again' }))
    expect(splits.mock.calls.length).toBe(first)
  })

  it('puts the tab stop back on the first row when the rows change', async () => {
    mounted = await mount(createElement(TablePanel, propsOf(30)))
    await press(mounted, 0, 'End')
    expect(stops(mounted)).toEqual([29])
    const header = mounted.findAll((n) => n.nodeName.toLowerCase() === 'button' && n.textContent === 'cpu')[0]
    await mounted.click(header)
    expect(stops(mounted)).toEqual([0])
  })

  it('listens to no scroll of a page of 200 rows or less', async () => {
    const proto = Object.getPrototypeOf(document.createElement('div')) as { addEventListener: (type: string, ...rest: unknown[]) => void }
    const real = proto.addEventListener
    const types: string[] = []
    // react listens to scroll on its root; the table's own scroll box is the one marked data-list-bounded
    proto.addEventListener = function (this: FakeNode, type: string, ...rest: unknown[]) { if (this.attributes?.['data-list-bounded'] !== undefined) types.push(type); return real.call(this, type, ...rest) }
    try {
      mounted = await mount(createElement(TablePanel, propsOf(200)))
      await press(mounted, 0, 'ArrowDown')
    } finally {
      proto.addEventListener = real
    }
    expect(types).toEqual([])
  })

  it('listens to the scroll of a page of more than 200 rows', async () => {
    const win = (document as unknown as { defaultView: Record<string, unknown> }).defaultView
    win.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
    const proto = Object.getPrototypeOf(document.createElement('div')) as { addEventListener: (type: string, ...rest: unknown[]) => void }
    const real = proto.addEventListener
    const types: string[] = []
    proto.addEventListener = function (this: FakeNode, type: string, ...rest: unknown[]) { if (this.attributes?.['data-list-bounded'] !== undefined) types.push(type); return real.call(this, type, ...rest) }
    try {
      mounted = await mount(createElement(TablePanel, propsOf(201)))
    } finally {
      proto.addEventListener = real
    }
    expect(types).toContain('scroll')
  })

  it('moves no focus from where it is outside the table, whatever key asked for it', async () => {
    mounted = await mount(createElement(TablePanel, propsOf(30)))
    const f = watchFocus(mounted)
    const page = document as unknown as { activeElement: unknown }
    page.activeElement = { parentNode: null }
    try {
      await press(mounted, 0, 'ArrowDown')
      await mounted.render(createElement(TablePanel, { ...propsOf(30), title: 'again' }))
    } finally {
      page.activeElement = null
      f.stop()
    }
    expect(f.calls).toHaveLength(0)
  })

  it('keeps a drawn row in the tab order when the active row is out of the drawn window of a long page', async () => {
    const win = (document as unknown as { defaultView: Record<string, unknown> }).defaultView
    const resized: Array<(entries: unknown[]) => void> = []
    win.ResizeObserver = class { constructor(cb: (entries: unknown[]) => void) { resized.push(cb) } observe() {} unobserve() {} disconnect() {} }
    win.requestAnimationFrame = (cb: (t: number) => void) => setTimeout(() => cb(0), 0)
    win.cancelAnimationFrame = (id: number) => clearTimeout(id)
    mounted = await mount(createElement(TablePanel, propsOf(300)))
    // the scroll box is 400 high: the window then draws the rows in it
    const box = mounted.findAll((n) => n.attributes?.['data-list-bounded'] !== undefined)[0]
    box.clientHeight = 400
    await act(async () => { resized.forEach((cb) => cb([])) })
    expect(stops(mounted)).toEqual([0])
    // End makes the last row the active one; the page has not scrolled, so it is not drawn
    await press(mounted, 0, 'End')
    const drawn = bodyRows(mounted).length
    expect(drawn).toBeGreaterThan(0)
    expect(drawn).toBeLessThan(300)
    expect(stops(mounted)).toEqual([0])
  })
})
