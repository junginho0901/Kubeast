import { describe, expect, it } from 'vitest'

import type { TraceSpan } from './traceModel'
import { COLOR_BASES, barToken, basisValueOf, basisValues, legend } from './waterfall'

const span = (id: string, extra: Partial<TraceSpan> = {}): TraceSpan => ({ spanId: id, name: `op-${id}`, start: '2026-01-01T00:00:00Z', durationMs: 1, ...extra })

describe('the waterfall color basis: namespace, host, node, container (SZ-G4)', () => {
  it('offers the four resource bases after the three', () => {
    expect(COLOR_BASES).toEqual(['service', 'status', 'kind', 'namespace', 'host', 'node', 'container'])
  })
  it('reads each from the span, the resource attribute with or without its prefix', () => {
    // the shape of the store's answer (k8s-service's Span): the resource values are fields of the span
    const s = span('1', { namespace: 'web', host: 'h1', node: 'n1', container: 'app' })
    expect(basisValueOf(s, 'namespace')).toBe('web')
    expect(basisValueOf(s, 'host')).toBe('h1')
    expect(basisValueOf(s, 'node')).toBe('n1')
    expect(basisValueOf(s, 'container')).toBe('app')
    // a trace read from a file keeps them among its attributes
    const f = span('9', { attributes: { 'host.name': 'h2', 'resource.k8s.node.name': 'n2', 'k8s.container.name': 'sidecar' } })
    expect([basisValueOf(f, 'host'), basisValueOf(f, 'node'), basisValueOf(f, 'container')]).toEqual(['h2', 'n2', 'sidecar'])
    expect(basisValueOf(span('2', { attributes: { 'k8s.namespace.name': 'db' } }), 'namespace')).toBe('db')
    expect(basisValueOf(span('3'), 'node')).toBe('')
  })
  it('colours by the value, neutral for none, red for ERROR, with the values sorted in the legend', () => {
    const spans = [span('1', { host: 'b' }), span('2', { host: 'a' }), span('3'), span('4', { status: 'ERROR', host: 'a' })]
    const values = basisValues(spans, 'host')
    expect(values).toEqual(['a', 'b'])
    const tokens = new Map(values.map((v, i) => [v, `series-${i + 1}`]))
    expect(barToken(spans[0], 'host', tokens)).toBe('series-2')
    expect(barToken(spans[2], 'host', tokens)).toBe('neutral')
    expect(barToken(spans[3], 'host', tokens)).toBe('state-crit')
    expect(legend('host', tokens, spans, 'not set').map((e) => e.label)).toEqual(['ERROR', 'a', 'b', 'not set'])
  })
})
