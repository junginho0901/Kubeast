// The kinds that read for themselves, without queries: an alert list (the console's alert inbox), a dashboard list, an
// annotations list (the cluster's events and rollouts), a node graph (the call graph the Resource Graph route
// answers) and a checks list (the console's issue check, the rows the `issues` AI tool reads). Each reads one console route as the signed-in person, so what it lists is what that route lets them see; none
// opens a route of its own. Their options keep Grafana's names where Grafana has the option (maxItems, limit, query,
// tags, stateFilter, onlyInTimeRange), and each read has a refresh of its own that waits while the panel is off the
// screen or the tab is hidden.

import type { AlertInboxFilter } from '@/services/api/alertInbox'
import type { Panel } from '../model'
import { optionsOf } from './common'
import { parseExpected, type Expected } from './slo'

export const SELF_READ_KINDS = ['alertlist', 'dashlist', 'annolist', 'nodeGraph', 'issues'] as const
export type SelfReadKind = typeof SELF_READ_KINDS[number]

/** A kind that reads a console route for itself and has no queries. */
export const isSelfRead = (kind: string): kind is SelfReadKind => (SELF_READ_KINDS as readonly string[]).includes(kind)

/** A kind with no queries: a text panel or a self-reading one. */
export const readsNoQueries = (kind: string): boolean => kind === 'text' || isSelfRead(kind)

// How often each list asks again, in milliseconds, while it is on the screen. A panel reads once when it comes near the
// screen and then at these; two panels with the same options share one read.
export const ALERT_LIST_EVERY_MS = 30_000
export const DASH_LIST_EVERY_MS = 60_000
export const ANNO_LIST_EVERY_MS = 60_000
export const GRAPH_EVERY_MS = 60_000
export const ISSUES_EVERY_MS = 60_000

export const LIST_ITEMS_DEFAULT = 10
export const LIST_ITEMS_MAX = 50
/** What a past range reads of the timeline (newest first, since its start), then the range's own are kept. */
export const ANNO_PAST_READ = 500
/** A range that ended more than this before now reads the long list: events newer than the range may take the short one's places. */
export const ANNO_PAST_GAP_MS = 60_000
// the most edges a call graph answers (the server's callgraph.MaxEdges) and so the most this panel draws
export const GRAPH_EDGES_MAX = 100
// the longest window the call graph reads (the server's limit) and the shortest
export const GRAPH_WINDOW_MAX_MS = 24 * 3_600_000
export const GRAPH_WINDOW_MIN_MS = 60_000

const whole = (v: unknown, fallback: number, max: number): number => (typeof v === 'number' && Number.isInteger(v) && v >= 1 ? Math.min(v, max) : fallback)
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
const flag = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback)

export const ALERT_STATUSES = ['', 'firing', 'stale', 'resolved', 'all'] as const
export type AlertStatus = typeof ALERT_STATUSES[number]

export interface AlertListOptions {
  maxItems: number
  // the inbox's own states; '' is what is not resolved (firing, then stale: Grafana's default, which leaves normal off), 'all' adds the resolved
  status: AlertStatus
  // matched by the server in the alert's name, namespace, labels and annotations
  alertName: string
  severity: string
}

/**
 * The alert list's options. Grafana's stateFilter reads as a status: normal alone is resolved, normal with any other
 * state is all, and with normal off (Grafana's default) it is firing when that is the only one on, else what is not
 * resolved.
 */
export function alertListOptions(panel: Panel): AlertListOptions {
  const o = optionsOf(panel)
  const filter = (o.stateFilter ?? {}) as Record<string, unknown>
  let status: AlertStatus = (ALERT_STATUSES as readonly string[]).includes(text(o.status)) ? text(o.status) as AlertStatus : ''
  if (status === '' && o.stateFilter && typeof o.stateFilter === 'object') {
    const others = ['firing', 'pending', 'recovering', 'noData', 'error'].filter((k) => filter[k] === true)
    if (filter.normal === true) status = others.length === 0 ? 'resolved' : 'all'
    else if (others.length === 1 && others[0] === 'firing') status = 'firing'
  }
  return { maxItems: whole(o.maxItems, LIST_ITEMS_DEFAULT, LIST_ITEMS_MAX), status, alertName: text(o.alertName), severity: text(o.severity) }
}

/** The inbox reads an alert list makes: one page of at most maxItems each, as the server orders them; what is not resolved is two reads (firing, stale), a resolved alert never listed. */
export function alertListFilters(opts: AlertListOptions, cluster: string): AlertInboxFilter[] {
  const base = { ...(opts.alertName ? { q: opts.alertName } : {}), ...(opts.severity ? { severity: opts.severity } : {}), limit: opts.maxItems, offset: 0, cluster }
  const statuses = opts.status === '' ? ['firing', 'stale'] : opts.status === 'all' ? [''] : [opts.status]
  return statuses.map((status) => ({ ...(status ? { status } : {}), ...base }))
}

