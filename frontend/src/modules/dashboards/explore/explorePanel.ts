// Explore's query as a panel of the dashboards' model: the panel the result is drawn in (PanelFrame and the panel kinds
// of the view) and the one "Add to dashboard" saves are the same, so a dashboard shows what Explore showed.

import { API_VERSION, GRID_COLUMNS, type Dashboard, type LayoutItem, type Panel } from '../model'
import { NUMERIC_KINDS, isLogQLMetric, isTraceQLMetrics, traceIdOfQuery } from '../queries'
import { isLogsQLStats } from '../logsql'
import type { LogStore } from '../useLogStore'
import type { QueryStore } from './completion'
import { signalOfStore, type ObsSources } from '@/utils/obsSources'

export const STORES: QueryStore[] = ['prometheus', 'loki', 'tempo']

/** The stores the cluster has and the person may read, in Explore's order: logs and traces need the pod read grant. */
export function storesOffered(s: ObsSources): QueryStore[] {
  const out: QueryStore[] = []
  if (s.metrics.state === 'on') out.push('prometheus')
  if (s.logs.state === 'on' && s.logs.readable) out.push(s.logs.stores[0] === 'victorialogs' ? 'victorialogs' : 'loki')
  if (s.traces.state === 'on' && s.traces.readable) out.push('tempo')
  return out
}

/**
 * Whether a store can be asked here: `wait` while the answer that decides it is not in (nothing is hidden or run on a
 * guess), `missing` when the cluster has no such store or the person may not read it.
 */
export function storeStanding(s: ObsSources, store: QueryStore): 'ok' | 'wait' | 'missing' {
  const signal = signalOfStore(store)
  const state = signal === 'logs' ? s.logs.state : signal === 'traces' ? s.traces.state : s.metrics.state
  if (state === 'unknown') return 'wait'
  if (state === 'off') return 'missing'
  if (signal === 'metrics') return 'ok'
  // the permission matrix is not in yet: `write` is unknown exactly then
  if (s.sources.write === 'unknown') return 'wait'
  return (signal === 'logs' ? s.logs.readable : s.traces.readable) ? 'ok' : 'missing'
}

/** The stores Explore offers: the install's log store in the place of the other, never both. */
export function storesFor(logStore: LogStore): QueryStore[] {
  return logStore === 'victorialogs' ? STORES.map((s) => (s === 'loki' ? 'victorialogs' : s)) : STORES
}

/** The stores a query's list offers: the install's log store in the place of the other, and the query's own store. */
export function storeChoices(logStore: LogStore, current?: string): string[] {
  return [...new Set([...(logStore === 'victorialogs' ? STORES.map((s) => (s === 'loki' ? logStore : s)) : STORES), current ?? ''])].filter(Boolean)
}

// The panel kinds a store's answer is drawn in: a PromQL query's series in any of the kinds that draw numbers; a LogQL
// log query's lines in a logs panel and a metric query's series in the kinds of numbers; a TraceQL search's traces in a
// table, a metrics query's series in the kinds of numbers and one trace by its ID in a traces panel.
export const KINDS: Record<QueryStore, string[]> = {
  prometheus: ['timeseries', 'table', 'stat', 'gauge', 'bargauge', 'heatmap', 'histogram', 'barchart', 'piechart'],
  loki: ['logs', 'timeseries', 'table', 'stat', 'gauge', 'bargauge'],
  // a LogsQL query without a stats pipe draws lines, one with it numbers: as a LogQL one
  victorialogs: ['logs', 'timeseries', 'table', 'stat', 'gauge', 'bargauge'],
  // a metrics query before a search: a new TraceQL query of numbers is drawn as a timeseries, a search as a table anyway
  tempo: ['timeseries', 'table', 'traces', 'stat', 'gauge', 'bargauge'],
}

/**
 * The kind a query is drawn in when it runs: the one chosen when it draws that query, else the first that does — a
 * LogQL log query in logs, a LogQL or TraceQL metrics query in timeseries, a TraceQL search in table, a trace ID in
 * traces.
 */
export function kindForQuery(store: QueryStore, expr: string, kind: string | null | undefined): string {
  const kinds = kindsFor(store, expr)
  return kind && kinds.includes(kind) ? kind : kinds[0]
}

/** The kinds that draw a query of the store (of KINDS), narrowed by what the query is; the first is its default. */
export function kindsFor(store: QueryStore, expr: string): string[] {
  // Explore offers the kinds it always has and the distribution kinds; the editor's suggestions offer the state, trend, XY and candle kinds
  const numbers = NUMERIC_KINDS.filter((k) => ['timeseries', 'stat', 'gauge', 'bargauge', 'table', 'heatmap', 'histogram', 'barchart', 'piechart', 'datagrid', 'boxplot', 'hostmap'].includes(k))
  if (store === 'loki') return isLogQLMetric(expr) ? numbers : ['logs']
  if (store === 'victorialogs') return isLogsQLStats(expr) ? numbers : ['logs']
  if (store === 'tempo') {
    if (traceIdOfQuery(expr)) return ['traces']
    return isTraceQLMetrics(expr) ? numbers : ['table']
  }
  return KINDS[store]
}

// Grafana's size of a panel added to a dashboard: half the width, eight rows (24 columns of 30 px rows).
export const ADDED_WIDTH = 12
export const ADDED_HEIGHT = 8

