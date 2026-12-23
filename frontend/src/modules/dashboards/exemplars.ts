// A time series panel's exemplars (signal link ⑥: from a metric's point to its trace). They are read only for a range
// query whose exemplar toggle is on, by a time series panel that is near the screen in a tab that is shown (the panel's
// own reads' gate), with the range and step of its series read, so two panels asking the same query share one read
// and a refresh of the same range asks nothing again. A cluster whose answer said the exemplars are off (its signal
// links off) is asked no more for a minute.

import { useRef } from 'react'
import { useQueries } from '@tanstack/react-query'

import { queryApi, type ExemplarAnswer } from './api'
import { dashboardQueries, type PanelRequest } from './queries'
import { seriesName } from './format'

// The most points a panel draws, all its queries together; the rest are counted ("n more"). The server keeps at most 500
// a query, one a step of each series.
export const EXEMPLARS_DRAWN = 1000
// How long a cluster that answered off is not asked again.
export const OFF_KEPT_MS = 60_000

export interface ExemplarRequest {
  refId: string
  cluster: string
  source?: string
  expr: string
  start: number
  end: number
  step: number
}

export interface ExemplarPoint {
  refId: string
  // seconds since 1970
  t: number
  v: number
  // the series the exemplar was taken for, and its name as the panel writes a series of no legend
  series: Record<string, string>
  seriesName: string
  // the exemplar's own labels (its trace ID among them)
  labels: Record<string, string>
  traceId?: string
}

export interface ExemplarResult {
  points: ExemplarPoint[]
  // points the server's caps left out
  more: number
  // why none were read (the cluster's signal links off)
  off?: string
  // the cluster has no Prometheus
  unavailable?: boolean
}

/** A panel's exemplars: its queries' points in time order, at most EXEMPLARS_DRAWN, and what they did not draw. */
export interface PanelExemplars {
  points: ExemplarPoint[]
  more: number
  off?: string
  // a read that failed, in its words; the drawing of the series stands
  failed?: string
  loading: boolean
}

/** The exemplar reads of a panel's requests: its range queries whose toggle is on, with their range and step. */
export function exemplarRequests(kind: string, requests: PanelRequest[]): ExemplarRequest[] {
  if (kind !== 'timeseries') return []
  const out: ExemplarRequest[] = []
  for (const r of requests) {
    if (r.kind === 'prometheus' && r.exemplar && !r.instant) out.push({ refId: r.refId, cluster: r.cluster, ...(r.source ? { source: r.source } : {}), expr: r.expr, start: r.start, end: r.end, step: r.step })
  }
  return out
}

/** The query key of an exemplar read: the series read's own (requestKey) under 'exemplars', so identical panels share it. */
export function exemplarKey(r: ExemplarRequest): unknown[] {
  return ['dashboards', 'exemplars', r.cluster, r.source ?? '', r.expr, r.start, r.end, r.step]
}

// clusters that answered off, until when
const offUntil = new Map<string, { until: number; why: string }>()

/** Forgets the clusters that answered off (the answer is the cluster's settings, the same for everyone; tests start clean). */
export function forgetExemplarsOff(): void {
  offUntil.clear()
}

/** One exemplar read: nothing sent for a cluster that answered off within OFF_KEPT_MS. */
export async function runExemplars(r: ExemplarRequest, signal?: AbortSignal, now: () => number = Date.now): Promise<ExemplarResult> {
  const off = offUntil.get(r.cluster)
  if (off && off.until > now()) return { points: [], more: 0, off: off.why }
  const answer: ExemplarAnswer = await dashboardQueries.run(() => queryApi.exemplars(r.cluster, r.expr, r.start, r.end, r.step, signal, r.source))
  if (answer.off) {
    offUntil.set(r.cluster, { until: now() + OFF_KEPT_MS, why: answer.off })
    return { points: [], more: 0, off: answer.off }
  }
  offUntil.delete(r.cluster)
  if (answer.available === false) return { points: [], more: 0, unavailable: true }
  const points: ExemplarPoint[] = []
  for (const s of answer.results ?? []) {
    const series = s.metric ?? {}
    const name = seriesName(series)
    for (const e of s.exemplars ?? []) {
      if (typeof e.t !== 'number' || typeof e.v !== 'number' || !Number.isFinite(e.t) || !Number.isFinite(e.v)) continue
      points.push({ refId: r.refId, t: e.t, v: e.v, series, seriesName: name, labels: e.labels ?? {}, ...(e.traceId ? { traceId: e.traceId } : {}) })
    }
  }
  return { points, more: answer.more ?? 0 }
}

