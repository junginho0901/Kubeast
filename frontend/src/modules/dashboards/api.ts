// The dashboards module's calls: the dashboards, their versions, imports and exports from dashboards-service
// (/api/v1/dashboards), and the panels', variables' and Explore's queries from the module's query routes, as the
// person. The query routes have one base.

import { client } from '@/services/api/client'
import type { PrometheusRangeResponse, LogSearchResult, HistogramSample } from '@/services/api/types'
import type { Dashboard, DashboardEnvelope, DashboardList, ExportAnswer, ExportFormat, GrafanaComStatus, ImportAnswer, ImportBody, ImportByNumberBody, ImportPreview, SaveBody, TeamChoices, TemporaryLimits, ValidateAnswer, VersionDocument, VersionRow } from './model'
import type { Levels } from './ai/levelFit'
import type { TraceAnswer } from './traces/traceModel'
import type { RenderAnswer } from './profiles/model'
import type { FlameChartAnswer } from './profiles/flamechart'

/**
 * Where the panels', variables' and Explore's queries go: the gateway's /api/v1/obs/, its thirteen paths of the module's
 * contract (helm/kubeast/files/modules/dashboards.yaml) sent to the query pool, or to k8s-service's pods when the pool
 * is off, as k8s-service's own /api/v1/<path>.
 */
export const QUERY_BASE = '/obs'

// The server's own limits, each from the code that holds it, from which the waits below are worked out.
/** A store read's limit (k8s-service promHTTP, LOG_SEARCH_TIMEOUT, TRACE_STORE_TIMEOUT and PROFILE_STORE_TIMEOUT defaults). */
export const STORE_READ_LIMIT_MS = 15_000
/** The longest a log read waits, for the Service access check and one of the log store proxy's places together, before its own 15 s starts (logsearch config). */
export const STORE_PLACE_WAIT_MS = 10_000
/**
 * A read that comes while an identical one runs waits for that run and then for one more of the same (the shared read's
 * rule), and the run it waits for can itself have waited for a place first: the longest is a place and a read, twice.
 */
export const SHARED_RUN_WAIT_MS = STORE_PLACE_WAIT_MS + STORE_READ_LIMIT_MS
/** The longest the query pool waits for dashboards-service to say a dashboard's scope before a read (query_pool_dashboards.go dashboardReadWait). */
export const SCOPE_LOOKUP_LIMIT_MS = 2_000
/** The server's worst for a log, trace or profile read: the scope lookup, then a place and a read, twice (52 s). */
export const STORE_SERVER_WORST_MS = SCOPE_LOOKUP_LIMIT_MS + 2 * (STORE_PLACE_WAIT_MS + STORE_READ_LIMIT_MS)
/** What the client adds to the server's longest. */
export const QUERY_WAIT_MARGIN_MS = 5_000
/** The gateway's proxy_read_timeout on these locations: nginx's 60 s default, none set on the module's. */
export const GATEWAY_READ_TIMEOUT_MS = 60_000

/**
 * How long a metrics read waits: the store's limit plus a margin, so the order is store (15 s) < client < the gateway
 * (60 s). The console's 10 s client limit ended a 10-15 s read the store was still answering.
 */
export const QUERY_TIMEOUT_MS = STORE_READ_LIMIT_MS + QUERY_WAIT_MARGIN_MS

/**
 * How long a log, trace or profile read waits: the server's longest, a wait for a place of the log store proxy, its own
 * read and, when it came during an identical read, that one's wait and read too, plus the margin (55 s). The stores' own
 * waits are held by the chart to 50 s (2 x (queueSeconds + timeout)); with the scope lookup before them the server's worst
 * is 52 s (STORE_SERVER_WORST_MS), under the 55 s here.
 */
export const STORE_QUERY_TIMEOUT_MS = STORE_PLACE_WAIT_MS + STORE_READ_LIMIT_MS + SHARED_RUN_WAIT_MS + QUERY_WAIT_MARGIN_MS

