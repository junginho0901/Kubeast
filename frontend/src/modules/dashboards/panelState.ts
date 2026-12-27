// What a panel's read shows, in one word that the panel's own line and what the screen tells the floating chat both
// come from: reading, past the person's reads a minute (429), refused (403), failed, a refresh failed with the answer
// before still drawn, no Prometheus, outside the person's namespaces (the query pool's outOfScope for an answer of no
// series), no data, or the answer drawn.

import { NO_STORE_DETAIL } from './noStore'
import { retryAfterMs } from '@/services/queryDefaults'
import type { PanelRead } from './usePanelResult'
import { optionsOf, type PanelResult } from './panels/common'
import { pinsOf } from './pins'
import { HEAVY_MS, HEAVY_POINTS } from './readCost'
import { statStates } from './panels/summary'
import { partsOf } from './panels/distribution'
import { changesTold, stateRows } from './panels/states'
import type { Panel } from './model'
import { errorText } from './variableState'
import { allValuesEmpty } from './panels/emptyReason'

export type PanelState = 'loading' | 'cancelled' | 'limited' | 'too_heavy' | 'refused' | 'failed' | 'refresh_failed' | 'no_prometheus' | 'no_store' | 'out_of_scope' | 'no_data' | 'shown'

/** The HTTP status of a failed read, if it got an answer. */
export const statusOf = (err: unknown): number | undefined => (err as { response?: { status?: number } } | null | undefined)?.response?.status

/** An answer with series, lines, traces or a trace's spans to draw. */
const draws = (r: PanelResult): boolean => r.frames.length > 0 || r.logs.length > 0 || (r.traces?.length ?? 0) > 0 || (r.trace?.spans.length ?? 0) > 0

export const drawsSomething = (r: PanelResult | null | undefined): r is PanelResult => !!r && draws(r)

/**
 * The drawing a panel keeps after a later read failed, as Monitoring's tabs keep their rows: the answer before, while it
 * drew something and the failure is not a refusal — a refusal (403) shows in place of the drawing, the numbers read
 * before it too. null when the panel draws no older answer.
 */
export function staleDrawing(read: PanelRead): { result: PanelResult; readAt: number; failedAt: number } | null {
  if (!read.error || statusOf(read.error) === 403 || !drawsSomething(read.result) || read.readAt === undefined) return null
  return { result: read.result, readAt: read.readAt, failedAt: read.failedAt ?? read.readAt }
}

/** A 404 that says the cluster has no log store or trace store (the server's own words), which is no failure of a read. */
export function storeNotConfigured(err: unknown): boolean {
  if (statusOf(err) !== 404) return false
  const detail = (err as { response?: { data?: { detail?: unknown } } } | null | undefined)?.response?.data?.detail
  return typeof detail === 'string' && NO_STORE_DETAIL.test(detail)
}

/**
 * storeAbsent: the cluster's sources (hooks/useObsSources) say the store this panel reads is not there, so any 404 of
 * its read is that, not a trace or a line missing.
 */
export function panelState(read: PanelRead, storeAbsent = false): PanelState {
  if (read.error) {
    const status = statusOf(read.error)
    if (storeNotConfigured(read.error) || (storeAbsent && status === 404)) return 'no_store'
    if (status === 429) return 'limited'
    // 422 is a query too heavy to read, from either limit: the metrics store stopped it (its time limit, or too many samples or
    // series), or the pool refused an answer of more than 500,000 samples; the reason text says which
    if (status === 422) return 'too_heavy'
    if (status === 403) return 'refused'
    return staleDrawing(read) ? 'refresh_failed' : 'failed'
  }
  // nothing was sent to a cluster with no such store, so no answer and no error says it
  if (storeAbsent && !drawsSomething(read.result)) return 'no_store'
  if (read.unavailable) return 'no_prometheus'
  // a read the person cancelled with no answer before it: the panel says so, and keeps no earlier drawing to show
  if (read.cancelled && !read.result) return 'cancelled'
  if (!read.result) return 'loading'
  if (draws(read.result)) return 'shown'
  return read.result.outOfScope?.length ? 'out_of_scope' : 'no_data'
}

/** Of a panel that drew series or lines, the metric names its other queries read outside the person's namespaces. */
export function outOfScopeBeside(result: PanelResult | null | undefined): string[] {
  return result && draws(result) ? result.outOfScope ?? [] : []
}

/** The whole seconds a refusal's Retry-After asks the next read to wait, rounded up; null when it names none. */
export function retryAfterSeconds(err: unknown): number | null {
  const ms = retryAfterMs(err)
  return ms === null ? null : Math.ceil(ms / 1000)
}

/**
 * What the floating chat is told of a drawing older than a failed refresh: when its answer was read, when the refresh
 * failed and how old the drawing was then, in whole seconds (the chat has no clock of the page's).
 */
