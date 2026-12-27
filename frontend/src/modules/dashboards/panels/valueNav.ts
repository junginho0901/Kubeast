import { injectFilters, type AdhocFilter, type FilterLabels } from '../adhoc'
import { PLAIN_LOG_NAMES, type LogNames } from '@/utils/logNames'
import { metricSubject } from '../drilldown/model'
import { correlationsFor, plainValue, type FieldName } from '../explore/correlate'
import type { QueryStore } from '../explore/completion'
import { exploreHref, normalizeTraceId } from '@/utils/signalLinks'
import { traceNamespaceKey } from '@/utils/traceNames'
import { METRICS_PATH } from '@/utils/dashboardLink'
import type { LinkRow } from './dataLinks'
import { measuredLabels } from '@/utils/scrapeLabels'

// Where a value can lead: the same thing in another store (Explore), a trace it names, and the series taken apart by
// its labels (Metrics). Everything is worked out from the row's labels and time and from what the view says is there;
// nothing is read, and a value that is not a plain name is not written into any query.

/** What the view gives a panel to lead from its values: the stores the cluster offers the person, the range, the filters in effect and the panel's own query. Set only where the console's addresses are drawn. */
export interface NavEnv {
  // the label names of the cluster's log store (logNames.ts); absent = the plain ones
  logNames?: LogNames
  // the attribute the cluster's traces name a namespace by (traceNames.ts); absent = the usual one
  traceNamespace?: string
  // the cluster's trace store is Jaeger, which searches only by service name
  traceJaeger?: boolean
  // the stores of this cluster the person may read (Explore's own list)
  offered: QueryStore[]
  // the store the panel itself reads (what the value is already from is not offered again)
  from: QueryStore
  // the Metrics screen is on for this cluster
  metrics: boolean
  // the dashboard's range, and a step to cut a bucket from where the panel does not know its own
  range: { fromMs: number; toMs: number }
  stepMs: number
  // the ad hoc filters the panel reads with
  filters?: AdhocFilter[]
  // what the stores answered about those filters' names (useFilterLabels)
  filterLabels?: FilterLabels
  // the panel's one visible query when it is a metric name alone, variables written
  expr?: string
  // the registered name of the store that query reads; none = the cluster's default
  source?: string
  // opens a trace in the trace view; none where a trace of this cluster cannot be opened
  openTrace?: (traceId: string) => void
}

export type NavId = 'logs' | 'traces' | 'cpu' | 'trace' | 'breakdown'

/** One place a value leads to: an address of the console, or a trace opened in the view. */
export interface NavEntry {
  id: NavId
  // the label that names what it opens: the field it was made from
  field?: string
  href?: string
  run?: () => void
  // why the entry cannot be used
  why?: 'jaeger'
}

// the narrowest field first: a pod says more than its namespace
const FIELD_ORDER: FieldName[] = ['pod', 'container', 'service', 'namespace']
const IDENTITY = ['namespace', 'pod', 'container', 'service', 'node']
const TRACE_LABELS = ['trace_id', 'traceID']
const STORE_ID: Partial<Record<QueryStore, NavId>> = { prometheus: 'cpu', loki: 'logs', victorialogs: 'logs', tempo: 'traces' }

/** The store a panel reads and, when it has one shown query that is a metric name alone, that query with the variables written (none where a `$` is left). */
export function panelNavSource(queries: ReadonlyArray<{ store?: string; hide?: boolean; expr?: string; source?: string }> | undefined, write: (text: string) => string): { from: QueryStore; expr?: string; source?: string } {
  const shown = (queries ?? []).filter((q) => !q.hide)
  const store = shown[0]?.store || 'prometheus'
  const from: QueryStore = store === 'loki' || store === 'victorialogs' || store === 'prometheus' ? store : 'tempo'
  if (shown.length !== 1 || from !== 'prometheus') return { from }
  const expr = write(shown[0].expr ?? '')
  return expr.includes('$') ? { from } : { from, expr, ...(shown[0].source ? { source: shown[0].source } : {}) }
}

/** The spacing of a series' times (seconds) in milliseconds: its smallest gap; undefined with fewer than two. */
export function stepOfTimes(times: readonly number[]): number | undefined {
  let best: number | undefined
  for (let i = 1; i < times.length; i++) {
    const gap = (times[i] - times[i - 1]) * 1000
    if (gap > 0 && (best === undefined || gap < best)) best = gap
  }
  return best
}

