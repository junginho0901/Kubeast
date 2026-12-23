// The dashboards module's signal links (chart modules.dashboards.signalLinks), read from its query pool through the
// gateway (/api/v1/obs/logsearch/status, docs/core-and-modules.md: a screen may call another module's API). A link of
// a span or a pod is asked when the person clicks it, one kind a click, and never while a list or a trace is drawn: the
// server reads no store before a click, and on a click only names it keeps for a while (the log store's label names, the
// span metric names). A link carries no data: the screen opens its target, which reads again as the person.

import { client } from '@/services/api/client'
import type { ClusterFeatures } from '@/services/api/types'
import { moduleOn, traceStoreEnabledFor } from './features'

/** The module's query routes (modules/dashboards/api.ts QUERY_BASE): the gateway sends /api/v1/obs/<path> to the pool. */
const OBS_BASE = '/obs'

export type SignalLinkKind = 'spanToLogs' | 'spanToMetrics' | 'spanToPod' | 'podToTraces'

export interface KindState {
  on: boolean
  reason?: string
}

/** ①: a log line's trace, opened in Kubeast's trace view (view) or at url with the ID in placeholder's place. */
export interface LineTraceLink extends KindState {
  view?: boolean
  labels?: string[]
  pattern?: string
  url?: string
  placeholder?: string
  idPattern?: string
}

/** A value link the installer wrote (manual.valueLinks): the span attribute whose value goes in url's {{value}}. */
export interface SpanValueRule {
  attribute: string
  title: string
  url: string
}

/** The cluster's links as the logs panels read them (link=lines). */
export interface LineLinks {
  mode: string
  logToTrace?: LineTraceLink
  logToPod?: KindState & { namespaceLabel?: string; podLabel?: string }
  spanToLogs?: KindState
  spanToMetrics?: KindState
  spanToPod?: KindState
  podToTraces?: KindState
  exemplarToTrace?: KindState
  spanToAddress?: KindState
  // the value links, present only while spanToAddress is on
  spanValues?: SpanValueRule[]
}

export interface LogsLink extends KindState {
  title?: string
  query?: string
  start?: string
  end?: string
  // traceId, spanId, query (a written query) or none (approximate)
  filter?: string
  approximate?: boolean
  note?: string
  dropped?: string[]
  // the store the query is written for: 'victorialogs' on a VictoriaLogs install only, else absent (Loki)
  store?: string
}

export interface MetricQuery {
  name: string
  store: 'prometheus' | 'tempo'
  query: string
}

export interface MetricsLink extends KindState {
  title?: string
  start?: string
  end?: string
  queries?: MetricQuery[]
  off?: { name: string; reason: string }[]
}

export interface PodTarget extends KindState {
  namespace?: string
  pod?: string
}

export interface TracesLink extends KindState {
  query?: string
  rangeSeconds?: number
}

export interface LinkAnswer {
  mode: string
  kind: SignalLinkKind
  logs?: LogsLink
  metrics?: MetricsLink
  pod?: PodTarget
  traces?: TracesLink
}

/** A span as the trace view holds it (the trace store's answer): only what a link reads of it. */
export interface SpanLike {
  spanId: string
  name: string
  service?: string
  namespace?: string
  pod?: string
  start: string
  durationMs: number
  attributes?: Record<string, string>
}

export const POD_ATTRIBUTE = 'k8s.pod.name'
/** The attributes sent first: those the links of auto read. */
const FIRST_ATTRIBUTES = ['http.route', POD_ATTRIBUTE, 'k8s.container.name']
/** The most attributes a link takes (the pool's maxLinkAttributes), each value at most VALUE_MAX characters. */
export const LINK_ATTRIBUTES_MAX = 32
const VALUE_MAX = 512
/** The room of the attributes in the address: the gateway takes request lines of 8 KiB. */
const ATTRIBUTES_ROOM = 4096

/** The span's pod: its own field, else its k8s.pod.name attribute. */
export function spanPod(span: SpanLike): string | undefined {
  return span.pod || span.attributes?.[POD_ATTRIBUTE] || undefined
}

