import { describe, expect, it } from 'vitest'

import { panelRequests, type PanelContext } from './queries'
import type { Panel } from './model'
import { obsSourcesOf } from '@/utils/obsSources'
import stores from './panelStores.cases.json'
import least from './rateWindowPanel.cases.json'
import stepped from './scrapeInterval.cases.json'
import scraped from './scrapeRateWindow.cases.json'

// A metrics store that scrapes a counter once a minute: a rate() draws a point only where its window holds two samples.

const HOUR = 3_600_000
const panel = (query: Record<string, unknown> = {}, ext?: Record<string, unknown>): Panel => ({ kind: 'timeseries', queries: [{ refId: 'A', expr: 'rate(x_total[$__rate_interval])', ...query }], ...(ext ? { ext } : {}) }) as Panel
const ctx = (scrapeIntervals?: Record<string, string>): PanelContext => ({ cluster: 'c', fromMs: HOUR, toMs: 2 * HOUR, widthPx: 1000, scope: { variables: [], fromMs: HOUR, toMs: 2 * HOUR }, ...(scrapeIntervals ? { scrapeIntervals } : {}) })

function drawn(p: Panel, c: PanelContext, scrapeSec: number): { points: number; steps: number; window: number; step: number } {
  const [request] = panelRequests(p, c)
  if (request.kind !== 'prometheus') throw new Error(request.kind)
  const m = /\[(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?\]/.exec(request.expr)!
  const window = Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0)
  let points = 0
  let steps = 0
  for (let at = request.start; at <= request.end; at += request.step) {
    steps++
    // a range is open at its start: the samples of (at - window, at]
    if (Math.floor(at / scrapeSec) - Math.floor((at - window) / scrapeSec) >= 2) points++
  }
  return { points, steps, window, step: request.step }
}

describe('a store that scrapes once a minute', () => {
  it('draws every step of a rate once its scrape interval is known', () => {
    const got = drawn(panel(), ctx({ '': '1m' }), 60)
    expect(got.window).toBeGreaterThanOrEqual(240)
    expect(got.step).toBeGreaterThanOrEqual(60)
    expect(got.points).toBe(got.steps)
  })

  it('reads as 15 s where no interval is set', () => {
    expect(drawn(panel(), ctx(), 15)).toMatchObject({ window: 60, step: 15 })
  })

  it('takes the interval of the store the query names', () => {
    expect(drawn(panel({ source: 'slow' }), ctx({ slow: '2m' }), 120).window).toBeGreaterThanOrEqual(480)
    expect(drawn(panel({ source: 'other' }), ctx({ '': '2m' }), 15).window).toBe(60)
  })

  it('keeps the min step a saved dashboard wrote for the step', () => {
    expect(drawn(panel({ minStep: '15s' }), ctx({ '': '1m' }), 60).step).toBeLessThan(60)
    expect(drawn(panel({}, { interval: '30s' }), ctx({ '': '1m' }), 60).step).toBeLessThanOrEqual(60)
  })

  it('holds four scrapes in the rate window where the min step is shorter than the interval', () => {
    for (const [every, sec] of [['3m', 180], ['5m', 300]] as const) {
      const got = drawn(panel({ minStep: '1m' }), ctx({ '': every }), sec)
      expect(got).toMatchObject({ step: 60, window: 4 * sec, points: got.steps })
    }
    // a longer min step still sets the window, and with no interval set the min step alone does
    expect(drawn(panel({ minStep: '5m' }), ctx({ '': '1m' }), 60).window).toBe(1200)
    expect(drawn(panel({ minStep: '10s' }), ctx(), 15).window).toBe(40)
  })

  it('holds four scrapes where the min step is $__interval and the step is shorter than the interval', () => {
    for (const minStep of ['$__interval', '${__interval}']) {
      expect(drawn(panel({ minStep }, { interval: '30s' }), ctx({ '': '1m' }), 60).window).toBeGreaterThanOrEqual(240)
    }
  })

  it('reads a min step variable as its value, and one it cannot read as no min step', () => {
    const vars = (value: string): PanelContext => ({ ...ctx(), scope: { variables: [{ name: 'iv', value: [value], text: [value], options: [] }], fromMs: HOUR, toMs: 2 * HOUR } as never })
    const none = drawn(panel(), ctx(), 15)
    expect(drawn(panel({ minStep: '$iv' }), vars('2m'), 15)).toMatchObject({ step: 120, window: 480 })
    for (const minStep of ['$iv', '$gone', 'soon', '$__interval_ms', '>1m']) {
      expect(drawn(panel({ minStep }), vars('often'), 15)).toEqual(none)
    }
  })

  it('does not count a query that is not sent', () => {
    const fast = { refId: 'A', source: 'fast', expr: 'rate(x_total[$__rate_interval])' }
    const hidden = { kind: 'timeseries', queries: [fast, { refId: 'B', source: 'slow', expr: 'up', hide: true }] } as Panel
    expect(drawn(hidden, ctx({ slow: '10m' }), 15)).toMatchObject({ step: 15, window: 60 })
    const formula = { kind: 'timeseries', queries: [fast, { refId: 'X', expr: '', ext: { datasource: '__expr__', type: 'math', expression: '$A*2' } }] } as unknown as Panel
    expect(drawn(formula, ctx({ '': '10m' }), 15)).toMatchObject({ step: 15, window: 60 })
  })

  it('counts a hidden query a formula reads', () => {
    const read = { kind: 'timeseries', queries: [{ refId: 'A', source: 'fast', expr: 'rate(x_total[$__rate_interval])' }, { refId: 'B', source: 'slow', expr: 'up', hide: true }, { refId: 'X', expr: '', ext: { datasource: '__expr__', type: 'math', expression: '$B*2' } }] } as unknown as Panel
    expect(drawn(read, ctx({ slow: '2m' }), 15).step).toBe(120)
  })
})