/** The marks people gave the dashboard AI's answers, as counts (dashboards-service GET /ai-feedback/summary, admin.audit.read). */
export interface AIMarksSummary {
  rows: Array<{ surface: string; task: string; model: string; up: number; down: number }>
  reasons: Array<{ task: string; reason: string; count: number }>
  truncated: boolean
}

export async function aiMarksSummary(params: { since: string; until: string }): Promise<AIMarksSummary> {
  const { data } = await client.get('/dashboards/ai-feedback/summary', { params })
  return {
    rows: Array.isArray(data?.rows) ? data.rows : [],
    reasons: Array.isArray(data?.reasons) ? data.reasons : [],
    truncated: data?.truncated === true,
  }
}

/**
 * The route of a log or trace read: the query pool's, or with a namespace (an Explore link of one namespace) that
 * namespace's console route, which k8s-service holds to the person's grant and which asks the store for that namespace
 * only. The pool's dashboard parameter has no meaning there.
 */
const readPath = (path: string, namespace?: string): string =>
  namespace ? `/cluster/namespaces/${encodeURIComponent(namespace)}${path}` : `${QUERY_BASE}${path}`

/**
 * What the query pool adds to a Prometheus answer: the series it left out past the 200 it keeps (more) and, for a read
 * held to the person's namespaces, those namespaces and, when the answer holds no series, the metric names of the query
 * whose series carry no namespace label (outOfScope). k8s-service's own routes (the pool off) send none of them.
 */
export interface PoolAnswer {
  more?: number
  // the samples the store says it read for a range answer (Prometheus' totalQueryableSamples); absent when it says none
  samples?: number
  // what the metrics store said about the answer (Prometheus' warnings: at most 5, each up to 300 letters); absent when it said none
  warnings?: string[]
  // what the store remarked about the query (Prometheus' infos, the same bounds); not a failure
  infos?: string[]
  namespaces?: string[]
  outOfScope?: string[]
}

/** What the log store's index says a LogQL query would read over a range (the estimate route): no line is read. */
export interface LogEstimate {
  bytes: number
  streams: number
  chunks: number
  entries: number
  // the query as it would be sent, with the cluster and namespace matchers added
  effectiveQuery: string
}

/**
 * An instant query's answer at a time: each series an instant vector's value (null for NaN or an infinity), or, for an
 * expression that is a range vector, its samples as points as a range answers them. A scalar expression (scalar(…),
 * time(), a number) is one series of no labels with its value, and a string expression one series of no labels whose
 * value is null and whose text is the string's.
 */
export interface InstantAnswer extends PoolAnswer {
  available: boolean
  results?: {
    metric?: Record<string, string>
    value?: number | null
    points?: { t: number; v: number }[]
    text?: string
    // a native histogram: one sample of an instant vector, the samples of a range vector
    histogram?: HistogramSample
    histograms?: HistogramSample[]
  }[]
}

/**
 * The exemplars of a query (the query pool's /prometheus/query_exemplars): each series' points, one a step at most, each
 * with its value, time (Unix seconds), labels and the trace ID they hold (16 or 32 hex digits, lower-cased). read is how
 * many the store answered, more how many the server's caps left out. off says why none were read: the cluster's signal
 * links off, the kind exemplarToTrace turned off, or the query pool off (k8s-service's own route).
 */
export interface ExemplarAnswer {
  available?: boolean
  off?: string
  read?: number
  more?: number
  namespaces?: string[]
  results?: { metric?: Record<string, string>; exemplars?: { t: number; v: number; labels?: Record<string, string>; traceId?: string }[] }[]
}

export interface ListParams {
  q?: string
  tag?: string[]
  folder?: string[]
  // the next of the page before: the service's page after it
  after?: string
  // the dashboards of one owner (a user id), exact
  author?: string
  // only the dashboards the person starred (the service answers 404 where stars are not served)
  starred?: boolean
  // the Grafana uid an imported dashboard came from, exact (a link /d/<uid>)
  uid?: string
  // at most this many rows (the service's own page limit still holds)
  limit?: number
}

