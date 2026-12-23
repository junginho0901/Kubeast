import { describe, expect, it } from 'vitest'

import { POINTS_CEILING, panelPoints, pointsCap, readSize, wholeReadSamples } from './queryOptions'
import { applyPanelForm, panelForm } from './edit/draft'
import { exploreSize } from './explore/exploreSize'
import { cardStatus } from './edit/panel/readModes'
import { panelRequests, type PanelContext } from './queries'
import { costLayer, costText, queryCostOf, takesPoints } from './edit/panel/queryCost'
import type { Panel, Query } from './model'

const TO = Date.UTC(2026, 11, 3, 6, 0, 0)
const ctx = (over: Partial<PanelContext> = {}): PanelContext => ({
  cluster: 'kind-a',
  fromMs: TO - 6 * 3_600_000,
  toMs: TO,
  widthPx: 720,
  scope: { variables: [], fromMs: TO - 6 * 3_600_000, toMs: TO },
  utcOffsetSec: 0,
  ...over,
})
const stepOf = (p: Panel, c = ctx()): number => {
  const r = panelRequests(p, c)[0]
  if (r.kind !== 'prometheus') throw new Error('not a prometheus request')
  return r.step
}

const withPointsExt = (maxDataPoints: number | undefined, queries: Query[]): Panel => ({ kind: 'timeseries', title: 'p', queries, ...(maxDataPoints === undefined ? {} : { ext: { maxDataPoints } }) })

describe('the panel\'s max data points (Y-5)', () => {
  it('caps at twice the width and at the store limit', () => {
    expect(pointsCap(720)).toBe(1440)
    expect(pointsCap(100000)).toBe(POINTS_CEILING)
    expect(panelPoints({ maxDataPoints: 99999 }, 720)).toBe(1440)
    expect(panelPoints({ maxDataPoints: 200 }, 720)).toBe(200)
    expect(panelPoints({}, 720)).toBeUndefined()
    // Explore's own value is its result's width, held only to the store's limit
    expect(panelPoints({ maxDataPoints: 5000 }, 100, true)).toBe(5000)
    expect(panelPoints({ maxDataPoints: 50000 }, 100, true)).toBe(POINTS_CEILING)
    expect(panelPoints({ maxDataPoints: 0 }, 720)).toBeUndefined()
  })

  it('gives every query of the panel the same step, so an expression meets them at the same times', () => {
    const qs: Query[] = [{ refId: 'A', expr: 'up' }, { refId: 'B', expr: 'up' }]
    const [a, b] = panelRequests(withPointsExt(60, qs), ctx())
    if (a.kind !== 'prometheus' || b.kind !== 'prometheus') throw new Error('shape')
    expect(a.step).toBe(b.step)
    expect(a.step).toBeGreaterThan(stepOf(withPointsExt(undefined, qs)))
  })

  it('is held to the cap when saved above it', () => {
    const qs: Query[] = [{ refId: 'A', expr: 'up' }]
    expect(stepOf(withPointsExt(11000, qs))).toBe(stepOf(withPointsExt(1440, qs)))
  })

  it('a query\'s own ext.maxDataPoints is not read (there is no such key)', () => {
    const qs: Query[] = [{ refId: 'A', expr: 'up', ext: { maxDataPoints: 60 } }]
    expect(stepOf(withPointsExt(undefined, qs))).toBe(stepOf(withPointsExt(undefined, [{ refId: 'A', expr: 'up' }])))
  })

  it('the editor form writes the key as a whole number and clears it when emptied', () => {
    const saved: Panel = { kind: 'timeseries', title: 'p', queries: [{ refId: 'A', expr: 'up' }] }
    const form = panelForm(saved)
    expect(form.maxDataPoints).toBe('')
    expect(applyPanelForm(saved, { ...form, maxDataPoints: '300' }).ext?.maxDataPoints).toBe(300)
    const kept = { ...saved, ext: { maxDataPoints: 300, topSeries: 3 } }
    expect(panelForm(kept).maxDataPoints).toBe('300')
    expect(applyPanelForm(kept, { ...panelForm(kept), maxDataPoints: '' }).ext).toEqual({ topSeries: 3 })
  })
})

describe('a query that holds an imported ext.format (R-1)', () => {
  it('is read as the range it is without it: the format is not the read type', () => {
    const plain = panelRequests({ kind: 'table', title: 't', queries: [{ refId: 'A', expr: 'up' }] }, ctx())[0]
    const table = panelRequests({ kind: 'table', title: 't', queries: [{ refId: 'A', expr: 'up', ext: { format: 'table' } }] }, ctx())[0]
    if (plain.kind !== 'prometheus' || table.kind !== 'prometheus') throw new Error('shape')
    expect(table.instant).toBe(false)
    expect(table).toEqual(plain)
  })

  it('an instant query stays instant', () => {
    const r = panelRequests({ kind: 'table', title: 't', queries: [{ refId: 'A', expr: 'up', instant: true, ext: { format: 'table' } }] }, ctx())[0]
    expect(r.kind === 'prometheus' && r.instant).toBe(true)
  })
})