// ai-service writes the same windows for the queries it reads (test_dashboard_fill.py)
describe('the rate window the AI reads with', () => {
  it.each(scraped)('is the screen\'s over an hour: every $every, min step $minStep', ({ every, minStep, window }) => {
    const [, m, s] = /^(\d+)m(\d+)s$/.exec(window)!
    expect(drawn(panel({ minStep }), ctx(every ? { '': every } : undefined), 15).window).toBe(Number(m) * 60 + Number(s))
  })
})

// the same table holds ai-service's $__interval (test_dashboard_fill.py): at least 1 m there, the screen's width not known to it
describe('$__interval of a query', () => {
  it.each(stepped)('over an hour: every $every, min step $minStep, panel $panel', ({ every, minStep, panel: least, screen }) => {
    const [request] = panelRequests(panel({ minStep, expr: 'avg_over_time(x[$__interval])' }, least ? { interval: least } : undefined), ctx(every ? { '': every } : undefined))
    if (request.kind !== 'prometheus') throw new Error(request.kind)
    expect(request.expr).toBe(`avg_over_time(x[${screen}])`)
  })
})

// the same table holds ai-service's window (test_dashboard_fill.py); under 15 s the screen's width decides it, and `ai` is what is written then
describe('the rate window of a panel with a smallest interval', () => {
  it.each(least)('over an hour: every $every, min step $minStep, panel $panel', ({ every, minStep, panel: interval, window }) => {
    const [request] = panelRequests(panel({ minStep }, { interval }), ctx(every ? { '': every } : undefined))
    if (request.kind !== 'prometheus') throw new Error(request.kind)
    expect(request.expr).toBe(`rate(x_total[${window}])`)
  })
})

// the same table holds ai-service's (test_dashboard_fill.py): a panel's queries on two stores, the second shown, fed to a formula or neither
describe('a panel that reads two stores', () => {
  it.each(stores)('over an hour: $name', ({ shape, scrape, panel: interval, minStep, window, step }) => {
    const second = { refId: 'B', source: 'slow', expr: 'up', hide: shape !== 'mixed' }
    const formula = { refId: 'X', expr: '', ext: { datasource: '__expr__', type: 'math', expression: '$B*2' }, hide: shape === 'fed-hidden' }
    const queries = [{ refId: 'A', expr: 'rate(x_total[$__rate_interval]) / $__interval', minStep }, second, ...(shape.startsWith('fed') ? [formula] : [])]
    const drawnPanel = { kind: 'timeseries', queries, ...(interval ? { ext: { interval } } : {}) } as unknown as Panel
    const [request] = panelRequests(drawnPanel, ctx(scrape as unknown as Record<string, string>))
    if (request.kind !== 'prometheus') throw new Error(request.kind)
    expect(request.expr).toBe(`rate(x_total[${window}]) / ${step}`)
  })
})

describe('a features read that fails after one that answered', () => {
  it('keeps the intervals of the answer it holds', () => {
    const got = obsSourcesOf({ cluster: 'c', features: { prometheus: { enabled: true, scrapeIntervals: { '': '1m' } } } as never, featuresFailed: true, can: () => true } as never)
    expect(got.scrapeIntervals).toEqual({ '': '1m' })
  })
})
