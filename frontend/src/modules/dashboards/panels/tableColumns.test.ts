import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { describe, expect, it } from 'vitest'

import { CUSTOM_KEY } from '../edit/panel/optionTable'
import type { Panel } from '../model'
import { nestedRowOrder } from '../transforms/nested'
import type { Table } from '../transforms/types'
import type { PanelProps, PanelResult } from './common'
import { columnValues, filterMatches, filterRows, footerSpecOf, nextSort, sortRowsBy, tableViewOf, type TableColumn, type TableRow } from './table'
import { clampWidth, columnStyle, draggedWidth, readWidths, textColorOf, writeWidths } from './tableLayout'
import TablePanel from './TablePanel'

// Per-column overrides of a table (cell kind, width, hidden, links, mappings), colour of text columns, the three-step and
// multiple sort, the filter operators and the dragged column widths.

const table = (): Table => ({
  fields: [
    { name: 'pod', type: 'string', values: ['a', 'b', 'c'] },
    { name: 'reason', type: 'string', values: ['CrashLoopBackOff', 'Running', 'CrashLoopBackOff'] },
    { name: 'Used, %', type: 'number', values: [90, 10, 50] },
    { name: 'Hidden', type: 'number', values: [1, 2, 3] },
  ],
})
const result = (tables: Table[]): PanelResult => ({ frames: [], moreSeries: 0, logs: [], logsTruncated: false, tables })
const draw = (panel: Panel): string => renderToStaticMarkup(createElement(TablePanel, { panel, title: 't', result: result([table()]), fromMs: 0, toMs: 1 } as unknown as PanelProps))
const panel = (extra: Partial<Panel> = {}): Panel => ({
  kind: 'table', queries: [],
  fieldDefaults: { thresholds: { mode: 'absolute', steps: [{ color: 'state-ok' }, { value: 80, color: 'state-crit' }] } },
  ext: { [CUSTOM_KEY]: {} }, ...extra,
}) as Panel

const crash = { type: 'value', options: { CrashLoopBackOff: { text: 'Crash', color: 'red', index: 0 } } }

