import { describe, expect, it } from 'vitest'

import { deepDeps } from './deepDeps'
import type { TraceSpan } from './traceModel'

const sp = (spanId: string, service: string, parentSpanId?: string): TraceSpan => ({ spanId, parentSpanId, service, name: spanId, start: '2026-01-01T00:00:00Z', durationMs: 1 })

describe('deepDeps', () => {
  it('counts calls and traces per edge and finds the longest chain', () => {
    const t1 = { spans: [sp('1', 'web'), sp('2', 'api', '1'), sp('3', 'db', '2'), sp('4', 'db', '2')] }
    const t2 = { spans: [sp('a', 'web'), sp('b', 'api', 'a'), sp('c', 'cache', 'b')] }
    const d = deepDeps([t1, t2])
    expect(d.basedOn).toBe(2)
    expect(d.edges.map((e) => [e.from, e.to, e.calls, e.traces])).toEqual([['api', 'db', 2, 1], ['web', 'api', 2, 2], ['api', 'cache', 1, 1]])
    expect(d.depth).toBe(3)
    expect(d.chain[0]).toBe('web')
  })

  it('ignores same-service calls and parents that were not read, and ends on a cycle', () => {
    const t = { spans: [sp('1', 'a'), sp('2', 'a', '1'), sp('3', 'b', 'x'), sp('4', 'b', '1'), sp('5', 'a', '4')] }
    const d = deepDeps([t])
    expect(d.edges.map((e) => `${e.from}>${e.to}`).sort()).toEqual(['a>b', 'b>a'])
    expect(d.depth).toBe(2)
  })

  it('is empty for no traces', () => {
    expect(deepDeps([])).toEqual({ basedOn: 0, edges: [], depth: 0, chain: [], failed: [] })
  })
})
