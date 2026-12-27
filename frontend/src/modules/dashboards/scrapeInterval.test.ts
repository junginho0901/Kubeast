import { describe, expect, it } from 'vitest'

import { panelRequests, type PanelContext } from './queries'
import type { Panel } from './model'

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

  it('keeps the min step a saved dashboard wrote', () => {
    expect(drawn(panel({ minStep: '15s' }), ctx({ '': '1m' }), 15).window).toBeLessThan(240)
    expect(drawn(panel({}, { interval: '30s' }), ctx({ '': '1m' }), 15).step).toBeLessThanOrEqual(60)
  })
})
