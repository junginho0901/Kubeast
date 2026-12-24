// Windowing and keyboard moves of the table panel: the pure rules, and what the panel draws for a short and a long page.

import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { describe, expect, it, vi } from 'vitest'

import type { Panel } from '../model'
import type { Table } from '../transforms/types'
import type { PanelProps, PanelResult } from './common'
import TablePanel from './TablePanel'
import { ariaRowCountOf, ariaRowIndexAt, estimateRowHeight, lazyByKey, nextRowOf, openBefore, pageStepOf, tabStopOf, VIRTUAL_MIN_ROWS, virtualizeRows } from './tableVirtual'

const rows = (n: number): Table => ({
  fields: [
    { name: 'pod', type: 'string', values: Array.from({ length: n }, (_, i) => `pod-${i + 1}`) },
    { name: 'cpu', type: 'number', values: Array.from({ length: n }, (_, i) => i + 1) },
  ],
})
const draw = (n: number, options: Record<string, unknown> = {}): string => {
  const panel = { kind: 'table', queries: [], options, ext: {} } as unknown as Panel
  const result: PanelResult = { frames: [], moreSeries: 0, logs: [], logsTruncated: false, tables: [rows(n)] }
  return renderToStaticMarkup(createElement(TablePanel, { panel, title: 't', result, fromMs: 0, toMs: 1 } as unknown as PanelProps))
}
const count = (html: string, needle: string): number => html.split(needle).length - 1
// the aria-rowindex of each drawn row by its place among the shown rows
const rowIndexes = (html: string): Array<[number, number]> => [...html.matchAll(/<tr[^>]*>/g)].flatMap((m) => {
  const at = /data-row-index="(\d+)"/.exec(m[0])?.[1]
  const idx = /aria-rowindex="(\d+)"/.exec(m[0])?.[1]
  return at !== undefined && idx !== undefined ? [[Number(at), Number(idx)] as [number, number]] : []
})

describe('table windowing', () => {
  it('windows only a page of more than 200 rows', () => {
    expect(VIRTUAL_MIN_ROWS).toBe(200)
    expect(virtualizeRows(200)).toBe(false)
    expect(virtualizeRows(201)).toBe(true)
  })

  it('draws every row of a 200 row page, with no row count of its own', () => {
    const html = draw(200)
    expect(count(html, 'data-testid="table-panel-row"')).toBe(200)
    expect(html).not.toContain('aria-rowcount')
    expect(html).not.toContain('aria-rowindex')
    expect(html).not.toContain('table-rows-after')
  })

  it('draws a window of a 10000 row page with the row count and the row positions', () => {
    const html = draw(10000)
    const drawn = count(html, 'data-testid="table-panel-row"')
    expect(drawn).toBeGreaterThan(0)
    expect(drawn).toBeLessThan(100)
    expect(html).toContain('aria-rowcount="10001"')
    expect(html).toContain('pod-1<')
    expect(html).not.toContain('pod-10000<')
    // the rows past the window are one blank line of their height
    expect(html).toMatch(/data-testid="table-rows-after"><tr style="height:[1-9]\d*px"/)
    expect(html).not.toContain('table-rows-before')
  })

  it('numbers each drawn row by its place after the header row, and the header and the footer too', () => {
    const html = draw(300, { footer: { show: true } })
    const numbered = rowIndexes(html)
    expect(numbered[0]).toEqual([0, 2])
    expect(numbered.every(([at, idx], i) => at === i && idx === at + 2)).toBe(true)
    expect(html).toMatch(/<thead[^>]*><tr aria-rowindex="1">/)
    expect(html).toContain('aria-rowcount="302"')
    expect(html).toMatch(/<tfoot[^>]*><tr[^>]*aria-rowindex="302"/)
  })

  it('counts rows from 1 where no header is drawn', () => {
    const html = draw(300, { showHeader: false })
    expect(html).toContain('aria-rowcount="300"')
    expect(rowIndexes(html)[0]).toEqual([0, 1])
    expect(html).not.toContain('<thead')
  })

  it('puts one drawn row in the tab order', () => {
    // the column edges (the resize handles) are keys of their own and in the order too; the rows are the <tr> ones
    const html = draw(300)
    expect(count(html, '<tr tabindex="0"')).toBe(1)
    expect(count(html, '<tr tabindex="-1"')).toBe(count(html, 'data-testid="table-panel-row"') - 1)
    expect(count(draw(5), '<tr tabindex="0"')).toBe(1)
  })

  it('guesses a row as high as its cells are padded', () => {
    expect(estimateRowHeight('sm')).toBeLessThan(estimateRowHeight('md'))
    expect(estimateRowHeight('md')).toBeLessThan(estimateRowHeight('lg'))
  })
})

