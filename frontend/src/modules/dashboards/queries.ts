// A panel's queries as they go out: each written with the dashboard's variables and the built-in interval and range
// variables, its step and aligned range worked out as Grafana's Prometheus data source does (interval.ts), and run at
// most six at once (the connections a browser opens to one host). Two panels asking the same query, range and step share
// one read: the key below is the whole request.

import { ALL, interpolate, interpolateLogQL, interpolateLogsQL, interpolatePromQL, unchosenVariable, unreadVariable, type Scope } from './variables'
import { isLogsQLStats } from './logsql'
import { attachLabels, mergeSources, tagSources } from './logview/drawer'
import { injectFilters, type AdhocFilter, type FilterLabels } from './adhoc'
import type { LogNames } from '@/utils/logNames'
import type { LogStore } from './useLogStore'
import { panelScrape, rateMinStep, readMinStep, type ScrapeIntervals } from './storeScrape'
import type { TraceStore } from './useTraceStore'
import { exactInterval, promInterpolate, promRange, promStep, screenInterval, statStepFloor, type PromQuery } from './interval'
import { seriesName } from './format'
import { queryApi, traceApi, type FoundTrace, type InstantAnswer, type TraceSearchRead } from './api'
import type { Panel } from './model'
import { panelPoints } from './queryOptions'
import { feedsOf, isExpression } from './expressions'
import { queryOptions, type ResolvedVariable, type VariableFetcher } from './variableState'
import type { PanelCluster } from './multiCluster'
import { FOUND_MAX, searchSelector, wordsOf, type SearchRead } from './variableSearch'
import type { HistogramSample, LogFieldSources, LogSearchLine } from '@/services/api/types'
import type { TraceAnswer } from './traces/traceModel'
import { readRangeIncrementally } from './incremental'
import { isQuiet, logWindows, noteQuiet, quietKey } from './logWindows'
import type { ReadCost } from './readCost'
import { retryAfterMs } from '@/services/queryDefaults'

const SEC = 1_000_000_000n
const MS = 1_000_000n

// The most series a panel draws; the rest are counted ("n more"). The query pool keeps as many and counts the rest.
export const SERIES_MAX = 200
// The most log lines a logs panel reads (k8s-service's log search caps a read at 1 000).
export const LOG_LINES = 1000
// The most queries a dashboard has on their way at once.
export const CONCURRENT_QUERIES = 6
// ... and, on a panel of several clusters, the most of them one cluster holds: a store that hangs leaves the rest
export const CLUSTER_QUERIES = 3

// The panel kinds that draw numbers: a PromQL query, a LogQL metric query and a TraceQL metrics query draw in these.
export const NUMERIC_KINDS: readonly string[] = ['timeseries', 'stat', 'gauge', 'bargauge', 'table', 'heatmap', 'histogram', 'barchart', 'piechart', 'state-timeline', 'status-history', 'trend', 'xychart', 'candlestick', 'datagrid', 'boxplot', 'hostmap', 'flamegraph', 'geomap', 'slo']

export type PanelRequest =
  // exemplar: the query's exemplar toggle is on and it is a range query (exemplars.ts reads them with its range and step)
  | { kind: 'prometheus'; refId: string; cluster: string; source?: string; origin?: string; expr: string; legend?: string; instant: boolean; start: number; end: number; step: number; interval: string; exemplar?: true; namespaces?: string[]; clusterName?: string }
  | { kind: 'logs'; refId: string; cluster: string; source?: string; origin?: string; expr: string; start: string; end: string; limit: number; dashboard?: string; namespace?: string }
  // a LogQL metric query in a panel that draws numbers: start and end in whole seconds (step-aligned, as a Prometheus
  // range's), step in seconds; an instant one is read at end
  | { kind: 'logMetric'; refId: string; cluster: string; source?: string; origin?: string; expr: string; legend?: string; instant: boolean; start: number; end: number; step: number; dashboard?: string; namespace?: string }
  // a TraceQL search in a table panel: its traces over the range (RFC 3339), at most limit of them, spss spans a spanset
  | { kind: 'traceSearch'; refId: string; cluster: string; source?: string; origin?: string; expr: string; start: string; end: string; limit: number; spss: number; dashboard?: string; namespace?: string }
  // a TraceQL metrics query in a panel that draws numbers: as a Prometheus range, its step at least the store's 15 s
  | { kind: 'traceMetric'; refId: string; cluster: string; source?: string; origin?: string; expr: string; legend?: string; start: number; end: number; step: number; dashboard?: string; namespace?: string }
  // a traces panel's one trace, by its ID (read only while the panel is on the screen, as every panel's reads)
  | { kind: 'trace'; refId: string; cluster: string; source?: string; origin?: string; traceId: string; dashboard?: string; namespace?: string }
  // logqlMetric: a LogQL metric query in a logs panel; logQuery: a LogQL log query in a panel that draws numbers;
  // traceSearch: a TraceQL search in a panel that draws numbers; traceMetric: a TraceQL metrics query in a panel that
  // draws no numbers; traceId: a traces panel's query that names no trace ID; textboxValue: a textbox's value stands
  // outside a quoted string of the query and is neither a number, a duration nor a name (variables.ts BARE_VALUE;
  // variable names it); the query is not sent; variableUnread: the query names a variable whose options could not be
  // read and that holds no value (variable names it), so it would be written as an empty list; not sent
  // logsqlStats / logsqlLines: the same two for a LogsQL query (a stats pipe draws numbers, any other query lines);
  // logStore: the query's store is not the log store of the panel's cluster (installed), so it is not sent;
  // storeUnreadable: the cluster's features could not be read, so the kind of its log or trace store is not known
  | { kind: 'skipped'; refId: string; reason: 'store' | 'logqlMetric' | 'logQuery' | 'logsqlStats' | 'logsqlLines' | 'logStore' | 'storeUnreadable' | 'traceStore' | 'traceSearch' | 'traceMetric' | 'traceId' | 'storeOff' | 'empty' | 'textboxValue' | 'variableUnread' | 'variableUnchosen' | 'variableNoOptions' | 'sourceMissing' | 'multiCluster'; store?: string; variable?: string; installed?: string }

/**
 * The trace a traces panel's query names, as Grafana's traces panel reads it: a trace ID (often a variable, $traceId),
 * or a TraceQL filter of that ID alone ({ trace:id = "…" }); null for anything else.
 */
export function traceIdOfQuery(expr: string): string | null {
  const text = expr.trim()
  const id = /^[0-9a-fA-F]{1,32}$/.test(text) ? text : /^\{\s*trace:id\s*=\s*"([0-9a-fA-F]{1,32})"\s*\}$/.exec(text)?.[1]
  return id ? id.toLowerCase() : null
}

// The traces a search reads when its query names no limit (Grafana's Tempo default), the most it may name, and the
// spans of each spanset (Tempo's default, at most 10 here as on the store).
export const TRACE_SEARCH_LIMIT = 20
export const TRACE_SEARCH_MAX = 100
export const TRACE_SPSS = 3
// The store's floor of a TraceQL metrics step (k8s-service's traces.Store.Metrics), in seconds.
export const TRACE_METRICS_MIN_STEP = 15

