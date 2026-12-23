import { describe, expect, it } from 'vitest'

import { findBoxShown } from './table'
import { findOffered, findPlace } from './nodeGraph'

describe('the find box of a table', () => {
  it('is offered from ten rows', () => {
    expect(findBoxShown(9, '')).toBe(false)
    expect(findBoxShown(10, '')).toBe(true)
  })
  it('stays while it holds words, whatever the rows a new read left (the words keep narrowing)', () => {
    expect(findBoxShown(8, 'web')).toBe(true)
    expect(findBoxShown(0, ' web ')).toBe(true)
    expect(findBoxShown(8, '   ')).toBe(false)
  })
})

describe('the search box of a node graph', () => {
  it('is offered from eight boxes and stays while it holds words', () => {
    expect(findOffered(7, '')).toBe(false)
    expect(findOffered(8, '')).toBe(true)
    expect(findOffered(5, 'web')).toBe(true)
  })
  it('says no place until Enter moved to one, and none past the matches', () => {
    expect(findPlace(-1, 4)).toBeNull()
    expect(findPlace(0, 4)).toBe(1)
    expect(findPlace(3, 4)).toBe(4)
    // a new read left 3 matches while the search was at the 5th
    expect(findPlace(4, 3)).toBeNull()
    expect(findPlace(0, 0)).toBeNull()
  })
})
