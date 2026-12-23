import type { PrometheusRangeResponse } from '@/services/api/types'
import { alertRange } from '@/utils/dashboardLink'
import type { UsageRow } from './facts'
import { ENRICH_QUERY_OPTIONS } from './useEnrich'

// The use of a Pod over the span the alert is looked at over, drawn when the person asks for it (one range read per
// press). The request and the limit are the values the card already read from the Pod; nothing here asks anything.

export const GRAPH_MAX_POINTS = 120
export const GRAPH_MIN_STEP_SECONDS = 60
export const GRAPH_ORIGIN = 'alert-enrich'
// the lowest the rate window goes, so a long step still has samples inside it
const RATE_MIN_SECONDS = 300
// the room above the highest value, and the least gap (box percent) between the request line and the limit line
const HEADROOM = 1.1
const LINE_GAP = 2

const label = (v: string) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`

// The Pod's use summed over its containers (the pause container and the Pod's own cgroup row are left out).
export function usageGraphQuery(resource: 'cpu' | 'memory', namespace: string, pod: string, rateSeconds = RATE_MIN_SECONDS): string {
  const sel = `namespace=${label(namespace)},pod=${label(pod)},container!="",container!="POD"`
  return resource === 'cpu'
    ? `sum(rate(container_cpu_usage_seconds_total{${sel}}[${Math.max(RATE_MIN_SECONDS, rateSeconds)}s]))`
    : `sum(container_memory_working_set_bytes{${sel}})`
}

// The span of the alert's "Open in dashboards" link (15 minutes before it started to when it resolved, or now, an hour
// at least), in whole seconds, at most GRAPH_MAX_POINTS points.
export function usageGraphWindow(startsAt: string, resolvedAt: string | null, nowMs: number): { start: number; end: number; step: number } {
  const r = alertRange(startsAt, resolvedAt, nowMs) ?? { from: nowMs - 3_600_000, to: nowMs }
  const start = Math.floor(r.from / 1000)
  const end = Math.max(start + GRAPH_MIN_STEP_SECONDS, Math.floor(r.to / 1000))
  return { start, end, step: Math.max(GRAPH_MIN_STEP_SECONDS, Math.ceil((end - start) / GRAPH_MAX_POINTS)) }
}

export interface UsageGraphTarget { cluster: string; namespace: string; pod: string; startsAt: string; resolvedAt: string | null }

type RangeRead = (cluster: string, query: string, start: number, end: number, step: number, signal?: AbortSignal, origin?: string) => Promise<PrometheusRangeResponse>

// The one read of a pressed graph: kept as the card's other reads are (120 s, no retry, no read on focus or on a timer).
// `windowAt` is fixed when the graph is first shown, so the key does not move while it is.
export function usageGraphQueryOptions(cluster: string, row: UsageRow, target: UsageGraphTarget, windowAt: number, range: RangeRead) {
  const w = usageGraphWindow(target.startsAt, target.resolvedAt, windowAt)
  return {
    queryKey: ['alert-enrich', cluster, 'usage-graph', row.resource, target.namespace, target.pod, w.start, w.end],
    queryFn: ({ signal }: { signal?: AbortSignal }) => range(cluster, usageGraphQuery(row.resource, target.namespace, target.pod, w.step), w.start, w.end, w.step, signal, GRAPH_ORIGIN),
    enabled: cluster !== '',
    ...ENRICH_QUERY_OPTIONS,
  }
}

export interface UsageGraphModel {
  // SVG polyline points in a 0..100 box (y grows downward)
  points: string
  requestY: number | null
  limitY: number | null
  // in the row's unit (millicores, bytes)
  peak: number
  last: number
  // where the alert started: `x` in the box, or `off` when that time is outside the samples drawn; null when unknown
  started: { x: number } | { off: 'before' | 'after' } | null
}

// The line of the use with a line at the request and one at the limit. The top of the box is a tenth above the largest
// of the peak, the request and the limit, so the limit line is not cut at the edge; a limit within LINE_GAP of the
// request is drawn that much above it, so both show. cpu comes as cores and is turned into millicores to meet the request
// and the limit. null when the answer holds no sample.
export function usageGraphModel(answer: Pick<PrometheusRangeResponse, 'available' | 'results'> | undefined, resource: 'cpu' | 'memory', request: number | null, limit: number | null, startsAt = ''): UsageGraphModel | null {
  if (!answer || !answer.available) return null
  const raw = answer.results[0]?.points ?? []
  const scale = resource === 'cpu' ? 1000 : 1
  const samples = raw.filter((p) => Number.isFinite(p.t) && Number.isFinite(p.v)).map((p) => ({ t: p.t, v: p.v * scale }))
  if (samples.length === 0) return null
  const peak = Math.max(...samples.map((s) => s.v))
  const top = Math.max(peak, request ?? 0, limit ?? 0) * HEADROOM
  if (!(top > 0)) return null
  const t0 = samples[0].t
  const span = samples[samples.length - 1].t - t0
  const round = (n: number) => Math.round(n * 10) / 10
  const y = (v: number) => round(100 - (v / top) * 100)
  const x = (t: number) => (span > 0 ? round(((t - t0) / span) * 100) : 100)
  const requestY = request === null ? null : y(request)
  let limitY = limit === null ? null : y(limit)
  if (limitY !== null && requestY !== null && Math.abs(limitY - requestY) < LINE_GAP) limitY = round(Math.max(0, requestY - LINE_GAP))
  const at = Date.parse(startsAt) / 1000
  const started = Number.isNaN(at) ? null : at < t0 ? { off: 'before' as const } : at > t0 + span ? { off: 'after' as const } : { x: x(at) }
  return {
    started,
    points: samples.map((s) => `${x(s.t)},${y(s.v)}`).join(' '),
    requestY,
    limitY,
    peak,
    last: samples[samples.length - 1].v,
  }
}