export interface RefreshFailedShown {
  values_from: string
  failed_at: string
  age_s: number
}

export function refreshFailedShown(stale: { readAt: number; failedAt: number }): RefreshFailedShown {
  return {
    values_from: new Date(stale.readAt).toISOString(),
    failed_at: new Date(stale.failedAt).toISOString(),
    age_s: Math.max(0, Math.round((stale.failedAt - stale.readAt) / 1000)),
  }
}

/**
 * What a panel of a dashboard tells the floating chat of itself: its title and kind, the state of its read (or that it
 * is not drawn, a text panel, or not read yet: off the screen), and of an answer only what the panel says of it — the
 * reason of a failure, the wait of a limit, the metric names the server said lie outside the person's namespaces, the
 * series or lines drawn and those left out. Of a drawing kept after a refresh failed or met the limit only when it was
 * read and how old it was then (refresh_failed): no count, value, line or name of that older answer (#895). No value,
 * no line and no name the panel was not given.
 */
export interface PanelViewer {
  tooltip_pinned_at?: string
  legend_sorted?: string
  picked?: string
  edge_numbers?: true
  table_search?: true
}

export interface PanelShown {
  title: string
  kind: string
  // a panel with a relative time or a shift of its own, as the header says it, and the times it reads (not the dashboard's)
  own_time?: { relative?: string; shift?: string; from: string; to: string }
  state: PanelState | 'not_drawn' | 'text' | 'not_read'
  reason?: string
  retry_after_s?: number
  out_of_scope?: string[]
  series?: number
  more_series?: number
  // a time series whose series hold no value at all (all null), which the panel says in its middle
  all_null?: true
  // the letters of the queries that were not sent because the store they name is not on the cluster, and that they are read from the default store on this screen
  source_missing?: string[]
  default_read?: true
  // a time series panel whose viewer hid some series in the legend: the series shown of those drawn (counts only, no name)
  visible_series?: { shown: number; of: number }
  // what the viewer changed in the drawing: the time of a pinned tooltip, how the legend is sorted, the choice made, node numbers on, a table search on (no value)
  viewer?: PanelViewer
  log_lines?: number
  // the traces a search drew (their count only: no ID, no name)
  traces?: number
  // a traces panel's spans drawn and those of the trace outside the reader's scope (counts only)
  spans?: number
  hidden_spans?: number
  refresh_failed?: RefreshFailedShown
  // a list panel's rows listed and a node graph's calls drawn (counts only: no alert, dashboard, event or service name), and
  // why a node graph draws none when its install has the call graph off (features.callGraph)
  items?: number
  edges?: number
  graph_off?: string
  // the sources of its calls that were not read, with why
  graph_unread?: string[]
  // the calls were cut at the limit, and the lines, drawn or not, whose failed calls were not read
  graph_cut?: boolean
  graph_lines_unread?: number
  // the lists a checks panel could not read, with why; `items` does not count them
  issues_unread?: string[]
  // a stat panel's values by threshold state (ok, warning, critical, info), counts only
  stat_states?: Record<string, number>
  // a heatmap's bucket rows, a histogram's bins, a bar chart's bars or a pie's slices drawn (a count, no value or name), and
  // that a heatmap's rows are `le` buckets the panel turned into counts
  parts?: number
  buckets_from_le?: true
  // a state timeline's rows that changed state: how many, how many changes in all and when the last was (times and counts, never a value)
  state_changes?: { rows: number; changes: number; last_change_at?: string }
  // the queries the panel sends (what its "Show queries" lists), each cut at QUERY_CHARS; past QUERIES_TOLD the rest are counted
  queries?: QueryShown[]
  queries_more?: number
  // a time series whose last interval is still being filled (the range ends at now) is drawn as it stands unless the panel's "Show partial data" is off: then 'hidden'
  partial_interval?: 'hidden'
  // the numbers of the panel's inspector (S8 8-3): queries and those sent, what came back, and the slowest read and all reads' time; told when a query was not sent or a read was slow or big
  inspect?: InspectShown
  // the values pinned for comparison (S8 8-10): the variable and the values (the panel's ext.pins), each read once more
  pinned?: { variable: string; values: string[] }
}

export interface InspectShown {
  queries: number
  sent: number
  series: number
  points: number
  lines: number
  traces: number
  slowest_ms?: number
  total_ms?: number
}

/** The inspector's counts of a panel's read, as the screen's Inspect > Stats tab states them (inspect.ts), without the answer's JSON. */
export function inspectShown(requests: ReadonlyArray<{ kind: string; refId: string }>, result: PanelResult): InspectShown {
  const timed = requests.flatMap((r) => (result.took?.[r.refId] === undefined ? [] : [result.took[r.refId]]))
  return {
    queries: requests.length,
    sent: requests.filter((r) => r.kind !== 'skipped').length,
    series: result.frames.length,
    points: result.frames.reduce((n, f) => n + f.values.length, 0),
    lines: result.logs.length,
    traces: result.traces?.length ?? 0,
    ...(timed.length > 0 ? { slowest_ms: Math.max(...timed), total_ms: timed.reduce((a, b) => a + b, 0) } : {}),
  }
}

