// Drilldown: what the Metrics, Logs and Traces screens offer under their query, as pure functions. Metrics and Logs
// break one subject (a metric, a stream selector) down by each of its labels and list related metrics; Traces shows a RED
// table of the server spans by service and operation. Nothing here reads a store: the screen reads, these decide which
// panels there are (never more than DRILLDOWN_MAX_PANELS on one screen), what each asks and how the answers are ranked.

import type { Frame } from '../queries'
import { LOGSQL_FIELD_NAME } from '../logsql'
import { LABEL_NAME, METRIC_NAME } from '../explore/completion'

/** The most reads one Drilldown screen makes: its panels (one read each) and the name reads that plan them. */
export const DRILLDOWN_MAX_PANELS = 24
/** The name reads a metric's plan makes (its label names, the metric names to compare with) and a log stream's (its label names). */
export const METRICS_PLANNING_READS = 2
export const LOGS_PLANNING_READS = 1
/** Of those, the most label breakdowns; the rest of the room goes to related metrics. */
export const BREAKDOWN_MAX = 12
export const RELATED_MAX = 12
/** The series a breakdown draws: its largest. */
export const BREAKDOWN_SERIES = 10
/** The rows of the RED table. */
export const RED_ROWS = 20

export type DrillStore = 'prometheus' | 'loki' | 'victorialogs'

export interface DrillPanel {
  // stable per screen: the label, or the related metric
  id: string
  group: 'breakdown' | 'related'
  title: string
  store: DrillStore
  expr: string
  // the series the panel keeps, its largest: for a store whose query cannot cut them itself (LogsQL's stats over a range)
  topSeries?: number
}

export interface MetricSubject {
  name: string
  // the matchers as written, '' or { … }
  matchers: string
  // label names the matchers fix with =, which a breakdown by them would show as one line
  fixed: string[]
}

