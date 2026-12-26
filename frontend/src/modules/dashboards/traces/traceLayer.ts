// What the trace drawer tells the floating chat (useAIContext): which trace on which cluster, what the read came to
// (loading, shown, not found, failed, no cluster) and, while a span's panel is open, that span and the state of its
// links: asking, or why a link is off or approximate. No attribute value, query or address goes in: the span is named
// by its id, name, service and namespace, a link by its kind and the reason Kubeast gave.

import type { AIContextInput } from '@/hooks/useAIContext'
import type { SpanLinkKind, SpanLinkResult } from '../links/spanLinkResult'
import { repeatedIds, type TraceAnswer, type TraceSpan } from './traceModel'
import type { PathState } from './criticalPath'

export type TraceViewState = 'loading' | 'shown' | 'not_found' | 'failed' | 'no_cluster'

// The open span's panel as SpanLinks reports it: the span and the link being asked or the last answer that stayed in place.
export interface SpanLinksState {
  span: Pick<TraceSpan, 'spanId' | 'name' | 'service' | 'namespace'>
  asking: SpanLinkKind | null
  result: SpanLinkResult | null
}

export interface TraceLayerInput {
  cluster: string
  traceId: string
  // the trace store it is read from, when not the default one
  source?: string
  state: TraceViewState
  reason?: string
  trace?: TraceAnswer
  open?: SpanLinksState | null
  // how many value links the open span has (their addresses and values are never told)
  valueLinks?: number
  // the "read the rest" of a long trace, once pressed: being read, read, or failed (the reason is the screen's)
  rest?: 'reading' | 'read' | 'failed'
  // the critical path of the waterfall: off, worked out (span count and service names) or not worked out
  criticalPath?: PathState | null
}

/** One line for what a link's click left in place; the links that went somewhere leave nothing. */
export function linkNote(result: SpanLinkResult | null): Record<string, unknown> | undefined {
  if (!result) return undefined
  switch (result.state) {
    case 'off': return { kind: result.kind, state: 'off', reason: result.reason }
    case 'failed': return { kind: result.kind, state: 'failed', reason: result.reason }
    case 'approximate':
      return { kind: result.kind, state: 'approximate', note: 'the lines are found by time and pod, not by trace ID', ...(result.dropped.length ? { left_out_labels: result.dropped } : {}) }
    case 'menu':
      return {
        kind: result.kind, state: 'queries',
        queries: result.queries.map((q) => q.name),
        ...(result.off.length ? { off: result.off.map((o) => ({ name: o.name, reason: o.reason })) } : {}),
      }
    default: return undefined
  }
}

const SAID: Record<TraceViewState, string> = {
  loading: 'being read',
  shown: 'drawn',
  not_found: 'not found in the cluster or namespaces the person may read',
  failed: 'could not be read',
  no_cluster: 'not read: no cluster is chosen',
}

export function traceLayer(i: TraceLayerInput): AIContextInput {
  const t = i.trace
  const counts = i.state === 'shown' && t
    ? { spans: t.spans.length, total: t.total, hidden_outside_scope: t.hidden, errors: t.errors, truncated: t.truncated || undefined, spans_with_repeated_id: repeatedIds(t) || undefined }
    : {}
  const open = i.open
  const link = open?.asking ? { kind: open.asking, state: 'asking' } : linkNote(open?.result ?? null)
  const opened = open ? ` · span "${open.span.name}" open${open.asking ? `, asking its ${open.asking} link` : ''}` : ''
  return {
    source: 'TraceDrawer',
    summary: `Trace ${i.traceId} on ${i.cluster || 'no cluster'}: ${SAID[i.state]}${i.state === 'shown' && t ? ` (${t.spans.length} spans${t.hidden ? `, ${t.hidden} outside the person's scope` : ''})` : ''}${opened}`,
    data: {
      screen: 'trace',
      trace_id: i.traceId,
      cluster: i.cluster || undefined,
      ...(i.source ? { trace_store: i.source } : {}),
      state: i.state,
      ...(i.reason ? { reason: i.reason } : {}),
      ...(i.rest ? { rest_of_trace: i.rest } : {}),
      ...(i.state === 'shown' && i.criticalPath ? { critical_path: i.criticalPath.state === 'on' ? { spans: i.criticalPath.spans, services: i.criticalPath.services } : { state: i.criticalPath.state } } : {}),
      ...counts,
      ...(open ? {
        open_span: { span_id: open.span.spanId, name: open.span.name, service: open.span.service, namespace: open.span.namespace },
        ...(link ? { link } : {}),
        ...(i.valueLinks ? { value_links: i.valueLinks } : {}),
      } : {}),
    },
  }
}