/** The panel's exemplars from its reads: the points in time order, cut at EXEMPLARS_DRAWN (the newest kept). */
export function mergeExemplars(results: (ExemplarResult | undefined)[], failed?: string, loading = false): PanelExemplars {
  const all = results.flatMap((r) => r?.points ?? []).sort((a, b) => a.t - b.t || a.v - b.v)
  const cut = Math.max(0, all.length - EXEMPLARS_DRAWN)
  const off = results.find((r) => r?.off)?.off
  return {
    points: cut > 0 ? all.slice(cut) : all,
    more: cut + results.reduce((n, r) => n + (r?.more ?? 0), 0),
    ...(off ? { off } : {}),
    ...(failed ? { failed } : {}),
    loading,
  }
}

/**
 * The query options of a panel's exemplar reads, as the series reads take theirs (usePanelResult): kept until the key
 * changes (a refresh of the same range asks nothing; one that moves the range is a new key), no retry, nothing on focus
 * or reconnect, nothing while not enabled.
 */
export function exemplarQueries(requests: ExemplarRequest[], enabled: boolean) {
  return requests.map((r) => ({
    queryKey: exemplarKey(r),
    queryFn: ({ signal }: { signal: AbortSignal }) => runExemplars(r, signal),
    enabled,
    staleTime: Infinity,
    gcTime: 120_000,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  }))
}

/**
 * A panel's exemplars, read through the query cache with the panel's own gate (enabled: near the screen, tab shown,
 * width known); none for a panel with no exemplar read. A failed read is said, never the drawing's failure.
 */
export function useExemplars(requests: ExemplarRequest[], enabled: boolean): PanelExemplars | null {
  const reads = useQueries({ queries: exemplarQueries(requests, enabled) })
  // the same answers give the same object, so the panel draws its layer again only for new points
  const kept = useRef<{ answers: unknown[]; failed?: string; loading: boolean; merged: PanelExemplars } | null>(null)
  if (requests.length === 0) return null
  const answers = reads.map((q) => q.data)
  const error = reads.find((q) => q.isError)?.error
  const failed = error ? errorWords(error) : undefined
  const loading = reads.some((q) => q.isPending && q.fetchStatus !== 'idle')
  const k = kept.current
  if (k && k.failed === failed && k.loading === loading && k.answers.length === answers.length && k.answers.every((a, i) => a === answers[i])) return k.merged
  const merged = mergeExemplars(answers as (ExemplarResult | undefined)[], failed, loading)
  kept.current = { answers, failed, loading, merged }
  return merged
}

function errorWords(error: unknown): string {
  const e = error as { response?: { data?: { detail?: unknown } }; message?: string }
  const detail = e?.response?.data?.detail
  return typeof detail === 'string' && detail ? detail : e?.message || String(error)
}

/** The point nearest the pointer within radius pixels, or null: points in time order, so only those near in time are measured. */
export function hitExemplar(
  points: ExemplarPoint[],
  at: { left: number; top: number },
  pos: { x: (t: number) => number; y: (v: number) => number; t: (left: number) => number },
  radius = 8,
): number | null {
  if (points.length === 0 || !(at.left >= 0) || !(at.top >= 0)) return null
  const lo = lowerBound(points, Math.min(pos.t(at.left - radius), pos.t(at.left + radius)))
  const hiT = Math.max(pos.t(at.left - radius), pos.t(at.left + radius))
  let best: number | null = null
  let bestD = radius * radius
  for (let i = lo; i < points.length && points[i].t <= hiT; i++) {
    const dx = pos.x(points[i].t) - at.left
    const dy = pos.y(points[i].v) - at.top
    const d = dx * dx + dy * dy
    if (d <= bestD) {
      best = i
      bestD = d
    }
  }
  return best
}

function lowerBound(points: ExemplarPoint[], t: number): number {
  let lo = 0
  let hi = points.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (points[mid].t < t) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** An exemplar's own labels other than its trace ID's, as name=value, for its tooltip. */
export function otherLabels(p: ExemplarPoint): string {
  return Object.entries(p.labels)
    .filter(([, v]) => !(p.traceId && v.toLowerCase() === p.traceId))
    .map(([k, v]) => `${k}=${v}`)
    .join(', ')
}