const TRACEQL_METRICS = /\|\s*(rate|count_over_time|sum_over_time|avg_over_time|min_over_time|max_over_time|quantile_over_time|histogram_over_time|compare)\s*\(/

/** Whether a TraceQL query is a metrics query: its pipeline holds a metrics function (rate(), quantile_over_time() …). */
export function isTraceQLMetrics(expr: string): boolean {
  return TRACEQL_METRICS.test(expr)
}

const whole = (v: unknown, min: number, max: number, fallback: number) => (typeof v === 'number' && Number.isInteger(v) && v >= min ? Math.min(v, max) : fallback)

/**
 * Whether a LogQL query is a metric query, as Loki tells them apart: a log query is a stream selector and its pipeline
 * ({app="web"} |= "x"), so it starts with "{"; a metric query starts with a function, an aggregation, a number or a
 * parenthesis (count_over_time({…}[5m]), sum by (…) (…)). Leading space and # comments are passed over.
 */
export function isLogQLMetric(expr: string): boolean {
  const start = expr.replace(/^(?:\s|#[^\n]*(?:\n|$))*/, '')
  return start !== '' && !start.startsWith('{')
}

const wholeSeconds = (step: bigint): bigint => (step < SEC ? SEC : ((step + SEC - 1n) / SEC) * SEC)

/** The scope with $__interval as the step a read runs at: the one place a query's window and step come from. */
const atStep = (scope: Scope, step: bigint): Scope => ({ ...scope, interval: exactInterval(step), intervalMs: Number(step / MS) })

/** Loki's own built-in variables in a LogQL metric query: $__auto is the step, $__range the range. */
function lokiBuiltIns(expr: string, step: bigint, rangeMs: number): string {
  const rangeS = Math.round(rangeMs / 1000)
  const replacements: [string, string][] = [
    ['__auto', exactInterval(step)],
    ['__range_ms', String(rangeMs)],
    ['__range_s', String(rangeS)],
    ['__range', `${rangeS}s`],
  ]
  let out = expr
  for (const [name, value] of replacements) out = out.split(`$${name}`).join(value).split(`\${${name}}`).join(value)
  return out
}

/** The store a query names by its registered name: carried on the request only when set (empty = the cluster's default store, the read it always was). */
const sourceOf = (q: { source?: string }): { source?: string } => (q.source ? { source: q.source } : {})

/** What a log or trace request says of where it is read for: its dashboard (the query pool) or its one namespace (that namespace's route). */
const readScope = (ctx: { dashboard?: string; namespace?: string }): { dashboard?: string; namespace?: string } =>
  ctx.namespace ? { namespace: ctx.namespace } : ctx.dashboard ? { dashboard: ctx.dashboard } : {}

export interface PanelContext {
  cluster: string
  // two or more: each Prometheus query is asked of every one (a `*` dashboard's cluster variable), the other stores' not
  clusters?: PanelCluster[]
  // the screen the panel is drawn on, which its reads say (the pool's origin counts); none sends no origin
  screen?: 'dashboard' | 'explore' | 'editor'
  // the range as the screen names it (from|to as written, now-1h|now), which a refresh reads again (panelView)
  range?: string
  fromMs: number
  toMs: number
  // the id of the dashboard the panel is on, which its log reads name (the query pool's log minute and folded audit
  // rows hold only for a read made for a dashboard the person may read); none outside a dashboard (Explore)
  dashboard?: string
  // one namespace its log and trace reads are made for (an Explore link of one): they go through that namespace's
  // console route, held to the person's grant, and name no dashboard
  namespace?: string
  // the dashboard's scope.namespaces, for a person whose grant is limited to namespaces: their Prometheus reads are narrowed to
  // them (the pool's ?namespaces=). Unset for anyone else, so their requests are the bytes they were
  namespaces?: string[]
  // the panel's width in pixels: the points a query asks for when the panel names no max data points
  widthPx: number
  // false while the dashboard's refresh is off or paused (a list panel then asks no more on its own); unset outside a dashboard
  live?: boolean
  // the dashboard's refresh period in ms (0 or none: it does not refresh): a panel takes a refresh's new range a little after the one before it (refreshStagger.ts)
  refreshMs?: number
  // how many times the person has pressed Refresh: a press moves the range at once, not as a refresh's tick (refreshStagger.ts)
  press?: number
  // the moment the dashboard resolved its range from (its refresh moves it): a list panel tells a range that ends there from one that ended before
  nowMs?: number
  // the variables as a query reads them (toScope(…, true)) and the screen's own values
  scope: Omit<Scope, 'interval' | 'intervalMs'>
  // the viewer's ad hoc filters, written into the selectors of the Prometheus and Loki queries (adhoc.ts)
  adhoc?: AdhocFilter[]
  // the label names a Loki query takes the filters in (logNames.ts); absent = the plain ones
  logNames?: LogNames
  // what the stores answered about the filters' names (useFilterLabels); absent = the filters go in as chosen
  filterLabels?: FilterLabels
  utcOffsetSec?: number
  // the log store of the cluster the panel is drawn on, ctx.cluster (useLogStore); unset reads as Loki
  logStore?: LogStore | 'unreadable'
  // the trace store of that cluster (useTraceStore); unset reads as Tempo
  traceStore?: TraceStore | 'unreadable'
  // the cluster's list of trace stores was not read: a traces panel too sends nothing, as the server would answer that there is no store
  traceListUnread?: boolean
  // the queries (by letter) that name a store the cluster does not list: not sent, said as such (panelSources.missingSourcesOf)
  missingSources?: ReadonlyMap<string, string>
  // the stores the cluster answered it has none of (useObsSources): their queries are not sent, the others are
  storesOff?: { logs?: boolean; traces?: boolean }
  // how often the metrics stores are scraped, by source (useScrapeIntervals); a source not in it reads as 15s
  scrapeIntervals?: ScrapeIntervals
}

const ext =(panel: Panel) => (panel.ext ?? {}) as Record<string, unknown>

/** What a panel's queries send, in its order; a hidden query sends nothing. */
/** Which store kinds a panel still waits for: a log query waits for its cluster's log store, a TraceQL query (not a trace ID read) for its trace store. */
export function storeWaits(panel: Panel, logStore: unknown, traceStore: unknown): { logStoreWaited: boolean; traceStoreWaited: boolean } {
  const shown = (panel.queries ?? []).filter((q) => !q.hide)
  return {
    logStoreWaited: logStore === null && shown.some((q) => q.store === 'loki' || q.store === 'victorialogs'),
    traceStoreWaited: traceStore === null && panel.kind !== 'traces' && shown.some((q) => q.store === 'tempo'),
  }
}

export function panelRequests(panel: Panel, ctx: PanelContext): PanelRequest[] {
  const e = ext(panel)
  // the panel's own max data points, never over twice its width or the store's 11,000 (queryOptions.panelPoints);
  // Explore's own value is the width of its result by construction, so only the store's 11,000 holds it
  const maxDataPoints = panelPoints(e, ctx.widthPx, ctx.screen === 'explore') ?? Math.max(1, Math.round(ctx.widthPx))
  // ">1m" is how a smallest interval is often written: the sign says what the field already means
  const lowLimit = (typeof e.interval === 'string' ? e.interval.replace(/^\s*>=?\s*/, '') : '') || panelScrape(panel, ctx.scrapeIntervals) || '15s'
  let screen: { intervalMs: number; interval: string }
  try {
    screen = screenInterval(ctx.toMs - ctx.fromMs, maxDataPoints, lowLimit)
  } catch {
    screen = screenInterval(ctx.toMs - ctx.fromMs, maxDataPoints, '15s')
  }
  // a stat's sparkline never takes more points than its box has pixels (Grafana's rounded step can leave up to 1.5
  // times as many): its step is at least the range over the width, taken up to the next step of the rounded table so a
  // few pixels more or less of width give the same step and so the same request
  // (an imported panel's maxDataPoints larger than the box is wide does not give it more)
  const statFloor = panel.kind === 'stat' ? statStepFloor(ctx.toMs - ctx.fromMs, maxDataPoints, ctx.widthPx) : 0n
  const scope: Scope = { ...ctx.scope, interval: screen.interval, intervalMs: screen.intervalMs }
  const out: PanelRequest[] = []
  const feeds = feedsOf(panel.queries)
  const several = ctx.clusters && ctx.clusters.length > 1 ? ctx.clusters : undefined
  for (const q of panel.queries ?? []) {
    if (isExpression(q) || (q.hide && !feeds.has(q.refId))) continue // an expression sends nothing, a hidden query only when one reads it
    const store = q.store || 'prometheus'
    if (!q.expr?.trim()) {
      out.push({ kind: 'skipped', refId: q.refId, reason: 'empty', store })
      continue
    }
    // a log, trace or other store is read one cluster at a time: none is picked for the person
    if (several && store !== 'prometheus') {
      out.push({ kind: 'skipped', refId: q.refId, reason: 'multiCluster', store })
      continue
    }
    const missingSource = ctx.missingSources?.get(q.refId)
    if (missingSource !== undefined) {
      out.push({ kind: 'skipped', refId: q.refId, reason: 'sourceMissing', store, installed: missingSource })
      continue
    }
    if ((ctx.storesOff?.logs && (store === 'loki' || store === 'victorialogs')) || (ctx.storesOff?.traces && store === 'tempo')) {
      out.push({ kind: 'skipped', refId: q.refId, reason: 'storeOff', store })
      continue
    }
    const unread = unreadVariable(q.expr, scope)
    if (unread !== undefined) {
      out.push({ kind: 'skipped', refId: q.refId, reason: 'variableUnread', store, variable: unread })
      continue
    }
    const unchosen = unchosenVariable(q.expr, scope)
    if (unchosen !== undefined) {
      // a list with no option (and no typing) has nothing to choose: "choose above" would send the person to an empty list
      const held = scope.variables.find((v) => v.name === unchosen)
      const noOptions = !!held && held.options.length === 0 && !held.free
      out.push({ kind: 'skipped', refId: q.refId, reason: noOptions ? 'variableNoOptions' : 'variableUnchosen', store, variable: unchosen })
      continue
    }
    if (ctx.logStore === 'unreadable' && (store === 'loki' || store === 'victorialogs')) {
      out.push({ kind: 'skipped', refId: q.refId, reason: 'storeUnreadable', store })
      continue
    }
    if (ctx.traceStore === 'unreadable' && store === 'tempo' && (panel.kind !== 'traces' || ctx.traceListUnread)) {
      out.push({ kind: 'skipped', refId: q.refId, reason: 'storeUnreadable', store })
      continue
    }
    const installed = ctx.logStore === 'unreadable' ? 'loki' : ctx.logStore ?? 'loki'
    if ((store === 'victorialogs' && installed !== 'victorialogs') || (store === 'loki' && installed === 'victorialogs')) {
      out.push({ kind: 'skipped', refId: q.refId, reason: 'logStore', store, installed })
      continue
    }
    if (store === 'loki' || store === 'victorialogs') {
      const vl = store === 'victorialogs'
      const plain = vl ? interpolateLogsQL(q.expr, scope) : interpolateLogQL(q.expr, scope)
      const written = { ...plain, text: injectFilters(store, plain.text, ctx.adhoc, ctx.logNames, ctx.filterLabels?.stream.get(q.source ?? '')) }
      const metric = vl ? isLogsQLStats(written.text) : isLogQLMetric(written.text)
      if (panel.kind === 'logs' ? metric : !NUMERIC_KINDS.includes(panel.kind)) {
        out.push({ kind: 'skipped', refId: q.refId, reason: panel.kind === 'logs' ? (vl ? 'logsqlStats' : 'logqlMetric') : 'store', store })
        continue
      }
      if (panel.kind !== 'logs' && !metric) {
        out.push({ kind: 'skipped', refId: q.refId, reason: vl ? 'logsqlLines' : 'logQuery', store })
        continue
      }
      if (written.refused !== undefined) {
        out.push({ kind: 'skipped', refId: q.refId, reason: 'textboxValue', store, variable: written.refused })
        continue
      }
      if (metric) {
        // the step and range as a Prometheus panel's: the same points, aligned the same way
        const lq: PromQuery = { fromMs: ctx.fromMs, toMs: ctx.toMs, maxDataPoints, intervalMs: screen.intervalMs, minStep: q.minStep ?? '', utcOffsetSec: ctx.utcOffsetSec ?? 0 }
        let step: bigint
        try {
          step = promStep(lq)
        } catch {
          step = promStep({ ...lq, minStep: '' })
        }
        // Grafana's Loki target says instant as queryType (the model keeps it beside the query); VictoriaLogs' plugin
        // says stats for a read at one time, and its instant is lines, so only stats is a read at one time there
        const instant = !!q.instant || (q.ext as Record<string, unknown> | undefined)?.queryType === (vl ? 'stats' : 'instant')
        // a stat's range read keeps to its box's width (a read at one time has no points to count)
        if (!instant && step < statFloor) step = statFloor
        // the step as it is sent (whole seconds), which $__interval is written from
        const sent = wholeSeconds(step)
        const stepped = atStep(scope, sent)
        const again = vl ? interpolateLogsQL(q.expr, stepped) : interpolateLogQL(q.expr, stepped)
        const text = injectFilters(store, again.text, ctx.adhoc, ctx.logNames, ctx.filterLabels?.stream.get(q.source ?? ''))
        const { start, end } = promRange(lq, sent)
        const endSec = Number(end / SEC)
        const startSec = Math.min(Number(start / SEC), endSec - 1)
        out.push({
          kind: 'logMetric', refId: q.refId, cluster: ctx.cluster, ...sourceOf(q), expr: vl ? text : lokiBuiltIns(text, sent, ctx.toMs - ctx.fromMs), legend: q.legend, instant,
          start: startSec, end: endSec, step: Number(sent / SEC),
          ...readScope(ctx),
        })
        continue
      }
      out.push({
        kind: 'logs', refId: q.refId, cluster: ctx.cluster, ...sourceOf(q), expr: written.text, start: new Date(ctx.fromMs).toISOString(), end: new Date(ctx.toMs).toISOString(), limit: LOG_LINES,
        ...readScope(ctx),
      })
      continue
    }
    if (store === 'tempo') {
      // a TraceQL query's variables are written as a LogQL query's (the same quoted strings, a textbox held to them)
      if (panel.kind === 'traces') {
        // the query is a trace ID and nothing else (traceIdOfQuery takes hex digits only), so a textbox's value written
        // in bare, as $traceId mostly is, can add no query of its own
        const traceId = traceIdOfQuery(interpolate(q.expr, scope, false).text)
        out.push(traceId
          ? { kind: 'trace', refId: q.refId, cluster: ctx.cluster, ...sourceOf(q), traceId, ...readScope(ctx) }
          : { kind: 'skipped', refId: q.refId, reason: 'traceId', store })
        continue
      }
      const written = interpolateLogQL(q.expr, scope)
      const metrics = isTraceQLMetrics(written.text)
      // a TraceQL metrics query is not answered by Jaeger's query API (a search and a trace ID are: the server turns what it can)
      if (ctx.traceStore === 'jaeger' && metrics) {
        out.push({ kind: 'skipped', refId: q.refId, reason: 'traceStore', store, installed: ctx.traceStore })
        continue
      }
      const reason = metrics ? (NUMERIC_KINDS.includes(panel.kind) ? '' : 'traceMetric') : (panel.kind === 'table' ? '' : 'traceSearch')
      if (reason) {
        out.push({ kind: 'skipped', refId: q.refId, reason: panel.kind === 'logs' || panel.kind === 'text' ? 'store' : reason as 'traceSearch' | 'traceMetric', store })
        continue
      }
      if (written.refused !== undefined) {
        out.push({ kind: 'skipped', refId: q.refId, reason: 'textboxValue', store, variable: written.refused })
        continue
      }
      const qe = (q.ext ?? {}) as Record<string, unknown>
      if (!metrics) {
        out.push({
          kind: 'traceSearch', refId: q.refId, cluster: ctx.cluster, ...sourceOf(q), expr: written.text, start: new Date(ctx.fromMs).toISOString(), end: new Date(ctx.toMs).toISOString(),
          limit: whole(qe.limit, 1, TRACE_SEARCH_MAX, TRACE_SEARCH_LIMIT), spss: whole(qe.spss, 1, 10, TRACE_SPSS),
          ...readScope(ctx),
        })
        continue
      }
      // the step of a Prometheus panel of that width, at least the store's floor, the range aligned to it
      const tq: PromQuery = { fromMs: ctx.fromMs, toMs: ctx.toMs, maxDataPoints, intervalMs: screen.intervalMs, minStep: q.minStep ?? '', utcOffsetSec: ctx.utcOffsetSec ?? 0 }
      let step: bigint
      try {
        step = promStep(tq)
      } catch {
        step = promStep({ ...tq, minStep: '' })
      }
      if (step < BigInt(TRACE_METRICS_MIN_STEP) * SEC) step = BigInt(TRACE_METRICS_MIN_STEP) * SEC
      const sent = wholeSeconds(step)
      const { start, end } = promRange(tq, sent)
      const endSec = Number(end / SEC)
      out.push({
        kind: 'traceMetric', refId: q.refId, cluster: ctx.cluster, ...sourceOf(q), expr: interpolateLogQL(q.expr, atStep(scope, sent)).text, legend: q.legend,
        start: Math.min(Number(start / SEC), endSec - 1), end: endSec, step: Number(sent / SEC),
        ...readScope(ctx),
      })
      continue
    }
    if (store !== 'prometheus' || panel.kind === 'traces') {
      out.push({ kind: 'skipped', refId: q.refId, reason: 'store', store })
      continue
    }
    const plainQuery = interpolatePromQL(q.expr, scope)
    const query = { ...plainQuery, text: injectFilters('prometheus', plainQuery.text, ctx.adhoc, ctx.logNames, ctx.filterLabels?.metricsLack.get(q.source ?? '')) }
    if (query.refused !== undefined) {
      out.push({ kind: 'skipped', refId: q.refId, reason: 'textboxValue', store, variable: query.refused })
      continue
    }
    const minStep = readMinStep(q.minStep ?? '', scope)
    const pq: PromQuery = { fromMs: ctx.fromMs, toMs: ctx.toMs, maxDataPoints, intervalMs: screen.intervalMs, minStep, scrapeInterval: ctx.scrapeIntervals?.[q.source ?? ''] ?? '', utcOffsetSec: ctx.utcOffsetSec ?? 0 }
    let step: bigint
    try {
      step = promStep(pq)
    } catch {
      step = promStep({ ...pq, minStep: '' })
    }
    const instant = !!q.instant
    const raised = !instant && step < statFloor
    if (raised) step = statFloor
    // the step as it is sent (whole seconds), which $__interval is written from; a raised one is also the interval
    // $__rate_interval is worked out from, so no rate window is shorter than the step
    const sent = wholeSeconds(step)
    // a min step of $__interval stands for the step as sent
    const stands = minStep === '$__interval' || minStep === '${__interval}' ? `${Number(sent / SEC)}s` : minStep
    const written = promInterpolate({ ...pq, minStep: rateMinStep(minStep, pq.scrapeInterval ?? '', stands), ...(raised ? { intervalMs: Number(sent / MS) } : {}) }, query.text, sent, exactInterval)
    const { start, end } = promRange(pq, sent)
    const stepSec = Number(sent / SEC)
    const endSec = Number(end / SEC)
    out.push({
      kind: 'prometheus', refId: q.refId, cluster: ctx.cluster, ...sourceOf(q), expr: written, legend: q.legend, instant,
      start: instant ? endSec : Number(start / SEC), end: endSec, step: stepSec, interval: screen.interval,
      ...(q.exemplar && !instant ? { exemplar: true as const } : {}),
      ...(!several && ctx.namespaces?.length ? { namespaces: ctx.namespaces } : {}),
    })
  }
  const asked: PanelRequest[] = several ? out.flatMap((r): PanelRequest[] => (r.kind !== 'prometheus' ? [r] : several.map((c) => ({ ...r, cluster: c.id, clusterName: c.name, ...(c.namespaces?.length ? { namespaces: c.namespaces } : {}) })))) : out
  // where the reads are made for (the query pool counts them by screen and panel kind, never by person or cluster)
  if (!ctx.screen) return asked
  const origin = `${ctx.screen}/${panel.kind}`
  return asked.map((r) => (r.kind === 'skipped' ? r : { ...r, origin }))
}

/**
 * What a panel reads apart from the time its range resolves to (usePanelResult's view): its cluster, the range as the
 * screen names it and each query with the variables written in. A refresh is the same view, which keeps the drawing
 * before on screen while it reads; another variable value, cluster or range is another view, which draws nothing of
 * the one before.
 */
export function panelView(panel: Panel, ctx: Pick<PanelContext, 'cluster' | 'clusters' | 'range' | 'scope' | 'adhoc' | 'logNames' | 'filterLabels'>): string {
  // the time's own variables ($__from, $__interval, …) written the same for every refresh
  const scope: Scope = { ...ctx.scope, fromMs: 0, toMs: 0, interval: '', intervalMs: 0 }
  const feeds = feedsOf(panel.queries)
  const queries = (panel.queries ?? []).filter((q) => !q.hide || feeds.has(q.refId)).map((q) => {
    const store = q.store || 'prometheus'
    const expr = isExpression(q) ? JSON.stringify(q.ext) : q.expr ?? ''
    return [q.refId, store, store === 'prometheus' ? injectFilters(store, interpolatePromQL(expr, scope).text, ctx.adhoc, ctx.logNames, ctx.filterLabels?.metricsLack.get(q.source ?? '')) : store === 'loki' ? injectFilters(store, interpolateLogQL(expr, scope).text, ctx.adhoc, ctx.logNames, ctx.filterLabels?.stream.get(q.source ?? '')) : store === 'tempo' ? interpolateLogQL(expr, scope).text : store === 'victorialogs' ? interpolateLogsQL(expr, scope).text : expr]
  })
  return JSON.stringify([ctx.clusters && ctx.clusters.length > 1 ? ctx.clusters.map((c) => c.id) : ctx.cluster, ctx.range ?? '', queries])
}

/** The query key of a trace read by ID (a traces panel's, the trace drawer's). */
export const traceKey = (cluster: string, traceId: string, dashboard?: string, source?: string, namespace?: string): unknown[] => ['dashboards', 'trace', cluster, source ?? '', traceId.toLowerCase(), dashboard ?? '', namespace ?? '']

/** The query key of a request: two panels sending the same request share its read. */
export function requestKey(r: PanelRequest): unknown[] {
  // the store's name sits after the cluster in every key: an unset one is the cluster's default store, '' in the key
  switch (r.kind) {
    // a read held to namespaces is another read: its key ends with them, as the held read's does
    case 'prometheus': return [...['dashboards', 'query', r.cluster, r.source ?? '', r.expr, r.instant, r.start, r.end, r.step], ...(r.namespaces?.length ? [r.namespaces.join(',')] : [])]
    case 'logs': return ['dashboards', 'logs', r.cluster, r.source ?? '', r.expr, r.start, r.end, r.limit, r.dashboard ?? '', r.namespace ?? '']
    case 'logMetric': return ['dashboards', 'logMetric', r.cluster, r.source ?? '', r.expr, r.instant, r.start, r.end, r.step, r.dashboard ?? '', r.namespace ?? '']
    case 'traceSearch': return ['dashboards', 'traceSearch', r.cluster, r.source ?? '', r.expr, r.start, r.end, r.limit, r.spss, r.dashboard ?? '', r.namespace ?? '']
    case 'traceMetric': return ['dashboards', 'traceMetric', r.cluster, r.source ?? '', r.expr, r.start, r.end, r.step, r.dashboard ?? '', r.namespace ?? '']
    // a trace by ID is the same whatever the range: a refresh or another range reads it again from the cache
    case 'trace': return traceKey(r.cluster, r.traceId, r.dashboard, r.source, r.namespace)
    default: return ['dashboards', 'skipped', r.refId, r.reason]
  }
}

/** Whether a query key is a panel's read of a store (not a variable's or the dashboard's own): the reads a Cancel stops. */
export const isPanelReadKey = (key: readonly unknown[]): boolean => key[0] === 'dashboards' && ['query', 'logs', 'logMetric', 'traceSearch', 'traceMetric', 'trace'].includes(String(key[1]))

/** Whether Refresh reads a query key again: a panel's read of a store, so one cancelled with no answer is read too, and the variables'. */
export const isRefreshKey = (key: readonly unknown[]): boolean => isPanelReadKey(key) || (key[0] === 'dashboards' && ['variable', 'variables'].includes(String(key[1])))

// ---- running them ----

// How long the metrics reads go out one by one after a read limit's 429, and the longest wait its Retry-After is given.
const PACE_AFTER_LIMIT_MS = 60_000
const LIMIT_WAIT_MAX_MS = 60_000

// the wait a read limit asked: a 429 with Retry-After (one without it, as a cluster's own rate limit, is not waited out)
const limitWaitMs = (err: unknown): number | null =>
  (err as { response?: { status?: number } } | null)?.response?.status === 429 ? retryAfterMs(err) : null

// how many tasks put behind the others (the annotations' reads) run at once
export const BEHIND_QUERIES = 2

/**
 * At most `max` at once, the rest waiting in the order they came. A metered task (a metrics read, which a person's
 * reads a minute count) that a 429 with Retry-After refused waits that long and is asked once more; metered tasks
 * hold back with it, and for a minute after go out at the person's rate where it is known (setPerMinute).
 */
export function limiter(max: number) {
  let running = 0
  let perMinute = 0
  let pausedUntil = 0
  let pacedUntil = 0
  let lastStart = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const waiting: { metered: boolean; group?: string; behind?: boolean; go: () => void }[] = []
  let behindRunning = 0
  const held = new Map<string, number>()
  const open = (group: string | undefined): boolean => group === undefined || (held.get(group) ?? 0) < CLUSTER_QUERIES
  const gate = () => Math.max(pausedUntil, perMinute > 0 && Date.now() < pacedUntil ? lastStart + 60_000 / (perMinute * 0.75) : 0)
  const next = () => {
    while (running < max) {
      const now = Date.now()
      const wait = gate() - now
      const may = (w: (typeof waiting)[number]) => (!w.metered || wait <= 0) && open(w.group)
      // a task put behind goes only when no other one can, and only so many of them at once
      let at = waiting.findIndex((w) => !w.behind && may(w))
      if (at < 0 && behindRunning < BEHIND_QUERIES) at = waiting.findIndex((w) => w.behind && may(w))
      if (at < 0) {
        if (wait > 0 && waiting.length > 0 && timer === undefined) timer = setTimeout(() => { timer = undefined; next() }, wait)
        return
      }
      const [item] = waiting.splice(at, 1)
      running++
      if (item.behind) behindRunning++
      if (item.group !== undefined) held.set(item.group, (held.get(item.group) ?? 0) + 1)
      if (item.metered) lastStart = now
      item.go()
    }
  }
  return {
    /** the person's metrics reads a minute on a pod, as the server says; 0 is not known */
    setPerMinute(limit: number) {
      perMinute = limit > 0 ? limit : 0
    },
    run<T>(task: () => Promise<T>, metered = false, group?: string, behind?: boolean): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        const queue = (again: boolean) => {
          const item = {
            metered,
            group,
            behind,
            go: () => {
              task().then(resolve, (err) => {
                const wait = metered && !again ? limitWaitMs(err) : null
                if (wait === null) return reject(err)
                pausedUntil = Math.max(pausedUntil, Date.now() + Math.min(wait, LIMIT_WAIT_MAX_MS))
                pacedUntil = pausedUntil + PACE_AFTER_LIMIT_MS
                queue(true)
              }).finally(() => {
                running--
                if (behind) behindRunning--
                if (group !== undefined) held.set(group, (held.get(group) ?? 1) - 1)
                next()
              })
            },
          }
          if (again) waiting.unshift(item)
          else waiting.push(item)
        }
        queue(false)
        next()
      })
    },
    /** run, with the milliseconds the task itself took (the wait for a place is not in it). */
    async runMeasured<T>(task: () => Promise<T>, metered = false, group?: string, behind?: boolean): Promise<{ value: T; ms: number }> {
      return this.run(async () => {
        const began = performance.now()
        const value = await task()
        return { value, ms: Math.round(performance.now() - began) }
      }, metered, group, behind)
    },
    get running() {
      return running
    },
    get waiting() {
      return waiting.length
    },
  }
}

