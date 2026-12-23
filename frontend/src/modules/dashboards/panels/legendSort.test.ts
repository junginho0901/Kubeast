import { describe, expect, it } from 'vitest'

import { ariaSortOf, initialSort, nextSort, sortedRows, type LegendSort } from './legendSort'

describe('the three states of a legend head', () => {
  it('goes descending, ascending, none, and starts again on another head', () => {
    const a = nextSort(null, 0)
    expect(a).toEqual({ key: 0, desc: true })
    const b = nextSort(a, 0)
    expect(b).toEqual({ key: 0, desc: false })
    expect(nextSort(b, 0)).toBeNull()
    expect(nextSort(b, 1)).toEqual({ key: 1, desc: true })
    expect(nextSort(b, 'name')).toEqual({ key: 'name', desc: true })
  })

  it('says its state to a screen reader on its own head only', () => {
    const s: LegendSort = { key: 1, desc: false }
    expect(ariaSortOf(s, 1)).toBe('ascending')
    expect(ariaSortOf({ key: 1, desc: true }, 1)).toBe('descending')
    expect(ariaSortOf(s, 0)).toBe('none')
    expect(ariaSortOf(null, 0)).toBe('none')
  })
})

describe('the order the options ask for', () => {
  const calcs = ['mean', 'lastNotNull', 'max', 'sum']

  it('finds the column by the name Grafana writes or by the calculation, case ignored', () => {
    expect(initialSort({ sortBy: 'Max', sortDesc: true }, calcs)).toEqual({ key: 2, desc: true })
    expect(initialSort({ sortBy: 'last *' }, calcs)).toEqual({ key: 1, desc: false })
    expect(initialSort({ sortBy: 'lastNotNull', sortDesc: false }, calcs)).toEqual({ key: 1, desc: false })
    expect(initialSort({ sortBy: 'Total', sortDesc: true }, calcs)).toEqual({ key: 3, desc: true })
  })

  it('keeps "Last" and "Last *" apart', () => {
    expect(initialSort({ sortBy: 'Last *' }, ['last', 'lastNotNull'])).toEqual({ key: 1, desc: false })
    expect(initialSort({ sortBy: 'Last' }, ['last', 'lastNotNull'])).toEqual({ key: 0, desc: false })
    expect(initialSort({ sortBy: 'Last' }, ['lastNotNull'])).toBeNull()
  })

  it('asks for no order with no name, a name no column has, or a name that is not text', () => {
    expect(initialSort(undefined, calcs)).toBeNull()
    expect(initialSort({ sortDesc: true }, calcs)).toBeNull()
    expect(initialSort({ sortBy: 'Min' }, calcs)).toBeNull()
    expect(initialSort({ sortBy: 3 }, calcs)).toBeNull()
  })
})

describe('the order of the rows', () => {
  const names = ['b', 'a10', 'a2', 'c']
  const values = [[3, 1], [1, null], [3, 2], [null, 5]]
  const rows = [0, 1, 2, 3]

  it('keeps the order of the answer with no sort', () => {
    expect(sortedRows(rows, names, values, null)).toEqual([0, 1, 2, 3])
  })

  it('sorts a value column descending then ascending, equal rows keeping their order, empty ones last', () => {
    expect(sortedRows(rows, names, values, { key: 0, desc: true })).toEqual([0, 2, 1, 3])
    expect(sortedRows(rows, names, values, { key: 0, desc: false })).toEqual([1, 0, 2, 3])
    expect(sortedRows(rows, names, values, { key: 1, desc: true })).toEqual([3, 2, 0, 1])
  })

  it('sorts the names with their numbers read as numbers', () => {
    expect(sortedRows(rows, names, values, { key: 'name', desc: false })).toEqual([2, 1, 0, 3])
    expect(sortedRows(rows, names, values, { key: 'name', desc: true })).toEqual([3, 0, 1, 2])
  })

  it('puts a value that is not a number last, as no value', () => {
    const v = [[5], [NaN], [3], [7], [1]]
    const five = [0, 1, 2, 3, 4]
    expect(sortedRows(five, ['a', 'b', 'c', 'd', 'e'], v, { key: 0, desc: true })).toEqual([3, 0, 2, 4, 1])
    expect(sortedRows(five, ['a', 'b', 'c', 'd', 'e'], v, { key: 0, desc: false })).toEqual([4, 2, 0, 3, 1])
  })

  it('sorts only the rows it is given', () => {
    expect(sortedRows([3, 1], names, values, { key: 0, desc: true })).toEqual([1, 3])
  })
})