/** The metric of a query that is a metric name alone, with or without matchers; null for anything else. */
export function metricSubject(expr: string): MetricSubject | null {
  const m = /^\s*([A-Za-z_:][A-Za-z0-9_:]*)\s*(\{[^{}]*\})?\s*$/.exec(expr)
  if (!m || !METRIC_NAME.test(m[1])) return null
  const matchers = m[2] ?? ''
  const fixed = [...matchers.matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*=(?!~)\s*"/g)].map((x) => x[1])
  return { name: m[1], matchers, fixed }
}

/** The stream selector a log query starts from: its first {…} that names a label, null when there is none. */
export function streamSelector(expr: string): string | null {
  const m = /\{[^{}]*\}/.exec(expr)
  if (!m || !/[A-Za-z_][A-Za-z0-9_.]*\s*(=|!=|=~|!~)/.test(m[0])) return null
  return m[0]
}

/** A counter or histogram part is read as a rate, anything else as it is. */
export const isCounterName = (name: string): boolean => /_(total|count|sum|bucket)$/.test(name)

const sumOf = (name: string, matchers: string): string => (isCounterName(name) ? `rate(${name}${matchers}[$__rate_interval])` : `${name}${matchers}`)

/** The conditions of a subject that say which object is meant: all but those on a bucket edge or a quantile, which are one metric's own. As written when they cannot be taken apart. */
function objectMatchers(matchers: string): string {
  const inner = matchers.slice(1, -1)
  const one = /\s*([A-Za-z_]\w*)\s*(?:=~|!~|!=|=)\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`[^`]*`)\s*(?:,|$)/y
  const kept: string[] = []
  while (one.lastIndex < inner.length) {
    const m = one.exec(inner)
    if (!m) return matchers
    if (m[1] !== 'le' && m[1] !== 'quantile') kept.push(m[0].replace(/,$/, '').trim())
  }
  return kept.length > 0 ? `{${kept.join(',')}}` : ''
}

/** The label names a breakdown is drawn for: valid names, not the metric's own, not a bucket edge, not one the matchers fix. */
export function breakdownLabels(names: readonly string[], fixed: readonly string[] = []): string[] {
  const out: string[] = []
  for (const n of names) {
    if (n === '__name__' || n === 'le' || fixed.includes(n) || !LABEL_NAME.test(n) || out.includes(n)) continue
    out.push(n)
  }
  return out
}

/** How alike two metric names are: the words they share from the start count twice, any other shared word once. */
export function relatedScore(a: string, b: string): number {
  const x = a.split('_').filter(Boolean)
  const y = b.split('_').filter(Boolean)
  let lead = 0
  while (lead < x.length && lead < y.length && x[lead] === y[lead]) lead++
  const rest = new Set(x.slice(lead))
  let shared = 0
  for (const w of new Set(y.slice(lead))) if (rest.has(w)) shared++
  return lead * 2 + shared
}

/** The metric names most like the subject's, best first, at most max; none of its own name and none that shares nothing. */
export function relatedMetrics(subject: string, names: readonly string[], max = RELATED_MAX): string[] {
  const scored: { name: string; score: number }[] = []
  for (const name of new Set(names)) {
    if (name === subject || !METRIC_NAME.test(name)) continue
    const score = relatedScore(subject, name)
    if (score >= 2) scored.push({ name, score })
  }
  scored.sort((p, q) => q.score - p.score || p.name.length - q.name.length || (p.name < q.name ? -1 : 1))
  return scored.slice(0, max).map((s) => s.name)
}

/** The panels of a metric's Drilldown: a breakdown by each label, then related metrics; with the name reads, at most DRILLDOWN_MAX_PANELS reads. */
export function planMetrics(subject: MetricSubject, labelNames: readonly string[], metricNames: readonly string[]): DrillPanel[] {
  const base = sumOf(subject.name, subject.matchers)
  const breakdown: DrillPanel[] = breakdownLabels(labelNames, subject.fixed).slice(0, BREAKDOWN_MAX).map((label) => ({
    id: `by:${label}`, group: 'breakdown', title: label, store: 'prometheus',
    expr: `topk(${BREAKDOWN_SERIES}, sum by (${label}) (${base}))`,
  }))
  const room = Math.max(0, DRILLDOWN_MAX_PANELS - METRICS_PLANNING_READS - breakdown.length)
  const narrowed = objectMatchers(subject.matchers)
  const related: DrillPanel[] = relatedMetrics(subject.name, metricNames, Math.min(RELATED_MAX, room)).map((name) => ({
    id: `rel:${name}`, group: 'related', title: name, store: 'prometheus', expr: `sum(${sumOf(name, narrowed)})`,
  }))
  return [...breakdown, ...related].slice(0, DRILLDOWN_MAX_PANELS - METRICS_PLANNING_READS)
}

/** The panels of a stream's Drilldown: its line count by each label (field); with the name read, at most DRILLDOWN_MAX_PANELS reads. */
export function planLogs(store: 'loki' | 'victorialogs', selector: string, labelNames: readonly string[]): DrillPanel[] {
  const ok = store === 'victorialogs' ? LOGSQL_FIELD_NAME : LABEL_NAME
  const seen: string[] = []
  for (const n of labelNames) if (ok.test(n) && !seen.includes(n)) seen.push(n)
  return seen.slice(0, Math.min(BREAKDOWN_MAX * 2, DRILLDOWN_MAX_PANELS - LOGS_PLANNING_READS)).map((label) => ({
    id: `by:${label}`, group: 'breakdown', title: label, store, ...(store === 'victorialogs' ? { topSeries: BREAKDOWN_SERIES } : {}),
    expr: store === 'victorialogs' ? `${selector} | stats by (${label}) count()` : `topk(${BREAKDOWN_SERIES}, sum by (${label}) (count_over_time(${selector} [$__interval])))`,
  }))
}

// Traces: the RED table. Server spans only (kind = server), grouped by service and span name; three TraceQL metrics
// reads, which is every read the table makes however many rows it shows.
const BY = 'by (resource.service.name, name)'
export const SERVICE_KEY = 'resource.service.name'
export const NAME_KEY = 'name'
export const RED_QUERIES = [
  { refId: 'A', expr: `{ kind = server } | rate() ${BY}` },
  { refId: 'B', expr: `{ kind = server && status = error } | rate() ${BY}` },
  { refId: 'C', expr: `{ kind = server } | quantile_over_time(duration, .95) ${BY}` },
] as const

/** A drawn answer cut to its `n` largest series (by their mean); the rest are counted in moreSeries, as a store's own limit counts. */
export function topSeriesOf<T extends { frames: Frame[]; moreSeries: number }>(result: T, n: number): T {
  if (!(n > 0) || result.frames.length <= n) return result
  const kept = result.frames.map((f, i) => ({ f, i, m: mean(f.values) })).sort((a, b) => b.m - a.m || a.i - b.i).slice(0, n).sort((a, b) => a.i - b.i)
  return { ...result, frames: kept.map((k) => k.f), moreSeries: result.moreSeries + result.frames.length - n }
}

export interface RedRow {
  service: string
  name: string
  // requests per second, the mean over the range
  rate: number
  errorRate: number
  // errors over requests, 0 to 1
  errorRatio: number
  // seconds, the mean of the p95 over the range
  p95: number
  impact: number
  // false where the value was not in the series read (a row the server cut from its other queries), shown as a dash, not as 0
  errorKnown: boolean
  p95Known: boolean
}

const mean = (values: (number | null)[]): number => {
  let sum = 0
  let n = 0
  for (const v of values) {
    if (v !== null && Number.isFinite(v)) {
      sum += v
      n++
    }
  }
  return n ? sum / n : 0
}

// how many buckets the answer spans: from its first time to its last, in the smallest step between two times
function bucketCount(frames: readonly Frame[]): number {
  const times = [...new Set(frames.flatMap((f) => f.times))].sort((a, b) => a - b)
  if (times.length < 2) return 1
  const step = times.reduce((least, t, i) => (i > 0 ? Math.min(least, t - times[i - 1]) : least), Infinity)
  return Math.round((times[times.length - 1] - times[0]) / step) + 1
}

/**
 * The rows of the RED table from the three reads' frames, the most impactful first: impact = rate × p95 × (1 + error
 * ratio), the time the operation takes from the service in every second, made larger by how often it fails. Rows with
 * no requests are dropped; at most `max` are kept (the top of the order, not a read of more). With `partial` (the store
 * cut series from its answers) a row missing its error or p95 series has that value unknown, not 0, and ranks after the
 * rows that have both. `asked` is how many buckets the query's range holds: an answer of spans at one time only says one.
 */
export function redRows(frames: readonly Frame[], max = RED_ROWS, partial = false, asked = 0): RedRow[] {
  const rows = new Map<string, RedRow>()
  const rowOf = (f: Frame): RedRow | null => {
    const service = f.labels[SERVICE_KEY] ?? f.labels['service.name'] ?? ''
    const name = f.labels[NAME_KEY] ?? ''
    if (!service && !name) return null
    const key = `${service}\u0000${name}`
    let r = rows.get(key)
    if (!r) {
      r = { service, name, rate: 0, errorRate: 0, errorRatio: 0, p95: 0, impact: 0, errorKnown: !partial, p95Known: !partial }
      rows.set(key, r)
    }
    return r
  }
  // a store may leave out a bucket with no spans: a rate is its sum over every bucket of the range, not over the ones
  // it sent, and a time is the mean of the buckets that had spans
  const buckets = Math.max(asked, bucketCount(frames))
  const overRange = (values: (number | null)[]) => values.reduce<number>((n, v) => (typeof v === 'number' && Number.isFinite(v) ? n + v : n), 0) / buckets
  for (const f of frames) {
    const r = rowOf(f)
    if (!r) continue
    if (f.refId === 'A') r.rate = overRange(f.values)
    else if (f.refId === 'B') { r.errorRate = overRange(f.values); r.errorKnown = true }
    else if (f.refId === 'C') { r.p95 = mean(f.values.filter((v) => typeof v === 'number' && v > 0)); r.p95Known = true }
  }
  const out: RedRow[] = []
  for (const r of rows.values()) {
    if (r.rate <= 0) continue
    r.errorRatio = Math.min(1, r.errorRate / r.rate)
    r.impact = r.rate * r.p95 * (1 + r.errorRatio)
    out.push(r)
  }
  const complete = (r: RedRow) => (r.errorKnown && r.p95Known ? 1 : 0)
  out.sort((p, q) => complete(q) - complete(p) || q.impact - p.impact || q.errorRatio - p.errorRatio || q.rate - p.rate || (p.service + p.name < q.service + q.name ? -1 : 1))
  return out.slice(0, max)
}

const quoted = (s: string): string => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`

/** The Traces address of a row: the search for that service's and span's server spans, over the screen's range. */
export function redSearchHref(row: Pick<RedRow, 'service' | 'name'>, params: URLSearchParams): string {
  const p = new URLSearchParams()
  for (const k of ['from', 'to', 'tz', 'cluster', 'source', 'namespace']) {
    const v = params.get(k)
    if (v) p.set(k, v)
  }
  const parts = ['kind = server']
  if (row.service) parts.push(`${SERVICE_KEY} = ${quoted(row.service)}`)
  if (row.name) parts.push(`${NAME_KEY} = ${quoted(row.name)}`)
  p.set('store', 'tempo')
  p.set('expr', `{ ${parts.join(' && ')} }`)
  p.set('kind', 'table')
  return `/traces?${p.toString()}`
}