export const dashboardQueries = limiter(CONCURRENT_QUERIES)

export interface FrameCluster {
  id: string
  name: string
  byLegend?: true
}

export interface Frame {
  refId: string
  name: string
  labels: Record<string, string>
  // seconds since 1970, ascending
  times: number[]
  values: (number | null)[]
  // the text of an instant query whose expression is a string, read at the end of the range (its value null); the stat
  // and table panels write it where a value goes
  text?: string
  // a single value (an instant read, a Reduce's result): in an expression it meets every point of a series
  number?: true
  // made from a table with no time field (a transformation took it away): times are row numbers, not times
  timeless?: true
  // the comparison's or a pinned value's series: an expression is worked out apart for each group, and the name ends with tail
  group?: string
  tail?: string
  // of a panel asked of several clusters: the cluster the series is of (byLegend: its name already writes the cluster)
  of?: FrameCluster
  // the native histogram samples of the series, in time order (one for an instant read); absent for a float series.
  // The same answer as the values: no query more.
  histograms?: HistogramSample[]
  // seconds between the samples a range read asks for; unset for an instant read and a store that picks its own step
  step?: number
  // the end of the range a range read asked for (seconds)
  end?: number
}

export interface RequestResult {
  frames: Frame[]
  // series past SERIES_MAX, not drawn
  moreSeries: number
  // the cluster has no Prometheus (available false)
  unavailable?: boolean
  logs?: LogSearchLine[]
  logsTruncated?: boolean
  // an answer of no series for a read held to the person's namespaces: the metric names of the query whose series
  // carry no namespace label, as the query pool named them (PoolAnswer.outOfScope)
  outOfScope?: string[]
  // a TraceQL search's traces, as the store answered them (each its spans in the reader's scope)
  traces?: FoundTrace[]
  // the search those traces came from
  search?: TraceSearchRead
  // the matched spans the search left out as outside the person's scope (only when any were)
  hiddenSpans?: number
  // a traces panel's trace
  trace?: TraceAnswer
  // what the metrics store said about the read (Prometheus' warnings), shown on the panel header
  warnings?: string[]
  // what the store remarked about the query (Prometheus' infos), apart from the warnings
  infos?: string[]
  // what the read cost (the heavy query mark)
  cost?: ReadCost
  // how long the read took, from the send to the answer, in ms (measured around the request, not by the store)
  tookMs?: number
  // how long of that was spent waiting to ask a busy server again, not counted in tookMs
  busyWaitMs?: number
}

