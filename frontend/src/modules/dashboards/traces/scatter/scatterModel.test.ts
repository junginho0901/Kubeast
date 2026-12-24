import { describe, expect, it } from 'vitest'

import type { TraceRow } from '../traceSearch'
import { scatterOf, togglePick } from './scatterModel'

const row = (traceId: string, startMs: number, durationMs: number, error = false): TraceRow => ({ traceId, startMs, service: 's', name: 'n', durationMs, matched: 1, errors: error ? 1 : 0, ...(error ? { error: true as const } : {}) })

describe('scatterOf', () => {
  it('places points on 0..1 and keeps the error flag', () => {
    const s = scatterOf([row('a', 1000, 10), row('b', 3000, 40, true), row('c', 2000, 20)])
    expect(s.total).toBe(3)
    expect(s.shown).toBe(3)
    expect(s.points.map((p) => [p.traceId, p.x, p.y, p.error])).toEqual([['a', 0, 0.25, false], ['b', 1, 1, true], ['c', 0.5, 0.5, false]])
  })

  it('thins to the failed and the slowest, and says how many of how many', () => {
    const rows = Array.from({ length: 10 }, (_, i) => row(`t${i}`, i * 10, i + 1, i === 0))
    const s = scatterOf(rows, 4)
    expect([s.shown, s.total]).toEqual([4, 10])
    expect(s.points.map((p) => p.traceId).sort()).toEqual(['t0', 't7', 't8', 't9'])
  })

  it('leaves out a trace with no time and centres a single one', () => {
    const s = scatterOf([row('a', NaN, 5), row('b', 7, 5)])
    expect([s.total, s.points[0].x]).toEqual([1, 0.5])
    expect(scatterOf([])).toMatchObject({ total: 0, shown: 0, maxDurationMs: 0 })
  })
})

describe('togglePick', () => {
  it('keeps the last two and lifts a picked one', () => {
    expect(togglePick([], 'a')).toEqual(['a'])
    expect(togglePick(['a', 'b'], 'c')).toEqual(['b', 'c'])
    expect(togglePick(['a', 'b'], 'a')).toEqual(['b'])
  })
})
