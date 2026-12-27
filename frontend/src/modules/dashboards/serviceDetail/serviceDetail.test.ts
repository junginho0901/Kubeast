import { describe, expect, it } from 'vitest'

import ko from '../locales/ko.json'
import { databaseQuery, endpointQuery, operations, slowSpanQuery, slowSpans, slowThresholdMs } from './serviceDetail'

describe('the reads of the service panel', () => {
  it('asks the top ten by p95 of one service, the name quoted', () => {
    const q = endpointQuery('a"b', 3600)
    expect(q.startsWith('topk(10, histogram_quantile(0.95, sum by (le, span_name) (')).toBe(true)
    expect(q).toContain('service_name="a\\"b",span_kind="SPAN_KIND_SERVER"}[3600s]')
    const db = databaseQuery('web', 60)
    expect(db).toContain('db_system!=""}[60s]) or rate(')
    expect(db).toContain('db_system_name!=""')
    expect(db).not.toContain('SPAN_KIND_SERVER')
  })

  it('reads the durations in milliseconds or in seconds, and answers milliseconds', () => {
    for (const q of [endpointQuery('web', 60), databaseQuery('web', 60)]) {
      expect(q).toContain('rate(traces_span_metrics_duration_milliseconds_bucket{')
      // a milliseconds series that stopped gives NaN, which must not hide the seconds one
      expect(q).toContain(' >= 0 or 1000 * histogram_quantile(0.95, sum by (le, span_name) (rate(traces_span_metrics_duration_seconds_bucket{')
    }
  })

  it('orders the operations, leaving out a series with no number', () => {
    const rows = operations([{ metric: { span_name: 'a' }, value: 5 }, { metric: { span_name: 'n' }, value: null }, { metric: { span_name: 'b' }, value: 50 }])
    expect(rows).toEqual([{ name: 'b', p95Ms: 50 }, { name: 'a', p95Ms: 5 }])
    expect(slowThresholdMs(rows)).toBe(5)
    expect(slowThresholdMs([])).toBe(0)
    // a real Tempo answers a span's name only when it is selected
    expect(slowSpanQuery('web', 5)).toBe('{ resource.service.name = "web" && duration > 5ms } | select(name)')
    expect(slowSpanQuery('web', 0)).toBe('{ resource.service.name = "web" } | select(name)')
  })

  it('takes the ten slowest spans of what the search returned', () => {
    const span = (spanId: string, durationMs: number) => ({ spanId, name: spanId, start: '', durationMs })
    const rows = slowSpans([{ traceId: 't1', matched: 2, spans: [span('a', 1), span('b', 9)] }, { traceId: 't2', matched: 1, spans: Array.from({ length: 12 }, (_, i) => span(`c${i}`, i)) }])
    expect(rows).toHaveLength(10)
    expect(rows[0]).toMatchObject({ traceId: 't2', durationMs: 11 })
  })
})

describe('the Korean screen name', () => {
  it('keeps Service details in English, on the panel and on the button that opens it', () => {
    expect(ko.dashboards.serviceDetail.title).toBe('Service details')
    expect(ko.dashboards.serviceDetail.open).toBe('Service details')
  })
})