describe('the size of a read', () => {
  it('works points from range and step and samples from an earlier answer', () => {
    expect(readSize({ rangeSec: 3600, stepSec: 60 })).toEqual({ points: 61, heavy: false })
    expect(readSize({ rangeSec: 3600, stepSec: 60, series: 10 })).toEqual({ points: 61, series: 10, samples: 610, heavy: false })
    expect(readSize({ rangeSec: 86400 * 30, stepSec: 15 })?.heavy).toBe(true)
    expect(readSize({ rangeSec: 86400, stepSec: 15, series: 200 })?.heavy).toBe(true)
    expect(readSize({ rangeSec: 3600, instant: true, series: 4 })).toEqual({ points: 1, series: 4, samples: 4, heavy: false })
    expect(readSize({ rangeSec: 0, stepSec: 15 })).toBeNull()
  })

  it('uses the samples the store said it read (stats=all), and falls back to the estimate when it said none (Y-6)', () => {
    const q: Query = { refId: 'A', expr: 'up' }
    const base = { refId: 'A', reading: false, series: 3, stepSec: 60 }
    const said = queryCostOf(q, { ...base, samples: 90 }, 3600, 900)
    expect(said).toMatchObject({ samples: 90, fromStore: true, series: 3, points: 61, heavy: false })
    for (const none of [null, undefined]) {
      const est = queryCostOf(q, { ...base, samples: none }, 3600, 900)
      expect(est?.fromStore).toBeUndefined()
      expect(est?.samples).toBe(183)
    }
    const t = ((key: string) => key) as never
    const request = panelRequests({ kind: 'timeseries', title: 'p', queries: [q] }, ctx())[0]
    const answer = { frames: [], moreSeries: 0, cost: { refId: 'A', ms: 5, points: 3, series: 0, samples: 77 } }
    expect(cardStatus(request, { isFetching: false, isError: false, data: answer as never })?.samples).toBe(77)
    expect(costText(t, said!)).toContain('costStore')
    expect(exploreSize({ maxPoints: 1000, ran: { rangeSec: 3600, stepSec: 60, instant: false, series: 3, samples: 90 } })).toMatchObject({ samples: 90, fromStore: true })
    expect(exploreSize({ maxPoints: 1000, ran: { rangeSec: 3600, stepSec: 60, instant: false, series: 3, samples: null } })?.fromStore).toBeUndefined()
  })

  it('the store\'s count never decides "heavy": it counts what was evaluated, the limit counts the answer (N-1)', () => {
    const q: Query = { refId: 'A', expr: 'up' }
    expect(queryCostOf(q, { refId: 'A', reading: false, series: 1, stepSec: 30, samples: 900000 }, 6 * 3600, 900)).toMatchObject({ fromStore: true, samples: 900000, points: 721, heavy: false })
    expect(queryCostOf(q, { refId: 'A', reading: false, series: 1000, stepSec: 30, samples: 5 }, 6 * 3600, 900)?.heavy).toBe(true)
  })

  it('a read that asked only for the tail of a range says nothing of the whole range (N-2)', () => {
    const q: Query = { refId: 'A', expr: 'up' }
    expect(wholeReadSamples({ samples: 5, askedPoints: 2, wholePoints: 61 })).toBeUndefined()
    expect(wholeReadSamples({ samples: 5, askedPoints: 61, wholePoints: 61 })).toBe(5)
    expect(wholeReadSamples({ samples: null })).toBeNull()
    expect(wholeReadSamples(undefined)).toBeUndefined()
    const request = panelRequests({ kind: 'timeseries', title: 'p', queries: [q] }, ctx())[0]
    const tail = { frames: [], moreSeries: 0, cost: { refId: 'A', ms: 5, points: 3, series: 0, samples: 77, askedPoints: 2, wholePoints: 61 } }
    expect(cardStatus(request, { isFetching: false, isError: false, data: tail as never })?.samples).toBeUndefined()
  })

  it('the editor layer tells the expected read as numbers only (G-5)', () => {
    expect(costLayer(null)).toEqual({})
    expect(costLayer({ points: 61, heavy: false })).toEqual({ cost: { points: 61, heavy: false } })
    expect(costLayer({ points: 61, series: 3, samples: 90, fromStore: true, heavy: true })).toEqual({ cost: { points: 61, samples: 90, from_store: true, heavy: true } })
  })

  it('max data points is offered for a metrics query and a numeric log kind, not for log lines or a trace search (G-2)', () => {
    expect(takesPoints([{ refId: 'A', expr: 'up' }], 'timeseries')).toBe(true)
    expect(takesPoints([{ refId: 'A', store: 'loki', expr: '{a="b"}' }], 'logs')).toBe(false)
    expect(takesPoints([{ refId: 'A', store: 'tempo', expr: '{}' }], 'traces')).toBe(false)
    expect(takesPoints([{ refId: 'A', store: 'loki', expr: 'rate({a="b"}[1m])' }], 'timeseries')).toBe(true)
    expect(takesPoints([{ refId: 'A', expr: 'up', hide: true }], 'timeseries')).toBe(false)
  })

  it('a card line says samples once the series are known, and nothing for a log query', () => {
    const q: Query = { refId: 'A', expr: 'up' }
    const t = ((key: string, o?: Record<string, unknown>) => `${key}:${JSON.stringify(o)}`) as never
    const before = queryCostOf(q, undefined, 3600, 900)
    expect(before).toEqual({ points: 900, heavy: false })
    expect(costText(t, before!)).toContain('costPoints')
    const after = queryCostOf(q, { refId: 'A', reading: false, series: 3, stepSec: 60 }, 3600, 900)
    expect(after?.samples).toBe(183)
    expect(costText(t, after!)).toContain('costSamples')
    expect(queryCostOf({ refId: 'A', store: 'loki', expr: '{a="b"}' }, undefined, 3600, 900)).toBeNull()
  })
})
