import { describe, expect, it } from 'vitest'

import type { Panel } from '../model'
import type { Table } from '../transforms/types'
import { csvOfTable } from './csv'
import { filterRows, findRows, sortRowsBy, tableOfTables, type TableColumn } from './table'

const panel = (unit?: string): Panel => ({ kind: 'table', queries: [], ...(unit ? { fieldDefaults: { unit } } : {}) }) as Panel

const table: Table = {
  fields: [
    { name: 'pod', type: 'string', values: ['web-1', 'web-2', 'db-1', '=cmd|calc', '+sum', '\ttab'] },
    { name: 'region', type: 'string', values: ['EU West', 'eu east', 'EU West', 'us', 'us', 'us'] },
    { name: 'mem', type: 'number', values: [1536, 3, 1_048_576, 4, 5, 6] },
  ],
}

describe('findRows', () => {
  const view = tableOfTables([table], panel('bytes'))
  const names = (text: string, cols: TableColumn[] = view.columns) => findRows(view.rows, cols, text).map((r) => r.cells['field:pod'])

  it('needs every word somewhere in the shown cells, any order and case', () => {
    expect(names('eu WEB')).toEqual(['web-1', 'web-2'])
    expect(names('west  web-1')).toEqual(['web-1'])
    expect(names('nothing')).toEqual([])
  })
  it('keeps every row for no words and ignores a hidden column', () => {
    expect(names('   ')).toHaveLength(6)
    expect(names('west', view.columns.filter((c) => c.label !== 'region'))).toEqual([])
  })
  it('matches the shown text of a number column', () => {
    expect(names('1.50 KiB')).toEqual(['web-1'])
  })
})

describe('csvOfTable', () => {
  const view = tableOfTables([table], panel('bytes'))
  const info = () => ({ unit: 'bytes', plain: (n: number) => (n === 1536 ? '1.50 KiB' : n === 1_048_576 ? '1.00 MiB' : `${n} B`) })

  it('writes the visible columns in order with the unit on a number header', () => {
    const cols = [view.columns[2], view.columns[0]]
    const lines = csvOfTable(cols, view.rows.slice(0, 2), info).split('\r\n')
    expect(lines[0]).toBe('mem (bytes),pod')
    expect(lines[1]).toBe('1536,web-1')
  })
  it('writes every row left by find, filter and sort, whatever the page', () => {
    const found = sortRowsBy(findRows(filterRows(view.rows, { 'field:region': 'eu' }), view.columns, 'web'), view.columns, [{ key: 'field:mem', desc: true }])
    const lines = csvOfTable(view.columns, found, info).trimEnd().split('\r\n')
    expect(lines).toEqual(['pod,region,mem (bytes)', 'web-1,EU West,1536', 'web-2,eu east,3'])
  })
  it('keeps the shown text where it is not the number (a mapping) and gives the raw number otherwise', () => {
    const rows = view.rows.map((r) => (r.cells['field:pod'] === 'db-1' ? { ...r, cells: { ...r.cells, 'field:mem': 'Full' } } : r))
    const lines = csvOfTable(view.columns, rows.slice(0, 3), info).split('\r\n')
    expect(lines[3]).toBe('db-1,EU West,Full')
    expect(lines[1].endsWith(',1536')).toBe(true)
  })
  it('defuses a formula start in text with the csv rule', () => {
    const lines = csvOfTable(view.columns, view.rows.slice(3), info).split('\r\n')
    expect(lines[1].startsWith("'=cmd|calc,")).toBe(true)
    expect(lines[2].startsWith("'+sum,")).toBe(true)
    expect(lines[3].startsWith("'\ttab,")).toBe(true)
  })
})
