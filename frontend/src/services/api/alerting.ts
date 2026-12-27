// The PrometheusRule objects of the selected cluster (k8s-service /alerting/*, chart alerting.mode b; 404 in the other
// modes). The request client adds ?cluster=. A write carries the whole object over the resourceVersion that was read.

import { client } from './client'

export type RuleSeverity = 'info' | 'warning' | 'critical'

export interface AlertingRule {
  alert: string
  expr: string
  for: string
  severity: RuleSeverity | ''
  summary: string
  description: string
  runbook: string
}

export interface AlertingRuleInput {
  namespace: string
  name: string
  labels: Record<string, string>
  rules: AlertingRule[]
  resourceVersion: string
  source: string
  ruleKeys: string[]
  confirmDuplicate?: boolean
}

export interface AlertingRuleRow {
  namespace: string
  name: string
  source: 'chart' | 'gitops' | 'kubeast' | 'other'
  editable: boolean
  unsupported?: string
  resourceVersion: string
  group: string
  alert: string
  expr: string
  for: string
  severity: string
  loaded: 'yes' | 'no' | 'unknown'
  state: string
  health: string
  lastError: string
}

export interface AlertingRuleList {
  writeTarget: string
  defaults: { namespace: string; labelKey: string; labelValue: string }
  rules: AlertingRuleRow[]
  shared: boolean
  truncated: boolean
  warnings: string[]
}

export interface AlertingRuleObject {
  input: AlertingRuleInput
  origin: AlertingRuleRow['source']
  editable: boolean
  unsupported: string
}

export interface AlertingRuleCheck {
  ok: boolean
  yaml: string
  warnings: { code: string; detail?: string }[]
}

export interface AlertingSaved {
  namespace: string
  name: string
  resourceVersion: string
  loaded: 'yes' | 'pending'
  warnings?: string[]
}

const object = (namespace: string, name: string) => `/alerting/rules/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}`

// Past the server's 20 s for a read or a write of rule objects (alertingTimeout): a screen that gives up first would call
// a write unanswered while the server is still making it.
export const ALERTING_TIMEOUT_MS = 25_000

// Every call names its cluster: a window or a question opened on one cluster never reaches the one selected later.
const on = (cluster: string, more: object = {}) => ({ timeout: ALERTING_TIMEOUT_MS, params: { cluster }, ...more })

export const alertingApi = {
  list: async (cluster: string, signal?: AbortSignal): Promise<AlertingRuleList> => (await client.get('/alerting/rules', on(cluster, { signal, listStatus: false }))).data,
  get: async (namespace: string, name: string, cluster: string): Promise<AlertingRuleObject> => (await client.get(object(namespace, name), on(cluster))).data,
  check: async (body: AlertingRuleInput, cluster: string): Promise<AlertingRuleCheck> => (await client.post('/alerting/rules/check', body, on(cluster))).data,
  export: async (body: AlertingRuleInput, cluster: string): Promise<string> => (await client.post('/alerting/rules/export', body, on(cluster, { responseType: 'text' }))).data,
  put: async (body: AlertingRuleInput, cluster: string): Promise<AlertingSaved> => (await client.put(object(body.namespace, body.name), body, on(cluster))).data,
  remove: async (namespace: string, name: string, resourceVersion: string, cluster: string): Promise<void> => {
    await client.delete(object(namespace, name), on(cluster, { params: { cluster, resourceVersion } }))
  },
}

// The AlertmanagerConfig objects of the selected cluster (/alerting/receivers). A receiver's value (secretValue) is only
// ever sent: no answer holds it, and keepSecret leaves the stored one where the receiver still sends to the same place.

export type ReceiverType = 'slack' | 'webhook' | 'pagerduty' | 'email'

export interface AlertingReceiver {
  name: string
  type: ReceiverType
  secretValue?: string
  keepSecret?: boolean
  channel?: string
  to?: string
  from?: string
  smarthost?: string
  username?: string
  sendResolved: boolean
}

export type MatchType = '=' | '!=' | '=~' | '!~'

export interface AlertingMatcher {
  name: string
  value: string
  matchType?: MatchType
}

export interface AlertingRoute {
  receiver: string
  groupBy?: string[]
  groupWait?: string
  groupInterval?: string
  repeatInterval?: string
  matchers?: AlertingMatcher[]
}

// namespace and name are the path's: the server refuses a body that names them
export interface AlertingReceiverInput {
  labels: Record<string, string>
  receivers: AlertingReceiver[]
  route: AlertingRoute
  resourceVersion: string
}

export interface AlertingListedReceiver {
  name: string
  kinds: string[]
  secrets?: string[]
  // the rest only where the object is editable
  type?: ReceiverType
  channel?: string
  to?: string
  from?: string
  smarthost?: string
  username?: string
  sendResolved?: boolean
}

export interface AlertingReceiverRow {
  namespace: string
  name: string
  source: AlertingRuleRow['source']
  editable: boolean
  unsupported?: string
  scope: 'namespace' | 'all' | 'unknown'
  resourceVersion?: string
  labels?: Record<string, string>
  receivers: AlertingListedReceiver[]
  route?: AlertingRoute
}

export interface AlertingReceiverList {
  amTarget: string
  strategy: string
  receivers: AlertingReceiverRow[]
  defaults: { namespace: string; labels: Record<string, string> }
  truncated: boolean
  warnings: string[]
}

export interface AlertingReceiverSaved {
  namespace: string
  name: string
  resourceVersion: string
  warnings?: string[]
}

const receiver = (namespace: string, name: string) => `/alerting/receivers/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}`

export const alertingReceiverApi = {
  list: async (cluster: string, signal?: AbortSignal): Promise<AlertingReceiverList> => (await client.get('/alerting/receivers', on(cluster, { signal, listStatus: false }))).data,
  put: async (namespace: string, name: string, body: AlertingReceiverInput, cluster: string): Promise<AlertingReceiverSaved> => (await client.put(receiver(namespace, name), body, on(cluster))).data,
  remove: async (namespace: string, name: string, resourceVersion: string, cluster: string): Promise<{ warnings?: string[] }> =>
    (await client.delete(receiver(namespace, name), on(cluster, { params: { cluster, resourceVersion } }))).data,
}
