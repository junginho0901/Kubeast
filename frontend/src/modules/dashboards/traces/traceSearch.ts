// A TraceQL search's traces as the rows of a table panel, after Grafana's Tempo search table (trace ID, start, service,
// name, duration): each row is the trace's earliest matched span in the reader's scope, its service, name, start and
// duration, and how many spans matched. Not the trace's root span: the store's answer leaves the root out, since it may
// be outside the reader's cluster or namespaces (k8s-service traces.FoundTrace). Nothing more is read for a row.

import type { FoundTrace } from '../api'

export interface TraceRow {
  traceId: string
  // ms since 1970 of the earliest matched span; NaN when the store gave no time
  startMs: number
  service: string
  name: string
  durationMs: number
  matched: number
  // how many of the matched spans say they failed (see failed())
  errors: number
  // a span the search matched says it failed: status error, otel.status_code ERROR or error=true
  error?: true
  from?: FoundTrace['from']
}

/** The service a span names: its service.name, as a query that names or selects it gets it back. */
const serviceOf = (attributes: Record<string, string> | undefined) => attributes?.['service.name'] ?? attributes?.['resource.service.name'] ?? ''

/** Whether a matched span's attributes say it failed. */
export const failed = (attributes: Record<string, string> | undefined) =>
  attributes?.status === 'error' || attributes?.['otel.status_code'] === 'ERROR' || attributes?.error === 'true'

export function traceRows(traces: FoundTrace[]): TraceRow[] {
  return traces.map((t) => {
    const spans = [...(t.spans ?? [])].sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
    const first = spans[0]
    return {
      traceId: t.traceId,
      ...(t.from ? { from: t.from } : {}),
      startMs: first ? Date.parse(first.start) : NaN,
      service: first ? serviceOf(first.attributes) : '',
      name: first?.name ?? '',
      durationMs: first?.durationMs ?? 0,
      matched: t.matched ?? spans.length,
      errors: spans.filter((s) => failed(s.attributes)).length,
      ...(spans.some((s) => failed(s.attributes)) ? { error: true as const } : {}),
    }
  })
}

/** What a table of traces was read from: the search and the panel's read (its times). A new draw of the same read has the same key; a new read does not. */
export const searchKey = (search: { expr: string; start: string; end: string; limit: number } | undefined, readKey: string | undefined): string =>
  search ? [readKey ?? '', search.expr, search.start, search.end, search.limit].join('\n') : ''

/** The traces to show: what "Load more" read while it is still for this read, else what the panel read. */
export const tracesShown = <T,>(more: { key: string; traces: T[] } | null, key: string, given: T[]): T[] => (more && more.key === key ? more.traces : given)

export type TraceSort = { key: 'start' | 'duration' | 'service' | 'name' | 'matched' | 'errors'; desc: boolean } | null

export type TraceColumn = 'start' | 'service' | 'name' | 'duration' | 'matched' | 'errors'
/** The columns a person may hide, in the table's order; the pick box and the trace ID always stay. */
export const TRACE_COLUMNS: readonly TraceColumn[] = ['start', 'service', 'name', 'duration', 'matched', 'errors']

/** Whether a column is drawn: every one but those hidden (the pick box and the trace ID are never hidden). */
export const shownColumn = (hidden: ReadonlySet<string>, key: string): boolean => !(TRACE_COLUMNS as readonly string[]).includes(key) || !hidden.has(key)

/** The hidden set after a column is switched: the last shown column cannot be hidden. */
export function toggleColumn(hidden: ReadonlySet<TraceColumn>, key: TraceColumn): ReadonlySet<TraceColumn> {
  const next = new Set(hidden)
  if (next.has(key)) next.delete(key)
  else if (TRACE_COLUMNS.filter((c) => !next.has(c)).length > 1) next.add(key)
  return next
}

/** The sort as drawn: none while its column is hidden (the rows go back to the store's order, and show it again with the column). */
export const sortShown = (sort: TraceSort, hidden: ReadonlySet<string>): TraceSort => (sort && hidden.has(sort.key) ? null : sort)

/** The rows by a column: a time or a duration by its number, a service or a name by its text; none keeps the store's order (newest first). */
export function sortTraceRows(rows: TraceRow[], sort: TraceSort): TraceRow[] {
  if (!sort) return rows
  const sign = sort.desc ? -1 : 1
  return [...rows].sort((a, b) => {
    switch (sort.key) {
      case 'start': return sign * ((Number.isNaN(a.startMs) ? 0 : a.startMs) - (Number.isNaN(b.startMs) ? 0 : b.startMs))
      case 'duration': return sign * (a.durationMs - b.durationMs)
      case 'matched': return sign * (a.matched - b.matched)
      case 'errors': return sign * (a.errors - b.errors)
      default: return sign * a[sort.key].localeCompare(b[sort.key])
    }
  })
}