export interface DashListOptions {
  maxItems: number
  query: string
  tags: string[]
  folder: string
}

/** The dashboard list's options (Grafana's query and tags; folder is a folder's name here). */
export function dashListOptions(panel: Panel): DashListOptions {
  const o = optionsOf(panel)
  const tags = Array.isArray(o.tags) ? [...new Set(o.tags.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim()))].slice(0, 10) : []
  return { maxItems: whole(o.maxItems, LIST_ITEMS_DEFAULT, LIST_ITEMS_MAX), query: text(o.query), tags, folder: text(o.folder) }
}

/** The sections a dashboard list shows (Grafana's switches); null where none of the three is written: the one list, as before. */
export function dashSections(panel: Panel): { starred: boolean; recent: boolean; search: boolean } | null {
  const o = optionsOf(panel)
  if (o.showStarred === undefined && o.showRecentlyViewed === undefined && o.showSearch === undefined) return null
  return { starred: flag(o.showStarred, false), recent: flag(o.showRecentlyViewed, false), search: flag(o.showSearch, false) }
}

/** How the dashboard's own notes are listed with the events; null unless showNotes is on. A note is listed when it has every tag named. */
export function noteListOptions(panel: Panel): { tags: string[]; showTags: boolean; showTime: boolean; showUser: boolean } | null {
  const o = optionsOf(panel)
  if (o.showNotes !== true) return null
  const tags = Array.isArray(o.tags) ? o.tags.filter((x): x is string => typeof x === 'string' && x !== '') : []
  return { tags, showTags: flag(o.showTags, true), showTime: flag(o.showTime, true), showUser: flag(o.showUser, true) }
}

export interface AnnoListOptions {
  limit: number
  // only the dashboard's time range; else the last day
  onlyInTimeRange: boolean
  type: '' | 'Warning' | 'Normal'
  showRollouts: boolean
}

/** The annotations list's options. */
export function annoListOptions(panel: Panel): AnnoListOptions {
  const o = optionsOf(panel)
  const type = text(o.type)
  return { limit: whole(o.limit, LIST_ITEMS_DEFAULT, LIST_ITEMS_MAX), onlyInTimeRange: flag(o.onlyInTimeRange, false), type: type === 'Warning' || type === 'Normal' ? type : '', showRollouts: flag(o.showRollouts, true) }
}

/** The hours the events are read back from now: the last day, or with onlyInTimeRange back to the range's start (whole hours, at least 1; the route counts from now, so a past range reads up to now), never past the server's 90 days. */
export function annoHours(opts: AnnoListOptions, fromMs: number, nowMs: number): number {
  if (!opts.onlyInTimeRange) return 24
  return Math.min(90 * 24, Math.max(1, Math.ceil((nowMs - fromMs) / 3_600_000)))
}

/** The events asked for: the list's own limit, or for a range that ended more than a minute ago (newer events come first and take places) ANNO_PAST_READ. */
export function annoReadLimit(opts: AnnoListOptions, toMs: number, nowMs: number): number {
  return opts.onlyInTimeRange && toMs < nowMs - ANNO_PAST_GAP_MS ? Math.max(opts.limit, ANNO_PAST_READ) : opts.limit
}

/** What a range list says of events it did not read: the newest `shown` of `total` since the range began, when the read was a past one or left fewer rows than the list holds. */
export function annoCut(opts: AnnoListOptions, limit: number, rows: number, summary: { events_shown?: number; events_matching?: number } | undefined): { shown: number; total: number } | undefined {
  if (!opts.onlyInTimeRange || (limit <= opts.limit && rows >= opts.limit)) return undefined
  const shown = summary?.events_shown
  const total = summary?.events_matching
  return shown !== undefined && total !== undefined && total > shown ? { shown, total } : undefined
}

export const ISSUE_SEVERITIES = ['', 'critical', 'warning', 'info'] as const
export type IssueSeverityFilter = typeof ISSUE_SEVERITIES[number]

export interface IssuesOptions {
  maxItems: number
  // '' lists every severity
  severity: IssueSeverityFilter
  // one namespace the check is narrowed to ('' is every namespace the person may see; the server holds a grant's rule)
  namespace: string
}

