// Kubeast's own alert engine (chart alerting.mode c, k8s-service /api/v1/alertengine): rules, their state and history,
// the engine's silences, and where it sends. Every write names its cluster, so a write made while another cluster is
// being selected does not go there. Contact points hold names of Secrets only, never an address or a token.

import { client } from './client'
import type { SilenceMatcher } from './alertInbox'

const BASE = '/alertengine'
// a save asks every chosen cluster before it writes: the server keeps it inside the gateway's 60 s
const CHECK_TIMEOUT = 65_000

export interface EventMatch {
  reasons?: string[]
  types?: string[]
  kinds?: string[]
  namespaces?: { include?: string[]; exclude?: string[] }
  message_regex?: string
  involved_names?: string[]
}

export interface EngineRuleFields {
  kind: 'metric' | 'event'
  name: string
  store_name: string
  expr: string
  for_s: number
  keep_firing_for_s: number
  interval_s: number
  labels: Record<string, string>
  annotations: Record<string, string>
  severity: string
  no_data_state: string
  error_state: string
  enabled: boolean
  // event rules only
  event_match?: EventMatch
  window_s?: number
  threshold?: number
  group_by?: string[]
}

export interface EngineRule extends EngineRuleFields {
  id: string
  cluster_id: string
  disabled_reason?: string
  owner_user_id: string
  version: number
  created_at: string
  updated_at: string
  health?: string
  last_eval_at?: string
  last_error?: string
  last_duration_ms?: number
  // of a row of the list: the series that fire and wait, and whether the owner is a locked account (told to writers)
  firing?: number
  pending?: number
  owner_locked?: boolean
  // no contact point of the policy takes the cluster
  no_receiver?: boolean
}

export interface RuleLine {
  cluster_id: string
  status: 'created' | 'failed'
  rule_id?: string
  code?: string
  detail?: string
  warnings: string[]
}

export interface RulePreview {
  // a metric rule's series, or an event rule's groups with the events they hold
  series: number
  events?: number
  store_name: string
  warnings: string[] | null
}

export interface EngineStatus {
  last_pass_at: string | null
  rules: number
  missed_total: number
  stale: boolean
  default_contact?: boolean
  alertmanager_contact?: boolean
  watchdog?: boolean
  // contact points whose last send failed
  failing_contacts?: number
}

export interface Page<T> {
  items: T[]
  total: number
}

// only a cluster that is named narrows a list
const of = (cluster: string) => (cluster ? { cluster } : {})

export const alertEngineApi = {
  listRules: async (cluster: string, limit: number, offset: number) =>
    (await client.get<Page<EngineRule>>(`${BASE}/rules`, { params: { ...of(cluster), limit, offset } })).data,
  // 200 and 207 answer the lines; a save that made none answers them too, with its first failure's status
  createRule: async (clusterIds: string[], fields: EngineRuleFields) =>
    (await client.post<{ results: RuleLine[] }>(`${BASE}/rules`, { cluster_ids: clusterIds, ...fields }, { timeout: CHECK_TIMEOUT })).data.results,
  previewRule: async (clusterId: string, fields: EngineRuleFields) =>
    (await client.post<RulePreview>(`${BASE}/rules/preview`, { cluster_id: clusterId, ...fields }, { timeout: CHECK_TIMEOUT, params: of(clusterId) })).data,
  updateRule: async (rule: Pick<EngineRule, 'id' | 'cluster_id' | 'version'>, fields: EngineRuleFields) =>
    (await client.put<{ rule: EngineRule; warnings: string[] }>(`${BASE}/rules/${rule.id}`, { cluster_id: rule.cluster_id, version: rule.version, ...fields }, { timeout: CHECK_TIMEOUT, params: of(rule.cluster_id) })).data,
  setRuleEnabled: async (rule: Pick<EngineRule, 'id' | 'cluster_id' | 'version'>, enabled: boolean) =>
    (await client.put(`${BASE}/rules/${rule.id}/enabled`, { enabled, version: rule.version }, { timeout: CHECK_TIMEOUT, params: of(rule.cluster_id) })).data,
  deleteRule: async (rule: Pick<EngineRule, 'id' | 'cluster_id' | 'version'>) => {
    await client.delete(`${BASE}/rules/${rule.id}`, { params: { ...of(rule.cluster_id), version: rule.version } })
  },
  status: async () => (await client.get<EngineStatus>(`${BASE}/status`)).data,
}