/** The query of a span's link: its IDs, name, service, namespace, pod, time, and its attributes within their room. */
export function spanParams(span: SpanLike, traceId: string): Record<string, string | string[]> {
  const p: Record<string, string | string[]> = { traceId, spanId: span.spanId, name: span.name, start: span.start, durationMs: String(Math.max(0, span.durationMs || 0)) }
  if (span.service) p.service = span.service
  if (span.namespace) p.namespace = span.namespace
  const pod = spanPod(span)
  if (pod) p.pod = pod
  const attrs = span.attributes ?? {}
  const keys = [...FIRST_ATTRIBUTES.filter((k) => k in attrs), ...Object.keys(attrs).filter((k) => !FIRST_ATTRIBUTES.includes(k)).sort()]
  const sent: string[] = []
  let room = ATTRIBUTES_ROOM
  for (const k of keys) {
    const v = attrs[k]
    if (typeof v !== 'string' || v.length > VALUE_MAX || k.length > 255 || /[\s"{}=]/.test(k)) continue
    const kv = `${k}=${v}`
    if (sent.length >= LINK_ATTRIBUTES_MAX || kv.length > room) break
    sent.push(kv)
    room -= kv.length
  }
  if (sent.length) p.attr = sent
  return p
}

// a link is a read of the pool's own: its failure is the action's, not the list status of a screen
const linkConfig = (cluster: string, params: Record<string, string | string[]>, signal?: AbortSignal) => ({
  params: { ...params, cluster }, paramsSerializer: { indexes: null }, listStatus: false as const, signal,
})

/** One link of one span or pod, asked on a click. */
export async function askSignalLink(cluster: string, kind: SignalLinkKind, params: Record<string, string | string[]>, signal?: AbortSignal): Promise<LinkAnswer> {
  const { data } = await client.get(`${OBS_BASE}/logsearch/status`, linkConfig(cluster, { ...params, link: kind }, signal))
  return (data?.link ?? { mode: 'off', kind }) as LinkAnswer
}

/** The cluster's links as the logs panels read them: no store is read for them. */
export async function readLineLinks(cluster: string, signal?: AbortSignal): Promise<LineLinks> {
  const { data } = await client.get(`${OBS_BASE}/logsearch/status`, linkConfig(cluster, { link: 'lines' }, signal))
  return (data?.signalLinks ?? { mode: 'off' }) as LineLinks
}

/** The words an answer refused with: the server's detail, else the error's message. */
export function linkFailure(err: unknown): string {
  const e = err as { response?: { status?: number; data?: { detail?: unknown } }; message?: string }
  const detail = e?.response?.data?.detail
  return typeof detail === 'string' && detail.trim() ? detail.trim() : e?.message || String(err)
}

/**
 * Explore's address of one query (the module's explore page reads store, expr, kind, from and to from it, so a link runs
 * it again): from and to in milliseconds or as Grafana's relative times.
 */
export function exploreHref(q: { store: string; expr: string; kind: string; from: number | string; to: number | string; cluster?: string; namespace?: string; source?: string }): string {
  const p = new URLSearchParams({ store: q.store, expr: q.expr, kind: q.kind, from: String(q.from), to: String(q.to) })
  // last, so an address without a cluster is as it was; Explore reads the cluster it runs on from here
  if (q.cluster) p.set('cluster', q.cluster)
  // a log or trace read of one namespace goes through that namespace's route (Explore's address, then, not the pool's)
  if (q.namespace) p.set('namespace', q.namespace)
  // the store of that kind by its registered name; none = the cluster's default, the address as it was
  if (q.source) p.set('source', q.source)
  return `/explore?${p.toString()}`
}

/** The panel kind Explore draws a store's answer in: lines in logs, Tempo's search in traces, any series in timeseries. */
export function exploreKindOf(store: string, metrics = false): string {
  if (store === 'loki' || store === 'victorialogs') return 'logs'
  if (store === 'tempo' && !metrics) return 'traces'
  return 'timeseries'
}

const ID = /^(?:[0-9a-f]{16}|[0-9a-f]{32})$/

/** A trace ID as the console reads one: 16 or 32 hex digits, lower-cased, not all zeros; else null. */
export function normalizeTraceId(value: string | undefined | null): string | null {
  const id = (value ?? '').trim().toLowerCase()
  return ID.test(id) && /[1-9a-f]/.test(id) ? id : null
}

/** ①: a line's trace ID — the one the server read from its labels, else the link's pattern's first group on its text. */
export function lineTraceId(line: { line: string; traceId?: string }, link: LineTraceLink | undefined): string | null {
  if (!link?.on) return null
  const known = normalizeTraceId(line.traceId)
  if (known) return known
  if (!link.pattern) return null
  try {
    const m = new RegExp(link.pattern).exec(line.line)
    return normalizeTraceId(m?.[1])
  } catch {
    return null
  }
}

/** ①'s address outside Kubeast: url with the ID URI-encoded in the placeholder's place, an http(s) address only. */
export function lineTraceUrl(link: LineTraceLink | undefined, traceId: string): string | null {
  if (!link?.on || !link.url || !link.placeholder || !link.url.includes(link.placeholder)) return null
  const url = link.url.split(link.placeholder).join(encodeURIComponent(traceId))
  return /^https?:\/\//i.test(url) ? url : null
}

/**
 * ⑦: where a pod drawer's Traces goes, asked on the click — Kubeast's trace search of the pod's service in its namespace
 * over the trace store's default range (Explore's Tempo search), or why not (the screen then offers the address of
 * features.tracing.searchUrl, as before).
 */
export async function podTracesTarget(cluster: string, pod: { namespace: string; pod: string; service: string }, ask = askSignalLink): Promise<{ href?: string; reason?: string }> {
  try {
    const t = (await ask(cluster, 'podToTraces', { namespace: pod.namespace, pod: pod.pod, service: pod.service })).traces
    if (!t?.on || !t.query) return { reason: t?.reason || 'no link' }
    return { href: exploreHref({ store: 'tempo', expr: t.query, kind: exploreKindOf('tempo'), from: `now-${Math.max(60, t.rangeSeconds ?? 3600)}s`, to: 'now', cluster }) }
  } catch (err) {
    return { reason: linkFailure(err) }
  }
}

/**
 * The trace ID a console log line opens in Kubeast's trace view (?trace=): the line's own, as the console read it, while
 * the dashboards module is on and the cluster has a trace store; null otherwise, where the line keeps the configured
 * trace backend's link (features.tracing) as before.
 */
export function consoleLineTraceId(features: ClusterFeatures | null | undefined, cluster: string, traceId: string | undefined, served = true): string | null {
  return served && moduleOn(features, 'dashboards') && traceStoreEnabledFor(features, cluster) ? normalizeTraceId(traceId) : null
}

/**
 * Whether the pool serves this person's trace reads: false only when the pool says a grant limited to namespaces is not
 * read there (its namespaceScope is off), asked once with a namespace of the grant. A grant of the whole cluster, or
 * any other answer or failure, counts as served, so the Kubeast links stay as they were.
 */
export async function traceReadsServed(cluster: string, grant: string[] | null | undefined, ask = askSignalLink): Promise<boolean> {
  if (!grant || grant.length === 0) return true
  try {
    const t = (await ask(cluster, 'podToTraces', { namespace: grant[0], pod: 'kubeast-probe', service: 'kubeast-probe' })).traces
    return !(t && !t.on && /namespaceScope/.test(t.reason ?? ''))
  } catch {
    return true
  }
}

/** The query of the current address with ?trace=<id> set (the trace view's address, its traceParam.withTrace). */
export function withTraceId(search: string, traceId: string): string {
  const p = new URLSearchParams(search)
  p.set('trace', traceId)
  return `?${p.toString()}`
}
