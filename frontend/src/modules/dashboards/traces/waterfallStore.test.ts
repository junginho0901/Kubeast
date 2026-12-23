import { describe, expect, it } from 'vitest'

import type { TraceSpan } from './traceModel'
import { storeCompareQuery, storeCompareRange, storePlace } from './waterfall'

const span: TraceSpan = { spanId: 'a', name: 'GET "/cart"', service: 'web\\x', start: '2026-12-13T10:00:00Z', durationMs: 120 }
const series = (p: string, sec: number) => ({ metric: { p }, points: [{ t: 1, v: Number.NaN }, { t: 2, v: sec }] })

describe('a span against the trace store (SZ-G6)', () => {
  it('asks one quantile query for the service and name, escaped', () => {
    expect(storeCompareQuery(span)).toBe('{ resource.service.name = "web\\\\x" && name = "GET \\"/cart\\"" } | quantile_over_time(duration, .5, .9, .95, .99)')
    expect(storeCompareQuery({ ...span, service: undefined })).toBe('{ name = "GET \\"/cart\\"" } | quantile_over_time(duration, .5, .9, .95, .99)')
  })
  it('reads an hour either side in one step', () => {
    expect(storeCompareRange(span)).toEqual({ start: '2026-12-13T09:00:00.000Z', end: '2026-12-13T11:00:00.000Z', step: 7200 })
  })
  it('places a duration between the quantiles it reaches and does not', () => {
    const answer = { series: [series('0.99', 0.5), series('0.5', 0.05), series('0.9', 0.2), series('0.95', 0.3)] }
    expect(storePlace(120, answer)).toEqual({ low: 50, high: 90 })
    expect(storePlace(10, answer)).toEqual({ low: null, high: 50 })
    expect(storePlace(900, answer)).toEqual({ low: 99, high: null })
  })
  it('says nothing when the answer holds no quantile series', () => {
    expect(storePlace(1, {})).toBeNull()
    expect(storePlace(1, { series: [{ metric: { x: '1' }, points: [{ t: 1, v: 1 }] }] })).toBeNull()
  })
})