describe('table row numbers for assistive technology', () => {
  it('shifts the rows below an opened nested row by one each', () => {
    expect(openBefore([2, 5], 2)).toBe(0)
    expect(openBefore([2, 5], 3)).toBe(1)
    expect(openBefore([2, 5], 9)).toBe(2)
    expect(ariaRowIndexAt(0, true, [2, 5])).toBe(2)
    expect(ariaRowIndexAt(2, true, [2, 5])).toBe(4)
    // the nested row of row 2 is the one after it, and row 3 comes after that
    expect(ariaRowIndexAt(3, true, [2, 5])).toBe(6)
    expect(ariaRowIndexAt(6, false, [2, 5])).toBe(9)
  })

  it('counts the opened nested rows, the header and the footer', () => {
    expect(ariaRowCountOf(300, true, 1, 2)).toBe(304)
    expect(ariaRowCountOf(300, true, 1)).toBe(302)
    expect(ariaRowCountOf(300, false, 0)).toBe(300)
    expect(ariaRowCountOf(300, true, 3)).toBe(304)
  })

  it('numbers each line of a footer of two calculations and a row count after the shown rows', () => {
    const html = draw(300, { footer: { show: true, reducer: ['sum', 'max'], countRows: true } })
    // 300 rows, the header, two calculations and the count of rows
    expect(html).toContain('aria-rowcount="304"')
    expect(html).toMatch(/data-testid="table-footer-line" aria-rowindex="302"/)
    expect(html).toMatch(/data-testid="table-footer-line" aria-rowindex="303"/)
    expect(html).toMatch(/data-testid="table-footer-count" aria-rowindex="304"/)
  })
})

describe('table keyboard moves', () => {
  it('moves by one, by a page and to the ends', () => {
    expect(nextRowOf('ArrowDown', 5, 100, 10)).toBe(6)
    expect(nextRowOf('ArrowUp', 5, 100, 10)).toBe(4)
    expect(nextRowOf('PageDown', 5, 100, 10)).toBe(15)
    expect(nextRowOf('PageUp', 5, 100, 10)).toBe(0)
    expect(nextRowOf('Home', 50, 100, 10)).toBe(0)
    expect(nextRowOf('End', 50, 100, 10)).toBe(99)
    expect(nextRowOf('PageDown', 95, 100, 10)).toBe(99)
  })

  it('is no move where the row would stay, so nothing is asked to be focused', () => {
    expect(nextRowOf('ArrowDown', 99, 100, 10)).toBeNull()
    expect(nextRowOf('ArrowUp', 0, 100, 10)).toBeNull()
    expect(nextRowOf('PageUp', 0, 100, 10)).toBeNull()
    expect(nextRowOf('Home', 0, 100, 10)).toBeNull()
    expect(nextRowOf('End', 99, 100, 10)).toBeNull()
  })

  it('takes a page of at least one row and no key that is not a move', () => {
    expect(nextRowOf('PageDown', 0, 10, 0)).toBe(1)
    expect(nextRowOf('a', 0, 10, 5)).toBeNull()
    expect(nextRowOf('Enter', 0, 10, 5)).toBeNull()
    expect(nextRowOf('Home', 0, 0, 5)).toBeNull()
  })

  it('pages by the rows in view and not by the rows drawn past its edges', () => {
    expect(pageStepOf(40, 52)).toBe(12)
    expect(pageStepOf(7, 7)).toBe(1)
  })

  it('keeps a row in the tab order when the active one is scrolled out of the drawn rows', () => {
    expect(tabStopOf(3, [0, 1, 2, 3, 4])).toBe(3)
    expect(tabStopOf(500, [100, 101, 102])).toBe(100)
    expect(tabStopOf(2, [])).toBe(2)
  })
})

describe('a row\'s link items', () => {
  it('are made when a row is first asked for, once', () => {
    const make = vi.fn((r: { key: string }) => ({ of: r.key }))
    const items = lazyByKey(Array.from({ length: 1000 }, (_, i) => ({ key: `k${i}` })), make)
    expect(make).not.toHaveBeenCalled()
    expect(items.get('k7')).toEqual({ of: 'k7' })
    expect(items.get('k7')).toEqual({ of: 'k7' })
    expect(items.get('nope')).toBeUndefined()
    expect(make).toHaveBeenCalledTimes(1)
  })
})
