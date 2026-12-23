import { describe, expect, it } from 'vitest'

import type { Panel } from '../model'
import type { Frame } from '../queries'
import { tableViewOf } from './table'

// A series table names its value columns "Value #A" and "Value #B" (just "Value" with one query), and an override that
// picks a field by that name sets the unit and thresholds of that column; an override's value mappings colour a number cell.

const frame = (refId: string, pod: string, value: number): Frame => ({ refId, name: `${refId}-${pod}`, labels: { pod }, times: [1, 2], values: [value, value] })
const frames = [frame('A', 'a', 0), frame('A', 'b', 50), frame('B', 'a', 3), frame('B', 'b', 4)]
const result = (f: Frame[]) => ({ frames: f, moreSeries: 0, logs: [], logsTruncated: false })
const base = (overrides: Panel['overrides']): Panel => ({ kind: 'table', queries: [], overrides } as unknown as Panel)

describe('the value columns of a series table', () => {
  it('takes the unit an override sets on "Value #A" for that column only', () => {
    const plain = tableViewOf(base([]), result(frames))
    const set = tableViewOf(base([{ matcher: { kind: 'byName', value: 'Value #A' }, set: { unit: 'percent' } }]), result(frames))
    const cellOf = (v: typeof plain, pod: string, key: string) => v.rows.find((r) => r.labels?.pod === pod && r.cells[key] !== '-')?.cells[key]
    expect(cellOf(plain, 'b', 'value:A')).not.toContain('%')
    expect(cellOf(set, 'b', 'value:A')).toContain('%')
    expect(cellOf(set, 'b', 'value:B')).toBe(cellOf(plain, 'b', 'value:B'))
  })

  it('takes the thresholds an override sets on "Value #A"', () => {
    const thresholds = { mode: 'absolute', steps: [{ color: 'green', value: null }, { color: 'red', value: 10 }] }
    const plain = tableViewOf(base([]), result(frames))
    const set = tableViewOf(base([{ matcher: { kind: 'byName', value: 'Value #A' }, set: { thresholds } }]), result(frames))
    const tokenOf = (v: typeof plain, pod: string) => v.rows.find((r) => r.labels?.pod === pod && r.numbers['value:A'] !== null)?.tokens['value:A']
    expect(tokenOf(set, 'b')).toBeDefined()
    expect(tokenOf(set, 'b')).not.toBe(tokenOf(plain, 'b'))
    expect(tokenOf(set, 'a')).not.toBe(tokenOf(set, 'b'))
  })

  it('keeps an override that names a series by its own name working', () => {
    const set = tableViewOf(base([{ matcher: { kind: 'byName', value: 'A-b' }, set: { unit: 'percent' } }]), result(frames))
    expect(set.rows.find((r) => r.labels?.pod === 'b' && r.numbers['value:A'] !== null)?.cells['value:A']).toContain('%')
  })

  it('reaches the column by a regexp matcher too, as its mappings do', () => {
    const set = tableViewOf(base([{ matcher: { kind: 'byRegexp', value: 'Value #.*' }, set: { unit: 'percent' } }]), result(frames))
    expect(set.rows.find((r) => r.labels?.pod === 'b' && r.numbers['value:A'] !== null)?.cells['value:A']).toContain('%')
    expect(set.rows.find((r) => r.labels?.pod === 'b' && r.numbers['value:B'] !== null)?.cells['value:B']).toContain('%')
  })

  it('calls the one value column of a single query "Value"', () => {
    const one = [frame('A', 'a', 0), frame('A', 'b', 50)]
    const set = tableViewOf(base([{ matcher: { kind: 'byName', value: 'Value' }, set: { unit: 'percent' } }]), result(one))
    expect(set.columns.some((c) => c.label === 'Value')).toBe(true)
    expect(set.rows.map((r) => r.cells['value:A'])).toEqual([expect.stringContaining('%'), expect.stringContaining('%')])
  })

  it('lets an override\'s mappings replace the panel\'s whole list, and colours the cell by the mapping', () => {
    const p = {
      kind: 'table', queries: [],
      fieldDefaults: { mappings: [{ type: 'value', options: { '0': { text: 'Zero', color: 'blue', index: 0 } } }] },
      overrides: [{ matcher: { kind: 'byName', value: 'Value #A' }, set: { mappings: [{ type: 'value', options: { '50': { text: 'Half', color: 'red', index: 0 } } }] } }],
    } as unknown as Panel
    const view = tableViewOf(p, result(frames))
    const a = view.rows.find((r) => r.labels?.pod === 'a' && r.numbers['value:A'] !== null)
    const b = view.rows.find((r) => r.labels?.pod === 'b' && r.numbers['value:A'] !== null)
    // the override's list is the only one for this column: 0 is not "Zero" there
    expect(a?.cells['value:A']).toBe('0')
    expect(b?.cells['value:A']).toBe('Half')
    expect(b?.tokens['value:A']).toBeDefined()
    // another column keeps the panel's list
    expect(view.rows.find((r) => r.labels?.pod === 'a' && r.numbers['value:B'] !== null)?.cells['value:B']).toBe('3')
    const zero = tableViewOf({ ...p, overrides: [] } as unknown as Panel, result(frames))
    expect(zero.rows.find((r) => r.labels?.pod === 'a' && r.numbers['value:A'] !== null)?.cells['value:A']).toBe('Zero')
    expect(zero.rows.find((r) => r.labels?.pod === 'a' && r.numbers['value:A'] !== null)?.tokens['value:A']).toBeDefined()
  })

  it('maps a series table\'s value by the last override that matches, not the first one its column name meets', () => {
    const zero = [{ type: 'value', options: { '0': { text: 'Zero', color: 'blue', index: 0 } } }]
    const down = [{ type: 'value', options: { '0': { text: 'Down', color: 'red', index: 0 } } }]
    const p = base([
      { matcher: { kind: 'byName', value: 'Value #A' }, set: { mappings: zero } },
      { matcher: { kind: 'byName', value: 'A-a' }, set: { mappings: down } },
    ])
    const view = tableViewOf(p, result(frames))
    expect(view.rows.find((r) => r.labels?.pod === 'a' && r.numbers['value:A'] !== null)?.cells['value:A']).toBe('Down')
  })

  it('colours a number column of a transformed table by its override\'s mapping', () => {
    const mappings = [{ type: 'value', options: { '0': { text: 'Down', color: 'red', index: 0 } } }]
    const p = base([{ matcher: { kind: 'byName', value: 'Used' }, set: { mappings } }])
    const view = tableViewOf(p, { frames: [], moreSeries: 0, logs: [], logsTruncated: false, tables: [{ fields: [{ name: 'Used', type: 'number', values: [0, 5] }] }] } as never)
    const col = view.columns.find((c) => c.label === 'Used')
    expect(col).toBeDefined()
    const key = (col as { key: string }).key
    expect(view.rows[0].cells[key]).toBe('Down')
    expect(view.rows[0].tokens[key]).toBeDefined()
    expect(view.rows[1].cells[key]).not.toBe('Down')
  })

  it('shows the text and colour of an override\'s value mapping on a number cell, and leaves other cells alone', () => {
    const mappings = [{ type: 'value', options: { '0': { text: 'Down', color: 'red', index: 0 } } }]
    const set = tableViewOf(base([{ matcher: { kind: 'byName', value: 'Value #A' }, set: { mappings } }]), result(frames))
    const down = set.rows.find((r) => r.labels?.pod === 'a' && r.numbers['value:A'] !== null)
    const up = set.rows.find((r) => r.labels?.pod === 'b' && r.numbers['value:A'] !== null)
    expect(down?.cells['value:A']).toBe('Down')
    expect(down?.tokens['value:A']).toBeDefined()
    expect(up?.cells['value:A']).not.toBe('Down')
    // the number stays a number for sorting
    expect(down?.numbers['value:A']).toBe(0)
  })
})
