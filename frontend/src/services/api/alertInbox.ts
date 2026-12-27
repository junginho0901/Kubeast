// Alerts inbox (ai-service, features.alertInvestigation): every alert Alertmanager sent for the selected cluster,
// firing or resolved, and Kubeast's own handling marks. For whoever reads that cluster as a whole; a mark change,
// opening the alert's investigation report and "Investigate now" are audited server-side.

import { client } from './client'
import type { Investigation, InvestigationOutcome } from './investigations'
import type { SkipReason } from '@/utils/investigationFormat'

export type AlertInboxStatus = 'firing' | 'stale' | 'resolved'

export interface AlertInboxItem {
  id: string
  cluster: string
  fingerprint: string
  alertname: string
  severity: string
  namespace: string
  labels: Record<string, string>
  summary: string
  status: AlertInboxStatus
  // 'engine' for one Kubeast's own engine sent; absent for one that came over the webhook
  source?: string
  starts_at: string
  resolved_at: string | null
  first_received_at: string
  last_received_at: string
  received_count: number
  acknowledged: boolean
  acked_by: string
  acked_at: string | null
  assignee: string
  done: boolean
  done_by: string
  done_at: string | null
  // the alert's investigation; skip_reason (with its catalog key) when it was skipped; requested_by is who asked for it
  // here ("" when the webhook queued it), received_at when it was queued; starts_at the start of the firing it was queued
  // for, earlier_firing when that is an earlier one than this alert's
  investigation: ({ id: string; status: string; requested_by?: string; received_at?: string | null
    starts_at?: string | null; earlier_firing?: boolean } & SkipReason) | null
}

// The alert window's "Investigate now" for the signed-in user, as the server decides it: allowed, or why not and when
// it works again (until, UTC), with today's token budget of asked-for investigations and their use (UTC day).
export interface InvestigateNowState {
  permission: string
  allowed: boolean
  reason: '' | 'forbidden' | 'investigating' | 'investigated' | 'manual_off' | 'provider_paused' | 'manual_budget' | 'no_alerts'
  until: string | null
  // whether the webhook investigates by itself (features.alertInvestigation.automatic)
  automatic: boolean
  budget: number
  used: number
}

// One of the same alert's earlier investigations, as its window lists it: when it was received, the outcome the server
// kept (null: no block it could read) and its first causes. Masked values are the placeholders the model read.
export interface PastInvestigation {
  id: string
  received_at: string
  outcome: InvestigationOutcome | null
  // verified: whether that run's calls showed the cause (null with evidenceCheck off)
  causes: { resource: string; kind: string; verified: boolean | null }[]
  causes_total: number
}

export interface AlertInboxDetail extends AlertInboxItem {
  annotations: Record<string, string>
  generator_url: string
  alertmanager_url: string
  receiver: string
  note: string
  note_by: string
  note_at: string | null
  // absent from a server before "Investigate now"
  investigate_now?: InvestigateNowState
  // features.alertInvestigation.pastReports.window: absent with it off, null when they could not be read
  past_investigations?: PastInvestigation[] | null
}

export interface AlertInboxList {
  items: AlertInboxItem[]
  total: number
  counts: Record<AlertInboxStatus, number>
  stale_hours: number
  // the severity values the cluster's alerts carry (for the filter)
  severities: string[]
  // only with `clusters`: the firing alerts of each of them the user may read (0 included); the others have no key
  counts_by_cluster?: Record<string, number>
}

export interface AlertInboxFilter {
  status?: string
  severity?: string
  mine?: boolean
  open?: boolean
  /** matched by the server in the alert name, namespace, assignee, labels and annotations */
  q?: string
  limit?: number
  offset?: number
  /** the cluster to read, when it is not the selected one (a dashboard's alert list reads its own cluster) */
  cluster?: string
  /** several clusters at once, instead of one (at most 50); those the user may not read are left out */
  clusters?: string[]
}

export interface AlertInboxMarks {
  acknowledged?: boolean
  assignee?: 'me' | ''
  note?: string
  done?: boolean
}