/** The span a value is looked at over: the block or cell that starts at its time and has its own width, else the bucket that ends at its time (a point), else the dashboard's range. */
export function navRange(row: LinkRow, nav: NavEnv): { fromMs: number; toMs: number } {
  const t = row.valueTime === undefined ? NaN : Number(row.valueTime)
  if (!Number.isFinite(t)) return nav.range
  if (row.spanMs && row.spanMs > 0) return { fromMs: Math.round(t), toMs: Math.round(t + row.spanMs) }
  const step = row.stepMs && row.stepMs > 0 ? row.stepMs : nav.stepMs
  return { fromMs: Math.round(t - step), toMs: Math.round(t) }
}

/** A correlation's query narrowed to the row's namespace when its field is not the namespace itself, so a pod name two namespaces share reads one pod. The queries are the ones `correlationsFor` writes; a namespace that is not a plain name narrows nothing. */
function inNamespace(store: QueryStore, expr: string, field: FieldName, namespace: string | undefined, names: LogNames, traceNamespace?: string): string {
  if (field === 'namespace' || !namespace || !plainValue(namespace)) return expr
  // a service name stands for itself in the traces, and a span of a setup with no Kubernetes attributes has no namespace to match
  if (store === 'tempo' && field === 'service') return expr
  if (store === 'tempo') return expr.replace(/ \}$/, ` && ${traceNamespaceKey(traceNamespace)} = "${namespace}" }`)
  if (store === 'prometheus') return expr.replace('{', `{namespace="${namespace}",`)
  return names.namespace ? expr.replace(/\}$/, `,${names.namespace}="${namespace}"}`) : expr
}

const quoted =(v: string): string => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`

/** The Metrics address that takes the panel's metric apart by its other labels, narrowed to the series' own namespace, pod, container, service and node; null where the panel is not one metric or the series has none of them. */
function breakdownHref(labels: Record<string, string>, nav: NavEnv, range: { fromMs: number; toMs: number }): string | null {
  const subject = nav.expr ? metricSubject(nav.expr) : null
  if (!nav.metrics || !subject) return null
  // the metric's own matchers stay, but for those on a label the series gives its value
  const kept = (subject.matchers ? subject.matchers.slice(1, -1).split(',').map((m) => m.trim()).filter(Boolean) : [])
    .filter((m) => !IDENTITY.includes(/^([A-Za-z_]\w*)/.exec(m)?.[1] ?? ''))
  const own = IDENTITY.filter((k) => plainValue(labels[k] ?? '')).map((k) => `${k}=${quoted(labels[k])}`)
  if (own.length === 0) return null
  const expr = `${subject.name}{${[...kept, ...own].join(',')}}`
  const p = new URLSearchParams({ expr, from: String(range.fromMs), to: String(range.toMs) })
  if (nav.source) p.set('source', nav.source)
  return `${METRICS_PATH}?${p.toString()}`
}

/** The entries a value's labels and time give: its logs, traces and CPU in Explore (the narrowest field of each store), the trace it names, and the series taken apart in Metrics. */
export function navEntriesOf(all: Record<string, string>, row: LinkRow, nav: NavEnv, cluster: string): NavEntry[] {
  const labels = measuredLabels(all)
  const range = navRange(row, nav)
  const out: NavEntry[] = []
  const seen = new Set<string>()
  let blocked: NavEntry | null = null
  for (const name of FIELD_ORDER) {
    const value = labels[name]
    if (!value) continue
    for (const c of correlationsFor({ name, value }, nav.from, nav.offered, nav.logNames, nav.traceNamespace, nav.traceJaeger)) {
      if (seen.has(c.store)) continue
      // a later field (the service) may still be one the store can be asked by
      if (c.why) { blocked ??= { id: 'traces', field: name, why: c.why }; continue }
      seen.add(c.store)
      const id = STORE_ID[c.store]
      if (!id) continue
      const expr = injectFilters(c.store, inNamespace(c.store, c.expr, name, labels.namespace, nav.logNames ?? PLAIN_LOG_NAMES, nav.traceNamespace), nav.filters, nav.logNames, c.store === 'loki' ? nav.filterLabels?.stream.get('') : nav.filterLabels?.metricsLack.get(''))
      out.push({ id, field: name, href: exploreHref({ store: c.store, expr, kind: c.kind, from: range.fromMs, to: range.toMs, cluster }) })
    }
  }
  if (blocked && !seen.has('tempo')) out.push(blocked)
  const order: NavId[] = ['logs', 'traces', 'cpu']
  out.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
  const open = nav.openTrace
  const traceId = open && nav.offered.includes('tempo') ? normalizeTraceId(labels[TRACE_LABELS.find((k) => labels[k]) ?? '']) : null
  if (open && traceId) out.push({ id: 'trace', run: () => open(traceId) })
  // the series taken apart is read over the dashboard's range: a bucket is too short for a picture
  const split = breakdownHref(labels, nav, nav.range)
  if (split) out.push({ id: 'breakdown', href: split })
  return out
}