export interface QueryShown {
  ref: string
  source: string
  expr: string
  cut?: true
}

const QUERY_CHARS = 300
// a pinned variable's name and each value, cut so the layer's 8 KiB is not taken by long values (at most 6 are pinned)
const PIN_TOLD_CHARS = 100
const QUERIES_TOLD = 4

// a query is told by its store before and after it is read: the request's kind says the same store
const STORE_OF_KIND: Record<string, string> = { logs: 'loki', logMetric: 'loki', traceSearch: 'tempo', traceMetric: 'tempo', trace: 'tempo' }

/** The queries a panel tells the floating chat: its reference, data source and expression, as the screen lists them. */
export function queriesShown(queries: ReadonlyArray<{ ref: string; source: string; expr?: string }>): Pick<PanelShown, 'queries' | 'queries_more'> {
  // a query asked of several clusters is told once
  const list = [...new Map(queries.filter((q) => q.expr?.trim()).map((q) => [`${q.ref}\n${q.source}\n${q.expr}`, q])).values()]
  if (list.length === 0) return {}
  const told = list.slice(0, QUERIES_TOLD).map((q): QueryShown => {
    const expr = (q.expr ?? '').trim()
    return expr.length > QUERY_CHARS ? { ref: q.ref, source: q.source, expr: expr.slice(0, QUERY_CHARS), cut: true } : { ref: q.ref, source: q.source, expr }
  })
  return list.length > QUERIES_TOLD ? { queries: told, queries_more: list.length - QUERIES_TOLD } : { queries: told }
}

/** The queries as the panel's document holds them (a panel not read yet has no requests). */
export function documentQueriesShown(queries: ReadonlyArray<{ refId: string; store?: string; expr?: string; hide?: boolean }> | undefined): Pick<PanelShown, 'queries' | 'queries_more'> {
  return queriesShown((queries ?? []).filter((q) => !q.hide).map((q) => ({ ref: q.refId, source: q.store || 'prometheus', expr: q.expr })))
}

/** The queries a panel sent, as the screen's "Show queries" lists them (variables written in). */
export function requestQueriesShown(requests: ReadonlyArray<{ kind: string; refId: string; store?: string; expr?: string }>): Pick<PanelShown, 'queries' | 'queries_more'> {
  return queriesShown(requests.map((r) => ({ ref: r.refId, source: r.store ?? STORE_OF_KIND[r.kind] ?? r.kind, expr: r.expr })))
}

// a state timeline's counts of change, per answer (its frames) and panel: panelShown is asked on every render of the panel
const stateChangesKept = new WeakMap<object, { panel: Panel; told: ReturnType<typeof changesTold> }>()