export const dashboardsApi = {
  // tag and folder repeat as the service reads them (tag=a&tag=b), not axios's tag[]=a
  list: async ({ q, tag, folder, after, author, starred, uid, limit }: ListParams = {}, signal?: AbortSignal): Promise<DashboardList> => {
    const params: Record<string, string | string[] | number> = {}
    if (limit) params.limit = limit
    if (uid) params.uid = uid
    if (author) params.author = author
    if (starred) params.starred = '1'
    if (q) params.q = q
    if (tag?.length) params.tag = tag
    if (folder?.length) params.folder = folder
    if (after) params.after = after
    const { data } = await client.get('/dashboards', { params, paramsSerializer: { indexes: null }, signal })
    return data
  },

  // opened: the dashboard screen asks as a person opening it, which the service notes as a recent view; every other
  // read (edit, history, add-to-dashboard) is not an open
  get: async (id: string, opened = false): Promise<DashboardEnvelope> => {
    const { data } = await client.get(`/dashboards/${encodeURIComponent(id)}`, opened ? { params: { opened: '1' } } : undefined)
    return data
  },

  // The writes ask resource.dashboard.write on the dashboard's cluster and each leave an audit row, a failure too; a
  // check of the document first (validate, a read with no row) keeps a refused save out of the audit log.
  // with visibility: what a save as that visibility would refuse for the folder (refusals)
  validate: async (dashboard: Dashboard, visibility?: string): Promise<ValidateAnswer> => {
    const { data } = await client.post('/dashboards/validate', dashboard, visibility ? { params: { visibility } } : undefined)
    return data
  },

  // GET /dashboards/teams: the teams a dashboard may be shared with (up to `limit`, whose name holds `q`; the caller's own
  // first) and the ids of the caller's own; none on an installation with no Teams, which the editor reads as no "Team"
  // choice
  teams: async (q = '', limit = 50): Promise<TeamChoices> => {
    const { data } = await client.get('/dashboards/teams', { params: { ...(q ? { q } : {}), limit } })
    return data
  },

  // GET /dashboards/temporary: how long a new dashboard may be made temporary for. Only a service with temporary
  // dashboards on has the route, so a 404 (or 501) is the feature being off and is none; a refusal or any other failure is thrown for the
  // editor to say (an answer that holds no limit is none as well).
  temporaryLimits: async (): Promise<TemporaryLimits | null> => {
    try {
      const { data } = await client.get('/dashboards/temporary')
      return typeof data?.max_hours === 'number' && data.max_hours >= 1 ? { max_hours: Math.floor(data.max_hours) } : null
    } catch (e) {
      const status = (e as { response?: { status?: number } } | null)?.response?.status
      if (status === 404 || status === 501) return null
      throw e
    }
  },

  // POST /dashboards/: resource.dashboard.write on the scope's cluster, a dashboard.dashboard.create row
  create: async (body: SaveBody): Promise<DashboardEnvelope> => {
    const { data } = await client.post('/dashboards/', body)
    return data
  },

  // PUT /dashboards/{id}: the whole document at the version it was read at (metadata.version), a
  // dashboard.dashboard.update row; another save in between is a 409.
  update: async (id: string, body: SaveBody): Promise<DashboardEnvelope> => {
    const { data } = await client.put(`/dashboards/${encodeURIComponent(id)}`, body)
    return data
  },

  // PATCH /dashboards/{id}: JSON Patch operations on the document at the version it was read at (the lock's lifting is one operation on /spec/ext/editable, which a locked dashboard takes)
  patch: async (id: string, body: { version: number; operations: Array<{ op: 'add' | 'replace' | 'remove'; path: string; value?: unknown }>; message?: string }): Promise<DashboardEnvelope> => {
    const { data } = await client.patch(`/dashboards/${encodeURIComponent(id)}`, body)
    return data
  },

  remove: async (id: string): Promise<void> => {
    await client.delete(`/dashboards/${encodeURIComponent(id)}`)
  },

  versions: async (id: string): Promise<{ items: VersionRow[] }> => {
    const { data } = await client.get(`/dashboards/${encodeURIComponent(id)}/versions`)
    return data
  },

  // The document a kept version saved (a read: 404 for a version the service no longer keeps).
  version: async (id: string, version: number): Promise<VersionDocument> => {
    const { data } = await client.get(`/dashboards/${encodeURIComponent(id)}/versions/${version}`)
    return data
  },

  // A kept version saved again as the newest one (no message: "Restored version N").
  restore: async (id: string, version: number, message?: string): Promise<DashboardEnvelope> => {
    const { data } = await client.post(`/dashboards/${encodeURIComponent(id)}/versions/${version}/restore`, message ? { message } : undefined)
    return data
  },

  // What an import of the body would store and its report, storing nothing; a server without the route answers 404.
  importPreview: async (body: ImportBody): Promise<ImportPreview> => {
    const { data } = await client.post('/dashboards/import/preview', body)
    return data
  },

  import: async (body: ImportBody): Promise<ImportAnswer> => {
    const { data } = await client.post('/dashboards/import', body)
    return data
  },

  // Whether the service reads dashboards from grafana.com by their number (its chart switch): the route answers 404 when
  // it does not, and the screen then draws no input for it.
  grafanaComStatus: async (): Promise<GrafanaComStatus | null> => {
    try {
      const { data } = await client.get('/dashboards/import/grafana-com')
      return data
    } catch (err) {
      if ((err as { response?: { status?: number } })?.response?.status === 404) return null
      throw err
    }
  },

  // The import of a dashboard by its number on grafana.com: the service reads it there once, as the import itself.
  importGrafanaCom: async (body: ImportByNumberBody): Promise<ImportAnswer> => {
    const { data } = await client.post('/dashboards/import/grafana-com', body)
    return data
  },

  export: async (id: string, format: ExportFormat): Promise<ExportAnswer> => {
    const { data } = await client.get(`/dashboards/${encodeURIComponent(id)}/export`, { params: { format } })
    return data
  },
}