/** The most store warnings a panel's header lists (the server keeps 5 of each answer). */
export const WARNINGS_MAX = 5

/** The store's warnings of a panel's reads: texts only, each once, the first WARNINGS_MAX. */
export function warningsOf(said: unknown[]): string[] {
  const texts = said.filter((w): w is string => typeof w === 'string' && w.trim() !== '')
  return [...new Set(texts)].slice(0, WARNINGS_MAX)
}

// The longest wait a busy answer's Retry-After is given before the one more try.
const BUSY_WAIT_MAX_MS = 15_000

/**
 * One request's answer as frames. A busy server (503 with Retry-After) is asked once more after that wait, without
 * showing a fault; busy again, the failure stands.
 */
export async function runRequest(r: PanelRequest, signal?: AbortSignal, behind?: boolean): Promise<RequestResult> {
  try {
    return await readRequest(r, signal, behind)
  } catch (err) {
    const wait = retryAfterMs(err)
    if ((err as { response?: { status?: number } } | null)?.response?.status !== 503 || wait === null || signal?.aborted) throw err
    const began = performance.now()
    await new Promise<void>((done) => {
      const timer = setTimeout(done, Math.min(wait, BUSY_WAIT_MAX_MS))
      signal?.addEventListener('abort', () => { clearTimeout(timer); done() }, { once: true })
    })
    if (signal?.aborted) throw err
    const busyWaitMs = performance.now() - began
    return { ...(await readRequest(r, signal, behind)), busyWaitMs }
  }
}

