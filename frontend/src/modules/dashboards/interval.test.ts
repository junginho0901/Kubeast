import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'

import { goDurationString, goParseDuration, nsToSecondsText, promInterpolate, promRange, promStep, screenInterval, type PromQuery } from './interval'

// The answers Grafana 13.3.0 gave, which dashboards-service's internal/interval is held to: the screen's interval from @grafana/data rangeutil run in node, and the step, start, end and built-in variables its
// bundled Prometheus data source sent to a stand-in Prometheus. The screens' port answers each the same.

const TESTDATA = '../services/dashboards-service-go/internal/interval/testdata'
const read = <T,>(file: string): T => JSON.parse(gunzipSync(readFileSync(`${TESTDATA}/${file}`)).toString('utf8')) as T

describe('screenInterval', () => {
  it('is what rangeutil.calculateInterval of Grafana 13.3.0 answers, case for case', () => {
    const data = read<{ cases: { rangeMs: number; resolution: number; lowLimit: string; intervalMs: number; interval: string }[] }>('grafana-13.3.0-screen-interval.json.gz')
    expect(data.cases.length).toBeGreaterThan(1000)
    const wrong = data.cases.filter((c) => {
      const got = screenInterval(c.rangeMs, c.resolution, c.lowLimit)
      return got.intervalMs !== c.intervalMs || got.interval !== c.interval
    })
    expect(wrong.slice(0, 5)).toEqual([])
  })

  it('refuses a low limit that is no interval, as rangeutil throws', () => {
    expect(() => screenInterval(3_600_000, 500, 'abc')).toThrow()
  })
})

describe('the Prometheus data source', () => {
  it('sends the step, start, end and built-in variables Grafana 13.3.0 sent, case for case', () => {
    const data = read<{ expr: string; cases: { from: number; to: number; maxDataPoints: number; intervalMs: number; minStep: string; scrapeInterval: string; intervalFactor: number; utcOffsetSec: number; step: string; start: string; end: string; expr: string; error?: string }[] }>('grafana-13.3.0-prometheus-step.json.gz')
    expect(data.cases.length).toBeGreaterThan(3000)
    const wrong: unknown[] = []
    let refused = 0
    for (const c of data.cases) {
      const q: PromQuery = { fromMs: c.from, toMs: c.to, maxDataPoints: c.maxDataPoints, intervalMs: c.intervalMs, minStep: c.minStep, scrapeInterval: c.scrapeInterval, intervalFactor: c.intervalFactor, utcOffsetSec: c.utcOffsetSec }
      if (c.error) {
        refused++
        expect(() => promStep(q), c.minStep).toThrow()
        continue
      }
      const step = promStep(q)
      const { start, end } = promRange(q, step)
      const got = [nsToSecondsText(step), nsToSecondsText(start), nsToSecondsText(end), promInterpolate(q, data.expr, step)]
      const want = [c.step, c.start, c.end, c.expr]
      if (got.some((g, i) => g !== want[i]) && wrong.length < 5) wrong.push({ case: c, got })
    }
    expect(wrong).toEqual([])
    expect(refused).toBeGreaterThan(0)
  })

  it('works out a one-hour panel 1 500 points wide on a store scraped every 15 s', () => {
    const to = Date.UTC(2026, 10, 2)
    const { intervalMs, interval } = screenInterval(3_600_000, 1500, '15s')
    expect([intervalMs, interval]).toEqual([15000, '15s'])
    const q: PromQuery = { fromMs: to - 3_600_000, toMs: to, maxDataPoints: 1500, intervalMs, scrapeInterval: '15s' }
    const step = promStep(q)
    expect(nsToSecondsText(step)).toBe('15')
    expect(promInterpolate(q, 'rate(x[$__rate_interval]) $__interval $__range', step)).toBe('rate(x[1m0s]) 15s 3600s')
    expect(nsToSecondsText(promStep({ ...q, minStep: '$__rate_interval' }))).toBe('60')
  })

  it('writes $__rate_interval as the AI builder reckons it (dashboard_fill.py rate_window)', () => {
    const cases = JSON.parse(readFileSync('src/modules/dashboards/rateWindow.cases.json', 'utf8')) as { intervalMs: number; minStep: string; window: string }[]
    for (const c of cases) {
      const q: PromQuery = { fromMs: 0, toMs: 3_600_000, maxDataPoints: 500, intervalMs: c.intervalMs, minStep: c.minStep }
      expect(promInterpolate(q, '$__rate_interval', 0n), JSON.stringify(c)).toBe(c.window)
    }
  })

  it('refuses a min step that is no duration, as Grafana does', () => {
    expect(() => promStep({ fromMs: 0, toMs: 3_600_000, maxDataPoints: 500, intervalMs: 0, minStep: 'abc' })).toThrow()
  })
})

describe("Go's durations", () => {
  it('reads and writes them as time.ParseDuration and Duration.String do', () => {
    const cases: [string, string][] = [['0', '0s'], ['1.5m', '1m30s'], ['1h30m', '1h30m0s'], ['300ms', '300ms'], ['1.5s', '1.5s'], ['2µs', '2µs'], ['90s', '1m30s'], ['-1m', '-1m0s'], ['100h', '100h0m0s']]
    expect(cases.map(([s]) => goDurationString(goParseDuration(s)))).toEqual(cases.map(([, w]) => w))
    for (const bad of ['', 'abc', '1', '.s', '1x']) expect(() => goParseDuration(bad), bad).toThrow()
  })
})