// The alert store's view of the same alerts (k8s-service, features.alertStore): state by fingerprint.
export interface AlertStoreAlert {
  fingerprint: string
  state: string
  silencedBy?: string[]
  // on an alert Kubeast's engine handed to Alertmanager: "<cluster id>/<fingerprint>"
  engineAlert?: string
}

// A silence's label condition (Alertmanager API v2), and a silence as the alert store lists it.
export interface SilenceMatcher {
  name: string
  value: string
  isRegex: boolean
  isEqual: boolean
}

export interface AlertSilence {
  id: string
  state: string
  // how it reaches this cluster's alerts: its own (carries the cluster condition), every cluster's (no cluster
  // condition), or a cluster pattern this cluster meets; only its own can be ended here
  scope?: 'cluster' | 'all' | 'pattern'
  matchers: string[]
  createdBy?: string
  comment?: string
  startsAt: string
  endsAt: string
}

// The store's routing as `GET /alertstore/routing` answers it (services/k8s-service-go/internal/alerts: RoutingResult).
// A receiver's settings (address, token, channel) are never sent, only its name and the kinds of its integrations.
export interface RouteNode {
  receiver: string
  inherited?: boolean
  matchers?: string[]
  continue?: boolean
  group_by?: string[]
  group_by_unknown?: boolean
  group_wait?: string
  group_interval?: string
  repeat_interval?: string
  active_time_intervals?: string[]
  mute_time_intervals?: string[]
  time_hold?: TimeHold
  routes?: RouteNode[]
}

// Whether a route's time intervals hold its notifications now; source is given on a route a test took.
export interface TimeHold {
  state: 'held' | 'not_held' | 'unknown'
  by?: string[]
  source?: 'store' | 'configuration'
  note?: string
  note_code?: string
  // what the store's own mark of the group adds, and the names it gives
  store_note?: string
  store_note_code?: string
  marked_by?: string[]
}

// A named time interval as it stands at evaluated_at, its definition in the configuration's words.
export interface IntervalState {
  name: string
  definition?: {
    times?: { start_time: string; end_time: string }[]
    weekdays?: string[]
    days_of_month?: string[]
    months?: string[]
    years?: string[]
    location: string
    local_time?: string
  }[]
  now: 'in' | 'out' | 'unknown'
  next_change?: string
  never_again?: boolean
  note?: string
  note_code?: string
}

export interface RoutingInhibitRule {
  name: string
  source: string[]
  target: string[]
  equal?: string[]
  unreadable?: boolean
}

export interface RoutingReceiver {
  name: string
  kinds: string[]
  routes: number
}

export interface RoutingMatch {
  path: string[]
  receiver: string
  continue?: boolean
  group_by?: string[]
  group_by_unknown?: boolean
  group_wait: string
  group_interval: string
  repeat_interval: string
  timing_defaults?: string[]
  active_time_intervals?: string[]
  mute_time_intervals?: string[]
  time_hold?: TimeHold
}

export interface RoutingExplain {
  labels: Record<string, string>
  matches: RoutingMatch[]
  intervals?: IntervalState[]
  evaluated_at?: string
  store?: { fingerprint: string; state: string; receivers?: string[]; silenced_by?: string[]; inhibited_by?: { fingerprint: string; alertname?: string }[] }[]
  store_time_note?: string
  /** every alert the store holds with these labels, also those `store` leaves out */
  store_total?: number
  store_states?: Record<string, number>
  notes?: string[]
  inhibit_note?: string
  config_hash?: string
  read_at: string
  inhibit?: (RoutingInhibitRule & {
    predicted: boolean
    source_alerts?: { alertname: string; fingerprint: string; state: string }[]
    source_count: number
    equal_labels_not_given?: string[]
    note?: string
  })[]
  silences?: (AlertSilence & { depends_on_labels_not_given?: string[] })[]
  /** counted before `silences` is cut */
  silences_total?: number
  silences_blocking?: number
}

export interface AlertRouting {
  route: RouteNode
  receivers: RoutingReceiver[]
  time_intervals: string[]
  intervals?: IntervalState[]
  evaluated_at?: string
  inhibit_rules: number
  inhibit?: RoutingInhibitRule[]
  nodes: number
  truncated?: boolean
  config_hash?: string
  read_at: string
  explain?: RoutingExplain
}