async function readRequest(r: PanelRequest, signal?: AbortSignal, behind?: boolean): Promise<RequestResult> {
  if (r.kind === 'skipped') return { frames: [], moreSeries: 0 }
  const costOf = (ms: number, out: RequestResult, extra: Partial<ReadCost> = {}): RequestResult => {
    const points = out.frames.reduce((n, f) => n + f.times.length, 0) + (out.logs?.length ?? 0) + (out.traces?.length ?? 0) + (out.trace?.spans.length ?? 0)
    return { ...out, cost: { refId: r.refId, ms, points, series: out.frames.length, ...extra } }
  }
  if (r.kind === 'logs') {
    // newest window first: the next older one is read only while the lines asked for are not in (logWindows.ts)
    const lines: LogSearchLine[] = []
    let truncated = false
    let sources: LogFieldSources | undefined
    let ms = 0
    const said: string[] = []
    const quiet = quietKey(r.cluster, r.source, r.expr, r.limit)
    const split = logWindows(Date.parse(r.start), Date.parse(r.end))
    // a stream that did not fill the panel the last time is read whole this time, as one read (logWindows.ts)
    const windows = isQuiet(quiet) ? [{ startMs: Date.parse(r.start), endMs: Date.parse(r.end) }] : split
    for (const [i, w] of windows.entries()) {
      if (lines.length >= r.limit) {
        truncated = true
        break
      }
      const asked = i === 0 && windows.length === 1 ? { start: r.start, end: r.end } : { start: new Date(w.startMs).toISOString(), end: new Date(w.endMs).toISOString() }
      const { value: answer, ms: took } = await dashboardQueries.runMeasured(() => queryApi.logql(r.cluster, r.expr, asked.start, asked.end, r.limit - lines.length, signal, r.dashboard, r.namespace, r.origin, r.source, true))
      ms += took
      attachLabels(answer.lines ?? [], answer.streams, answer.labelsCut)
      lines.push(...(answer.lines ?? []))
      sources = mergeSources(sources, answer.fieldSources)
      truncated = !!answer.truncated
      said.push(...(answer.warnings ?? []))
    }
    // each line keeps the source table of the read it came from (a panel of several queries has one for each)
    tagSources(lines, sources)
    // quiet: every window was read (or the whole range at once) and the lines did not fill the panel
    if (split.length > 1) noteQuiet(quiet, lines.length < r.limit && !truncated)
    const warnings = warningsOf(said)
    return costOf(ms, { frames: [], moreSeries: 0, logs: lines, logsTruncated: truncated, ...(warnings.length > 0 ? { warnings } : {}) })
  }
  if (r.kind === 'logMetric') {
    const iso = (sec: number) => new Date(sec * 1000).toISOString()
    const { value: answer, ms } = await dashboardQueries.runMeasured(() => queryApi.logMetric(r.cluster, r.expr, { start: iso(r.start), end: iso(r.end), step: r.step, instant: r.instant }, signal, r.dashboard, r.namespace, r.origin, r.source))
    // the log store read the query as a log query: its lines are not drawn as numbers
    if (answer.resultType === 'streams') throw new Error('the log store answered log lines: a LogQL log query draws in a logs panel')
    const drawn = seriesResult(r, (answer.series ?? []).map((s) => ({ metric: s.metric, points: s.points ?? [] })), Math.max(0, (answer.seriesTotal ?? 0) - (answer.series?.length ?? 0)))
    const warnings = warningsOf(answer.warnings ?? [])
    if (warnings.length > 0) drawn.warnings = warnings
    return costOf(ms, drawn)
  }
  if (r.kind === 'traceSearch') {
    const { value: answer, ms } = await dashboardQueries.runMeasured(() => traceApi.search(r.cluster, r.expr, { start: r.start, end: r.end, limit: r.limit, spss: r.spss }, signal, r.dashboard, r.namespace, r.origin, r.source))
    return costOf(ms, { frames: [], moreSeries: 0, traces: answer.traces ?? [], ...(answer.hidden ? { hiddenSpans: answer.hidden } : {}), search: { cluster: r.cluster, expr: r.expr, start: r.start, end: r.end, limit: r.limit, spss: r.spss, dashboard: r.dashboard, namespace: r.namespace, origin: r.origin, source: r.source } })
  }
  if (r.kind === 'trace') {
    const { value: trace, ms } = await dashboardQueries.runMeasured(() => queryApi.trace(r.cluster, r.traceId, signal, r.dashboard, r.namespace, r.origin, r.source))
    return costOf(ms, { frames: [], moreSeries: 0, trace })
  }
  if (r.kind === 'traceMetric') {
    const iso = (sec: number) => new Date(sec * 1000).toISOString()
    const { value: answer, ms } = await dashboardQueries.runMeasured(() => traceApi.metrics(r.cluster, r.expr, { start: iso(r.start), end: iso(r.end), step: r.step }, signal, r.dashboard, r.namespace, r.origin, r.source))
    return costOf(ms, seriesResult(r, (answer.series ?? []).map((s) => ({ metric: s.metric, points: s.points ?? [] })), Math.max(0, (answer.seriesTotal ?? 0) - (answer.series?.length ?? 0))))
  }
  // an instant query reads the end of the range at that time: an instant vector's value is one point there, a range
  // vector's samples are its points, a scalar is a series of no labels with one point there, and a string a series of
  // no labels with its text and a null point there; a range query goes through the range this tab holds (incremental.ts)
  let answer: InstantAnswer
  let ms = 0
  let extra: Partial<ReadCost> = {}
  let samples = 0
  let unknown = false
  // what the store said about the read
  const said: string[] = []
  const remarked: string[] = []
  if (r.instant) {
    const read = await dashboardQueries.runMeasured(() => queryApi.instant(r.cluster, r.expr, r.end, signal, r.origin, r.source, r.namespaces), true, r.clusterName === undefined ? undefined : r.cluster, behind)
    answer = read.value
    ms = read.ms
    said.push(...(answer.warnings ?? []))
    remarked.push(...(answer.infos ?? []))
  } else {
    const read = await readRangeIncrementally({ cluster: r.cluster, source: r.source, expr: r.expr, step: r.step, start: r.start, end: r.end, namespaces: r.namespaces }, async (from) => {
      const one = await dashboardQueries.runMeasured(() => queryApi.range(r.cluster, r.expr, from, r.end, r.step, signal, r.origin, r.source, r.namespaces), true, r.clusterName === undefined ? undefined : r.cluster, behind)
      ms += one.ms
      // a store that says nothing for one of the reads leaves the sum unknown
      if (typeof one.value.samples === 'number') samples += one.value.samples
      else unknown = true
      return one.value
    })
    answer = read.answer
    // a read through what is held also says what the store said about the held part still in range (incremental.ts)
    said.push(...(answer.warnings ?? []))
    remarked.push(...(answer.infos ?? []))
    extra = { askedPoints: read.askedPoints, wholePoints: read.wholePoints, samples: unknown ? null : samples }
  }
  if (!answer.available) return { frames: [], moreSeries: 0, unavailable: true }
  const results = answer.results ?? []
  const out = seriesResult(r, results, answer.more ?? 0, r.expr)
  const outOfScope = (answer.outOfScope ?? []).filter((n) => typeof n === 'string' && n !== '')
  if (results.length === 0 && outOfScope.length > 0) out.outOfScope = outOfScope
  const warnings = warningsOf(said)
  if (warnings.length > 0) out.warnings = warnings
  const infos = warningsOf(remarked)
  if (infos.length > 0) out.infos = infos
  return costOf(ms, out, extra)
}