/** The most rows the list screen reads for one search and its tags: 50 of the service's pages of 1 000. */
export const LIST_ROWS_READ = 50_000

/**
 * The list for one search and its tags, read page after page (each ?after= the next of the page before) until a page
 * has no next, in the service's order (the newest change first), so the screen pages through every dashboard the
 * service answers and counts them all. Past LIST_ROWS_READ rows it reads no further page and keeps more (and next).
 */
export async function readList(params: Omit<ListParams, 'after'>, signal?: AbortSignal, list = dashboardsApi.list): Promise<DashboardList> {
  const items: DashboardList['items'] = []
  let after: string | undefined
  let unread = false
  for (;;) {
    const page = await list(after ? { ...params, after } : params, signal)
    items.push(...page.items)
    unread ||= page.teams_unread === true
    // a next the service gave twice would read the same page again
    if (!page.next || page.next === after || items.length >= LIST_ROWS_READ) {
      // folders is of the last page read, the newest word on whether any folder has a list
      return { items, total: items.length, more: !!page.next, ...(page.next ? { next: page.next } : {}), ...(unread ? { teams_unread: true } : {}), ...(page.folders ? { folders: page.folders } : {}) }
    }
    after = page.next
  }
}

// A metric name of /prometheus/metrics, with its type, help and unit when the store keeps metadata.
export interface MetricInfo {
  name: string
  type?: string
  help?: string
  unit?: string
  // the entries the server read for the metric differ (two are read: never that all targets agree)
  types_differ?: boolean
  help_differs?: boolean
}

// A query of a panel or a variable names its cluster itself (the dashboard's scope or its cluster variable), so the
// answer is that cluster's whichever cluster the console has selected; listStatus false keeps its failure the panel's
// own and out of the list status of the screens (services/api/client).
// origin (screen/panel kind) is sent as a header the query pool counts its reads by (kubeast_query_origin_reads_total)
// source (the store's registered name, empty = the cluster's default) is sent only when set, so a read of the default store is the request it always was
// namespaces: the dashboard's scope.namespaces for a person whose grant is limited to namespaces; the pool narrows that grant to them (none otherwise: the bytes are as before)
const queryConfig = (cluster: string, params: Record<string, string | number>, origin?: string, source?: string, namespaces?: string[]) => ({
  params: { ...params, cluster, ...(source ? { source } : {}), ...(namespaces?.length ? { namespaces: namespaces.join(',') } : {}) },
  listStatus: false as const,
  timeout: QUERY_TIMEOUT_MS,
  ...(origin ? { headers: { 'X-Kubeast-Query-Origin': origin } } : {}),
})
// a log, trace or profile store read, which the server may make wait longer than a metrics read (STORE_QUERY_TIMEOUT_MS)
const storeQueryConfig = (...args: Parameters<typeof queryConfig>) => ({ ...queryConfig(...args), timeout: STORE_QUERY_TIMEOUT_MS })

