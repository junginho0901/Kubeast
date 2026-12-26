import { beforeEach, describe, expect, it } from 'vitest'

import {
  HELD_POINTS_MAX, HELD_SERIES_MAX, OVERLAP_SECONDS, clearHeldReads, heldKey, heldPointCount, overlapOf, readRangeIncrementally, tailStart,
  type RangeAnswer, type RangeAsk,
} from './incremental'

// 5-1, the incremental refresh: a range query read before is held in the tab and the next read of it asks the store only
// for the end of the range. The store here is a function of time, so a merged answer can be held to what one whole read
// of the same range gives, and the points the store is asked for are counted (the samples the refresh costs it).

const NOW = 1_764_000_000
const STEP = 15
const align = (t: number) => t - (t % STEP)

// a store: three pods, a value that is a function of the time; `revised` changes what it says of the last two minutes
// (a late scrape) once it is set
function store(pods = ['web-1', 'web-2', 'web-3'], revisedFrom = Infinity) {
  const asked: { from: number; end: number }[] = []
  const range = async (ask: RangeAsk, from: number): Promise<RangeAnswer> => {
    asked.push({ from, end: ask.end })
    const results = pods.map((pod, i) => ({
      metric: { pod },
      points: Array.from({ length: Math.floor((ask.end - from) / ask.step) + 1 }, (_, k) => {
        const t = from + k * ask.step
        return { t, v: (t % 997) + i + (t >= revisedFrom ? 1000 : 0) }
      }),
    }))
    return { available: true, results, more: 0 }
  }
  return { asked, range }
}

const ask = (end: number, over: Partial<RangeAsk> = {}): RangeAsk => ({ cluster: 'c1', expr: 'sum by (pod) (up)', step: STEP, start: end - 3600, end, ...over })

beforeEach(clearHeldReads)

describe('which part of a range a refresh asks for', () => {
  const held = { start: align(NOW) - 3600, end: align(NOW) }

  it('asks only the end: from the overlap before the held end, on the step', () => {
    const next = ask(held.end + 30)
    const from = tailStart(held, next)
    expect(from).toBe(held.end - OVERLAP_SECONDS)
    expect(((from as number) - next.start) % STEP).toBe(0)
    expect(overlapOf(next.start, next.end, STEP)).toBe(OVERLAP_SECONDS)
  })

  it('reads the whole range when nothing is held, the range moved back, the held range does not touch it or the steps do not line up', () => {
    expect(tailStart(undefined, ask(held.end + 30))).toBeNull()
    expect(tailStart(held, ask(held.end - 300))).toBeNull()
    expect(tailStart(held, ask(held.end + 7200, { start: held.end + 3600 }))).toBeNull()
    expect(tailStart(held, ask(held.end + 30, { start: held.start + 7 }))).toBeNull()
    expect(tailStart(held, ask(held.end + 30, { start: held.start - STEP }))).toBeNull()
  })

  it('takes a shorter overlap on a short range and never one under two steps', () => {
    expect(overlapOf(0, 600, STEP)).toBe(300)
    expect(overlapOf(0, 60, STEP)).toBe(2 * STEP)
  })
})