const nameOf = (labels: Record<string, string>, legend: string | undefined, expr: string | undefined): string => {
  const name = seriesName(labels, legend)
  return expr && name === '{}' && (!legend || legend === '__auto') ? expr : name
}

/** A series of a store's answer: its labels and its points, or the one value (and text) of an instant read. */
export interface AnswerSeries {
  metric?: Record<string, string>
  value?: number | null
  points?: { t: number; v: number | null }[]
  text?: string
  histogram?: HistogramSample
  histograms?: HistogramSample[]
}

/**
 * A store's series as frames, the same for a PromQL, a LogQL metric and a TraceQL metrics answer: each named by the
 * query's legend ({{label}}) or its labels, a value JSON could not hold as no value, an instant value as one point at
 * the request's end; at most SERIES_MAX, the rest counted with those the server left out (more). A PromQL series with
 * no labels and no legend of its own has nothing to be called by but `{}`, so it is called by the query (`expr`) that
 * made it.
 */
export function seriesResult(r: { refId: string; legend?: string; end: number; step?: number; instant?: boolean; kind?: string }, results: AnswerSeries[], more: number, expr?: string): RequestResult {
  const frames = results.slice(0, SERIES_MAX).map((s) => {
    const points: { t: number; v: number | null }[] = s.points ?? (s.value === undefined ? [] : [{ t: r.end, v: s.value }])
    const frame: Frame = {
      refId: r.refId,
      name: nameOf(s.metric ?? {}, r.legend, expr),
      labels: s.metric ?? {},
      times: points.map((p) => p.t),
      values: points.map((p) => (typeof p.v === 'number' && Number.isFinite(p.v) ? p.v : null)),
    }
    if (typeof s.text === 'string') frame.text = s.text
    if (s.points === undefined && s.value !== undefined) frame.number = true
    if (r.step && !r.instant && r.kind !== 'traceMetric') { frame.step = r.step; frame.end = r.end }
    const histograms = s.histograms && s.histograms.length > 0 ? s.histograms : s.histogram ? [s.histogram] : []
    if (histograms.length > 0) frame.histograms = histograms
    return frame
  })
  // the series the server left out past those it keeps (more), and those past the panel's own SERIES_MAX
  return { frames, moreSeries: more + Math.max(0, results.length - SERIES_MAX) }
}

