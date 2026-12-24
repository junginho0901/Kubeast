// "Read again" under a saved chat answer's graph or read: one read of the same query, now, as the person who presses it,
// through the dashboards' query routes (their grant, their namespaces, their audit rows) and nothing the model wrote. The
// value the answer holds stays as it was stored; this one is drawn beside it and kept nowhere. Trace stores are left out:
// a trace's values are drawn from the tool result alone (the AI's trace reads leave the model's prompt and answer content
// out, and a second read of the store would not).

import type { ChatChartData, ChatChartQuery } from '@/utils/chatChart'
import type { StoredValues } from '@/utils/chatCall'
import { STORED_ROWS_MAX } from '@/utils/chatCall'
import { queryApi } from '../api'
import { resolveRange } from '../timeRange'

export type ReadAgainResult = { kind: 'series'; chart: ChatChartData } | { kind: 'values'; values: StoredValues }

const SERIES_MAX = 10
const POINTS_TARGET = 240

/** Whether a read can be made again here: a metrics or log store of a known cluster; never a trace store. */
export function mayReadAgain(q: ChatChartQuery): boolean {
  if (!q.cluster) return false
  if (q.store === 'prometheus') return q.kind === 'timeseries' || q.kind === 'table' || q.kind === undefined
  if (q.store === 'loki' || q.store === 'victorialogs') return q.kind === 'logs' || q.kind === 'timeseries'
  return false
}

const labelOf = (metric: Record<string, string> | undefined, fallback: string): string => {
  const text = Object.entries(metric ?? {}).filter(([k]) => k !== '__name__').map(([k, v]) => `${k}=${v}`).join(', ')
  return text || fallback
}

const chartOf = (q: ChatChartQuery, series: { metric?: Record<string, string>; points?: { t: number; v: number }[] }[], start: number, end: number, step: number): ReadAgainResult | null => {
  const kept = series
    .map((s) => ({ label: labelOf(s.metric, q.title || q.expr), points: (s.points ?? []).map((p) => [p.t, p.v] as [number, number]) }))
    .filter((s) => s.points.length > 0)
  if (kept.length === 0) return null
  return {
    kind: 'series',
    chart: {
      title: q.title || q.expr, unit: q.unit ?? '', promql: q.expr, step_seconds: step,
      start: new Date(start * 1000).toISOString(), end: new Date(end * 1000).toISOString(),
      series: kept.slice(0, SERIES_MAX), hidden_series: Math.max(0, kept.length - SERIES_MAX),
    },
  }
}

/** One read of the query as the person; null when it answers nothing to draw. Errors are the route's (the screen says them). */
export async function readAgain(q: ChatChartQuery, nowMs: number, signal?: AbortSignal): Promise<ReadAgainResult | null> {
  if (!mayReadAgain(q) || !q.cluster) throw new Error('not readable here')
  const range = resolveRange(q.range, nowMs)
  if (!range) throw new Error('range')
  const start = Math.floor(range.fromMs / 1000)
  const end = Math.ceil(range.toMs / 1000)
  const step = Math.max(15, Math.ceil((end - start) / POINTS_TARGET))
  if (q.store === 'prometheus') {
    if (q.kind === 'table') {
      const a = await queryApi.instant(q.cluster, q.expr, Math.floor(nowMs / 1000), signal)
      const rows = (a.results ?? []).filter((r) => typeof r.value === 'number').map((r) => [labelOf(r.metric, ''), String(r.value)])
      return rows.length === 0 ? null : { kind: 'values', values: { kind: 'table', head: ['series', 'value'], rows: rows.slice(0, STORED_ROWS_MAX), more: Math.max(0, rows.length - STORED_ROWS_MAX) } }
    }
    const a = await queryApi.range(q.cluster, q.expr, start, end, step, signal)
    return chartOf(q, a.results ?? [], start, end, step)
  }
  const startIso = new Date(start * 1000).toISOString()
  const endIso = new Date(end * 1000).toISOString()
  if (q.kind === 'logs') {
    const a = await queryApi.logql(q.cluster, q.expr, startIso, endIso, STORED_ROWS_MAX + 1, signal, undefined, q.namespace)
    const lines = (a.lines ?? []).map((l) => ({ time: l.ts, line: l.line }))
    return lines.length === 0 ? null : { kind: 'values', values: { kind: 'logs', lines: lines.slice(0, STORED_ROWS_MAX), more: Math.max(0, lines.length - STORED_ROWS_MAX) } }
  }
  const a = await queryApi.logMetric(q.cluster, q.expr, { start: startIso, end: endIso, step, instant: false }, signal, undefined, q.namespace)
  return chartOf(q, a.series ?? [], start, end, step)
}
