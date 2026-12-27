import { describe, expect, it } from 'vitest'

import type { Frame } from '../queries'
import {
  breakdownLabels, LOGS_PLANNING_READS, METRICS_PLANNING_READS, metricSubject, planLogs, planMetrics, RED_QUERIES, RED_ROWS,
  redRows, redSearchHref, relatedMetrics, streamSelector, topSeriesOf,
} from './model'
import { TRACE_TABS, traceTabHref } from '../signals/traceTabs'

const frame = (refId: string, service: string, name: string, values: (number | null)[]): Frame => ({
  refId, name: '', labels: { 'resource.service.name': service, name }, times: values.map((_, i) => i), values,
})

describe('the subject of a Drilldown', () => {
  it('takes a metric name alone, with matchers, and nothing longer', () => {
    expect(metricSubject('http_requests_total')?.name).toBe('http_requests_total')
    expect(metricSubject('up{job="web", env=~"p.*"}')).toMatchObject({ name: 'up', fixed: ['job'] })
    expect(metricSubject('rate(up[5m])')).toBeNull()
    expect(metricSubject('')).toBeNull()
  })
  it('takes the first stream selector that names a label', () => {
    expect(streamSelector('sum(count_over_time({app="web"} |= "x" [1m]))')).toBe('{app="web"}')
    expect(streamSelector('{}')).toBeNull()
    expect(streamSelector('error')).toBeNull()
  })
})

describe('the panels of a metric', () => {
  const labels = ['__name__', 'le', 'job', 'pod', 'job', 'bad-label', 'instance']
  it('skips the metric name, bucket edges, fixed and invalid labels', () => {
    expect(breakdownLabels(labels, ['pod'])).toEqual(['job', 'instance'])
  })
  it('reads a counter as a rate and bounds panels plus name reads at 24', () => {
    const many = Array.from({ length: 40 }, (_, i) => `l${i}`)
    const metrics = Array.from({ length: 80 }, (_, i) => `http_requests_x${i}_total`)
    const plan = planMetrics(metricSubject('http_requests_total')!, many, metrics)
    expect(plan.length + METRICS_PLANNING_READS).toBeLessThanOrEqual(24)
    expect(plan[0].expr).toBe('topk(10, sum by (l0) (rate(http_requests_total[$__rate_interval])))')
    expect(plan.filter((p) => p.group === 'breakdown')).toHaveLength(12)
  })
  it('keeps matchers and does not rate a gauge', () => {
    const plan = planMetrics(metricSubject('mem{job="a"}')!, ['pod'], [])
    expect(plan[0].expr).toBe('topk(10, sum by (pod) (mem{job="a"}))')
  })
  it('ranks related metrics by shared leading words and drops the unrelated', () => {
    expect(relatedMetrics('http_requests_total', ['http_requests_total', 'http_request_duration_seconds', 'http_requests_failed_total', 'node_cpu', 'go_gc']))
      .toEqual(['http_requests_failed_total', 'http_request_duration_seconds'])
  })
})

describe('the panels of a log stream', () => {
  it('writes LogQL and LogsQL per label, with the name read inside the bound', () => {
    const names = Array.from({ length: 60 }, (_, i) => `l${i}`)
    expect(planLogs('loki', '{a="b"}', ['pod'])[0].expr).toBe('topk(10, sum by (pod) (count_over_time({a="b"} [$__interval])))')
    expect(planLogs('victorialogs', '{a="b"}', ['k8s.pod.name'])[0].expr).toBe('{a="b"} | stats by (k8s.pod.name) count()')
    expect(planLogs('loki', '{a="b"}', names).length + LOGS_PLANNING_READS).toBeLessThanOrEqual(24)
    expect(planLogs('loki', '{a="b"}', ['bad.dot'])).toEqual([])
  })
  it('asks the screen for the ten largest series of a LogsQL breakdown, which the store query does not cut', () => {
    expect(planLogs('victorialogs', '{a="b"}', ['pod'])[0].topSeries).toBe(10)
    expect(planLogs('loki', '{a="b"}', ['pod'])[0].topSeries).toBeUndefined()
  })
  it('keeps the largest series by their mean, in their order, and counts the rest as not read', () => {
    const f = (name: string, v: number): Frame => ({ refId: 'A', name, labels: { pod: name }, times: [1, 2], values: [v, v] })
    const all = Array.from({ length: 50 }, (_, i) => f(`p${i}`, i))
    const out = topSeriesOf({ frames: all, moreSeries: 2 }, 10)
    expect(out.frames.map((x) => x.name)).toEqual(all.slice(40).map((x) => x.name))
    expect(out.moreSeries).toBe(42)
    const few = { frames: all.slice(0, 5), moreSeries: 0 }
    expect(topSeriesOf(few, 10)).toBe(few)
  })
})

