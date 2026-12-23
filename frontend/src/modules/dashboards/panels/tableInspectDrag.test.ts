import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// What a viewer does on a table: the button of a cell that opens the whole value in a window of its own (closed by its button and
// by Esc, a value of JSON drawn indented, no button on an empty cell), and the drag on a column's edge that sets the column's width
// (kept to the pointer's distance, held between the least and the most, taken back by a double click). Run in react-dom with a few
// DOM parts (fakeDom.ts).

await vi.hoisted(async () => (await import('./fakeDom')).installFakeDom())

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import type { Panel } from '../model'
import type { Table } from '../transforms/types'
import { byTestId, propsOf, walk } from './fakeDom'
import { FakeNode } from './fakeDom'
import TablePanel from './TablePanel'

// the window's Close button takes the focus as it opens
;(FakeNode.prototype as unknown as Record<string, unknown>).focus = function () {}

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
})

const table: Table = { fields: [{ name: 'pod', type: 'string', values: ['web-1', 'web-2'] }, { name: 'cfg', type: 'string', values: ['{"a":1,"b":[2]}', '-'] }] }
const result = { frames: [], moreSeries: 0, logs: [], logsTruncated: false, tables: [table] }
const panelWith = (custom: Record<string, unknown>): Panel => ({ kind: 'table', queries: [], options: {}, ext: { 'fieldConfig.defaults.custom': custom } }) as Panel
async function show(custom: Record<string, unknown>) {
  container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  await act(async () => { root!.render(createElement(I18nextProvider, { i18n }, createElement(TablePanel, { panel: panelWith(custom), title: 'x', result, fromMs: 0, toMs: 1 } as never))) })
}
const all = (id: string) => walk(container).filter((n) => n.attributes['data-testid'] === id)
const press = (n: FakeNode) => act(async () => { propsOf(n)['onClick']({ stopPropagation() {} }) })

describe('the button that shows a cell whole', () => {
  it('opens a window with the column and the value, indented where the value is JSON, and Close shuts it', async () => {
    await show({ inspect: true })
    // one button each for the three cells that hold a value; the '-' of the empty one has none
    expect(all('table-cell-inspect')).toHaveLength(3)
    expect(byTestId(container, 'table-inspect')).toBeUndefined()
    await press(all('table-cell-inspect')[1])
    const win = byTestId(container, 'table-inspect') as FakeNode
    expect(win.attributes['aria-label']).toContain('cfg')
    expect(win.textContent).toContain('"a": 1')
    expect(win.textContent).toContain('\n')
    const close = walk(win).find((n) => n.nodeName === 'BUTTON') as FakeNode
    await press(close)
    expect(byTestId(container, 'table-inspect')).toBeUndefined()
  })

  it('gives a panel that fits its height room for the window while it is open', async () => {
    await show({ inspect: true })
    // the class takes hold under data-fit-height alone (FitHeight.tsx): a three row table would give the window two lines
    const room = () => String((byTestId(container, 'table-panel') as FakeNode).attributes['class']).includes('[[data-fit-height]_&]:min-h-48')
    expect(room()).toBe(false)
    await press(all('table-cell-inspect')[0])
    expect(room()).toBe(true)
  })

  it('is shut by Esc inside the window, and any other key leaves it', async () => {
    await show({ inspect: true })
    await press(all('table-cell-inspect')[0])
    const win = byTestId(container, 'table-inspect') as FakeNode
    await act(async () => { propsOf(win)['onKeyDown']({ key: 'a', stopPropagation() {} }) })
    expect(byTestId(container, 'table-inspect')).toBeDefined()
    await act(async () => { propsOf(win)['onKeyDown']({ key: 'Escape', stopPropagation() {} }) })
    expect(byTestId(container, 'table-inspect')).toBeUndefined()
  })

  it('has no button where the panel does not ask for it', async () => {
    await show({})
    expect(all('table-cell-inspect')).toHaveLength(0)
  })
})

describe('the drag on a column edge', () => {
  const th = (name: string) => walk(container).find((n) => n.attributes['data-col-key'] === `field:${name}`) as FakeNode
  const handle = (i: number) => all('table-col-resize')[i]
  // the pointer event as React hands it: the edge, its header cell (150px wide now) and the row of headers
  const event = (x: number) => ({
    clientX: x, pointerId: 1, preventDefault() {}, stopPropagation() {},
    currentTarget: { setPointerCapture() {}, releasePointerCapture() {}, parentElement: { getBoundingClientRect: () => ({ width: 150 }), parentElement: { querySelectorAll: () => [] } } },
  })
  const down = (x: number) => act(async () => { propsOf(handle(0))['onPointerDown'](event(x)) })
  const move = (x: number) => act(async () => { propsOf(handle(0))['onPointerMove'](event(x)) })
  const up = (x: number) => act(async () => { propsOf(handle(0))['onPointerUp'](event(x)) })

  it('sets the column to its width at the press plus the pointer\'s distance', async () => {
    await show({})
    expect(th('pod').style['width']).toBeUndefined()
    await down(100)
    await move(140)
    expect(th('pod').style['width']).toBe('190px')
    await move(120)
    expect(th('pod').style['width']).toBe('170px')
    await up(120)
    expect(th('pod').style['width']).toBe('170px')
    // a move with no press goes nowhere
    await move(300)
    expect(th('pod').style['width']).toBe('170px')
  })

  it('holds the width between the least and the most', async () => {
    await show({})
    await down(500)
    await move(-1000)
    expect(th('pod').style['width']).toBe('40px')
    await move(5000)
    expect(th('pod').style['width']).toBe('2000px')
    await up(5000)
  })

  it('takes the width back on a double click', async () => {
    await show({})
    await down(100)
    await move(160)
    await up(160)
    expect(th('pod').style['width']).toBe('210px')
    await act(async () => { propsOf(handle(0))['onDoubleClick']() })
    // back to the table's own width: React clears the property it had set
    expect(th('pod').style['width']).toBe('')
  })
})
