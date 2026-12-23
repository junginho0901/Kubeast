import { useCallback, useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'

import { useAIState } from '@/hooks/usePrometheusQuery'
import { api } from '@/services/api'
import { client } from '@/services/api/client'
import { hasPermission, parsePermissions } from '@/utils/permissions'
import { queryApi } from '../../api'
import type { Panel } from '../../model'
import { dashboardQueries, type Frame, type PanelRequest } from '../../queries'
import { READ_PERMISSION } from '../useAssist'
import type { AnalysisBand } from './bands'
import { anomalies, bands as anomalyRuns } from './anomaly'
import { forecast, type Trend } from './forecast'
import { outliers, type Outlier } from './outlier'
import type { AnalysisSeries } from './types'

// The analyses on the dashboard's view, from the panel menu. What reads and what does not:
//  - range comparison: one press = one request to the server (it reads at most six times, as the person) and no model
//  - anomaly bands: one read of the range before (the panel's first range query), made when the person turns it on
//  - trend and outlier series: no read; they work on the series the panel already holds
// Nothing here asks on its own, and no layer holds a value (C1, C7).

export const ANALYSIS_PERMISSION = 'ai.tool.dashboards_analysis'

/** Offered: the AI is on, and the analysis grant and the dashboard read are held on the cluster the dashboard reads. */
export function useAnalysisAccess(cluster: string): boolean {
  const ai = useAIState()
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, retry: false, staleTime: 30_000 })
  const matrix = parsePermissions(me.data?.permissions_matrix)
  return ai === 'on' && !!cluster && hasPermission(matrix, ANALYSIS_PERMISSION, cluster) && hasPermission(matrix, READ_PERMISSION, cluster)
}

// a series with the key its labels make, which the earlier range's series is matched by (a legend can rename the held one)
export type HeldSeries = AnalysisSeries & { key: string }
const labelKey = (labels: Record<string, string>): string =>
  Object.entries(labels).filter(([k]) => k !== '__name__').sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join(',')

type RangeRequest = Extract<PanelRequest, { kind: 'prometheus' }>

/** The range queries of Prometheus a panel sends: what its analysis reads (an instant query has no series over time). */
export const rangeRequests = (requests: PanelRequest[]): RangeRequest[] =>
  requests.filter((r): r is RangeRequest => r.kind === 'prometheus' && !r.instant && r.expr.trim() !== '')

/** The series a panel holds that can be analysed: lines over time, not a single value, a text or a native histogram. */
export function seriesOfFrames(frames: Frame[]): HeldSeries[] {
  return frames
    .filter((f) => !f.number && f.text === undefined && !f.histograms && f.group === undefined && f.times.length >= 2 && f.times.length === f.values.length)
    .map((f) => ({ name: f.name || Object.values(f.labels).join(', ') || f.refId, key: labelKey(f.labels), ref: f.refId, times: f.times, values: f.values }))
}

/** Whether the view puts the analyses in a panel's menu: allowed, a time series panel, on the view itself (not edited, not the large copy). */
export const analysisOffered = (i: { allowed: boolean; large: boolean; editing: boolean; kind: string | undefined }): boolean =>
  i.allowed && !i.large && !i.editing && i.kind === 'timeseries'

/** The top threshold step of a panel, the limit its series are told when they reach; none when it has no absolute step. */
export function limitOf(panel: Panel): number | undefined {
  const t = panel.fieldDefaults?.thresholds
  if (!t || t.mode !== 'absolute') return undefined
  const values = t.steps.map((s) => s.value).filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
  return values.length > 0 ? Math.max(...values) : undefined
}

/** Whether the menu offers anything: the dashboard is on the view, the panel is a time series with a range query and series. */
export const analysable = (panel: Panel, requests: PanelRequest[], series: AnalysisSeries[]): boolean =>
  panel.kind === 'timeseries' && rangeRequests(requests).length > 0 && series.length > 0

// ---- the range comparison: one request to the server

export interface CompareInput {
  cluster: string
  dashboardId: string
  requests: PanelRequest[]
}

/** The request body: the queries as written for the view and the range as the panel reads it; the model has no part in it. */
export function compareBody(i: CompareInput) {
  const reqs = rangeRequests(i.requests)
  const first = reqs[0]
  return {
    queries: reqs.slice(0, 12).map((r) => ({ ref_id: r.refId.slice(0, 16), store: 'prometheus', expr: r.expr, ...(r.source ? { source: r.source } : {}) })),
    window: first ? { start: first.start, end: first.end, step: first.step } : { start: 0, end: 0, step: 0 },
    dashboard_id: i.dashboardId,
  }
}

export interface CompareRow { series: string; before: number; after: number; delta: number; share: number }
export interface CompareQuery {
  ref_id: string
  skipped?: string
  series_total?: number
  series_more?: number
  before?: number
  after?: number
  delta?: number
  ratio?: number | null
  top?: CompareRow[]
  change_index?: number | null
}
export interface CompareAnswer {
  reads: number
  window: [number, number, number]
  previous: [number, number, number]
  queries: CompareQuery[]
  notes: string[]
  not_read_over_the_limit?: string[]
}