describe('a refresh through the held range', () => {
  it('draws what one whole read of the range draws', async () => {
    const s = store()
    await readRangeIncrementally(ask(align(NOW)), (from) => s.range(ask(align(NOW)), from))
    const later = ask(align(NOW) + 60)
    const merged = await readRangeIncrementally(later, (from) => s.range(later, from))
    const whole = await store().range(later, later.start)
    expect(merged.incremental).toBe(true)
    expect(merged.answer.results).toEqual(whole.results)
  })

  it('takes the store\'s newer word on the end it asks again, and keeps what is older', async () => {
    const first = store()
    const a = ask(align(NOW))
    await readRangeIncrementally(a, (from) => first.range(a, from))
    const revisedFrom = align(NOW) - 120
    const second = store(['web-1', 'web-2', 'web-3'], revisedFrom)
    const b = ask(align(NOW) + 30)
    const merged = await readRangeIncrementally(b, (from) => second.range(b, from))
    const points = merged.answer.results?.[0].points ?? []
    expect(points.filter((p) => p.t >= revisedFrom).every((p) => p.v >= 1000)).toBe(true)
    // older than the overlap, the held points stand (the store was not asked for them)
    expect(points.filter((p) => p.t < b.end - OVERLAP_SECONDS).every((p) => p.v < 1000)).toBe(true)
    expect(points[0].t).toBe(b.start)
    expect(points.at(-1)?.t).toBe(b.end)
  })

  it('keeps a series that ended, adds one that began, and drops what slid out of the range', async () => {
    const a = ask(align(NOW))
    await readRangeIncrementally(a, (from) => store(['gone', 'stays']).range(a, from))
    const b = ask(a.end + 300)
    const merged = await readRangeIncrementally(b, (from) => store(['stays', 'new']).range(b, from))
    const byPod = Object.fromEntries((merged.answer.results ?? []).map((r) => [r.metric?.pod, r.points ?? []]))
    expect(Object.keys(byPod).sort()).toEqual(['gone', 'new', 'stays'])
    expect(byPod.gone.at(-1)?.t).toBeLessThan(a.end - OVERLAP_SECONDS)
    expect(byPod.new[0].t).toBeGreaterThanOrEqual(a.end - OVERLAP_SECONDS)
    expect(Math.min(...byPod.stays.map((p: { t: number }) => p.t))).toBe(b.start)
  })

  it('asks the store far fewer points for a refresh than for the whole range', async () => {
    const s = store()
    const a = ask(align(NOW))
    const open = await readRangeIncrementally(a, (from) => s.range(a, from))
    expect(open.incremental).toBe(false)
    expect(open.askedPoints).toBe(open.wholePoints)
    const b = ask(a.end + 30)
    const refresh = await readRangeIncrementally(b, (from) => s.range(b, from))
    expect(refresh.askedPoints / refresh.wholePoints).toBeLessThan(0.2)
  })
})

describe('what is held is never used for another question', () => {
  it('keeps two stores of one name apart: the same query of another source reads whole', async () => {
    const a = ask(align(NOW), { source: 'loki-a' })
    await readRangeIncrementally(a, (from) => store(['a-pod']).range(a, from))
    const b = ask(a.end + 30, { source: 'loki-b' })
    const read = await readRangeIncrementally(b, (from) => store(['b-pod']).range(b, from))
    expect(read.incremental).toBe(false)
    expect(read.answer.results?.map((r) => r.metric?.pod)).toEqual(['b-pod'])
    // the unset source and '' are the default store, and differ from a named one
    expect(heldKey(ask(1))).toBe(heldKey(ask(1, { source: '' })))
    expect(heldKey(ask(1))).not.toBe(heldKey(ask(1, { source: 'default-ish' })))
  })

  it('keeps another cluster, query or step apart', () => {
    const base = heldKey(ask(1))
    expect(heldKey(ask(1, { cluster: 'c2' }))).not.toBe(base)
    expect(heldKey(ask(1, { expr: 'up' }))).not.toBe(base)
    expect(heldKey(ask(1, { step: 30 }))).not.toBe(base)
    expect(heldKey(ask(999, { start: 5 }))).toBe(base)
  })

  it('does not hold a read the store cut at its series cap, and reads whole after it', async () => {
    const cut: RangeAnswer = { available: true, results: [{ metric: { pod: 'a' }, points: [{ t: align(NOW), v: 1 }] }], more: 12 }
    const a = ask(align(NOW))
    await readRangeIncrementally(a, async () => cut)
    expect(heldPointCount()).toBe(0)
    const b = ask(a.end + 30)
    expect((await readRangeIncrementally(b, (from) => store().range(b, from))).incremental).toBe(false)
  })

  it('reads whole again when the tail itself was cut, and holds the whole one', async () => {
    const s = store()
    const a = ask(align(NOW))
    await readRangeIncrementally(a, (from) => s.range(a, from))
    const b = ask(a.end + 30)
    let calls = 0
    const read = await readRangeIncrementally(b, async (from) => {
      calls++
      return calls === 1 ? { available: true, results: [], more: 5 } : s.range(b, from)
    })
    expect(calls).toBe(2)
    expect(read.incremental).toBe(false)
    expect(read.answer.results).toHaveLength(3)
  })

  it('holds what it had when the tail read fails, and the next read goes on from it', async () => {
    const s = store()
    const a = ask(align(NOW))
    await readRangeIncrementally(a, (from) => s.range(a, from))
    const b = ask(a.end + 30)
    await expect(readRangeIncrementally(b, async () => { throw new Error('store down') })).rejects.toThrow('store down')
    expect((await readRangeIncrementally(b, (from) => s.range(b, from))).incremental).toBe(true)
  })

  it('forgets on a sign-out', async () => {
    const s = store()
    const a = ask(align(NOW))
    await readRangeIncrementally(a, (from) => s.range(a, from))
    expect(heldPointCount()).toBeGreaterThan(0)
    clearHeldReads()
    expect(heldPointCount()).toBe(0)
  })
})