export interface ExploreQuery {
  store: QueryStore
  // the registered name of the store read ('' or none = the cluster's default store)
  source?: string
  expr: string
  kind: string
  // the unit of what the query gives, where it is certain (ai/answer/unitOf.ts)
  unit?: string
}

/**
 * What a run of Explore reads apart from the time its range resolved to, the same for a run again of the same query
 * and range on the same cluster: the panel kind is left out, as a kind changed draws the same answer.
 */
export function viewOf(ran: { store: QueryStore; source?: string; cluster: string; expr: string; from: string; to: string }): string {
  // a run of the default store is keyed as it always was
  return JSON.stringify(ran.source ? [ran.store, ran.cluster, ran.expr, ran.from, ran.to, ran.source] : [ran.store, ran.cluster, ran.expr, ran.from, ran.to])
}

export function kindFor(store: QueryStore, kind: string | null | undefined): string {
  return kind && KINDS[store].includes(kind) ? kind : KINDS[store][0]
}

// What each kind draws with when Explore sets nothing else: Grafana's defaults of the kind.
function optionsOf(kind: string): Record<string, unknown> | undefined {
  switch (kind) {
    case 'timeseries': return { legend: { showLegend: true, displayMode: 'list', placement: 'bottom' } }
    case 'stat': return { reduceOptions: { calcs: ['lastNotNull'] }, colorMode: 'value', graphMode: 'area', textMode: 'auto' }
    case 'gauge': return { reduceOptions: { calcs: ['lastNotNull'] }, showThresholdMarkers: true }
    case 'bargauge': return { reduceOptions: { calcs: ['lastNotNull'] } }
    case 'heatmap': return { calculate: false, rowsFrame: { layout: 'auto' } }
    case 'histogram': return { combine: false }
    case 'barchart': return { orientation: 'auto', showValue: 'auto' }
    case 'piechart': return { pieType: 'pie', reduceOptions: { calcs: ['lastNotNull'] }, legend: { showLegend: true } }
    case 'logs': return { showTime: true, wrapLogMessage: false, sortOrder: 'Descending' }
    default: return undefined
  }
}

/** The panel of a query: one query A of its store, in its kind. maxDataPoints fixes the points a range asks for. */
export function panelOf(q: ExploreQuery, title: string, maxDataPoints?: number): Panel {
  const kind = kindFor(q.store, q.kind)
  const panel: Panel = { kind, queries: [{ refId: 'A', store: q.store, ...(q.source ? { source: q.source } : {}), expr: q.expr }] }
  if (title) panel.title = title
  const options = optionsOf(kind)
  if (options) panel.options = options
  if (q.unit) panel.fieldDefaults = { unit: q.unit }
  if (maxDataPoints && maxDataPoints > 0) panel.ext = { maxDataPoints: Math.round(maxDataPoints) }
  return panel
}

/** A panel name of the dashboard's not taken yet: explore-1, explore-2, … (chat-1, … for a chat graph's panel) */
export function freePanelName(panels: Record<string, unknown>, prefix = 'explore'): string {
  for (let i = 1; ; i++) if (!(`${prefix}-${i}` in panels)) return `${prefix}-${i}`
}

/**
 * The dashboard with the panel at its top left, as Grafana adds a panel: every panel and row moves down by the new
 * panel's height, so none is covered and each keeps its place relative to the others.
 */
export function withPanelOnTop(d: Dashboard, panel: Panel, prefix = 'explore'): { dashboard: Dashboard; name: string } {
  const name = freePanelName(d.spec.panels ?? {}, prefix)
  const down = (it: LayoutItem): LayoutItem => ({ ...it, y: it.y + ADDED_HEIGHT })
  const layout = d.spec.layout ?? {}
  const items = [{ panel: name, x: 0, y: 0, w: ADDED_WIDTH, h: ADDED_HEIGHT }, ...(layout.items ?? []).map(down)]
  const rows = layout.rows?.map((r) => ({ ...r, y: r.y + ADDED_HEIGHT, ...(r.items ? { items: r.items.map(down) } : {}) }))
  return {
    name,
    dashboard: { ...d, spec: { ...d.spec, panels: { ...(d.spec.panels ?? {}), [name]: panel }, layout: { ...layout, items, ...(rows ? { rows } : {}) } } },
  }
}

/**
 * A dashboard's name from its title: lowercase letters, digits and dashes, at most 63 (the model's slug); `fallback`
 * for a title with none of them.
 */
export function slugOf(title: string, fallback = 'explore'): string {
  const s = title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63).replace(/-+$/, '')
  return s || fallback
}

/**
 * A new dashboard holding the panel alone, across the grid, on the cluster and time range Explore read. `prefix` names
 * where the panel came from: the panel's name and the dashboard's when its title gives none.
 */
export function newDashboard(title: string, cluster: string, range: { from: string; to: string }, panel: Panel, prefix = 'explore'): Dashboard {
  const name = `${prefix}-1`
  return {
    apiVersion: API_VERSION,
    kind: 'Dashboard',
    metadata: { name: slugOf(title, prefix), title: title.trim(), scope: { cluster } },
    spec: {
      time: { from: range.from, to: range.to },
      panels: { [name]: panel },
      layout: { items: [{ panel: name, x: 0, y: 0, w: GRID_COLUMNS, h: ADDED_HEIGHT }] },
    },
  }
}