export interface SilencePreview {
  total: number
  truncated: boolean
  alerts: { fingerprint: string; alertname: string; severity?: string; state: string; labels: Record<string, string> }[]
}

export interface AlertIncidentSummary {
  id: string
  cluster: string
  title: string
  state: 'open' | 'resolved'
  created_at: string
  updated_at: string
  resolved_at: string | null
  alert_count: number
  suggested_count: number
  top_severity: string
  first_at: string | null
  last_at: string | null
}

export interface AlertIncidentDetail extends AlertIncidentSummary {
  alerts: AlertInboxItem[]
  suggested: AlertInboxItem[]
  // alerts_since: how many of its alerts came after the investigation started (started_at), so it did not read them
  investigation: (NonNullable<AlertInboxItem['investigation']> & { started_at?: string | null; alerts_since?: number }) | null
  investigate_now: InvestigateNowState
}

const base = '/alerts/inbox'
// the alert's window asks for the same alert's earlier investigations too; the server leaves them out with the switch off
const withPast = { params: { past: 'true' } }

export const alertInboxApi = {
  listAlertInbox: async (filter: AlertInboxFilter = {}): Promise<AlertInboxList> => {
    const params: Record<string, string | null> = {}
    for (const [k, v] of Object.entries(filter)) if (v !== undefined && v !== '' && v !== false) params[k] = String(v)
    // null: the client adds no `cluster` of its own to a read of several, and nothing is sent for it
    if (filter.clusters) params.cluster = null
    const { data } = await client.get(base, { params })
    return {
      items: Array.isArray(data?.items) ? data.items : [],
      total: Number(data?.total ?? 0),
      counts: { firing: 0, stale: 0, resolved: 0, ...(data?.counts ?? {}) },
      stale_hours: Number(data?.stale_hours ?? 8),
      severities: Array.isArray(data?.severities) ? data.severities : [],
      ...(data?.counts_by_cluster ? { counts_by_cluster: data.counts_by_cluster } : {}),
    }
  },

  getAlertInboxItem: async (id: string): Promise<AlertInboxDetail> => {
    const { data } = await client.get(`${base}/${encodeURIComponent(id)}`, withPast)
    return data
  },

  setAlertInboxMarks: async (id: string, marks: AlertInboxMarks): Promise<AlertInboxDetail> => {
    const { data } = await client.patch(`${base}/${encodeURIComponent(id)}`, marks, withPast)
    return data
  },

  // "Investigate now": queued as the webhook queues one (audited ai.investigation.request); the answer is the alert
  // window, with started false when this firing's investigation was queued, running or done already
  investigateAlertInboxItem: async (id: string): Promise<AlertInboxDetail & { started: boolean }> => {
    const { data } = await client.post(`${base}/${encodeURIComponent(id)}/investigate`, undefined, withPast)
    return data
  },

  // this firing's report, or with `past` (an ID the window lists) that earlier investigation's; each open is audited
  getAlertInboxInvestigation: async (id: string, past?: string): Promise<Investigation> => {
    const { data } = await client.get(`${base}/${encodeURIComponent(id)}/investigation`, past ? { params: { past } } : undefined)
    // an ai-service that does not know `past` (one a rolling update has yet to replace) answers this firing's report
    if (past && data?.id !== past) throw new Error('not the investigation asked for')
    return data
  },

  listAlertSilences: async (): Promise<AlertSilence[]> => {
    const { data } = await client.get('/alertstore/silences')
    if (!data || typeof data !== 'object' || !Array.isArray(data.silences)) throw new Error('not an alert store answer')
    return data.silences
  },

  // The store's routing, read once; with `test` (an alert name and label pairs) the answer also holds `explain`: the routes
  // such an alert takes, what the store decided for it, the inhibit rules and silences that meet it.
  getAlertRouting: async (test?: { alertname: string; labels: [string, string][] }): Promise<AlertRouting> => {
    const params = new URLSearchParams()
    if (test?.alertname) params.set('alertname', test.alertname)
    for (const [name, value] of test?.labels ?? []) params.append('label', `${name}=${value}`)
    const query = params.toString()
    // two literal paths: gatewayRoutes.test.ts reads the paths from the text
    const { data } = await (query ? client.get(`/alertstore/routing?${query}`) : client.get('/alertstore/routing'))
    if (!data || typeof data !== 'object' || !data.route || typeof data.route !== 'object' || !Array.isArray(data.receivers)) throw new Error('not an alert store answer')
    return data
  },

  previewAlertSilence: async (matchers: SilenceMatcher[]): Promise<SilencePreview> => {
    const { data } = await client.get('/alertstore/silences/preview', { params: { matchers: JSON.stringify(matchers) } })
    return { total: Number(data?.total ?? 0), truncated: !!data?.truncated, alerts: Array.isArray(data?.alerts) ? data.alerts : [] }
  },

  createAlertSilence: async (body: { matchers: SilenceMatcher[]; durationMinutes: number; comment: string }): Promise<{ silenceID: string }> => {
    const { data } = await client.post('/alertstore/silences', body)
    return data
  },

  expireAlertSilence: async (id: string): Promise<void> => {
    await client.delete(`/alertstore/silences/${encodeURIComponent(id)}`)
  },

  listAlertStoreAlerts: async (): Promise<{ alerts: AlertStoreAlert[]; total: number; truncated: boolean; filter?: string[] }> => {
    const { data } = await client.get('/alertstore/alerts', { params: { state: 'all' } })
    // anything but the store's answer (an older gateway serving the page) says nothing about the alerts
    if (!data || typeof data !== 'object' || !Array.isArray(data.alerts)) throw new Error('not an alert store answer')
    return { alerts: data.alerts, total: Number(data.total ?? data.alerts.length), truncated: !!data.truncated, ...(Array.isArray(data.filter) ? { filter: data.filter } : {}) }
  },

  // Incidents: alerts grouped as one problem by a fixed rule (same group key: grouped; close in time, same workload:
  // suggested until a person accepts). A change is audited server-side as alert.incident.update.
  // the most recently updated first, up to 200; `total` counts all that match
  listAlertIncidents: async (cluster: string, state = ''): Promise<{ items: AlertIncidentSummary[]; total: number }> => {
    const { data } = await client.get('/alerts/incidents', { params: { cluster, ...(state ? { state } : {}), limit: 200 } })
    const items: AlertIncidentSummary[] = Array.isArray(data?.items) ? data.items : []
    return { items, total: Number(data?.total ?? items.length) }
  },

  getAlertIncident: async (id: string): Promise<AlertIncidentDetail> => {
    const { data } = await client.get(`/alerts/incidents/${encodeURIComponent(id)}`)
    return data
  },

  // accept or refuse an alert suggested to its incident, or take a member out of it; the answer is the incident
  setAlertIncidentMembership: async (alertId: string, op: 'accept' | 'reject' | 'remove'): Promise<AlertIncidentDetail> => {
    const { data } = await client.post(`${base}/${encodeURIComponent(alertId)}/incident`, { op })
    return data
  },

  closeAlertIncident: async (id: string, reopen = false): Promise<AlertIncidentDetail> => {
    const { data } = await client.post(`/alerts/incidents/${encodeURIComponent(id)}/${reopen ? 'reopen' : 'close'}`)
    return data
  },

  // moves the incident's alerts into another open one; the answer is that other incident
  mergeAlertIncident: async (id: string, into: string): Promise<AlertIncidentDetail> => {
    const { data } = await client.post(`/alerts/incidents/${encodeURIComponent(id)}/merge`, { into })
    return data
  },

  // "Investigate incident": one investigation of the grouped alerts (audited ai.investigation.request)
  investigateAlertIncident: async (id: string, again = false): Promise<AlertIncidentDetail & { started: boolean }> => {
    const { data } = await client.post(`/alerts/incidents/${encodeURIComponent(id)}/investigate`, undefined, again ? { params: { again: 'true' } } : undefined)
    return data
  },
}
