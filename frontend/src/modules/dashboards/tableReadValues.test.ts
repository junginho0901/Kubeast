import { describe, expect, it } from 'vitest'

import type { Panel } from './model'
import { tableOfTables } from './panels/table'
import { runTransforms } from './transforms'
import { ABSENT, pointValues, ROW_LIMIT, type Table } from './transforms/types'

// tableReads.test.ts counts the places that read a column's values; here the values four of them give: a row that is no
// point of its series (marked, here with a value in it so that reading it shows) is left out or stays empty.

const column = (name: string, values: number[], absent: number[]) => {
  ABSENT.set(values, new Set(absent))
  return { name, type: 'number' as const, step: 60, values }
}
const table = (): Table => ({ refId: 'A', fields: [
  { name: 'host', type: 'string', values: ['a', 'b', 'c'] },
  { name: 'code', type: 'string', values: ['x', 'x', 'x'] },
  column('v', [1, 1000, 3], [1]),
] })
const run = (id: string, options: Record<string, unknown>, t = table()) => runTransforms([t], [{ id, options }]).tables[0]

describe('a row that is no point of its series', () => {
  it('is an empty cell of Grouping to matrix', () => {
    const out = run('groupingToMatrix', { rowField: 'host', columnField: 'code', valueField: 'v', emptyValue: 'null' })
    expect(out.fields[1].values).toEqual([1, null, 3])
  })

  it('is an empty field of Rows to fields', () => {
    // the transformation takes two columns: the name and the value
    const [host, , v] = table().fields
    expect(run('rowsToFields', {}, { refId: 'A', fields: [host, v] }).fields.map((f) => f.values[0])).toEqual([1, null, 3])
  })

  it('stays marked through the cut at the row limit', () => {
    const n = ROW_LIMIT + 1
    const long: Table = { refId: 'A', fields: [column('v', Array.from({ length: n }, (_, i) => (i === 0 ? 1000 : 1)), [0])] }
    const out = run('organize', {}, long).fields[0]
    expect([out.values.length, pointValues(out).length]).toEqual([ROW_LIMIT, ROW_LIMIT - 1])
  })

  it('is outside the range a column\'s bar is measured over', () => {
    const { rows } = tableOfTables([table()], { kind: 'table' } as Panel)
    expect([rows[0].shares['field:v'], rows[2].shares['field:v']]).toEqual([1 / 3, 1])
  })
})
