// One trace as k8s-service reads it by ID (internal/traces/tempo.go TraceResult and Span): the spans in the reader's
// scope — the cluster, and for a grant limited to namespaces those of them it may read pod logs in — errors first then
// by start, at most 300; the spans outside that scope are counted (hidden), never sent.

/** A span's status as k8s-service writes it (OTLP's code without STATUS_CODE_); a file's reader writes the same. */
export type SpanStatus = 'UNSET' | 'OK' | 'ERROR'

export interface TraceSpan {
  spanId: string
  parentSpanId?: string
  service?: string
  namespace?: string
  // the resource's k8s.pod.name, when it has one
  pod?: string
  // the resource's host.name, k8s.node.name and k8s.container.name (the waterfall's colour bases), when it has them
  host?: string
  node?: string
  container?: string
  name: string
  kind?: string
  // RFC 3339
  start: string
  durationMs: number
  status?: SpanStatus
  statusMessage?: string
  attributes?: Record<string, string>
}

/** How many spans of a trace repeat an ID another span holds: those a file's reader left out and those still among the spans. */
export function repeatedIds(trace: { spans: readonly { spanId: string }[]; duplicateIds?: number }): number {
  return (trace.duplicateIds ?? 0) + trace.spans.length - new Set(trace.spans.map((s) => s.spanId)).size
}

export interface TraceAnswer {
  traceId: string
  spans: TraceSpan[]
  // every span the store holds of the trace, those outside the reader's scope too
  total: number
  // the spans outside the reader's scope, counted and not sent
  hidden: number
  errors: number
  // the store's answer kept its first 300 spans
  truncated: boolean
  // the store said its answer holds only part of the trace
  partial?: boolean
  // attribute values the query pool cut at 1 KiB or left out past 1 MiB
  attributesCut?: number
  // a trace read from a file in the browser, whose spans past the limit were cut by the file reader, not by the store
  source?: 'file'
  // spans of a file that repeated an ID already held (the first is kept; the flame and the waterfall can place one span of an ID)
  duplicateIds?: number
}

// A trace ID as k8s-service takes it (traces.CheckTraceID): up to 32 hex digits.
export const TRACE_ID = /^[0-9a-fA-F]{1,32}$/