/** The checks list's options: the rows listed, the severity kept and the namespace asked. */
export function issuesOptions(panel: Panel): IssuesOptions {
  const o = optionsOf(panel)
  const severity = text(o.severity)
  return { maxItems: whole(o.maxItems, LIST_ITEMS_DEFAULT, LIST_ITEMS_MAX), severity: (ISSUE_SEVERITIES as readonly string[]).includes(severity) ? severity as IssueSeverityFilter : '', namespace: text(o.namespace) }
}

export interface NodeGraphOptions {
  // a namespace, or a variable ($namespace) that is written before the read
  namespace: string
  // only the calls that failed
  errorsOnly: boolean
  // what colours a line: the share of calls that failed, or the callee's p90
  colourBy: 'failure' | 'latency'
  // the share of failed calls (percent) from which a line is critical, and the p90 (ms) from which it is critical
  failCritPercent: number
  latencyCritMs: number
  // the unit a box stands for: a workload (as the route names the ends), a service (same name whatever its kind) or a namespace
  unit: 'workload' | 'service' | 'namespace'
  // the codes a target answers with as a matter of course (slo.ts), which the map does not count as failures
  expected: Expected
  // the most boxes drawn, the busiest first (1 to GRAPH_EDGES_MAX)
  maxNodes: number
}

export const GRAPH_FAIL_CRIT_DEFAULT = 5
export const GRAPH_LATENCY_CRIT_DEFAULT = 1000

const numberIn = (v: unknown, fallback: number, min: number, max: number): number => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : fallback)

/** The node graph's options. */
export function nodeGraphOptions(panel: Panel): NodeGraphOptions {
  const o = optionsOf(panel)
  const unit = text(o.unit)
  return {
    namespace: text(o.namespace),
    errorsOnly: flag(o.errorsOnly, false),
    colourBy: text(o.colourBy) === 'latency' ? 'latency' : 'failure',
    failCritPercent: numberIn(o.failCritPercent, GRAPH_FAIL_CRIT_DEFAULT, 0.1, 100),
    latencyCritMs: numberIn(o.latencyCritMs, GRAPH_LATENCY_CRIT_DEFAULT, 1, 3_600_000),
    unit: unit === 'service' || unit === 'namespace' ? unit : 'workload',
    maxNodes: whole(o.maxNodes, GRAPH_EDGES_MAX, GRAPH_EDGES_MAX),
    expected: parseExpected(o.expected),
  }
}

/** The window the call graph reads for the dashboard's range: its end not past now, 1 minute to 24 hours, whole minutes so that a sliding "now" is one read a minute. */
export function graphWindow(fromMs: number, toMs: number, nowMs: number): { start: string; end: string } {
  const minute = (ms: number) => Math.floor(ms / 60_000) * 60_000
  const end = minute(Math.min(toMs, nowMs))
  const start = Math.min(Math.max(minute(fromMs), end - GRAPH_WINDOW_MAX_MS), end - GRAPH_WINDOW_MIN_MS)
  return { start: new Date(start).toISOString(), end: new Date(end).toISOString() }
}

/** Panel options with some keys set and others (undefined, '' or an empty list) removed, as the editor writes them; '' when none are left. */
export function withOptions(current: string, patch: Record<string, unknown>): string {
  let base: Record<string, unknown> = {}
  try {
    const parsed = JSON.parse(current || '{}') as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) base = parsed as Record<string, unknown>
  } catch {
    base = {}
  }
  const next = { ...base, ...patch }
  for (const key of Object.keys(patch)) {
    const v = next[key]
    if (v === undefined || v === '' || (Array.isArray(v) && v.length === 0)) delete next[key]
  }
  return Object.keys(next).length === 0 ? '' : JSON.stringify(next, null, 2)
}

/** The options the editor's text holds, as an object (none when it is not JSON of an object). */
export function optionsFromText(current: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(current || '{}') as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

/** What a self-reading panel tells the floating chat: its state and how many rows it lists, never a row's words. */
export interface SelfShown {
  state: 'loading' | 'limited' | 'refused' | 'failed' | 'no_data' | 'shown' | 'not_read'
  reason?: string
  retry_after_s?: number
  items?: number
  // an annotations list: the parts of the timeline that were not read, so that no row is not told as nothing happened
  not_read_in?: string[]
  // a node graph's calls
  edges?: number
  // a node graph that read nothing because features.callGraph is off, or why else no call is drawn
  graph_off?: string
  // the sources of a node graph's calls that were not read, with why, so that 0 calls is not told as "none"
  graph_unread?: string[]
  // calls of same-named services of other namespaces are counted together
  graph_merged_by_name?: boolean
  // the calls were cut at the limit, and the lines, drawn or not, whose failed calls were not read
  graph_cut?: boolean
  graph_lines_unread?: number
  // the lists a checks panel's read could not read, with why, so that they are not counted as issues
  issues_unread?: string[]
}