export const queryApi = {
  // start, end and step in whole seconds, as both query_range routes read them
  range: async (cluster: string, query: string, start: number, end: number, step: number, signal?: AbortSignal, origin?: string, source?: string, namespaces?: string[]): Promise<PrometheusRangeResponse & PoolAnswer> => {
    const { data } = await client.get(`${QUERY_BASE}/prometheus/query_range`, { ...queryConfig(cluster, { query, start, end, step }, origin, source, namespaces), signal })
    return data
  },

  // the exemplars of a range query, with its range and step: the pool reads them where the cluster's signal links are on
  exemplars: async (cluster: string, query: string, start: number, end: number, step: number, signal?: AbortSignal, source?: string): Promise<ExemplarAnswer> => {
    const { data } = await client.get(`${QUERY_BASE}/prometheus/query_exemplars`, { ...queryConfig(cluster, { query, start, end, step }, undefined, source), signal })
    return data
  },

  // an instant query at time (Unix seconds), which the pool's /prometheus/query and, with the pool off, k8s-service's
  // own route both read; an expression that is a range vector (x[5m]) answers its samples as points
  instant: async (cluster: string, query: string, time: number, signal?: AbortSignal, origin?: string, source?: string, namespaces?: string[]): Promise<InstantAnswer> => {
    const { data } = await client.get(`${QUERY_BASE}/prometheus/query`, { ...queryConfig(cluster, { query, time }, origin, source, namespaces), signal })
    return data
  },

  // label values (label set) or label names (none) on the series the selector matches, within since, or from start to end
  // (Unix seconds) for a range that ended before now
  labels: async (cluster: string, opts: { label?: string; selector?: string; since?: string; start?: number; end?: number; source?: string }, signal?: AbortSignal): Promise<{ available: boolean; values?: string[]; names?: string[]; truncated?: boolean; warnings?: string[]; since?: string }> => {
    const params: Record<string, string> = {}
    if (opts.label) params.label = opts.label
    if (opts.selector) params.selector = opts.selector
    if (opts.since) params.since = opts.since
    if (opts.start !== undefined && opts.end !== undefined) Object.assign(params, { start: String(opts.start), end: String(opts.end) })
    const { data } = await client.get(`${QUERY_BASE}/prometheus/labels`, { ...queryConfig(cluster, params, undefined, opts.source), signal })
    return data
  },

  // the names holding pattern (any case), each with its metadata; at most limit (the service's default 50, at most 200)
  // first: the names these namespaces' series have are listed first (namespace_names says how many), and a cut list takes
  // each first word in turn
  metrics: async (cluster: string, pattern: string, signal?: AbortSignal, limit?: number, source?: string, first?: string[]): Promise<{ available: boolean; metrics: (MetricInfo | string)[]; truncated?: boolean; warnings?: string[]; namespaces?: string[]; namespace_names?: number }> => {
    const params: Record<string, string | number> = {}
    if (pattern) params.pattern = pattern
    if (limit) params.limit = limit
    if (first) params.spread = 1
    if (first?.length) params.namespace = first.join(',')
    const { data } = await client.get(`${QUERY_BASE}/prometheus/metrics`, { ...queryConfig(cluster, params, undefined, source), signal })
    return data
  },

  // the log store's label names (no label) or one label's values on the streams of the range (start and end RFC 3339)
  // counts[i] is the line count of values[i] where the store's own answer gave one for every value (VictoriaLogs)
  logLabels: async (cluster: string, opts: { label?: string; start: string; end: string; namespace?: string; source?: string; levels?: 'true' | 'only'; q?: string }, signal?: AbortSignal): Promise<{ values?: string[]; counts?: number[]; truncated?: boolean; levels?: Levels; warnings?: string[] }> => {
    const params: Record<string, string> = { start: opts.start, end: opts.end }
    if (opts.label) params.label = opts.label
    if (opts.levels) params.levels = opts.levels
    if (opts.q) params.q = opts.q
    const { data } = await client.get(readPath('/logsearch/labels', opts.namespace), { ...storeQueryConfig(cluster, params, undefined, opts.source), signal })
    return data
  },

  // The size the log store's index puts on a LogQL query over the range (Loki only; 404 "not served" otherwise), asked
  // once per click and reading no line: the same door and minute as the log reads, and no audit row.
  logEstimate: async (cluster: string, q: string, start: string, end: string, signal?: AbortSignal, namespace?: string, source?: string): Promise<LogEstimate> => {
    const { data } = await client.get(readPath('/logsearch/estimate', namespace), { ...storeQueryConfig(cluster, { q, start, end }, undefined, source), signal })
    return data
  },

  // LogQL across the namespaces the person may read (features.logSearch.logql). dashboard names the dashboard the read is
  // made for: the query pool asks dashboards-service whether the person may read it, and only then takes the read from
  // its own log minute and folds its audit rows; a read naming none keeps the log search's minute and a row a read.
  logql: async (cluster: string, q: string, start: string, end: string, limit: number, signal?: AbortSignal, dashboard?: string, namespace?: string, origin?: string, source?: string, sources?: boolean): Promise<LogSearchResult> => {
    const params: Record<string, string | number> = { q, start, end, limit }
    // sources: each line also says where its fields came from (Loki's categorized labels; no extra read, a larger answer)
    if (sources) params.sources = 'true'
    if (dashboard && !namespace) params.dashboard = dashboard
    const { data } = await client.get(readPath('/logsearch/query', namespace), { ...storeQueryConfig(cluster, params, origin, source), signal })
    return data
  },

  // One trace by its ID (TraceWaterfall's data): its spans in the reader's scope — the cluster, and for a grant limited
  // to namespaces those of them it may read pod logs in — at most 300 (spans: up to 2000), the others counted (hidden). With the ID in the
  // query, since the gateway's locations under /api/v1/obs/ are whole paths.
  trace: async (cluster: string, traceId: string, signal?: AbortSignal, dashboard?: string, namespace?: string, origin?: string, source?: string, spans?: number): Promise<TraceAnswer> => {
    // a namespace's console route takes the ID in its path; the pool's takes it in the query
    const params: Record<string, string> = namespace ? {} : { id: traceId }
    // spans asks for more of a long trace than the default 300 (at most 2000); a value the server does not take is a 400
    if (spans !== undefined) params.spans = String(spans)
    if (dashboard && !namespace) params.dashboard = dashboard
    const path = namespace ? `/traces/trace/${encodeURIComponent(traceId)}` : '/traces/trace'
    const { data } = await client.get(readPath(path, namespace), { ...storeQueryConfig(cluster, params, origin, source), signal })
    return data
  },

  // A LogQL metric query (count_over_time, rate, sum by …) through the same door as logql, its namespace matcher and
  // its minute: over the range at step seconds (Loki's query_range, a matrix), or with instant at end alone (Loki's
  // query, a vector). Each series' points are [seconds, value]; the log store keeps 100 series and counts the rest.
  logMetric: async (cluster: string, q: string, range: { start: string; end: string; step: number; instant: boolean }, signal?: AbortSignal, dashboard?: string, namespace?: string, origin?: string, source?: string): Promise<LogMetricAnswer> => {
    const params: Record<string, string | number> = { q, start: range.start, end: range.end }
    if (range.instant) params.instant = 'true'
    else params.step = range.step
    if (dashboard && !namespace) params.dashboard = dashboard
    const { data } = await client.get(readPath('/logsearch/logql', namespace), { ...storeQueryConfig(cluster, params, origin, source), signal })
    return data
  },
}

