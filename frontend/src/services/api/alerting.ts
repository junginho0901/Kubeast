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
