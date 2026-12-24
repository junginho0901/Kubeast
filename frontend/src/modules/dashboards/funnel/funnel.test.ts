import { describe, expect, it } from 'vitest'

import { deleteFunnel, funnelOf, funnelQuery, savedFunnels, saveFunnel, stepProblem, type FunnelStep } from './funnel'

const step = (service: string, name: string, filter = ''): FunnelStep => ({ service, name, filter })
const steps = [step('web', 'GET /cart'), step('pay', 'charge'), step('db', 'insert')]
const span = (service: string, name: string, ms: number) => ({ spanId: `${service}${name}${ms}`, name, start: new Date(1_000_000 + ms).toISOString(), durationMs: 1, attributes: { 'service.name': service } })
const trace = (traceId: string, spans: ReturnType<typeof span>[], matched = spans.length) => ({ traceId, matched, spans })

describe('the funnel query', () => {
  it('asks the first step, then each chain of descendants, in one query', () => {
    expect(funnelQuery(steps.slice(0, 2))).toBe('{ resource.service.name = "web" && name = "GET /cart" } || ({ resource.service.name = "web" && name = "GET /cart" } >> { resource.service.name = "pay" && name = "charge" })')
    expect(funnelQuery(steps).split(' || ')).toHaveLength(3)
    expect(funnelQuery([step('a"', 'x', 'span.http.status_code >= 500'), step('b', 'y')])).toContain('name = "x" && (span.http.status_code >= 500) }')
    expect(funnelQuery([step('a"', 'x'), step('b', 'y')])).toContain('"a\\""')
  })

  it('refuses steps the answer could not tell apart or that break out of their braces', () => {
    expect(stepProblem(steps)).toBeNull()
    expect(stepProblem(steps.slice(0, 1))).toBe('few')
    expect(stepProblem([steps[0], step('', 'x')])).toBe('incomplete')
    expect(stepProblem([steps[0], step('web', 'GET /cart', 'true')])).toBe('same')
    expect(stepProblem([steps[0], step('b', 'y', 'true } || { true')])).toBe('braces')
    expect(stepProblem([steps[0], step('b', 'y', 'span.http.route = "/cart/{id}"')])).toBeNull()
    expect(stepProblem([steps[0], step('b', 'y', 'span.a = "x\\"}" } || { true')])).toBe('braces')
  })
})

describe('the funnel counts', () => {
  it('counts the traces that pass each step in order, the times between, and the ones that dropped', () => {
    const f = funnelOf(steps, [
      trace('all', [span('web', 'GET /cart', 0), span('pay', 'charge', 10), span('db', 'insert', 40)]),
      trace('two', [span('web', 'GET /cart', 0), span('pay', 'charge', 30)]),
      trace('one', [span('web', 'GET /cart', 0)]),
      // the search found it under the step before, so it counts even where another node's clock puts it earlier
      trace('skew', [span('web', 'GET /cart', 50), span('pay', 'charge', 5)]),
      trace('cut', [span('web', 'GET /cart', 0)], 12),
    ])
    expect(f.rows.map((r) => r.traces)).toEqual([5, 3, 1])
    // the median of 10 and 30 is 20; the skewed one has no time
    expect(f.rows.map((r) => [r.medianMs, r.p90Ms])).toEqual([[null, null], [20, 30], [30, 30]])
    expect(f.rows[0].dropped).toEqual(['one', 'cut'])
    expect(f.rows[1].dropped).toEqual(['two', 'skew'])
    // a server cap under 50 is the limit that was reached
    expect(funnelOf(steps, Array.from({ length: 20 }, (_, i) => trace(`t${i}`, [])), 20).atLimit).toBe(true)
    expect(f.clipped).toBe(1)
    expect(f.atLimit).toBe(false)
    expect(funnelOf(steps, Array.from({ length: 50 }, (_, i) => trace(`t${i}`, []))).atLimit).toBe(true)
  })
})

describe('the saved funnels', () => {
  const store = () => {
    const held = new Map<string, string>()
    return { getItem: (k: string) => held.get(k) ?? null, setItem: (k: string, v: string) => { held.set(k, v) } }
  }
  it('keeps them per cluster under a name, replaces and deletes', () => {
    const s = store()
    expect(saveFunnel(s, 'c1', ' checkout ', steps)).toBe(true)
    expect(saveFunnel(s, 'c1', 'checkout', steps.slice(0, 2))).toBe(true)
    expect(savedFunnels(s, 'c1').map((f) => [f.name, f.steps.length])).toEqual([['checkout', 2]])
    expect(savedFunnels(s, 'c2')).toEqual([])
    expect(saveFunnel(s, 'c1', ' ', steps)).toBe(false)
    deleteFunnel(s, 'c1', 'checkout')
    expect(savedFunnels(s, 'c1')).toEqual([])
  })
})
