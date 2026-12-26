import { describe, expect, it } from 'vitest'

import { compareFromOf, compareIdsOf, withCompare, withoutCompare } from './compareParam'

describe('compare address', () => {
  it('reads exactly two different valid IDs', () => {
    expect(compareIdsOf('?compare=AB12,cd34')).toEqual(['ab12', 'cd34'])
    expect(compareIdsOf('?compare=ab12')).toBeNull()
    expect(compareIdsOf('?compare=ab12,ab12')).toBeNull()
    expect(compareIdsOf('?compare=ab12,zz')).toBeNull()
    expect(compareIdsOf('?compare=a1,b2,c3')).toBeNull()
    expect(compareIdsOf('')).toBeNull()
  })

  it('sets and removes the parameter and keeps the others', () => {
    const s = withCompare('?x=1&trace=ff', 'a1', 'b2')
    expect(new URLSearchParams(s).get('x')).toBe('1')
    expect(compareIdsOf(s)).toEqual(['a1', 'b2'])
    expect(withoutCompare('?compare=a1,b2')).toBe('')
    expect(withoutCompare(s)).toBe('?x=1&trace=ff')
  })
})

describe('where each compared trace is read', () => {
  it('keeps the cluster and store of each row, and none for the selected cluster\'s default store', () => {
    const s = withCompare('?x=1', 'a1', 'b2', [{ cluster: 'c2', source: 'second' }, undefined])
    expect(compareFromOf(s)).toEqual([{ cluster: 'c2', source: 'second' }, {}])
    expect(compareFromOf(withCompare(s, 'a1', 'b2'))).toEqual([{}, {}])
    expect(withoutCompare(s)).toBe('?x=1')
  })
})
