import { describe, expect, it } from 'vitest'

import { findLines, stepMatch } from '../panels/logLines'

describe('find in lines', () => {
  const lines = [{ line: 'Alpha one' }, { line: '\x1b[31mbeta\x1b[0m' }, { line: 'ALPHA two' }, { line: 'gamma' }]

  it('matches in any case, leaves colour codes out and finds nothing for an empty text', () => {
    expect(findLines(lines, 'alpha')).toEqual([0, 2])
    expect(findLines(lines, 'beta')).toEqual([1])
    expect(findLines(lines, '[31m')).toEqual([])
    expect(findLines(lines, '  ')).toEqual([])
  })

  it('steps to the next and previous match, wrapping round the ends', () => {
    const m = [1, 4, 7]
    expect(stepMatch(m, null, 1)).toBe(1)
    expect(stepMatch(m, null, -1)).toBe(7)
    expect(stepMatch(m, 1, 1)).toBe(4)
    expect(stepMatch(m, 7, 1)).toBe(1)
    expect(stepMatch(m, 4, -1)).toBe(1)
    expect(stepMatch(m, 1, -1)).toBe(7)
    expect(stepMatch(m, 5, 1)).toBe(7)
    expect(stepMatch([], 2, 1)).toBeNull()
  })
})
