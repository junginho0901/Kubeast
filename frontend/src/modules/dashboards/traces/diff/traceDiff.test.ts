import { describe, expect, it } from 'vitest'

import type { TraceSpan } from '../traceModel'
import { diffTraces } from './traceDiff'

const sp = (spanId: string, name: string, service: string, parentSpanId: string | undefined, startMs: number, durationMs: number, extra: Partial<TraceSpan> = {}): TraceSpan =>
  ({ spanId, parentSpanId, name, service, start: new Date(1_700_000_000_000 + startMs).toISOString(), durationMs, ...extra })

const A = { spans: [sp('1', 'GET /x', 'web', undefined, 0, 100), sp('2', 'query', 'db', '1', 10, 40), sp('3', 'cache', 'redis', '1', 60, 5)] }
const B = { spans: [sp('9', 'GET /x', 'web', undefined, 0, 220), sp('8', 'query', 'db', '9', 10, 160), sp('7', 'render', 'web', '9', 180, 20)] }

describe('diffTraces', () => {
  it('matches spans by path, not by ID, and orders by the size of the change', () => {
    const d = diffTraces(A, B)
    expect(d.rows.map((r) => [r.path, r.state])).toEqual([
      ['web GET /x', 'slower'],
      ['web GET /x > db query', 'slower'],
      ['web GET /x > web render', 'only_b'],
      ['web GET /x > redis cache', 'only_a'],
    ])
    expect(d.onlyA).toBe(1)
    expect(d.onlyB).toBe(1)
    expect(d.biggest?.path).toBe('web GET /x')
    expect(d.a.durationMs).toBe(100)
    expect(d.b.services).toEqual(['db', 'web'])
  })

  it('reads a small difference as the same and numbers a repeated path', () => {
    const r = { spans: [sp('1', 'root', 's', undefined, 0, 100), sp('2', 'call', 's', '1', 1, 10), sp('3', 'call', 's', '1', 20, 10)] }
    const r2 = { spans: [sp('a', 'root', 's', undefined, 0, 102), sp('b', 'call', 's', 'a', 1, 10), sp('c', 'call', 's', 'a', 20, 30)] }
    const d = diffTraces(r, r2)
    expect(d.rows.find((x) => x.path === 's root')?.state).toBe('same')
    expect(d.rows.find((x) => x.path === 's root > s call #2')?.state).toBe('slower')
    expect(d.biggest?.path).toBe('s root > s call #2')
  })

  it('reads a 30% change as a change', () => {
    const d = diffTraces({ spans: [sp('1', 'r', 's', undefined, 0, 100)] }, { spans: [sp('2', 'r', 's', undefined, 0, 130)] })
    expect(d.rows[0]).toMatchObject({ state: 'slower', deltaMs: 30 })
  })

  it('does not loop on a parent cycle and keeps an orphan as a top row', () => {
    const c = { spans: [sp('1', 'a', 's', '2', 0, 1), sp('2', 'b', 's', '1', 0, 1), sp('3', 'o', 's', 'gone', 0, 1)] }
    const d = diffTraces(c, c)
    expect(d.rows).toHaveLength(3)
    expect(d.rows.every((r) => r.state === 'same')).toBe(true)
    expect(d.biggest).toBeNull()
  })
})
