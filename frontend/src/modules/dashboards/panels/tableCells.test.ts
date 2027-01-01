import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { describe, expect, it } from 'vitest'

import { CUSTOM_KEY } from '../edit/panel/optionTable'
import type { Panel } from '../model'
import type { Frame } from '../queries'
import type { Table } from '../transforms/types'
import type { PanelProps, PanelResult } from './common'
import { inspectText, sparklinePath, tableViewOf } from './table'
import { fitPageSize, frozenCountOf, frozenOffsets, inspectOf, pageFitsHeight } from './tableLayout'
import TablePanel from './TablePanel'

// The cells a table can draw besides text: a sparkline from points already read, a safe Markdown cell, a tooltip from another
// column, an inspect button, frozen columns and a page size fitted to the height.

const table = (): Table => ({
  fields: [
    { name: 'pod', type: 'string', values: ['a', 'b'] },
    { name: 'note', type: 'string', values: ['**bold** <script>alert(1)</script> [x](javascript:alert(1))', 'plain'] },
    { name: 'owner', type: 'string', values: ['team-1', 'team-2'] },
    { name: 'cpu', type: 'number', values: [3, 4] },
  ],
})
const drawWith = (panel: Panel, result: PanelResult): string => renderToStaticMarkup(createElement(TablePanel, { panel, title: 't', result, fromMs: 0, toMs: 1 } as unknown as PanelProps))
const tables = (): PanelResult => ({ frames: [], moreSeries: 0, logs: [], logsTruncated: false, tables: [table()] })
const base = (o: { options?: Record<string, unknown>; custom?: Record<string, unknown>; overrides?: Panel['overrides'] } = {}): Panel =>
  ({ kind: 'table', queries: [], options: o.options ?? {}, overrides: o.overrides, ext: { [CUSTOM_KEY]: o.custom ?? {} } }) as Panel
const over = (name: string, set: Record<string, unknown>): Panel['overrides'] => [{ matcher: { kind: 'byName', value: name }, set }]

describe('the sparkline cell', () => {
  const frame = (pod: string, values: (number | null)[]): Frame => ({ refId: 'A', name: 'x', labels: { pod }, times: values.map((_, i) => i), values })
  const result = (): PanelResult => ({ frames: [frame('a', [1, 3, 2, 5]), frame('b', [4, 4])], moreSeries: 0, logs: [], logsTruncated: false })

  it('keeps the points of each series on its row from what was read', () => {
    const view = tableViewOf(base(), result())
    expect(view.rows.map((r) => r.series?.['value:A'])).toEqual([[1, 3, 2, 5], [4, 4]])
  })

  it('draws a line for each row from those points and the number beside it unless hidden', () => {
    const p = (hide: boolean) => base({ overrides: over('Value', { 'custom.cellOptions': { type: 'sparkline', hideValue: hide } }) })
    const html = drawWith(p(false), result())
    expect(html.match(/data-testid="table-cell-spark"/g)).toHaveLength(2)
    expect(html).toContain('<path d="M0 ')
    // with the value hidden the cell holds the line alone: the number text is not beside it
    expect(drawWith(p(true), result()).length).toBeLessThan(html.length)
    expect(drawWith(base(), result())).not.toContain('table-cell-spark')
  })

  it('makes a path of the points with a gap leaving the line and nothing for fewer than two', () => {
    expect(sparklinePath([0, 10], 10, 10)).toBe('M0 9L10 1')
    expect(sparklinePath([0, null, 10], 10, 10)).toBe('M0 9M10 1')
    expect(sparklinePath([5], 10, 10)).toBe('')
    expect(sparklinePath([null, null], 10, 10)).toBe('')
  })
})

describe('the Markdown cell', () => {
  it('writes Markdown and drops a script and a javascript: address', () => {
    const html = drawWith(base({ overrides: over('note', { 'custom.cellOptions': { type: 'markdown' } }) }), tables())
    expect(html).toContain('<strong>bold</strong>')
    expect(html).not.toContain('<script')
    expect(html).not.toContain('javascript:')
    expect(html).toContain('table-cell-markdown')
  })

  it('links an address written as letters in a cell a person chose to draw', () => {
    const cell: Table = { fields: table().fields.map((f) => (f.name === 'note' ? { ...f, values: ['see www.a.example', 'plain'] } : f)) }
    const html = drawWith(base({ overrides: over('note', { 'custom.cellOptions': { type: 'markdown' } }) }), { ...tables(), tables: [cell] })
    expect(html).toContain('href="http://www.a.example"')
  })
})

