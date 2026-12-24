import { describe, expect, it } from 'vitest'

import type { TraceSpan } from './traceModel'
import { spanMatches } from './waterfall'

const span = (extra: Partial<TraceSpan> = {}): TraceSpan => ({ spanId: 'ab12', name: 'GET /orders', service: 'checkout', start: '2026-01-01T00:00:00Z', durationMs: 5, ...extra })

describe('spanMatches', () => {
  it('matches every span on an empty search', () => {
    expect(spanMatches(span(), '')).toBe(true)
    expect(spanMatches(span(), '   ')).toBe(true)
  })

  it('finds a word in the name, service, pod, status and ID in any case', () => {
    expect(spanMatches(span(), 'orders')).toBe(true)
    expect(spanMatches(span(), 'CHECKOUT')).toBe(true)
    expect(spanMatches(span({ pod: 'checkout-7f9' }), '7f9')).toBe(true)
    expect(spanMatches(span({ status: 'ERROR', statusMessage: 'timeout' }), 'timeout')).toBe(true)
    expect(spanMatches(span(), 'ab12')).toBe(true)
  })

  it('finds an attribute by its value or as key=value, and needs every word', () => {
    const s = span({ attributes: { 'http.status_code': '503', 'db.system': 'postgresql' } })
    expect(spanMatches(s, 'postgresql')).toBe(true)
    expect(spanMatches(s, 'http.status_code=503')).toBe(true)
    expect(spanMatches(s, 'orders 503')).toBe(true)
    expect(spanMatches(s, 'orders 404')).toBe(false)
    expect(spanMatches(span(), 'nothing')).toBe(false)
  })
})