describe('what is held stays bounded', () => {
  it('drops the least recently read queries past the points budget', async () => {
    const wide = { step: 1, start: 0, end: 9_999 }
    for (let i = 0; i < 60; i++) {
      const a = { ...ask(0, wide), expr: `q${i}` }
      await readRangeIncrementally(a, (from) => store(['a', 'b', 'c', 'd']).range(a, from))
      expect(heldPointCount()).toBeLessThanOrEqual(HELD_POINTS_MAX)
    }
    expect(heldPointCount()).toBeGreaterThan(HELD_POINTS_MAX / 2)
  })

  it('does not hold more series than a panel draws', async () => {
    const pods = Array.from({ length: HELD_SERIES_MAX + 1 }, (_, i) => `p${i}`)
    const a = ask(align(NOW))
    await readRangeIncrementally(a, (from) => store(pods).range(a, from))
    expect(heldPointCount()).toBe(0)
  })
})

// 50 people, a dashboard of 20 panels, 1 hour, refreshed every 30 s: what the store is asked for, with the range held
// and without. A person's tab holds its own ranges, so each person starts from none (S5's first measure: the points a
// refresh asks for fall by 80 % or more).
describe('the S5 load measure', () => {
  it('asks the store 80 % fewer points a refresh, for 50 people, 20 panels, 1 hour, every 30 seconds', async () => {
    const panels = Array.from({ length: 20 }, (_, i) => `sum by (pod) (rate(m${i}[5m]))`)
    const s = store()
    let askedOnRefresh = 0
    let wholeOnRefresh = 0
    let opened = 0
    for (let person = 0; person < 50; person++) {
      clearHeldReads()
      for (let refresh = 0; refresh <= 10; refresh++) {
        const end = align(NOW) + refresh * 30
        for (const expr of panels) {
          const a = ask(end, { expr })
          const read = await readRangeIncrementally(a, (from) => s.range(a, from))
          if (refresh === 0) opened += read.askedPoints
          else {
            askedOnRefresh += read.askedPoints
            wholeOnRefresh += read.wholePoints
          }
          expect(read.incremental).toBe(refresh > 0)
        }
      }
    }
    const saved = 1 - askedOnRefresh / wholeOnRefresh
    expect(opened).toBe(50 * 20 * 241)
    expect(saved).toBeGreaterThanOrEqual(0.8)
  })
})

