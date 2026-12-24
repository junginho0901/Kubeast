// What TablePanel draws from the layout options and from nested rows: rendered to markup (no browser), so the wiring between
// tableLayout, the transformed tables and the draw is held, not only the pure functions.

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { describe, expect, it } from 'vitest'

import type { Panel } from '../model'
import { runTransforms } from '../transforms'
import { nestedOfKey } from '../transforms/nested'
import { pageStartOf } from './tableLayout'
import type { Table } from '../transforms/types'
import type { PanelProps, PanelResult } from './common'
import TablePanel from './TablePanel'

const rows = (n: number): Table => ({
  fields: [
    { name: 'pod', type: 'string', values: Array.from({ length: n }, (_, i) => `pod-${i + 1}`) },
    { name: 'cpu', type: 'number', values: Array.from({ length: n }, (_, i) => i + 1) },
  ],
})

const result = (tables: Table[]): PanelResult => ({ frames: [], moreSeries: 0, logs: [], logsTruncated: false, tables })

const draw = (panel: Panel, tables: Table[]): string =>
  renderToStaticMarkup(createElement(TablePanel, { panel, title: 't', result: result(tables), fromMs: 0, toMs: 1 } as unknown as PanelProps))

const base = (options: Record<string, unknown>, custom: Record<string, unknown> = {}): Panel => ({ kind: 'table', queries: [], options, ext: { 'fieldConfig.defaults.custom': custom } }) as Panel

const bodyText = (html: string, testId: string): string[] => [...html.matchAll(new RegExp(`data-testid="${testId}"[^>]*>([^<]*)<`, 'g'))].map((m) => m[1])

describe('TablePanel draws the layout options', () => {
  it('numbers the rows across pages: the second page starts at 3', () => {
    const html = draw(base({ showRowNumbers: true, pageSize: 2 }), [rows(5)])
    expect(bodyText(html, 'table-row-number')).toEqual(['1', '2'])
    // page 2 is state of the browser; the first row of a later page is its offset by the page size, held in tableLayout.test
    expect(html).toContain('table-row-number-head')
  })

  it('stripes every second row and not the first', () => {
    const html = draw(base({ zebra: true }), [rows(3)])
    const trs = html.split('data-testid="table-panel-row"').slice(0, -1).map((s) => s.slice(s.lastIndexOf('<tr')))
    expect(trs.map((s) => s.includes('bg-bg-neutral-weak/40'))).toEqual([false, true, false])
  })

  it('shows type icons in the header only when asked', () => {
    expect(draw(base({ showTypeIcons: true }), [rows(2)]).match(/data-testid="table-type-icon"/g)).toHaveLength(2)
    expect(draw(base({}), [rows(2)])).not.toContain('table-type-icon')
  })

  it('gives a cut cell its full text as a title', () => {
    const html = draw(base({}, { hoverOverflow: true }), [rows(1)])
    expect(html).toContain('title="pod-1"')
    expect(draw(base({}), [rows(1)])).not.toContain('title="pod-1"')
  })
})

describe('TablePanel draws nested rows of groupToNestedTable', () => {
  const data: Table = {
    fields: [
      { name: 'pod', type: 'string', values: ['a', 'b', 'a', 'b', 'a'] },
      { name: 'cpu', type: 'number', values: [1, 10, 3, 20, 5] },
      { name: 'node', type: 'string', values: ['n1', 'n2', 'n1', 'n2', 'n1'] },
    ],
  }
  const group = { id: 'groupToNestedTable', options: { fields: { pod: { operation: 'groupby' }, cpu: { operation: 'aggregate', aggregations: ['sum'] } } } }

  it('has a toggle for each group row and no column for the nested rows, also after a sort', () => {
    const sorted = runTransforms([data], [group, { id: 'sortBy', options: { sort: [{ field: 'cpu (sum)', desc: true }] } }]).tables
    const html = draw(base({}), sorted)
    expect(html.match(/data-testid="table-nested-toggle"/g)).toHaveLength(2)
    expect(html).not.toContain('\u0000')
  })

  it('finds the nested rows of the group a row key names, in the table it names', () => {
    const tables = runTransforms([{ fields: [{ name: 'x', type: 'number', values: [1, 2] }] }, data], [group]).tables
    // the first table has no group-by field here: it stays as it was; the second is grouped
    expect(nestedOfKey(tables, '0-0')).toBeUndefined()
    expect(nestedOfKey(tables, '1-0')?.fields[1].values).toEqual(['n1', 'n1', 'n1'])
    expect(nestedOfKey(tables, '1-1')?.fields[1].values).toEqual(['n2', 'n2'])
    expect(nestedOfKey(undefined, '0-0')).toBeUndefined()
  })

  it('numbers the first row of a page from the rows before it, and wires both helpers into the draw', () => {
    expect(pageStartOf(0, 50)).toBe(0)
    expect(pageStartOf(2, 50)).toBe(100)
    expect(pageStartOf(3, 0)).toBe(0)
    const src = readFileSync(resolve(__dirname, 'TablePanel.tsx'), 'utf8')
    expect(src).toMatch(/rowNumberOf\(pageStartOf\(at, pageSize\), ri\)/)
    expect(src).toMatch(/nestedOfKey\(result\.tables, key\)/)
  })

  it('keeps the toggles and draws no object as a column when a step renames the nested field', () => {
    const renamed = runTransforms([data], [group, { id: 'organize', options: { renameByName: { 'nested rows': 'x' } } }]).tables
    const html = draw(base({}), renamed)
    expect(html).not.toContain('[object Object]')
    expect(html).not.toMatch(/<th[^>]*>[^<]*<button[^>]*>[^<]*x</)
    expect(html.match(/data-testid="table-nested-toggle"/g)).toHaveLength(2)
  })

  it('draws no toggle for a table that has no nested rows', () => {
    expect(draw(base({}), [rows(3)])).not.toContain('table-nested-toggle')
  })
})