/**
 * The trace store's reads (features.traceStore) through the same routes, the same door as the log reads (their
 * namespaces, their minute, their rows), each TraceQL with the reader's scope in every filter.
 */
export const traceApi = {
  // a TraceQL search over the range (RFC 3339): at most limit traces (the store's own most is lower), spss spans of each
  // spanset; each trace's matched spans in the reader's scope, never the trace's root (it may be outside it)
  search: async (cluster: string, q: string, range: { start: string; end: string; limit: number; spss: number }, signal?: AbortSignal, dashboard?: string, namespace?: string, origin?: string, source?: string): Promise<TraceSearchAnswer> => {
    const params: Record<string, string | number> = { q, start: range.start, end: range.end, limit: range.limit, spss: range.spss }
    if (dashboard && !namespace) params.dashboard = dashboard
    const { data } = await client.get(readPath('/traces/search', namespace), { ...storeQueryConfig(cluster, params, origin, source), signal })
    return data
  },

  // a TraceQL metrics query (rate(), count_over_time(), quantile_over_time() …) over the range at step seconds (the
  // store's floor is 15 s)
  metrics: async (cluster: string, q: string, range: { start: string; end: string; step: number }, signal?: AbortSignal, dashboard?: string, namespace?: string, origin?: string, source?: string): Promise<TraceMetricsAnswer> => {
    const params: Record<string, string | number> = { q, start: range.start, end: range.end, step: range.step }
    if (dashboard && !namespace) params.dashboard = dashboard
    const { data } = await client.get(readPath('/traces/metrics', namespace), { ...storeQueryConfig(cluster, params, origin, source), signal })
    return data
  },

  // the trace store's attribute names by scope (`scopes`), or one attribute's values (`values`) over the last `since`
  // seconds, or from `start` to `end`. k8s-service's console route: the query pool does not serve it (the gateway holds it out on purpose).
  tags: async (cluster: string, opts: { scope?: string; tag?: string; since?: string; start?: string; end?: string; fixed?: boolean; namespace?: string; source?: string }, signal?: AbortSignal): Promise<{ scopes?: Record<string, string[]>; values?: string[]; truncated?: boolean; fixed_list?: boolean }> => {
    const params: Record<string, string> = {}
    if (opts.since) params.since = opts.since
    if (opts.start && opts.end) Object.assign(params, { start: opts.start, end: opts.end })
    // the server says a list is the store's fixed one only to a caller that asks
    if (opts.fixed) params.fixed = '1'
    if (opts.scope) params.scope = opts.scope
    if (opts.tag) params.tag = opts.tag
    const path = opts.namespace ? `/cluster/namespaces/${encodeURIComponent(opts.namespace)}/traces/tags` : '/traces/tags'
    const { data } = await client.get(path, { ...storeQueryConfig(cluster, params, undefined, opts.source), signal })
    return data
  },
}