describe('the RED table', () => {
  it('asks three server-span reads by service and name', () => {
    expect(RED_QUERIES).toHaveLength(3)
    for (const q of RED_QUERIES) {
      expect(q.expr).toContain('kind = server')
      expect(q.expr).toContain('by (resource.service.name, name)')
    }
  })
  it('sorts by impact, drops rows with no requests and cuts at the top', () => {
    const frames = [
      frame('A', 'cart', 'GET /a', [10, 10]), frame('C', 'cart', 'GET /a', [0.1, 0.1]),
      frame('A', 'pay', 'POST /p', [1, 1]), frame('C', 'pay', 'POST /p', [2, 2]), frame('B', 'pay', 'POST /p', [0.5, 0.5]),
      frame('A', 'idle', 'x', [0, null]), frame('C', 'idle', 'x', [9, 9]),
    ]
    const rows = redRows(frames)
    expect(rows.map((r) => r.service)).toEqual(['pay', 'cart'])
    expect(rows[0].errorRatio).toBeCloseTo(0.5)
    expect(rows[0].impact).toBeCloseTo(1 * 2 * 1.5)
    const big = Array.from({ length: 50 }, (_, i) => frame('A', `s${i}`, 'n', [1 + i]))
    expect(redRows(big)).toHaveLength(RED_ROWS)
  })
  it('counts a bucket the store left out as no requests, and leaves it out of a time', () => {
    const at = (refId: string, times: number[], values: number[]) => ({ ...frame(refId, 'cart', 'GET /a', values), times })
    const others = frame('A', 'web', 'GET /', [1, 1, 1, 1])
    const rows = redRows([
      { ...others, times: [0, 60, 120, 180] },
      at('A', [0, 60, 120, 180], [10, 10, 10, 10]),
      at('B', [60], [2]),
      at('C', [0, 60], [0, 0.3]),
    ])
    const cart = rows.find((r) => r.service === 'cart')!
    expect(cart.rate).toBe(10)
    expect(cart.errorRate).toBe(0.5)
    expect(cart.errorRatio).toBeCloseTo(0.05)
    expect(cart.p95).toBe(0.3)
  })
  it('with series cut by the store, leaves the value a row lacks unknown and ranks the row after complete ones', () => {
    const frames = [
      frame('A', 'big', 'x', [100, 100]),
      frame('A', 'cart', 'GET /a', [10, 10]), frame('C', 'cart', 'GET /a', [0.1, 0.1]), frame('B', 'cart', 'GET /a', [1, 1]),
    ]
    const rows = redRows(frames, 20, true)
    expect(rows.map((r) => r.service)).toEqual(['cart', 'big'])
    expect(rows[1]).toMatchObject({ errorKnown: false, p95Known: false })
    expect(rows[0]).toMatchObject({ errorKnown: true, p95Known: true })
    // whole answers: a row with no error series has none, a known 0
    expect(redRows([frame('A', 'big', 'x', [100]), frame('C', 'big', 'x', [1])])[0]).toMatchObject({ errorKnown: true, errorRatio: 0 })
  })
  it('links a row to the server-span search of that service and operation', () => {
    const href = redSearchHref({ service: 'ca"rt', name: 'GET /a' }, new URLSearchParams('from=now-6h&to=now&cluster=c1&x=1'))
    const u = new URL(href, 'http://x')
    expect(u.pathname).toBe('/traces')
    expect(u.searchParams.get('expr')).toBe('{ kind = server && resource.service.name = "ca\\"rt" && name = "GET /a" }')
    expect(u.searchParams.get('from')).toBe('now-6h')
    expect(u.searchParams.get('x')).toBeNull()
  })
})

describe('what a prepared query keeps', () => {
  const address = new URLSearchParams('from=now-6h&to=now&tz=Asia%2FSeoul&cluster=c1&source=second&namespace=shop&expr=old')
  it('keeps the chosen store and the time zone on a tab and on a RED row', () => {
    for (const href of [traceTabHref(TRACE_TABS[0], address), redSearchHref({ service: 's', name: 'n' }, address)]) {
      const p = new URL(href, 'http://x').searchParams
      expect([p.get('source'), p.get('tz'), p.get('from'), p.get('cluster')]).toEqual(['second', 'Asia/Seoul', 'now-6h', 'c1'])
      expect(p.get('expr')).not.toBe('old')
      expect(p.get('namespace')).toBe('shop')
    }
  })
})

describe('the related metrics of a narrowed subject', () => {
  it('keeps the conditions on the object, not those on a bucket edge or a quantile', () => {
    const subject = metricSubject('http_request_duration_seconds_bucket{namespace="shop", le="0.5", path=~"a,b|c", quantile="0.9"}')!
    const related = planMetrics(subject, [], ['http_request_duration_seconds_count', 'http_request_duration_seconds']).filter((p) => p.group === 'related')
    expect(related.map((p) => p.expr).sort()).toEqual([
      'sum(http_request_duration_seconds{namespace="shop",path=~"a,b|c"})',
      'sum(rate(http_request_duration_seconds_count{namespace="shop",path=~"a,b|c"}[$__rate_interval]))',
    ])
  })
  it('reads the whole metric when the subject names no condition', () => {
    expect(planMetrics(metricSubject('mem_used')!, [], ['mem_used_peak'])[0].expr).toBe('sum(mem_used_peak)')
  })
  it('leaves the conditions as written when they cannot be taken apart', () => {
    expect(planMetrics(metricSubject('mem_used{$sel}')!, [], ['mem_used_peak'])[0].expr).toBe('sum(mem_used_peak{$sel})')
  })
})
