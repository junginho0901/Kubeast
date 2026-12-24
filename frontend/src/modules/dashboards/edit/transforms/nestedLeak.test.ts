import { describe, expect, it } from 'vitest'

import { runTransforms } from '../../transforms'
import { visibleFields } from '../../transforms/nested'
import type { Table } from '../../transforms/types'
import { fieldNames, inputOf, organizedOrder } from './transformEdit'

const data: Table = {
  fields: [
    { name: 'pod', type: 'string', values: ['a', 'b', 'a'] },
    { name: 'cpu', type: 'number', values: [1, 2, 3] },
  ],
}
const group = { id: 'groupToNestedTable', options: { fields: { pod: { operation: 'groupby' }, cpu: { operation: 'aggregate', aggregations: ['sum'] } } } }

describe('the field that carries nested rows stays out of what a person edits', () => {
  it('is not in the field list the next step\'s form is given', () => {
    const run = runTransforms([data], [group, { id: 'organize', options: {} }])
    expect(run.tables[0].fields).toHaveLength(3)
    const names = fieldNames(inputOf(run, 1))
    expect(names).toEqual(['pod', 'cpu (sum)'])
    expect(visibleFields(run.tables[0]).map((f) => f.name)).toEqual(['pod', 'cpu (sum)'])
  })

  it('leaves it out of the options an Organize move writes, so the saved panel has no such name', () => {
    const run = runTransforms([data], [group, { id: 'organize', options: {} }])
    const fields = fieldNames(inputOf(run, 1))
    // what OrganizeForm writes on one press of "up": the whole order
    const order = organizedOrder(fields, {})
    const indexByName = Object.fromEntries(order.map((x, i) => [x, i]))
    const json = JSON.stringify({ id: 'organize', options: { indexByName } })
    expect(json).not.toContain('\\u0000')
    expect(json).not.toContain('nested')
    expect(Object.keys(indexByName)).toEqual(['pod', 'cpu (sum)'])
  })

  it('keeps its mark when a step renames it, and a step\'s rename of any name does not make it a column', () => {
    const run = runTransforms([data], [group, { id: 'organize', options: { renameByName: { 'nested rows': 'x' } } }])
    const carrier = run.tables[0].fields.find((f) => f.type === 'other')
    expect(carrier?.displayName).toBe('x')
    expect(visibleFields(run.tables[0]).map((f) => f.name)).toEqual(['pod', 'cpu (sum)'])
  })
})
