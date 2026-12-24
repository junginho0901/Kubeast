import { describe, expect, it } from 'vitest'
import { changePoint, compareRanges, MAX_LABEL_VALUES } from './compare'
import type { AnalysisSeries } from './types'

const s = (name: string, values: (number | null)[]): AnalysisSeries => ({ name, times: values.map((_, i) => i * 60), values })

describe('changePoint', () => {
  it('finds the step', () => {
    expect(changePoint([1, 1, 1, 1, 9, 9, 9, 9, 9, 9])).toBe(4)
  })
  it('gives nothing for a short or empty series', () => {
    expect(changePoint([1, 2, 3])).toBeNull()
    expect(changePoint(Array(12).fill(null))).toBeNull()
    expect(changePoint(Array(12).fill(3))).toBeNull()
  })
})

describe('compareRanges', () => {
  it('names the series that moved the level, with shares and the change time', () => {
    const now = [s('a', [1, 1, 1, 1, 1, 1, 1, 1]), s('b', [1, 1, 1, 1, 9, 9, 9, 9]), s('c', [2, 2, 2, 2, 2, 2, 2, 2])]
    const before = [s('a', [1, 1, 1, 1, 1, 1, 1, 1]), s('b', [1, 1, 1, 1, 1, 1, 1, 1]), s('c', [2, 2, 2, 2, 2, 2, 2, 2])]
    const r = compareRanges(now, before)
    expect(r.top.map((t) => t.series)).toEqual(['b'])
    expect(r.top[0].share).toBe(1)
    expect(r.delta).toBeCloseTo(4)
    expect(r.ratio).toBeCloseTo(2)
    expect(r.changeAt).toBe(4)
  })

  it('counts a series that appeared or went away', () => {
    const r = compareRanges([s('new', [4, 4, 4, 4, 4, 4, 4, 4])], [s('old', [4, 4, 4, 4, 4, 4, 4, 4])])
    expect(r.top.map((t) => t.series).sort()).toEqual(['new', 'old'])
    expect(r.delta).toBe(0)
  })

  it('leaves a grouping of too many values alone', () => {
    const many = Array.from({ length: MAX_LABEL_VALUES + 1 }, (_, i) => s(`p${i}`, [1, 2, 3]))
    const r = compareRanges(many, [])
    expect(r.skipped).toBe('high_cardinality')
    expect(r.top).toEqual([])
  })
})
