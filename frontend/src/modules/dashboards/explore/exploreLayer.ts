// What Explore tells the floating chat (useAIContext): the query run, its store, cluster, range and panel kind, and
// its answer as the panel shows it — the series with their latest values or the newest lines — or, while there is
// none, why, in the state the panel's own line comes from (panelState): not run yet, reading, past the read limit,
// refused, failed, no Prometheus, outside the person's namespaces, no data. Never a count of an answer it has not read.
// Of an answer kept on screen after its run again failed or met the limit, only when it was read and how old it was
// then (refresh_failed), with the state and the reason: no series, value, line or name of that older answer (#895).

import type { AIContextInput } from '@/hooks/useAIContext'
import { WORDS } from '../dashboardLayer'
import type { PanelRead } from '../usePanelResult'
import { panelState, refreshFailedShown, retryAfterSeconds, staleDrawing, type PanelState } from '../panelState'
import type { QueryStore } from './completion'
import { traceRows } from '../traces/traceSearch'

export interface ExploreShown {
  store: QueryStore
  cluster: string
  // the text in the box
  written: string
  ran: null | { expr: string; kind: string; from: string; to: string; fromMs: number; toMs: number }
  read: PanelRead | null
  // the screen shows no query box: the cluster has no source for this store (store_missing), or for none of them (nothing_here)
  blocked?: 'store_missing' | 'nothing_here'
}

export type ExploreState = 'not_run' | PanelState

const SERIES_TOLD = 10
const LINES_TOLD = 5
const LINE_CHARS = 200

function reasonOf(err: unknown): string {
  const e = err as { response?: { data?: { detail?: unknown } }; message?: string }
  const detail = e?.response?.data?.detail
  return typeof detail === 'string' && detail.trim() ? detail.trim() : e?.message || String(err)
}

export function stateOf(s: ExploreShown): ExploreState {
  if (!s.ran) return 'not_run'
  return s.read ? panelState(s.read) : 'loading'
}

export function exploreLayer(s: ExploreShown): AIContextInput {
  const language = s.store === 'victorialogs' ? 'LogsQL' : s.store === 'loki' ? 'LogQL' : s.store === 'tempo' ? 'TraceQL' : 'PromQL'
  if (s.blocked) {
    const said = s.blocked === 'nothing_here' ? 'the cluster has no source to ask' : `the cluster has no source for ${s.store}`
    return { source: 'base', summary: `Explore · ${language} on ${s.cluster || 'no cluster'} · ${said}`, data: { screen: 'explore', store: s.store, language, cluster: s.cluster, state: s.blocked } }
  }
  const state = stateOf(s)
  const data: Record<string, unknown> = { screen: 'explore', store: s.store, language, cluster: s.cluster, state }
  if (!s.ran) {
    if (s.written.trim()) data.written = s.written
    return { source: 'base', summary: `Explore · ${language} on ${s.cluster || 'no cluster'} · no query run yet`, data }
  }
  const ran = s.ran
  data.query = ran.expr
  data.panel_kind = ran.kind
  data.range = { from: ran.from, to: ran.to, from_ms: ran.fromMs, to_ms: ran.toMs }
  if (s.written !== ran.expr) data.written = s.written
  const read = s.read
  let said: string = state === 'too_heavy' ? WORDS.too_heavy : state.replace('_', ' ')
  if ((state === 'refused' || state === 'failed' || state === 'limited' || state === 'too_heavy' || state === 'refresh_failed') && read?.error) data.reason = reasonOf(read.error)
  if (state === 'limited') {
    const wait = retryAfterSeconds(read?.error)
    if (wait !== null) data.retry_after_s = wait
    said = wait === null ? 'read limit reached' : `read limit reached, the next read in ${wait} s`
  }
  // a run again that failed or met the limit while the answer before stays drawn: when that answer was read and how old
  // it was when the run failed, and nothing of the answer itself
  const stale = read ? staleDrawing(read) : null
  if (stale) {
    const told = refreshFailedShown(stale)
    data.refresh_failed = told
    said = `${state === 'limited' ? said : 'refresh failed'}; the screen still draws what was read ${told.age_s} s before it, its values not sent`
  }
  // the metric names the query pool said lie outside the person's namespaces, no others
  const outOfScope = read?.result?.outOfScope ?? []
  if ((state === 'out_of_scope' || state === 'shown') && outOfScope.length > 0) data.out_of_scope = outOfScope
  if (state === 'out_of_scope') said = `outside your namespaces: ${outOfScope.join(', ')}`
  const r = state === 'shown' ? read?.result : null
  if (r) {
    let drawn: string
    if (r.logs.length > 0) {
      data.log_lines = r.logs.length
      data.log_lines_cut = r.logsTruncated
      data.newest_lines = r.logs.slice(0, LINES_TOLD).map((l) => ({ ts: l.ts, namespace: l.namespace, pod: l.pod, container: l.container, line: l.line.slice(0, LINE_CHARS) }))
      drawn = `${r.logs.length} lines`
    } else if ((r.traces?.length ?? 0) > 0 && r.frames.length === 0) {
      // a search's traces: their IDs and first spans as the table shows them (the reader's scope only)
      data.traces = r.traces?.length
      data.first_traces = traceRows(r.traces ?? []).slice(0, LINES_TOLD).map((t) => ({ trace_id: t.traceId, service: t.service, name: t.name, duration_ms: t.durationMs }))
      drawn = `${r.traces?.length} traces`
    } else if (r.trace && r.frames.length === 0) {
      data.spans = r.trace.spans.length
      data.hidden_spans = r.trace.hidden
      drawn = `${r.trace.spans.length} spans of trace ${r.trace.traceId}`
    } else {
      data.series = r.frames.length
      data.more_series = r.moreSeries
      data.latest = r.frames.slice(0, SERIES_TOLD).map((f) => {
        let last: number | null = null
        for (let i = f.values.length - 1; i >= 0; i--) if (f.values[i] !== null) { last = f.values[i]; break }
        return { name: f.name, latest: last }
      })
      drawn = `${r.frames.length} series${r.moreSeries ? ` (+${r.moreSeries} not drawn)` : ''}`
    }
    said = drawn
  }
  return { source: 'base', summary: `Explore · ${language} on ${s.cluster} · ${ran.kind} · ${said}`, data }
}
