import { describe, expect, it } from 'vitest'

import { BACK, isOwnUnit, openedGroup, unitRows } from './pickerRows'
import { searchUnits, UNIT_CATEGORIES, UNITS, unitsUsed } from './units'

const rows = (more: Partial<Parameters<typeof unitRows>[0]>) => unitRows({ query: '', group: '', reason: 'why', used: [], back: 'Back', ...more })

describe('the rows of the unit list', () => {
  it('are the suggested unit, the units in use and a row a group when nothing is typed', () => {
    const got = rows({ auto: 'bytes', used: ['bytes', 'ms', 'widgets'] })
    expect(got.slice(0, 2).map((r) => [r.value, r.group])).toEqual([['bytes', 'auto'], ['ms', 'used']])
    expect(got.slice(2).map((r) => r.label)).toEqual(UNIT_CATEGORIES)
    expect(UNIT_CATEGORIES).toHaveLength(25)
  })

  it('open a group and go back', () => {
    const group = rows({}).find((r) => r.label === 'Currency')!
    expect(openedGroup(group.value)).toBe('Currency')
    const inside = rows({ group: 'Currency' })
    expect(inside[0].value).toBe(BACK)
    expect(openedGroup(inside[0].value)).toBe('')
    expect(inside.slice(1).map((r) => r.value)).toEqual(UNITS.filter((u) => u.category === 'Currency').map((u) => u.id))
    expect(openedGroup('bytes')).toBeNull()
  })

  it('search every unit, the one typed exactly first', () => {
    expect(rows({ query: 'W', group: 'Currency' })[0].value).toBe('watt')
    expect(searchUnits('$')[0].id).toBe('currencyUSD')
    expect(searchUnits('hash rate').map((u) => u.id)).toEqual(UNITS.filter((u) => u.category === 'Hash rate').map((u) => u.id))
  })

  it('take a unit written by hand', () => {
    for (const text of ['time:HH:mm', 'currency:Gems', 'si:mF', 'widgets']) expect(isOwnUnit(text), text).toBe(true)
    for (const text of ['bytes', 'time']) expect(isOwnUnit(text), text).toBe(false)
  })

  it('lists the units a dashboard writes once each', () => {
    expect(unitsUsed({ a: { fieldDefaults: { unit: 's' }, overrides: [{ set: { unit: 'ms' } }, { set: {} }] }, b: { fieldDefaults: { unit: 's' } } })).toEqual(['s', 'ms'])
    expect(unitsUsed(undefined)).toEqual([])
  })
})