describe('tooltip from field', () => {
  it('shows another column of the row as the title of the cell', () => {
    const html = drawWith(base({ overrides: over('pod', { 'custom.cellOptions': { type: 'auto', tooltip: { field: 'owner' } } }) }), tables())
    expect(html).toContain('title="team-1"')
    expect(html).toContain('title="team-2"')
    expect(drawWith(base(), tables())).not.toContain('title="team-1"')
  })
})

describe('cell value inspect', () => {
  it('has a button on each cell of a column that asks for it and on none else', () => {
    const on = drawWith(base({ overrides: over('note', { 'custom.inspect': true }) }), tables())
    expect(on.match(/data-testid="table-cell-inspect"/g)).toHaveLength(2)
    expect(drawWith(base({ custom: { inspect: true } }), tables()).match(/data-testid="table-cell-inspect"/g)).toHaveLength(8)
    expect(drawWith(base(), tables())).not.toContain('table-cell-inspect')
    expect(inspectOf(base({ custom: { inspect: true } }))).toBe(true)
  })

  it('shows a JSON text indented and any other text as it is', () => {
    expect(inspectText('{"a":1}')).toBe('{\n  "a": 1\n}')
    expect(inspectText('{broken')).toBe('{broken')
    expect(inspectText('plain')).toBe('plain')
  })
})

describe('frozen columns', () => {
  it('reads the count and gives each frozen column the widths before it as its left', () => {
    expect(frozenCountOf(base({ options: { frozenColumns: { left: 2 } } }))).toBe(2)
    expect(frozenCountOf(base({ options: { frozenColumns: { left: -1 } } }))).toBe(0)
    expect(frozenCountOf(base())).toBe(0)
    expect(frozenOffsets([100, 150, 200], 2)).toEqual([0, 100, undefined])
    expect(frozenOffsets([100, 150], 1, 32)).toEqual([32, undefined])
  })

  it('sticks the first columns of the table at their left and leaves the others', () => {
    const html = drawWith(base({ options: { frozenColumns: { left: 2 } } }), tables())
    expect(html).toContain('position:sticky;left:0;')
    expect(html).toContain('position:sticky;left:150px')
    expect(html).not.toContain('left:300px')
    expect(drawWith(base(), tables())).not.toContain('position:sticky')
  })
})

describe('frozen columns under the header and the footer', () => {
  it('lifts the header and the footer over the frozen body cells and gives the footer cells a ground', () => {
    const html = drawWith(base({ options: { frozenColumns: { left: 1 }, showHeader: true, footer: { show: true, reducer: ['sum'] } } }), tables())
    expect(html).toMatch(/<thead class="[^"]*z-20/)
    expect(html).toMatch(/<tfoot class="[^"]*z-20/)
    const foot = html.slice(html.indexOf('<tfoot'))
    expect(foot).toMatch(/<td class="[^"]*bg-bg-layer-default[^"]*" style="[^"]*position:sticky;left:0;/)
  })
})

describe('the value list of a column filter', () => {
  it('has an id of its own for each panel, so two panels with the same column do not share a list', () => {
    const one = base({ custom: { filterable: true } })
    const html = renderToStaticMarkup(createElement('div', null, createElement(TablePanel, { panel: one, title: 'a', result: tables(), fromMs: 0, toMs: 1 } as unknown as PanelProps), createElement(TablePanel, { panel: one, title: 'b', result: tables(), fromMs: 0, toMs: 1 } as unknown as PanelProps)))
    const ids = [...html.matchAll(/<ul id="([^"]+)" role="listbox"/g)].map((m) => m[1])
    expect(ids).toHaveLength(8)
    expect(new Set(ids).size).toBe(8)
    expect(ids.some((i) => i.startsWith('tf-'))).toBe(false)
  })
})

describe('a page size fitted to the height', () => {
  it('is asked for by pagination with no page size and takes the rows the height holds', () => {
    expect(pageFitsHeight(base({ options: { footer: { enablePagination: true } } }))).toBe(true)
    expect(pageFitsHeight(base({ options: { footer: { enablePagination: true }, pageSize: 5 } }))).toBe(false)
    expect(pageFitsHeight(base())).toBe(false)
    expect(fitPageSize(280, 'sm')).toBe(11)
    expect(fitPageSize(280, 'lg')).toBe(7)
    expect(fitPageSize(5, 'sm')).toBe(1)
  })
})
