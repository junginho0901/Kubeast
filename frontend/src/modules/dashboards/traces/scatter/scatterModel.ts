// A search's traces as points on a plane: the time a trace started across, how long it took up, and the ones that
// failed drawn in another shape (colour alone says nothing to everyone). At most MAX_POINTS are drawn, and the chart
// says "M of N": the failed and the slowest are kept first, so a thinned chart still shows what a person looks for.

import type { TraceRow } from '../traceSearch'

export const MAX_POINTS = 500

export interface ScatterPoint {
  traceId: string
  // 0..1 along the time and the duration
  x: number
  y: number
  startMs: number
  durationMs: number
  error: boolean
}

export interface Scatter {
  points: ScatterPoint[]
  // the traces with a time, and how many of them are drawn
  total: number
  shown: number
  minMs: number
  maxMs: number
  maxDurationMs: number
}

export function scatterOf(rows: TraceRow[], max = MAX_POINTS): Scatter {
  const timed = rows.filter((r) => !Number.isNaN(r.startMs))
  const rank = (r: TraceRow) => (r.error ? Infinity : r.durationMs)
  const kept = timed.length <= max ? timed : [...timed].sort((a, b) => rank(b) - rank(a) || a.traceId.localeCompare(b.traceId)).slice(0, max)
  let minMs = Infinity
  let maxMs = -Infinity
  let maxDurationMs = 0
  for (const r of kept) {
    minMs = Math.min(minMs, r.startMs)
    maxMs = Math.max(maxMs, r.startMs)
    maxDurationMs = Math.max(maxDurationMs, r.durationMs)
  }
  if (!Number.isFinite(minMs)) {
    minMs = 0
    maxMs = 0
  }
  const span = Math.max(maxMs - minMs, 1)
  const points = kept.map<ScatterPoint>((r) => ({
    traceId: r.traceId,
    x: maxMs === minMs ? 0.5 : (r.startMs - minMs) / span,
    y: maxDurationMs > 0 ? r.durationMs / maxDurationMs : 0,
    startMs: r.startMs,
    durationMs: r.durationMs,
    error: r.error === true,
  }))
  return { points, total: timed.length, shown: points.length, minMs, maxMs, maxDurationMs }
}

/** The two traces picked, in the order pressed: pressing a third drops the oldest pick, pressing a picked one lifts it. */
export function togglePick(picks: string[], id: string): string[] {
  if (picks.includes(id)) return picks.filter((p) => p !== id)
  return [...picks, id].slice(-2)
}
