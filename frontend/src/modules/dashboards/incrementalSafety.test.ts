import { beforeEach, describe, expect, it } from 'vitest'

import { resetSessionState } from '@/services/auth'
import {
  HELD_POINTS_MAX, clearHeldReads, dependsOnRange, heldPointCount, overlapOf, readRangeIncrementally,
  type RangeAnswer, type RangeAsk,
} from './incremental'

// What the incremental refresh must not do: hold a read bigger than its bound (K1), put a tail onto an answer whose
// meaning moves with the range (K2), carry one person's series to the next sign-in (K3), reorder series (G3), re-ask too
// little of a short range (G4) and join answers held to other namespaces (G5).

const NOW = 1_764_000_000
const STEP = 60
const ask = (end: number, over: Partial<RangeAsk> = {}): RangeAsk => ({ cluster: 'c1', expr: 'up', step: STEP, start: end - 3600, end, ...over })

function answerOf(a: RangeAsk, from: number, pods: string[], extra: Partial<RangeAnswer> = {}): RangeAnswer {
  return {
    available: true,
    more: 0,
    results: pods.map((pod, i) => ({ metric: { pod }, points: Array.from({ length: Math.floor((a.end - from) / a.step) + 1 }, (_, k) => ({ t: from + k * a.step, v: i })) })),
    ...extra,
  }
}

beforeEach(clearHeldReads)

describe('K1: the bound holds for one read too', () => {
  it('holds none of a read of 200 series for 7 days at 60 s (about 2 million points)', async () => {
    const week = 7 * 86400
    const a = ask(NOW, { start: NOW - week })
    const pods = Array.from({ length: 200 }, (_, i) => `p${i}`)
    const first = await readRangeIncrementally(a, (from) => Promise.resolve(answerOf(a, from, pods)))
    expect(first.answer.results).toHaveLength(200)
    expect(heldPointCount()).toBe(0)
    // so the next read is whole again, and the bound still holds with other reads held
    const b = ask(NOW + 60, { start: NOW + 60 - week })
    expect((await readRangeIncrementally(b, (from) => Promise.resolve(answerOf(b, from, pods)))).incremental).toBe(false)
    const small = ask(NOW, { expr: 'small' })
    await readRangeIncrementally(small, (from) => Promise.resolve(answerOf(small, from, ['a'])))
    expect(heldPointCount()).toBeGreaterThan(0)
    expect(heldPointCount()).toBeLessThanOrEqual(HELD_POINTS_MAX)
  })
})

describe('K2: a query whose answer moves with the range is read whole', () => {
  it('knows @ start() and @ end() in any spacing, and nothing else', () => {
    for (const e of ['up @ end()', 'up @end()', 'sum(rate(x[5m] @ start( )))', 'up @ \n end ()']) expect(dependsOnRange(e)).toBe(true)
    for (const e of ['up', 'up @ 1764000000', 'rate(x[5m] offset 1h)', 'max_over_time(rate(x[1m])[1h:5m] offset 10m)', 'time() - end_time']) expect(dependsOnRange(e)).toBe(false)
  })

  it('reads `up @ end()` whole every time, and holds nothing of it', async () => {
    const a = ask(NOW, { expr: 'up @ end()' })
    await readRangeIncrementally(a, (from) => Promise.resolve(answerOf(a, from, ['a'])))
    const b = ask(NOW + 300, { expr: 'up @ end()' })
    const asked: number[] = []
    const read = await readRangeIncrementally(b, (from) => {
      asked.push(from)
      return Promise.resolve(answerOf(b, from, ['a']))
    })
    expect(read.incremental).toBe(false)
    expect(asked).toEqual([b.start])
    expect(heldPointCount()).toBe(0)
  })

  it('still reads the end alone for an offset query and a subquery', async () => {
    for (const expr of ['rate(x[5m] offset 1h)', 'max_over_time(rate(x[1m])[1h:5m])']) {
      clearHeldReads()
      const a = ask(NOW, { expr })
      await readRangeIncrementally(a, (from) => Promise.resolve(answerOf(a, from, ['a'])))
      const b = ask(NOW + 300, { expr })
      expect((await readRangeIncrementally(b, (from) => Promise.resolve(answerOf(b, from, ['a'])))).incremental).toBe(true)
    }
  })
})

describe('K3: nothing one person read reaches the next sign-in', () => {
  it('forgets everything held when the session changes (a sign-out, or another person signing in)', async () => {
    const a = ask(NOW)
    await readRangeIncrementally(a, (from) => Promise.resolve(answerOf(a, from, ['team-a-pod'])))
    expect(heldPointCount()).toBeGreaterThan(0)
    resetSessionState()
    expect(heldPointCount()).toBe(0)
    // the next person asking the same query at the same step reads whole, and holds none of the first person's series
    const b = ask(NOW + 60)
    const asked: number[] = []
    const read = await readRangeIncrementally(b, (from) => {
      asked.push(from)
      return Promise.resolve(answerOf(b, from, ['team-b-pod']))
    })
    expect(read.incremental).toBe(false)
    expect(asked).toEqual([b.start])
    expect(read.answer.results?.map((r) => r.metric?.pod)).toEqual(['team-b-pod'])
  })
})

describe('G3: the series keep the store\'s order', () => {
  it('puts a series that began after the first read in its place by labels', async () => {
    const a = ask(NOW)
    await readRangeIncrementally(a, (from) => Promise.resolve(answerOf(a, from, ['a', 'c'])))
    const b = ask(NOW + 60)
    const read = await readRangeIncrementally(b, (from) => Promise.resolve(answerOf(b, from, ['a', 'b', 'c'])))
    expect(read.incremental).toBe(true)
    expect(read.answer.results?.map((r) => r.metric?.pod)).toEqual(['a', 'b', 'c'])
  })
})

describe('G4: a short range re-asks half of itself', () => {
  it('takes half of a range under 20 minutes, 10 minutes of a longer one, and never under two steps', () => {
    expect(overlapOf(0, 300, STEP)).toBe(150)
    expect(overlapOf(0, 1200, STEP)).toBe(600)
    expect(overlapOf(0, 7200, STEP)).toBe(600)
    expect(overlapOf(0, 60, STEP)).toBe(2 * STEP)
  })
})

describe('G5: held series are used only with the namespaces they were read for', () => {
  it('reads whole when the pool now names other namespaces', async () => {
    const a = ask(NOW)
    await readRangeIncrementally(a, (from) => Promise.resolve(answerOf(a, from, ['x'], { namespaces: ['prod', 'dev'] })))
    const same = ask(NOW + 60)
    // the same namespaces, listed in another order, are the same grant
    expect((await readRangeIncrementally(same, (from) => Promise.resolve(answerOf(same, from, ['x'], { namespaces: ['dev', 'prod'] })))).incremental).toBe(true)
    const narrowed = ask(NOW + 120)
    const asked: number[] = []
    const read = await readRangeIncrementally(narrowed, (from) => {
      asked.push(from)
      return Promise.resolve(answerOf(narrowed, from, ['y'], { namespaces: ['dev'] }))
    })
    expect(read.incremental).toBe(false)
    expect(asked.at(-1)).toBe(narrowed.start)
    expect(read.answer.results?.map((r) => r.metric?.pod)).toEqual(['y'])
  })
})