export function panelShown(read: PanelRead, title: string, kind: string, requests?: ReadonlyArray<{ kind: string; refId: string; store?: string; expr?: string }>, panel?: Panel, storeAbsent = false, sourceNote?: { missing: readonly string[]; defaultRead: boolean }): PanelShown {
  const state = panelState(read, storeAbsent)
  // a cluster with no store was asked nothing, so the queries told are the panel's own
  const shown: PanelShown = { title, kind, state, ...(requests && requests.length > 0 ? requestQueriesShown(requests) : storeAbsent ? documentQueriesShown(panel?.queries) : {}) }
  // queries not sent because the store they name is not on the cluster (their letters, no store name), and that the person reads them from the default store on this screen
  if (sourceNote && sourceNote.missing.length > 0) {
    shown.source_missing = [...sourceNote.missing]
    if (sourceNote.defaultRead) shown.default_read = true
  }
  if ((state === 'limited' || state === 'too_heavy' || state === 'refused' || state === 'failed' || state === 'refresh_failed') && read.error) shown.reason = errorText(read.error)
  if (state === 'limited') {
    const wait = retryAfterSeconds(read.error)
    if (wait !== null) shown.retry_after_s = wait
  }
  const stale = staleDrawing(read)
  if (stale) shown.refresh_failed = refreshFailedShown(stale)
  // a cluster's values of an earlier read are drawn, not told as read now
  const old = read.staleClusters ?? []
  const r = read.result && old.length > 0 ? { ...read.result, frames: read.result.frames.filter((f) => !old.includes(f.of?.id ?? '')) } : read.result
  if (state === 'out_of_scope' && r?.outOfScope) shown.out_of_scope = r.outOfScope
  // a trace search that left matched spans out, drawn or with nothing left to draw
  if ((state === 'no_data' || state === 'shown') && r?.hiddenSpans) shown.hidden_spans = r.hiddenSpans
  if (state === 'shown' && r) {
    if (r.logs.length > 0) shown.log_lines = r.logs.length
    else if ((r.traces?.length ?? 0) > 0 && r.frames.length === 0) shown.traces = r.traces?.length
    else if (r.trace && r.frames.length === 0) {
      shown.spans = r.trace.spans.length
      if (r.trace.hidden > 0) shown.hidden_spans = r.trace.hidden
    } else {
      shown.series = r.frames.length
      if (r.moreSeries > 0) shown.more_series = r.moreSeries
      // series came back and every value of them is empty (null): the panel says so in its middle
      if (kind === 'timeseries' && allValuesEmpty(r)) shown.all_null = true
      // a stat's threshold states as the words the tile is tinted by (ok, warning, critical), counts only
      if (kind === 'stat' && panel && !stale) {
        const states = statStates(panel, r)
        if (Object.keys(states).length > 0) shown.stat_states = states
      }
      if (panel && !stale) {
        const drawn = partsOf(kind, panel, r)
        if (drawn) Object.assign(shown, drawn)
      }
      // a state timeline's changes of state, from the samples it drew (the range is the samples' own span)
      if (kind === 'state-timeline' && panel && !stale && r.frames.length > 0) {
        // worked out once for an answer: the panel frame asks for this on every render
        const kept = stateChangesKept.get(r.frames)
        let told = kept && kept.panel === panel ? kept.told : undefined
        if (!told) {
          let lo = Infinity
          let hi = -Infinity
          for (const f of r.frames) {
            for (const t of f.times) {
              if (t < lo) lo = t
              if (t > hi) hi = t
            }
          }
          if (hi >= lo) {
            told = changesTold(stateRows(panel, r.frames, lo * 1000, (hi + 1) * 1000, true).rows)
            stateChangesKept.set(r.frames, { panel, told })
          }
        }
        if (told && told.changes > 0) shown.state_changes = told
      }
    }
    if (r.outOfScope?.length) shown.out_of_scope = r.outOfScope
    // told only when the inspector has something to say (a query not sent, a slow or big read): every panel's counts would take the layer's room from the queries of the later panels
    if (requests && !stale) {
      const ins = inspectShown(requests, r)
      if (ins.sent < ins.queries || (ins.slowest_ms ?? 0) >= HEAVY_MS || ins.points >= HEAVY_POINTS) shown.inspect = ins
    }
    // the unfinished last interval is drawn unless the panel turned it off: only the turned-off panel says so
    if (panel && kind === 'timeseries' && !stale && optionsOf(panel).showPartialData === false) shown.partial_interval = 'hidden'
    const pins = panel ? pinsOf(panel) : null
    if (pins && !stale) shown.pinned = { variable: pins.variable.slice(0, PIN_TOLD_CHARS), values: pins.values.map((v) => v.slice(0, PIN_TOLD_CHARS)) }
  }
  return shown
}

/**
 * The one reason several panels failed with, which the dashboard says once at its head and the panels then do not repeat:
 * the reason (in the server's words) that most panels of a failed, refused or limited read share, when at least two do.
 */
export function commonReasonOf(panels: Record<string, PanelShown>): { reason: string; panels: number; retryAfterS: number | null } | null {
  const by = new Map<string, { panels: number; wait: number | null }>()
  for (const p of Object.values(panels)) {
    if ((p.state !== 'failed' && p.state !== 'refused' && p.state !== 'limited' && p.state !== 'too_heavy') || !p.reason) continue
    const was = by.get(p.reason) ?? { panels: 0, wait: null }
    by.set(p.reason, { panels: was.panels + 1, wait: p.retry_after_s === undefined ? was.wait : Math.max(was.wait ?? 0, p.retry_after_s) })
  }
  let best: { reason: string; panels: number; retryAfterS: number | null } | null = null
  for (const [reason, v] of by) if (v.panels >= 2 && (!best || v.panels > best.panels)) best = { reason, panels: v.panels, retryAfterS: v.wait }
  return best
}

/**
 * The panels of one dashboard view as each told it (PanelFrame's tell): a store outside React's state, so a panel's
 * read changing draws the floating chat's layer again and not the dashboard's other panels.
 */
export function panelShownStore() {
  let shown: Record<string, PanelShown> = {}
  const listeners = new Set<() => void>()
  return {
    tell(name: string, s: PanelShown | null) {
      const before = shown[name]
      if (s === null ? before === undefined : before !== undefined && JSON.stringify(before) === JSON.stringify(s)) return
      const next = { ...shown }
      if (s === null) delete next[name]
      else next[name] = s
      shown = next
      for (const l of listeners) l()
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    snapshot: (): Record<string, PanelShown> => shown,
  }
}

export type PanelShownStore = ReturnType<typeof panelShownStore>