/**
 * The profile store's reads (features.profileStore) through the same routes and door as the log reads. A render is one
 * flame graph over a range (the store's own levels), the lists are names; `source` names one of the cluster's profile stores.
 */
export interface ProfileFilter {
  type: string
  service?: string
  pod?: string
  labels?: string[]
  source?: string
}

const profileParams = (f: ProfileFilter, range: { start: string; end: string }): Record<string, string | number | string[]> => {
  const params: Record<string, string | number | string[]> = { type: f.type, start: range.start, end: range.end }
  if (f.service) params.service = f.service
  if (f.pod) params.pod = f.pod
  if (f.labels && f.labels.length > 0) params.label = f.labels
  if (f.source) params.source = f.source
  return params
}

/** One value of the label a profile was split by: its share of the range (total and pct are 0 when the store gives none). */
export interface ProfileSeriesItem {
  value: string
  total: number
  pct: number
}

/** A profile split by one label (`/profiles/series`): the values with the largest share first, at most 50 (more is the exact number left out, or 1 when the store cut its answer at its limit). */
export interface ProfileSeriesAnswer {
  type: string
  by: string
  units?: string
  items: ProfileSeriesItem[]
  more?: number
  // the store could not split the profile: the items are the label's values with no shares
  noTotals?: boolean
}

