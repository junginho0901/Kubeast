import { describe, expect, it } from 'vitest'
import { drawnRun } from '../explore/resultEmpty'
import type { PanelResult } from '../panels/common'
import { drawnOf, factsOf } from './facts'

const run = (frames: unknown[]) =>
  drawnRun({ expr: 'q' }, { loading: false, refreshing: false, result: { frames, logs: [] } as unknown as PanelResult }, 'q')

describe('the lowest and highest value drawn', () => {
  it('goes beside the counts of what Explore drew, gaps, NaN and Inf left out', () => {
    const drawn = run([{ values: [null, -4, NaN] }, { values: [Infinity, 3e9] }])
    expect(drawn).toEqual({ series: 2, min: -4, max: 3e9 })
    expect(factsOf({ drawn }).drawn).toEqual(drawn)
  })

  it('is one number twice for one point, and left out where nothing is a number', () => {
    expect(run([{ values: [0.5] }])).toEqual({ series: 1, min: 0.5, max: 0.5 })
    expect(run([{ values: [Infinity], text: ['x'] }])).toEqual({ series: 1 })
  })

  it('takes a great many series', () => {
    const frames = Array.from({ length: 20000 }, (_, i) => ({ values: Array.from({ length: 20 }, () => i) }))
    expect(run(frames)).toEqual({ series: 20000, min: 0, max: 19999 })
  })

  it('says nothing without a count', () => {
    expect(drawnOf({ min: 1, max: 2 })).toBeUndefined()
    expect(drawnOf({ series: 1, min: 1 })).toEqual({ series: 1 })
  })
})
