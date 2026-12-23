import { describe, expect, it } from 'vitest'

import { runTransforms } from './index'
import type { Table } from './types'

const table = (fields: Table['fields'], refId = 'A'): Table => ({ refId, fields })
const numbers = table([{ name: 'v', type: 'number', values: [1, 2, 3, 4, 5] }])
const filter = (id: string) => [{ id: 'filterByValue', options: { type: 'include', match: 'any', filters: [{ fieldName: 'v', config: { id, options: { from: 2, to: 4 } } }] } }]

describe('a step that cannot be carried out', () => {
  it('filters between with both ends left out, as Grafana 13.4.0 does: 2 to 4 of 1..5 is 3', () => {
    expect(runTransforms([numbers], filter('between')).tables[0].fields[0].values).toEqual([3])
  })

  it('leaves the table and says so for a condition it does not know', () => {
    const run = runTransforms([numbers], filter('nope'))
    expect(run.notRun).toEqual(['filterByValue'])
    expect(run.tables).toEqual([numbers])
  })

  it('says a join is not run when a table has no key field', () => {
    const a = table([{ name: 'k', type: 'string', values: ['x'] }, { name: 'a', type: 'number', values: [1] }])
    const b = table([{ name: 'b', type: 'number', values: [2] }], 'B')
    expect(runTransforms([a, b], [{ id: 'joinByField', options: { byField: 'k' } }]).notRun).toEqual(['joinByField'])
  })
})
