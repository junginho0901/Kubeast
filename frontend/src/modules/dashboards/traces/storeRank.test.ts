import { describe, expect, it } from 'vitest'

import { canCompare, mayRead, rankAfter, rankFor, type StoreRank } from './storeRank'
import { storePlace } from './waterfall'

const reading = (spanId: string): StoreRank => ({ state: 'reading', spanId })

describe('the span pane\'s comparison with the store (SZ-G6)', () => {
  it('shows nothing of a read that belongs to another span (the pane resets when a span changes)', () => {
    const held: StoreRank = { state: 'done', low: 50, high: 90, spanId: 'A' }
    expect(rankFor(held, 'A')).toEqual(held)
    expect(rankFor(held, 'B')).toEqual({ state: 'idle' })
    expect(rankFor(null, 'A')).toEqual({ state: 'idle' })
  })
  it('keeps an answer only for the span whose read is still under way', () => {
    const done = { state: 'done', low: 50, high: 90 } as const
    expect(rankAfter(reading('A'), 'A', done)).toEqual({ ...done, spanId: 'A' })
    // the person moved to B: A's answer neither replaces B's state nor shows there
    const heldB = reading('B')
    expect(rankAfter(heldB, 'A', done)).toBe(heldB)
    expect(rankAfter(null, 'A', done)).toBeNull()
  })
  it('ignores a second press while that span reads', () => {
    expect(mayRead(reading('A'), 'A')).toBe(false)
    expect(mayRead(reading('A'), 'B')).toBe(true)
    expect(mayRead(null, 'A')).toBe(true)
    expect(mayRead({ state: 'done', low: 1, high: 2, spanId: 'A' }, 'A')).toBe(true)
  })
  it('offers no comparison for a trace read from a file or a read whose path is not known', () => {
    expect(canCompare(true, undefined)).toBe(false)
    expect(canCompare(false, null)).toBe(false)
    expect(canCompare(false, undefined)).toBe(true)
    expect(canCompare(false, { namespace: 'web' })).toBe(true)
  })
  it('finds the quantile label by its value, whatever its name', () => {
    const s = (label: string, p: string, v: number) => ({ metric: { [label]: p, other: 'x' }, points: [{ t: 1, v }] })
    expect(storePlace(120, { series: [s('p', '0.5', 0.05), s('quantile', '0.9', 0.2)] })).toEqual({ low: 50, high: 90 })
    expect(storePlace(120, { series: [s('__p__', '.5', 0.05), s('x', '0.99', 0.9)] })).toEqual({ low: 50, high: 99 })
  })
})
