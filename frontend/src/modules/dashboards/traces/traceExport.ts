// A trace already read, written as a file: Jaeger's JSON (the shape its UI exports) or OTLP JSON (resourceSpans). Both
// are made from the spans in hand, in the reader's scope, with their attributes as read (GenAI text too, which the
// reader may see); nothing is read again. IDs and times are as the store gave them (a span's start is RFC 3339).

import type { TraceAnswer, TraceSpan } from './traceModel'

const micros = (s: TraceSpan) => Math.round((Date.parse(s.start) || 0) * 1000)
const nanos = (s: TraceSpan) => String(BigInt(Date.parse(s.start) || 0) * 1000000n)
const endNanos = (s: TraceSpan) => String(BigInt(Date.parse(s.start) || 0) * 1000000n + BigInt(Math.round(Math.max(0, s.durationMs || 0) * 1e6)))
const KIND: Record<string, number> = { INTERNAL: 1, SERVER: 2, CLIENT: 3, PRODUCER: 4, CONSUMER: 5 }

/** Jaeger's JSON: { data: [{ traceID, spans, processes }] }, one process for each service. */
export function jaegerJson(trace: Pick<TraceAnswer, 'traceId' | 'spans'>): string {
  const services = [...new Set(trace.spans.map((s) => s.service || 'unknown'))].sort()
  const pid = new Map(services.map((s, i) => [s, `p${i + 1}`]))
  const processes = Object.fromEntries(services.map((s) => [pid.get(s), { serviceName: s, tags: [] }]))
  const spans = trace.spans.map((s) => ({
    traceID: trace.traceId,
    spanID: s.spanId,
    operationName: s.name,
    references: s.parentSpanId ? [{ refType: 'CHILD_OF', traceID: trace.traceId, spanID: s.parentSpanId }] : [],
    startTime: micros(s),
    duration: Math.round(Math.max(0, s.durationMs || 0) * 1000),
    tags: [
      ...Object.entries(s.attributes ?? {}).map(([key, value]) => ({ key, type: 'string', value })),
      ...(s.kind ? [{ key: 'span.kind', type: 'string', value: s.kind.toLowerCase() }] : []),
      ...(s.status === 'ERROR' ? [{ key: 'error', type: 'bool', value: true }] : []),
    ],
    logs: [],
    processID: pid.get(s.service || 'unknown'),
  }))
  return JSON.stringify({ data: [{ traceID: trace.traceId, spans, processes }] }, null, 2)
}

/** OTLP JSON: { resourceSpans: [{ resource, scopeSpans: [{ spans }] }] }, one resource for each service. */
export function otlpJson(trace: Pick<TraceAnswer, 'traceId' | 'spans'>): string {
  const by = new Map<string, TraceSpan[]>()
  for (const s of trace.spans) by.set(s.service || 'unknown', [...(by.get(s.service || 'unknown') ?? []), s])
  const resourceSpans = [...by.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([service, spans]) => ({
    resource: { attributes: [{ key: 'service.name', value: { stringValue: service } }] },
    scopeSpans: [{
      scope: { name: 'kubeast-export' },
      spans: spans.map((s) => ({
        traceId: trace.traceId,
        spanId: s.spanId,
        ...(s.parentSpanId ? { parentSpanId: s.parentSpanId } : {}),
        name: s.name,
        kind: KIND[(s.kind || '').toUpperCase()] ?? 0,
        startTimeUnixNano: nanos(s),
        endTimeUnixNano: endNanos(s),
        attributes: Object.entries(s.attributes ?? {}).map(([key, value]) => ({ key, value: { stringValue: value } })),
        status: s.status === 'ERROR' ? { code: 2, ...(s.statusMessage ? { message: s.statusMessage } : {}) } : {},
      })),
    }],
  }))
  return JSON.stringify({ resourceSpans }, null, 2)
}