// ---- the options of a query variable ----

// The range a label read asks about, for a variable, a query box or the Drilldown: the one on screen. A range that ends now is asked as its length back
// from now (one path for every screen of that length); one that ended earlier by its start and end, on whole minutes.
export function labelRange(fromMs: number, toMs: number): { since: string } | { start: number; end: number } {
  if (toMs >= Date.now() - 60_000) return { since: `${Math.max(60, Math.round((toMs - fromMs) / 1000))}s` }
  return { start: Math.floor(fromMs / 60_000) * 60, end: Math.ceil(toMs / 60_000) * 60 }
}

/**
 * A query variable's options from its store (Grafana's Prometheus variable functions): label_values and label_names
 * through /prometheus/labels within the dashboard's range, metrics through /prometheus/metrics, and query_result or a
 * bare query as Grafana writes each series of the answer at the range's end ("name{labels} value time").
 */
export function makeVariableFetcher(cached: <T>(key: unknown[], read: () => Promise<T>) => Promise<T>): VariableFetcher {
  return async (req) => {
    if (req.store !== 'prometheus') throw new Error(`variables of the ${req.store} store are not read yet`)
    const range = labelRange(req.fromMs, req.toMs)
    const key = ['dashboards', 'variable', req.cluster, req.source ?? '', req.fn, req.expr, req.label ?? '', Object.values(range).join('-')]
    switch (req.fn) {
      case 'label_values': {
        const answer = await cached(key, () => dashboardQueries.run(() => queryApi.labels(req.cluster, { label: req.label, selector: req.expr || undefined, ...range, ...sourceOf(req) }), true))
        return { values: answer.values ?? [], truncated: answer.truncated === true }
      }
      case 'label_names': {
        const answer = await cached(key, () => dashboardQueries.run(() => queryApi.labels(req.cluster, { selector: req.expr || undefined, ...range, ...sourceOf(req) }), true))
        return { values: answer.names ?? [], truncated: answer.truncated === true }
      }
      case 'metrics': {
        // the service answers each name with its metadata ({name, type, help, unit})
        const answer = await cached(key, () => dashboardQueries.run(() => req.source ? queryApi.metrics(req.cluster, req.expr, undefined, undefined, req.source) : queryApi.metrics(req.cluster, req.expr), true))
        return { values: (answer.metrics ?? []).map((m) => (typeof m === 'string' ? m : m.name)), truncated: answer.truncated === true }
      }
      default: {
        if (!req.expr.trim()) return []
        const end = Math.floor(req.toMs / 1000)
        const answer = await cached([...key, end], () => dashboardQueries.run(() => req.source ? queryApi.range(req.cluster, req.expr, end, end, 1, undefined, undefined, req.source) : queryApi.range(req.cluster, req.expr, end, end, 1), true))
        const values = (answer.results ?? []).flatMap((s) => {
          const point = s.points[s.points.length - 1]
          if (!point) return []
          const { __name__: name = '', ...labels } = s.metric ?? {}
          return [`${name}{${Object.entries(labels).map(([k, v]) => `${k}="${v}"`).join(',')}} ${point.v} ${point.t * 1000}`]
        })
        // the query pool leaves series past its limit out and counts them (more): the list is not the whole one
        return (answer.more ?? 0) > 0 ? { values, truncated: true } : values
      }
    }
  }
}