describe('the store\'s warnings through the held range', () => {
  const E = align(NOW)
  it('keeps its infos of the held part the same way, apart from the warnings', async () => {
    const s = store()
    const said: (Partial<RangeAnswer> | undefined)[] = [{ infos: ['note'], warnings: ['down'] }, undefined, { infos: ['more'] }]
    let n = 0
    const next = (a: RangeAsk) => async (from: number): Promise<RangeAnswer> => ({ ...(await s.range(a, from)), ...said[n++] })
    const read = async (end: number) => (await readRangeIncrementally(ask(end), next(ask(end)))).answer
    await read(E)
    const second = await read(E + 60)
    expect([second.infos, second.warnings]).toEqual([['note'], ['down']])
    const third = await read(E + 120)
    expect([third.infos, third.warnings]).toEqual([['more', 'note'], ['down']])
  })

  it('says one remark once though Prometheus counts samples and times into its words anew on each read', async () => {
    const s = store()
    const fixed = (metric: string, samples: number) => `PromQL info: input to histogram_quantile needed to be fixed for monotonicity (see https://prometheus.io/docs) for metric name "${metric}", from buckets 0.1 to 1, with a max diff of 0.2, over ${samples} samples from 2026-01-01T00:00:00Z to 2026-01-01T00:${samples}:00Z (1:25)`
    let n = 10
    const next = (a: RangeAsk) => async (from: number): Promise<RangeAnswer> => { n++; return { ...(await s.range(a, from)), infos: [fixed('a_bucket', n), fixed('b_bucket', n)], warnings: [`down ${n}`] } }
    for (const more of [0, 60, 120]) await readRangeIncrementally(ask(E + more), next(ask(E + more)))
    const last = await readRangeIncrementally(ask(E + 180), next(ask(E + 180)))
    expect([last.incremental, last.answer.infos]).toEqual([true, [fixed('a_bucket', 14), fixed('b_bucket', 14)]])
    expect(last.answer.warnings).toEqual(['down 14', 'down 13', 'down 12', 'down 11'])
  })

  // a store that warns on the reads whose `from` is in `warnOn` (by order of the reads), else says nothing
  const warning = (byRead: (string[] | undefined)[]) => {
    const s = store()
    let n = 0
    return (a: RangeAsk) => async (from: number): Promise<RangeAnswer> => ({ ...(await s.range(a, from)), warnings: byRead[n++] })
  }

  it('keeps a warning of the held part while it is in range, though the tail has none, and adds the tail\'s once each', async () => {
    const next = warning([['gateway down'], undefined, ['gateway down', 'slow']])
    const a = ask(E)
    expect((await readRangeIncrementally(a, next(a))).answer.warnings).toEqual(['gateway down'])
    const b = ask(E + 60)
    const second = await readRangeIncrementally(b, next(b))
    expect([second.incremental, second.answer.warnings]).toEqual([true, ['gateway down']])
    const c = ask(E + 120)
    expect((await readRangeIncrementally(c, next(c))).answer.warnings).toEqual(['gateway down', 'slow'])
  })

  it('drops the warning with the held part once that part has left the range', async () => {
    const next = warning([['gateway down'], undefined, undefined])
    const a = ask(E)
    await readRangeIncrementally(a, next(a))
    const b = ask(E + 60)
    await readRangeIncrementally(b, next(b))
    const c = ask(E + 3000, { start: E - 600 })
    const third = await readRangeIncrementally(c, next(c))
    expect([third.incremental, third.answer.warnings]).toEqual([true, undefined])
  })

  it('N5: the newest tail warning is listed first, so five held ones do not push it out', async () => {
    const next = warning([['a', 'b', 'c', 'd', 'e'], ['new']])
    const a = ask(E)
    await readRangeIncrementally(a, next(a))
    const b = ask(E + 60)
    expect((await readRangeIncrementally(b, next(b))).answer.warnings).toEqual(['new', 'a', 'b', 'c', 'd'])
  })

  it('N6: a tail re-read whole by the next tail takes its warning with it', async () => {
    const next = warning([undefined, ['x'], undefined])
    const a = ask(E)
    await readRangeIncrementally(a, next(a))
    const t1 = await readRangeIncrementally(a, next(a))
    expect([t1.incremental, t1.answer.warnings]).toEqual([true, ['x']])
    const c = ask(E + 15)
    const t2 = await readRangeIncrementally(c, next(c))
    expect(t2.answer.warnings).toBeUndefined()
  })

  it('says none when no read said one', async () => {
    const s = store()
    const a = ask(E)
    expect((await readRangeIncrementally(a, (from) => s.range(a, from))).answer.warnings).toBeUndefined()
    const b = ask(E + 60)
    expect((await readRangeIncrementally(b, (from) => s.range(b, from))).answer.warnings).toBeUndefined()
  })
})
