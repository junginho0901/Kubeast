import { describe, expect, it } from 'vitest'

import { criticalStretches, pathState } from './criticalPath'
import type { TraceSpan } from './traceModel'

const span = (id: string, parent: string | undefined, startMs: number, durationMs: number, service: string): TraceSpan =>
  ({ spanId: id, parentSpanId: parent, name: `op-${id}`, service, start: new Date(Date.parse('2026-01-01T00:00:00Z') + startMs).toISOString(), durationMs })

describe('what the chat is told of the critical path', () => {
  const spans = [span('a', undefined, 0, 100, 'web'), span('b', 'a', 10, 70, 'api'), span('c', 'b', 20, 50, 'db'), span('d', 'a', 85, 10, 'web')]
  it('is off when not asked for, and a count with the services that hold most of its time (five at most) when worked out', () => {
    expect(pathState(spans, null)).toEqual({ state: 'off' })
    const on = pathState(spans, criticalStretches(spans))
    expect(on.state).toBe('on')
    if (on.state === 'on') {
      expect(on.spans).toBeGreaterThan(0)
      expect(on.services.length).toBeLessThanOrEqual(5)
      expect(on.services[0]).toBe('db')
    }
    const many = Array.from({ length: 9 }, (_, i) => span(`s${i}`, i === 0 ? undefined : 's0', i * 10, 9, `svc${i}`))
    const p = pathState(many, criticalStretches(many))
    expect(p.state === 'on' && p.services.length).toBeLessThanOrEqual(5)
  })
  it('is not worked out, not an empty path, when no span is on it', () => {
    expect(pathState(spans, new Map())).toEqual({ state: 'not_counted' })
    expect(pathState([], criticalStretches([]))).toEqual({ state: 'not_counted' })
  })
  it('carries no time and no span name', () => {
    expect(JSON.stringify(pathState(spans, criticalStretches(spans)))).not.toMatch(/op-|\d{4}-/)
  })
})
