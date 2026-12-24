import { describe, expect, it } from 'vitest'

import type { SpanLinkResult } from '../links/spanLinkResult'
import { linkNote, traceLayer, type SpanLinksState } from './traceLayer'
import type { TraceAnswer } from './traceModel'

// What the trace drawer tells the floating chat: the trace and the state of its read, the open span, and what its links
// left in place — never an attribute value, a query or an address.

const TRACE = 'ab12'.repeat(8)
const answer: TraceAnswer = {
  traceId: TRACE, total: 9, hidden: 4, errors: 1, truncated: false,
  spans: [{ spanId: '0000000000000001', name: 'GET /pay', service: 'shop', namespace: 'apps', start: '2026-12-04T10:00:00Z', durationMs: 12, attributes: { 'user.email': 'a@b.c' } }],
}
const open = (over: Partial<SpanLinksState> = {}): SpanLinksState => ({ span: { spanId: '0000000000000001', name: 'GET /pay', service: 'shop', namespace: 'apps' }, asking: null, result: null, ...over })

describe('the trace drawer layer', () => {
  it('names the trace, the cluster and the read: loading, drawn, not found, failed, no cluster', () => {
    expect(traceLayer({ cluster: 'kind-a', traceId: TRACE, state: 'loading' }).summary).toContain('being read')
    const shown = traceLayer({ cluster: 'kind-a', traceId: TRACE, state: 'shown', trace: answer })
    expect(shown.source).toBe('TraceDrawer')
    expect(shown.summary).toContain('1 spans, 4 outside the person')
    expect(shown.data).toMatchObject({ screen: 'trace', trace_id: TRACE, cluster: 'kind-a', state: 'shown', spans: 1, total: 9, hidden_outside_scope: 4, errors: 1 })
    expect(traceLayer({ cluster: 'kind-a', traceId: TRACE, state: 'not_found' }).summary).toContain('not found')
    expect(traceLayer({ cluster: 'kind-a', traceId: TRACE, state: 'failed', reason: 'the pool did not answer' }).data).toMatchObject({ state: 'failed', reason: 'the pool did not answer' })
    expect(traceLayer({ cluster: '', traceId: TRACE, state: 'no_cluster' }).summary).toContain('no cluster is chosen')
  })

  it('names the open span by id, name, service and namespace, and holds no attribute', () => {
    const layer = traceLayer({ cluster: 'kind-a', traceId: TRACE, state: 'shown', trace: answer, open: open() })
    expect(layer.data).toMatchObject({ open_span: { span_id: '0000000000000001', name: 'GET /pay', service: 'shop', namespace: 'apps' } })
    expect(JSON.stringify(layer)).not.toContain('a@b.c')
    expect(layer.summary).toContain('span "GET /pay" open')
  })

  it('says a link is being asked, and why one stayed in place: off, failed, approximate, its queries', () => {
    const asking = traceLayer({ cluster: 'kind-a', traceId: TRACE, state: 'shown', trace: answer, open: open({ asking: 'spanToLogs' }) })
    expect(asking.data).toMatchObject({ link: { kind: 'spanToLogs', state: 'asking' } })
    const off: SpanLinkResult = { kind: 'spanToMetrics', state: 'off', reason: 'the cluster has no Prometheus Kubeast reads' }
    expect(linkNote(off)).toEqual({ kind: 'spanToMetrics', state: 'off', reason: 'the cluster has no Prometheus Kubeast reads' })
    expect(linkNote({ kind: 'spanToLogs', state: 'failed', reason: 'the pool answered 502' })).toMatchObject({ state: 'failed', reason: 'the pool answered 502' })
    const approx = linkNote({ kind: 'spanToLogs', state: 'approximate', href: '/explore?x=1&q=secret', dropped: ['container'] })
    expect(approx).toMatchObject({ state: 'approximate', left_out_labels: ['container'] })
    expect(JSON.stringify(approx)).not.toContain('secret')
    const menu = linkNote({ kind: 'spanToMetrics', state: 'menu', queries: [{ name: 'CPU', store: 'prometheus', href: '/explore?q=up' }], off: [{ name: 'Latency', reason: 'no trace store' }] })
    expect(menu).toEqual({ kind: 'spanToMetrics', state: 'queries', queries: ['CPU'], off: [{ name: 'Latency', reason: 'no trace store' }] })
    expect(JSON.stringify(menu)).not.toContain('/explore')
  })

  it('has no link and no open span once the span panel closes, and a link that went somewhere leaves nothing', () => {
    expect(linkNote(null)).toBeUndefined()
    expect(linkNote({ kind: 'spanToPod', state: 'pod', namespace: 'apps', pod: 'shop-1' })).toBeUndefined()
    const closed = traceLayer({ cluster: 'kind-a', traceId: TRACE, state: 'shown', trace: answer, open: null })
    expect(closed.data).not.toHaveProperty('open_span')
    expect(closed.data).not.toHaveProperty('link')
  })
})

describe('the value links and the rest of a long trace in the chat', () => {
  const input = { cluster: 'c1', traceId: 'ab12', state: 'shown' as const, open: { span: { spanId: '0000000000000001', name: 'GET /pay', service: 'shop', namespace: 'apps' }, asking: null, result: null } }
  it('tells how many value links the open span has, never an address or a value', () => {
    const l = traceLayer({ ...input, valueLinks: 2 })
    expect(l.data).toMatchObject({ open_span: { name: 'GET /pay' }, value_links: 2 })
    expect(JSON.stringify(l)).not.toMatch(/https?:/)
    expect(traceLayer({ ...input, valueLinks: 0 }).data).not.toHaveProperty('value_links')
  })
  it('says the rest of the trace is being read, read or failed once it was pressed', () => {
    for (const rest of ['reading', 'read', 'failed'] as const) expect(traceLayer({ ...input, rest }).data).toMatchObject({ rest_of_trace: rest })
    expect(traceLayer(input).data).not.toHaveProperty('rest_of_trace')
  })
})

describe('the critical path in the chat', () => {
  const input = { cluster: 'c1', traceId: 'ab12', state: 'shown' as const }
  it('names the span count and the services, tells off and not worked out apart, and tells nothing before the waterfall reports', () => {
    expect(traceLayer({ ...input, criticalPath: { state: 'on', spans: 4, services: ['db', 'api'] } }).data).toMatchObject({ critical_path: { spans: 4, services: ['db', 'api'] } })
    expect(traceLayer({ ...input, criticalPath: { state: 'off' } }).data).toMatchObject({ critical_path: { state: 'off' } })
    expect(traceLayer({ ...input, criticalPath: { state: 'not_counted' } }).data).toMatchObject({ critical_path: { state: 'not_counted' } })
    expect(traceLayer(input).data).not.toHaveProperty('critical_path')
    expect(traceLayer({ ...input, state: 'loading', criticalPath: { state: 'off' } }).data).not.toHaveProperty('critical_path')
  })
})