describe('column overrides of a table', () => {
  it('reads the cell kind, width, alignment, hidden and links of the columns the overrides match', () => {
    const p = panel({
      overrides: [
        { matcher: { kind: 'byName', value: 'Used, %' }, set: { 'custom.cellOptions': { type: 'gauge', mode: 'lcd' }, 'custom.width': 220, 'custom.align': 'center' } },
        { matcher: { kind: 'byRegexp', value: 'Hid.*' }, set: { 'custom.hidden': true } },
        { matcher: { kind: 'byName', value: 'pod' }, set: { links: [{ title: 'Open', url: '/x/${__value.text}', targetBlank: true }] } },
      ],
    })
    const view = tableViewOf(p, result([table()]))
    const by = (n: string): TableColumn => view.columns.find((c) => c.label === n) as TableColumn
    expect(by('Used, %').config).toMatchObject({ style: { kind: 'gauge', mode: 'lcd' }, width: 220, align: 'center' })
    expect(by('Hidden').config?.hidden).toBe(true)
    expect(by('pod').config?.links).toEqual([{ url: '/x/${__value.text}', title: 'Open', newTab: true }])
    expect(by('reason').config).toBeUndefined()
  })

  it('draws the gauge cell of an overridden column and leaves out a hidden column', () => {
    const html = draw(panel({
      overrides: [
        { matcher: { kind: 'byName', value: 'Used, %' }, set: { 'custom.cellOptions': { type: 'gauge', mode: 'lcd' } } },
        { matcher: { kind: 'byName', value: 'Hidden' }, set: { 'custom.hidden': true } },
      ],
    }))
    expect(html).toContain('table-cell-lcd')
    expect(html).not.toContain('>Hidden<')
  })

  it('colours a text column by the mapping colour: text and background', () => {
    const mapped = { mappings: [crash] }
    const p = (type: string) => panel({ fieldDefaults: { ...mapped }, overrides: [{ matcher: { kind: 'byName', value: 'reason' }, set: { 'custom.cellOptions': { type } } }] })
    const text = draw(p('color-text'))
    expect(text.match(/data-testid="table-cell-colored-text"/g)).toHaveLength(2)
    expect(text).toContain('var(--color-notice-text-failed)')
    expect(draw(p('color-background')).match(/data-testid="table-cell-tinted"/g)).toHaveLength(2)
    // an auto cell is not painted by its mapping
    expect(draw(panel({ fieldDefaults: { ...mapped } }))).not.toContain('table-cell-colored-text')
  })

  it('takes the column override mappings over the panel ones', () => {
    const p = panel({ overrides: [{ matcher: { kind: 'byName', value: 'reason' }, set: { mappings: [crash] } }] })
    const view = tableViewOf(p, result([table()]))
    expect(view.rows.map((r) => r.cells['field:reason'])).toEqual(['Crash', 'Running', 'Crash'])
    expect(view.rows[0].tokens['field:reason']).toBe('state-crit')
    expect(view.rows[1].tokens['field:reason']).toBeUndefined()
  })

  it('tints the whole row of a coloured background cell when asked', () => {
    const p = panel({ overrides: [{ matcher: { kind: 'byName', value: 'Used, %' }, set: { 'custom.cellOptions': { type: 'color-background', applyToRow: true } } }] })
    const html = draw(p)
    // every row has a token (ok or crit), so each row is tinted
    expect(html.match(/data-testid="table-panel-row" style="background:color-mix/g)).toHaveLength(3)
    expect(draw(panel())).not.toContain('data-testid="table-panel-row" style=')
  })

  it('matches a type override by the kind of the column: number to number columns, string to text columns', () => {
    const p = panel({
      overrides: [
        { matcher: { kind: 'byType', value: 'number' }, set: { 'custom.width': 80, 'custom.hidden': false } },
        { matcher: { kind: 'byType', value: 'string' }, set: { 'custom.align': 'left' } },
        { matcher: { kind: 'byType', value: 'time' }, set: { 'custom.width': 999 } },
      ],
    })
    const view = tableViewOf(p, result([table()]))
    const by = (n: string): TableColumn => view.columns.find((c) => c.label === n) as TableColumn
    expect(by('pod').config).toEqual({ align: 'left' })
    expect(by('reason').config).toEqual({ align: 'left' })
    expect(by('Used, %').config).toEqual({ width: 80, hidden: false })
    expect(by('Hidden').config?.width).toBe(80)
  })

  it('matches a time type override to a time column only, and a string one to no time column', () => {
    const t: Table = { fields: [{ name: 'Time', type: 'time', values: [1000, 2000] }, { name: 'pod', type: 'string', values: ['a', 'b'] }, { name: 'v', type: 'number', values: [1, 2] }] }
    const p = panel({
      overrides: [
        { matcher: { kind: 'byType', value: 'time' }, set: { 'custom.width': 120 } },
        { matcher: { kind: 'byType', value: 'string' }, set: { 'custom.align': 'right' } },
      ],
    })
    const view = tableViewOf(p, result([t]))
    const by = (n: string): TableColumn => view.columns.find((c) => c.label === n) as TableColumn
    expect(by('Time').config).toEqual({ width: 120 })
    expect(by('pod').config).toEqual({ align: 'right' })
    expect(by('v').config).toBeUndefined()
  })

  it('maps the text colour of a token to a notice text token', () => {
    expect(textColorOf('state-crit')).toContain('notice-text-failed')
    expect(textColorOf('series-1')).toBe('var(--color-ink)')
  })
})

describe('sort and filter of a table', () => {
  const rows = (): TableRow[] => ['x', 'y', 'z'].map((p, i) => ({ key: String(i), cells: { 'field:p': p, 'field:n': String([2, 1, 2][i]) }, numbers: { 'field:n': [2, 1, 2][i] }, tokens: {}, shares: {} }))
  const cols: TableColumn[] = [{ key: 'field:p', label: 'p', numeric: false }, { key: 'field:n', label: 'n', numeric: true }]

  it('goes through three steps on a column: first, turned, and back to the order the rows came in', () => {
    let s = nextSort([], 'field:p', false, false)
    expect(s).toEqual([{ key: 'field:p', desc: false }])
    s = nextSort(s, 'field:p', false, false)
    expect(s).toEqual([{ key: 'field:p', desc: true }])
    expect(nextSort(s, 'field:p', false, false)).toEqual([])
    // a number column starts with the largest
    expect(nextSort([], 'field:n', true, false)).toEqual([{ key: 'field:n', desc: true }])
    expect(nextSort([{ key: 'field:n', desc: true }], 'field:n', true, false)).toEqual([{ key: 'field:n', desc: false }])
  })

  it('adds a column to the sorts when a modifier key is held and breaks ties by the next', () => {
    const s = nextSort([{ key: 'field:n', desc: true }], 'field:p', false, true)
    expect(s).toHaveLength(2)
    expect(sortRowsBy(rows(), cols, s).map((r) => r.cells['field:p'])).toEqual(['x', 'z', 'y'])
    expect(sortRowsBy(rows(), cols, [{ key: 'field:n', desc: true }, { key: 'field:p', desc: true }]).map((r) => r.cells['field:p'])).toEqual(['z', 'x', 'y'])
    // a plain click on another column leaves the multiple sort for that column alone
    expect(nextSort(s, 'field:p', false, false)).toEqual([{ key: 'field:p', desc: false }])
    expect(sortRowsBy(rows(), cols, [])).toEqual(rows())
  })

  it('filters with operators, a regular expression and the plain text', () => {
    expect(filterMatches('>1', '2', 2)).toBe(true)
    expect(filterMatches('>1', '1', 1)).toBe(false)
    expect(filterMatches('<=1', '1', 1)).toBe(true)
    expect(filterMatches('=2', '2', 2)).toBe(true)
    expect(filterMatches('!=2', '2', 2)).toBe(false)
    expect(filterMatches('=Abc', 'abc', undefined)).toBe(true)
    expect(filterMatches('!=abc', 'abd', undefined)).toBe(true)
    expect(filterMatches('>x', 'abc', undefined)).toBe(false)
    expect(filterMatches('/^a.c$/', 'abc', undefined)).toBe(true)
    expect(filterMatches('/(/', 'abc', undefined)).toBe(false)
    expect(filterMatches('bc', 'ABCD', undefined)).toBe(true)
    expect(filterRows(rows(), { 'field:n': '>=2' }).map((r) => r.key)).toEqual(['0', '2'])
    expect(columnValues(rows(), 'field:n')).toEqual(['1', '2'])
  })

  it('orders the rows of a nested table by one field in three steps', () => {
    const t: Table = { fields: [{ name: 'a', type: 'number', values: [3, null, 1] }, { name: 'b', type: 'string', values: ['q', 'p', 'r'] }] }
    expect(nestedRowOrder(t, 0, false)).toEqual([2, 0, 1])
    expect(nestedRowOrder(t, 0, true)).toEqual([0, 2, 1])
    expect(nestedRowOrder(t, 1, false)).toEqual([1, 0, 2])
    expect(nestedRowOrder(t, null, false)).toEqual([0, 1, 2])
  })
})

describe('the widths of columns', () => {
  const store = () => {
    const m = new Map<string, string>()
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) }, removeItem: (k: string) => { m.delete(k) } }
  }

  it('keeps a dragged width between the least and the most', () => {
    expect(draggedWidth(100, 50)).toBe(150)
    expect(draggedWidth(100, -500)).toBe(clampWidth(0))
    expect(draggedWidth(100, 99999)).toBe(2000)
  })

  it('keeps widths per table and reads a broken store as none', () => {
    const s = store()
    writeWidths('k', { a: 120, b: 300 }, s)
    expect(readWidths('k', s)).toEqual({ a: 120, b: 300 })
    s.setItem('k', '{not json')
    expect(readWidths('k', s)).toEqual({})
    s.setItem('k', JSON.stringify({ a: 5, b: 'x', c: 200 }))
    expect(readWidths('k', s)).toEqual({ c: 200 })
    writeWidths('k', {}, s)
    expect(s.getItem('k')).toBeNull()
    expect(readWidths('k', null)).toEqual({})
    expect(() => writeWidths('k', { a: 100 }, { getItem: () => null, setItem: () => { throw new Error('full') }, removeItem: () => {} })).not.toThrow()
  })

  it('gives a dragged column its width and a column with none the default in a fixed table', () => {
    const layout = { width: 0, minWidth: 0 } as Parameters<typeof columnStyle>[0]
    expect(columnStyle(layout, undefined, 200, true)).toEqual({ width: 200, minWidth: 200, maxWidth: 200 })
    expect(columnStyle(layout, undefined, undefined, true)).toEqual({ width: 150, minWidth: 150 })
    expect(columnStyle(layout, undefined, undefined, false)).toBeUndefined()
    expect(columnStyle(layout, { width: 90 }, undefined, true)).toEqual({ width: 90, minWidth: 90, maxWidth: 90 })
  })

  it('draws a resize handle on each header', () => {
    const html = draw(panel())
    expect(html.match(/data-testid="table-col-resize"/g)).toHaveLength(4)
    expect(html).toContain('role="separator"')
  })

  it('reads the footer calcs, its columns and the row count', () => {
    expect(footerSpecOf(panel({ options: { footer: { reducer: ['max', 'min', 'max'], fields: ['n'], countRows: true } } }))).toEqual({ calcs: ['max', 'min'], fields: ['n'], countRows: true })
    expect(footerSpecOf(panel()).calcs).toEqual(['sum'])
  })
})