export const profileApi = {
  types: async (cluster: string, range: { start: string; end: string }, source?: string, signal?: AbortSignal): Promise<{ types: { id: string; name: string; sampleType?: string; sampleUnit?: string }[] }> => {
    const { data } = await client.get(`${QUERY_BASE}/profiles/types`, { ...storeQueryConfig(cluster, { ...range, ...(source ? { source } : {}) }, 'profiles'), signal })
    return data
  },
  // the label names, or with `label` the values of that name, of profile type `type` (a Parca store needs one)
  labels: async (cluster: string, range: { start: string; end: string }, label?: string, source?: string, type?: string, signal?: AbortSignal): Promise<{ labels: string[]; truncated?: boolean }> => {
    const { data } = await client.get(`${QUERY_BASE}/profiles/labels`, { ...storeQueryConfig(cluster, { ...range, ...(label ? { label } : {}), ...(source ? { source } : {}), ...(type ? { type } : {}) }, 'profiles'), signal })
    return data
  },
  // one profile split by the values of a label, each with its share (one read of the store, two when it cut its answer at 51; asked on a press)
  series: async (cluster: string, f: ProfileFilter, by: string, range: { start: string; end: string }, signal?: AbortSignal): Promise<ProfileSeriesAnswer> => {
    const { data } = await client.get(`${QUERY_BASE}/profiles/series`, { ...storeQueryConfig(cluster, { ...profileParams(f, range), by } as Record<string, string | number>, 'profiles'), signal, paramsSerializer: { indexes: null } })
    return data
  },
  flamechart: async (cluster: string, f: ProfileFilter, range: { start: string; end: string }, signal?: AbortSignal): Promise<FlameChartAnswer> => {
    const { data } = await client.get(`${QUERY_BASE}/profiles/flamechart`, { ...storeQueryConfig(cluster, profileParams(f, range) as Record<string, string | number>, 'profiles'), signal, paramsSerializer: { indexes: null } })
    return data
  },
  render: async (cluster: string, f: ProfileFilter, range: { start: string; end: string }, signal?: AbortSignal): Promise<RenderAnswer> => {
    const { data } = await client.get(`${QUERY_BASE}/profiles/render`, { ...storeQueryConfig(cluster, profileParams(f, range) as Record<string, string | number>, 'profiles'), signal, paramsSerializer: { indexes: null } })
    return data
  },
}

/** A span a search matched. */
export interface MatchedSpan {
  spanId: string
  name?: string
  start: string
  durationMs: number
  attributes?: Record<string, string>
}

/** A trace of a search: its ID and its spans that matched, in the reader's scope. */
export interface FoundTrace {
  traceId: string
  matched: number
  spans: MatchedSpan[]
  // where it was found, said by a table that holds several searches' answers
  from?: { cluster: string; source?: string }
}

/** The search a table of traces was drawn from, kept so "Load more" can ask it again with a higher limit. */
export interface TraceSearchRead {
  cluster: string
  expr: string
  start: string
  end: string
  limit: number
  spss: number
  dashboard?: string
  namespace?: string
  origin?: string
  source?: string
}

export interface TraceSearchAnswer {
  traces?: FoundTrace[]
  effectiveQuery?: string
  // the traces the store was asked for: the request's limit, or the install's cap where that is lower
  limit?: number
  // the matched spans left out: outside the searched scope, or not shown to be in it
  hidden?: number
  // the namespaces a grant limited to namespaces was searched in (those whose pod logs may be read)
  namespaces?: string[]
}

export interface TraceMetricsAnswer {
  series?: { metric?: Record<string, string>; points?: { t: number; v: number }[] }[]
  seriesTotal?: number
  truncated?: boolean
  stepSeconds?: number
  effectiveQuery?: string
}

/** k8s-service's answer of a LogQL query on /logsearch/logql: series for a metric query, lines for a log query. */
export interface LogMetricAnswer {
  resultType?: 'matrix' | 'vector' | 'streams'
  series?: { metric?: Record<string, string>; points?: { t: number; v: number }[] }[]
  seriesTotal?: number
  truncated?: boolean
  lines?: unknown[]
  effectiveQuery?: string
  warnings?: string[]
}