export type { SilenceMatcher }

export interface ContactSettings {
  chatId?: string
  severity?: string
  from?: string
  to?: string[]
}

export interface ContactPointFields {
  name: string
  kind: string
  // the name of a Secret the chart mounts into the engine: nothing of what it holds comes here
  secret_name: string
  settings: ContactSettings
  all_clusters: boolean
  clusters: string[]
  watchdog: boolean
}

export interface ContactPoint extends ContactPointFields {
  id: string
  version: number
  last_error: string
  test_requested_at?: string
}

export interface PolicyRoute {
  contact_point?: string
  group_by?: string[]
  group_wait_s?: number
  group_interval_s?: number
  repeat_interval_s?: number
  matchers?: SilenceMatcher[]
  continue?: boolean
  routes?: PolicyRoute[]
}

export interface Policy {
  // null while none was saved
  tree: PolicyRoute | null
  version: number
}

export const alertNotifyApi = {
  contactPoints: async () => (await client.get<{ items: ContactPoint[]; secret_names: string[] }>(`${BASE}/contact-points`)).data,
  createContactPoint: async (fields: ContactPointFields) => (await client.post<ContactPoint>(`${BASE}/contact-points`, fields)).data,
  updateContactPoint: async (id: string, version: number, fields: ContactPointFields) => (await client.put<ContactPoint>(`${BASE}/contact-points/${id}`, { ...fields, version })).data,
  deleteContactPoint: async (id: string, version: number) => {
    await client.delete(`${BASE}/contact-points/${id}`, { params: { version } })
  },
  testContactPoint: async (id: string) => {
    await client.post(`${BASE}/contact-points/${id}/test`)
  },
  policy: async () => (await client.get<Policy>(`${BASE}/policy`)).data,
  putPolicy: async (tree: PolicyRoute, version: number) => (await client.put<Policy>(`${BASE}/policy`, { tree, version })).data,
}

export interface EngineSilence {
  id: string
  cluster_id: string
  matchers: SilenceMatcher[]
  starts_at: string
  ends_at: string
  comment: string
  created_by: string
  ended: boolean
}

export interface HistoryRow {
  rule_id: string
  cluster_id: string
  fingerprint: string
  labels: Record<string, string>
  labels_truncated?: boolean
  from_state: string
  to_state: string
  reason?: string
  value?: number
  at: string
}

export const alertEngineRecordApi = {
  silences: async (cluster: string, limit: number, offset: number) =>
    (await client.get<Page<EngineSilence>>(`${BASE}/silences`, { params: { ...of(cluster), limit, offset } })).data,
  createSilence: async (body: { cluster_id: string; matchers: SilenceMatcher[]; duration_minutes: number; comment: string }) =>
    (await client.post<EngineSilence>(`${BASE}/silences`, body, { params: of(body.cluster_id) })).data,
  expireSilence: async (silence: Pick<EngineSilence, 'id' | 'cluster_id'>) => {
    await client.delete(`${BASE}/silences/${silence.id}`, { params: of(silence.cluster_id) })
  },
  history: async (cluster: string, ruleId: string, before: string) =>
    (await client.get<{ items: HistoryRow[]; next: string }>(`${BASE}/history`, { params: { ...of(cluster), ...(ruleId ? { rule_id: ruleId } : {}), ...(before ? { before } : {}), limit: 100 } })).data,
}