/**
 * A typed text looked for in the store behind a cut variable (variableSearch.ts): the text's words as matchers of the
 * variable's label (label_values), or the first word as the metrics' name pattern (metrics, the rest kept by the words
 * afterwards), then the variable's own regex and sort. Read only when called (a pause in typing), through the same pool
 * door as the options; the caller's signal cuts it. The answer holds at most FOUND_MAX values.
 */
export async function searchVariableStore(search: NonNullable<ResolvedVariable['search']>, text: string, range: { fromMs: number; toMs: number }, signal: AbortSignal): Promise<SearchRead> {
  const words = wordsOf(text)
  let texts: string[]
  let truncated: boolean
  if (search.fn === 'metrics') {
    const answer = await dashboardQueries.run(() => queryApi.metrics(search.cluster, words[0] ?? '', signal, FOUND_MAX + 1, ...(search.source ? ([search.source] as const) : [])))
    // the variable's own pattern (metrics(node_)) still holds for what is found, besides the typed words
    const own = search.expr.trim().toLowerCase()
    texts = (answer.metrics ?? []).map((m) => (typeof m === 'string' ? m : m.name)).filter((n) => words.every((w) => n.toLowerCase().includes(w.toLowerCase())) && (own === '' || n.toLowerCase().includes(own)))
    truncated = answer.truncated === true
  } else {
    const selector = searchSelector(search.label ?? '', search.expr, words)
    if (selector === null) throw new Error('this variable cannot be searched')
    const answer = await dashboardQueries.run(() => queryApi.labels(search.cluster, { label: search.label, selector, ...labelRange(range.fromMs, range.toMs), ...sourceOf(search) }, signal))
    texts = answer.values ?? []
    truncated = answer.truncated === true
  }
  const options = queryOptions(texts, search.regex, search.sort, search.extras).filter((o) => o.value !== ALL)
  return { values: options.map((o) => o.value).slice(0, FOUND_MAX), truncated: truncated || options.length > FOUND_MAX }
}

/** The label names of the cluster's store, for a group-by variable's picker (read when the picker opens; at most FOUND_MAX, `__name__` left out). */
export async function readLabelNames(cluster: string, range: { fromMs: number; toMs: number }, signal: AbortSignal, source?: string): Promise<{ names: string[]; truncated: boolean }> {
  const answer = await dashboardQueries.run(() => queryApi.labels(cluster, { ...labelRange(range.fromMs, range.toMs), ...sourceOf({ source }) }, signal))
  const names = (answer.names ?? []).filter((n) => n !== '__name__' && /^[a-zA-Z_][a-zA-Z0-9_]{0,127}$/.test(n))
  return { names: names.slice(0, FOUND_MAX), truncated: answer.truncated === true || names.length > FOUND_MAX }
}

/**
 * Frames on one time axis, as uPlot draws them (AlignedData): the times of every frame, ascending, and each frame's
 * values at them, null where it has none.
 */
export function alignFrames(frames: Frame[]): { times: number[]; series: (number | null)[][] } {
  const set = new Set<number>()
  for (const f of frames) for (const t of f.times) set.add(t)
  const times = [...set].sort((a, b) => a - b)
  const at = new Map(times.map((t, i) => [t, i]))
  const series = frames.map((f) => {
    const row: (number | null)[] = new Array(times.length).fill(null)
    f.times.forEach((t, i) => {
      row[at.get(t) as number] = f.values[i]
    })
    return row
  })
  return { times, series }
}