export interface Compare {
  busy: boolean
  answer: CompareAnswer | null
  failure: string
  // asks once; a second call while one runs or after it is ignored
  run: () => Promise<void>
}

const detailOf = (err: unknown): string => {
  const e = err as { response?: { data?: { detail?: unknown } }; message?: string }
  const detail = e?.response?.data?.detail
  return typeof detail === 'string' && detail ? detail : e?.message || 'failed'
}

export function useCompare(input: CompareInput): Compare {
  const [busy, setBusy] = useState(false)
  const [answer, setAnswer] = useState<CompareAnswer | null>(null)
  const [failure, setFailure] = useState('')
  const started = useRef(false)
  const latest = useRef(input)
  latest.current = input
  const run = useCallback(async () => {
    if (started.current) return
    started.current = true
    setBusy(true)
    try {
      const cur = latest.current
      const { data } = await client.post<CompareAnswer>('/ai/screen-analysis', compareBody(cur), { headers: { 'X-Cluster-Name': cur.cluster }, timeout: 90_000 })
      setAnswer(data)
    } catch (err) {
      setFailure(detailOf(err))
    } finally {
      setBusy(false)
    }
  }, [])
  return { busy, answer, failure, run }
}

/** The time of the change point the server named: its index in the chosen range at the range's step. */
export const changeTime = (window: [number, number, number], index: number): number => window[0] + index * window[2]

// ---- the anomaly bands: one read of the range before, once, while the toggle is on

/** The range before the panel's own, as long as it and ending where it starts; the read is the first range query of the panel. */
export function baselineRead(requests: PanelRequest[]): { cluster: string; expr: string; start: number; end: number; step: number; source?: string } | null {
  const r = rangeRequests(requests)[0]
  if (!r || !(r.end > r.start)) return null
  const len = r.end - r.start
  return { cluster: r.cluster, expr: r.expr, start: Math.max(1, r.start - len), end: r.start, step: r.step, ...(r.source ? { source: r.source } : {}) }
}

export function useBaseline(on: boolean, requests: PanelRequest[]): HeldSeries[] | null {
  const now = baselineRead(requests)
  // a refresh tick moves the range's start and end but not its length: keep the first read's range until the query, step or length changes, or the range has moved more than half its length
  const held = useRef<{ key: string; read: NonNullable<ReturnType<typeof baselineRead>> } | null>(null)
  if (!on || !now) held.current = null
  else {
    const key = `${now.cluster}|${now.source ?? ''}|${now.expr}|${now.step}|${now.end - now.start}`
    const cur = held.current
    if (!cur || cur.key !== key || Math.abs(now.start - cur.read.start) > (now.end - now.start) / 2) held.current = { key, read: now }
  }
  const read = held.current?.read ?? null
  const id = read ? `${read.cluster}|${read.source ?? ''}|${read.expr}|${read.start}|${read.end}|${read.step}` : ''
  const [got, setGot] = useState<{ id: string; series: HeldSeries[] } | null>(null)
  // one read per turning on (and per other query, step or length, or a range moved by over half its length, while it is on); never repeated on a refresh tick or a refocus
  useEffect(() => {
    if (!on || !read) return
    const ctl = new AbortController()
    const r = read
    void dashboardQueries.run(() => queryApi.range(r.cluster, r.expr, r.start, r.end, r.step, ctl.signal, 'dashboard/timeseries', r.source))
      .then((a) => {
        if (ctl.signal.aborted) return
        const list = a.available ? a.results ?? [] : []
        setGot({
          id,
          series: list.map((s) => ({
            name: labelKey(s.metric ?? {}) || '(no labels)',
            key: labelKey(s.metric ?? {}),
            times: s.points.map((p) => p.t),
            values: s.points.map((p) => (Number.isFinite(p.v) ? p.v : null)),
          })),
        })
      })
      .catch(() => { if (!ctl.signal.aborted) setGot({ id, series: [] }) })
    return () => ctl.abort()
    // the read is named by its id: the answer's request objects are new on each render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, id])
  return on && got && got.id === id ? got.series : null
}

/** The bands of the series that stand away from their own earlier range (matched by their labels); a series with no earlier one has none. */
export function bandsOf(series: HeldSeries[], baseline: HeldSeries[] | null): AnalysisBand[] {
  if (!baseline) return []
  const before = new Map(baseline.map((s) => [s.key, s]))
  const out: AnalysisBand[] = []
  for (const s of series) {
    const base = before.get(s.key) ?? (series.length === 1 && baseline.length === 1 ? baseline[0] : undefined)
    if (!base) continue
    for (const [a, z] of anomalyRuns(anomalies(s, base.values))) out.push({ kind: 'anomaly', series: s.name, from: s.times[a], to: s.times[z] })
  }
  return out
}

// ---- trend and outlier series: no read

export interface Trends { trends: Trend[]; outliers: Outlier[] }

export function trendsOf(series: AnalysisSeries[], limit?: number): Trends {
  const trends = series.map((s) => forecast(s, limit)).filter((t): t is Trend => t !== null)
  return { trends, outliers: outliers(series) }
}
