// The statistics of a trace's spans: for each service and each span name, how many spans, the time they took in all,
// the time of their own (the span's duration less the time its children cover), the longest and the failed ones. Worked
// out on the spans already read; nothing is read again.

import type { TraceSpan } from './traceModel'

export interface StatRow {
  key: string
  count: number
  totalMs: number
  selfMs: number
  maxMs: number
  errors: number
}

export type StatBy = 'service' | 'name'

const startOf = (s: TraceSpan) => {
  const t = Date.parse(s.start)
  return Number.isNaN(t) ? 0 : t
}

/** Each span's own time: its duration less the union of its children's intervals inside it, never below 0. */
export function selfTimes(spans: TraceSpan[]): Map<string, number> {
  const ids = new Set(spans.map((s) => s.spanId))
  const kids = new Map<string, TraceSpan[]>()
  for (const s of spans) {
    if (s.parentSpanId && s.parentSpanId !== s.spanId && ids.has(s.parentSpanId)) {
      const list = kids.get(s.parentSpanId) ?? []
      list.push(s)
      kids.set(s.parentSpanId, list)
    }
  }
  const out = new Map<string, number>()
  for (const s of spans) {
    const from = startOf(s)
    const to = from + Math.max(0, s.durationMs || 0)
    const spans2 = (kids.get(s.spanId) ?? [])
      .map((k) => [Math.max(from, startOf(k)), Math.min(to, startOf(k) + Math.max(0, k.durationMs || 0))] as const)
      .filter(([a, b]) => b > a)
      .sort((a, b) => a[0] - b[0])
    let covered = 0
    let edge = -Infinity
    for (const [a, b] of spans2) {
      const left = Math.max(a, edge)
      if (b > left) covered += b - left
      edge = Math.max(edge, b)
    }
    out.set(s.spanId, Math.max(0, (to - from) - covered))
  }
  return out
}

/** The rows of the statistics table, the most total time first. */
export function statsOf(spans: TraceSpan[], by: StatBy): StatRow[] {
  const self = selfTimes(spans)
  const rows = new Map<string, StatRow>()
  for (const s of spans) {
    const key = (by === 'service' ? s.service : s.name) || '-'
    const row = rows.get(key) ?? { key, count: 0, totalMs: 0, selfMs: 0, maxMs: 0, errors: 0 }
    const d = Math.max(0, s.durationMs || 0)
    row.count += 1
    row.totalMs += d
    row.selfMs += self.get(s.spanId) ?? 0
    row.maxMs = Math.max(row.maxMs, d)
    if (s.status === 'ERROR') row.errors += 1
    rows.set(key, row)
  }
  return [...rows.values()].sort((a, b) => b.totalMs - a.totalMs || a.key.localeCompare(b.key))
}
