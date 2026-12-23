import { beforeEach, describe, expect, it } from 'vitest'
import { clearTimings, recordTiming, subscribeTimings, timingStats } from './graphTimings'

beforeEach(clearTimings)

describe('graph timings', () => {
  it('counts, averages and finds the least and most of each kind apart', () => {
    for (const ms of [10, 30, 20]) recordTiming('layout', ms, { nodes: 5, edges: 4 })
    recordTiming('read', 100, { nodes: 5, edges: 4 })
    expect(timingStats('layout')).toMatchObject({ count: 3, mean: 20, min: 10, max: 30 })
    expect(timingStats('read').count).toBe(1)
    expect(timingStats('draw').count).toBe(0)
  })

  it('keeps the last 100 and lists the latest 20 first, with whether the layout came from memory', () => {
    for (let i = 0; i < 130; i++) recordTiming('layout', i, { nodes: i, edges: 0, cached: i === 129 })
    const s = timingStats('layout')
    expect(s.count).toBe(100)
    expect(s.min).toBe(30)
    expect(s.recent).toHaveLength(20)
    expect(s.recent[0]).toMatchObject({ ms: 129, nodes: 129, cached: true })
    expect(s.recent[19].ms).toBe(110)
  })

  it('tells a listener on each run until it leaves', () => {
    let n = 0
    const off = subscribeTimings(() => { n++ })
    recordTiming('draw', 1, { nodes: 1, edges: 0 })
    off()
    recordTiming('draw', 1, { nodes: 1, edges: 0 })
    expect(n).toBe(1)
  })
})
