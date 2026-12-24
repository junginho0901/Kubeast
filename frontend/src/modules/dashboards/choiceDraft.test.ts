import { describe, expect, it } from 'vitest'

import { settle, tick } from './choiceDraft'
import { ALL } from './variables'

describe('a multi-value pick applies once, when the list closes', () => {
  it('ticks build one draft', () => {
    let d = tick(['a'], 'b', true)
    d = tick(d, 'c', true)
    d = tick(d, 'a', false)
    expect(d).toEqual(['b', 'c'])
    expect(settle(d, ['a'])).toEqual(['b', 'c'])
  })
  it('All stands alone and a value takes it off', () => {
    expect(tick(['a', 'b'], ALL, true)).toEqual([ALL])
    expect(tick([ALL], 'a', true)).toEqual(['a'])
  })
  it('hands on nothing when the pick is the value already or there was no tick', () => {
    expect(settle(['a', 'b'], ['b', 'a'])).toBeNull()
    expect(settle(null, ['a'])).toBeNull()
  })
  it('hands on nothing when a required variable would be left empty', () => {
    expect(settle([], ['a'], true)).toBeNull()
    expect(settle([], ['a'])).toEqual([])
  })
})
