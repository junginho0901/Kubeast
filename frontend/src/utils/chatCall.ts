// What a saved answer holds of one read that is no graph, drawn as a table, log lines or a trace list: the values come
// from the call's saved result (the tool's own answer, with what its filters left out already left out) and from nothing
// else, so the screen shows what the AI was given and never a second read of the store. A result that is not shaped as
// expected is no card (unknown = hidden).

import type { ChatChartQuery } from '@/utils/chatChart'
import { resultOf } from '@/utils/chatChart'

export const STORED_ROWS_MAX = 50
const CELL_MAX = 300

export type StoredValues =
  | { kind: 'table'; head: string[]; rows: string[][]; more: number }
  | { kind: 'logs'; lines: { time: string; line: string }[]; more: number }
  | { kind: 'traces'; traces: { id: string; spans: string; ms: string }[]; more: number }

const text = (v: unknown): string => {
  const s = typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : ''
  return s.length > CELL_MAX ? `${s.slice(0, CELL_MAX - 1)}…` : s
}

const labelsText = (metric: unknown): string =>
  metric && typeof metric === 'object' && !Array.isArray(metric)
    ? Object.entries(metric as Record<string, unknown>)
        .filter(([k]) => k !== '__name__')
        .map(([k, v]) => `${k}=${text(v)}`)
        .join(', ')
    : ''

/** The saved values of a read drawn as `query.kind`, or null when the call holds none of that shape. */
export function storedValuesOf(call: unknown, query: ChatChartQuery): StoredValues | null {
  const data = resultOf(call)
  if (!data) return null
  if (query.kind === 'table' && query.store === 'prometheus') {
    const results = data.results
    if (!Array.isArray(results) || results.length === 0) return null
    const rows: string[][] = []
    for (const r of results) {
      if (!r || typeof r !== 'object') continue
      const { metric, value } = r as { metric?: unknown; value?: unknown }
      if (typeof value !== 'number' || !Number.isFinite(value)) continue
      rows.push([labelsText(metric), String(value)])
    }
    if (rows.length === 0) return null
    return { kind: 'table', head: ['series', 'value'], rows: rows.slice(0, STORED_ROWS_MAX), more: Math.max(0, rows.length - STORED_ROWS_MAX) }
  }
  if (query.kind === 'logs') {
    const lines = data.lines
    if (!Array.isArray(lines) || lines.length === 0) return null
    const out: { time: string; line: string }[] = []
    for (const l of lines) {
      if (typeof l === 'string') out.push({ time: '', line: text(l) })
      else if (l && typeof l === 'object') {
        const { ts, line } = l as { ts?: unknown; line?: unknown }
        if (typeof line === 'string') out.push({ time: text(ts), line: text(line) })
      }
    }
    if (out.length === 0) return null
    return { kind: 'logs', lines: out.slice(0, STORED_ROWS_MAX), more: Math.max(0, out.length - STORED_ROWS_MAX) }
  }
  if (query.kind === 'table' && query.store === 'tempo') {
    const traces = data.traces
    if (!Array.isArray(traces) || traces.length === 0) return null
    // only the trace's ID, how many spans matched and how long: no span name, attribute or status text of a trace is drawn here
    const out: { id: string; spans: string; ms: string }[] = []
    for (const t of traces) {
      if (!t || typeof t !== 'object') continue
      const { traceId, matched, spans, durationMs } = t as { traceId?: unknown; matched?: unknown; spans?: unknown; durationMs?: unknown }
      if (typeof traceId !== 'string' || !/^[0-9a-fA-F]{1,32}$/.test(traceId)) continue
      const n = typeof matched === 'number' ? matched : Array.isArray(spans) ? spans.length : null
      out.push({ id: traceId, spans: n === null ? '' : String(n), ms: typeof durationMs === 'number' && Number.isFinite(durationMs) ? String(durationMs) : '' })
    }
    if (out.length === 0) return null
    return { kind: 'traces', traces: out.slice(0, STORED_ROWS_MAX), more: Math.max(0, out.length - STORED_ROWS_MAX) }
  }
  return null
}

/** The time of the saved message as the card says it, in the viewer's zone (`YYYY-MM-DD HH:mm`); '' when it is not a time. */
export function capturedTime(at: string | undefined): string {
  if (!at) return ''
  const d = new Date(at)
  if (!Number.isFinite(d.getTime())) return ''
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}
