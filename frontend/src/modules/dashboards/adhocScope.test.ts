import { describe, expect, it } from 'vitest'

import { ADHOC_EXCLUDE_KEY, adhocExcluded, adhocFor, adhocReaches } from './adhoc'
import { variablesNamedBy } from './variables'

const f = [{ key: 'pod', operator: '=', value: 'a' }]

describe('which panels the ad hoc filters reach', () => {
  it('leaves a panel out when the dashboard or the viewer says so', () => {
    const plain = { queries: [{ store: 'prometheus' }] }
    const left = { ext: { [ADHOC_EXCLUDE_KEY]: true }, queries: [{ store: 'prometheus' }] }
    expect(adhocExcluded(plain as never)).toBe(false)
    expect(adhocExcluded(left)).toBe(true)
    expect(adhocFor(plain, f, false)).toBe(f)
    expect(adhocFor(left, f, false)).toEqual([])
    expect(adhocFor(plain, f, true)).toEqual([])
    expect(adhocFor(plain, undefined, false)).toBeUndefined()
    expect(adhocExcluded({ ext: { [ADHOC_EXCLUDE_KEY]: 'true' } })).toBe(false)
  })

  it('reaches a panel with a shown query on a store the filters are written into', () => {
    expect(adhocReaches({ queries: [{}] })).toBe(true)
    expect(adhocReaches({ queries: [{ store: 'loki' }] })).toBe(true)
    expect(adhocReaches({ queries: [{ store: 'tempo' }, { store: 'victorialogs' }] })).toBe(false)
    expect(adhocReaches({ queries: [{ store: 'prometheus', hide: true }] })).toBe(false)
    expect(adhocReaches({})).toBe(false)
  })
})

describe('the variables one panel names', () => {
  it('finds $name, ${name} and [[name]] and not a longer name', () => {
    const panel = { title: 'x $ns', queries: [{ expr: 'up{pod="${pod}"} + [[env]]' }, { expr: 'sum($pods)' }] }
    expect(variablesNamedBy(panel, ['ns', 'pod', 'pods', 'env', 'other'])).toEqual(['ns', 'pod', 'pods', 'env'])
    expect(variablesNamedBy({ title: '$pods' }, ['pod', 'pods'])).toEqual(['pods'])
    expect(variablesNamedBy({}, [])).toEqual([])
  })
})
