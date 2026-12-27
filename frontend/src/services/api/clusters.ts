// Multi-cluster registry CRUD (step 07 backend). Distinct from cluster.ts,
// which serves cluster *resources* (nodes/overview). These land on
// /api/v1/clusters* + /api/v1/system/deployment-mode → auth-service.
// Registration is rollout-free: a new cluster is usable the moment it's added.

import { client, CLUSTER_PROBE_TIMEOUT_MS } from './client'

export type ClusterMode = 'external' | 'self' | 'in_cluster'

// The label and attribute names this cluster's reads use in place of the install's (PATCH body and stored shape).
// A field that is absent or empty is the install's value; `pod_in_metadata` absent or null is the install's value too.
export type LogStoreKindName = 'loki' | 'victorialogs'

export interface LogLabelNames {
  kind?: LogStoreKindName
  cluster?: string
  namespace?: string
  pod?: string
  container?: string
  service?: string
  pod_in_metadata?: boolean | null
}

export interface TraceLabelNames {
  cluster?: string
  namespace?: string
}

export interface ProfileLabelNames {
  cluster?: string
  namespace?: string
  service?: string
}

export interface MetricLabelNames {
  cluster?: string
}

export interface ClusterLabelNames {
  logs?: LogLabelNames
  traces?: TraceLabelNames
  profiles?: ProfileLabelNames
  metrics?: MetricLabelNames
}

// In a PATCH a signal is an object (replaces that signal's names), null (clears them) or absent (unchanged).
export type ClusterLabelNamesPatch = { [S in keyof ClusterLabelNames]?: ClusterLabelNames[S] | null }

// The colour and the label a cluster is shown with (PATCH display_mark: an object sets it, null clears it, absent keeps it).
// The label is always there with a colour: the colour alone does not tell a person who cannot tell the colours apart.
export type ClusterMarkColor = 'red' | 'amber' | 'green' | 'gray'
export interface ClusterDisplayMark {
  color: ClusterMarkColor
  label: string
}

export interface ClusterMeta {
  id: string
  display_name: string
  mode: ClusterMode
  api_server_url?: string
  is_self_cluster: boolean
  // external Prometheus source (empty = found inside the cluster); auth = a header is stored
  prometheus_url?: string
  prometheus_cluster_label?: string
  prometheus_auth?: boolean
  // the tenant sent as X-Scope-OrgID with prometheus_url (a Grafana Mimir); empty sends none
  prometheus_tenant?: string
  // Prometheus Service in the cluster, namespace/service:port[/path] (empty = discover).
  prometheus_service?: string
  // the cluster's own log store (empty = the deployment-wide features.logSearch); auth = a header is stored
  log_search_url?: string
  log_search_tenant?: string
  log_search_cluster_label?: string
  log_search_auth?: boolean
  // a Loki Service in the cluster, namespace/[https:]service:port[/path], read through its API server; a URL comes first
  log_search_service?: string
  // the cluster's own trace store: the URL or Service starts with tempo+, jaeger+ or victoriatraces+; auth = a header is stored
  trace_store_url?: string
  trace_store_service?: string
  trace_store_auth?: boolean
  trace_store_tenant?: string
  trace_store_cluster_value?: string
  // the names this cluster's collector uses; the key is absent when none are set
  label_names?: ClusterLabelNames
  // the key is absent for a cluster with none
  display_mark?: ClusterDisplayMark | null
  health_status: string
  last_healthcheck_at?: string
  created_by: string
  created_at: string
  updated_at: string
}

export interface RegisterClusterInput {
  mode: 'external' | 'self'
  display_name: string
  kubeconfig?: string
  api_server_url?: string
}

// PATCH /clusters/{id}: an empty prometheus_url or label clears it; prometheus_auth
// type "none" removes the stored header.
export interface ClusterPatch {
  display_name?: string
  kubeconfig?: string
  // sent only after the person accepted a 409 cluster_not_compared
  accept_uncompared_kubeconfig?: boolean
  prometheus_url?: string
  prometheus_cluster_label?: string
  prometheus_auth?: { type: 'none' | 'bearer' | 'basic'; token?: string; username?: string; password?: string }
  // the URL the window showed, sent with new credentials: the server refuses them when it holds another
  prometheus_url_seen?: string
  prometheus_tenant?: string
  prometheus_service?: string
  log_search_url?: string
  log_search_tenant?: string
  log_search_cluster_label?: string
  log_search_auth?: { type: 'none' | 'bearer' | 'basic'; token?: string; username?: string; password?: string }
  log_search_url_seen?: string
  log_search_service?: string
  trace_store_url?: string
  trace_store_service?: string
  trace_store_auth?: { type: 'none' | 'bearer' | 'basic'; token?: string; username?: string; password?: string }
  trace_store_url_seen?: string
  trace_store_tenant?: string
  trace_store_cluster_value?: string
  label_names?: ClusterLabelNamesPatch
  display_mark?: ClusterDisplayMark | null
}

// model.ClusterConnectionResult: why it failed is `message`; `server` is the API server address the probe saw.
// eks_cluster and eks_role_arn are named only by an aws-iam-authenticator kubeconfig.
export interface ConnectionResult {
  healthy: boolean
  server_version?: string
  server?: string
  message?: string
  eks_cluster?: string
  eks_role_arn?: string
}

// GET /clusters/target-rbac: the RBAC the chart rendered for a cluster to register, and the credential objects.
export interface TargetRbac {
  available: boolean
  reason?: string
  rbac?: string
  credential?: string
  chart_version?: string
}

// POST /clusters/register-codes: the code is in this answer only.
export interface RegisterCodeMade {
  id: string
  code: string
  display_name: string
  expires_at: string
  ttl_minutes: number
}

export type RegisterCodeState = 'waiting' | 'received' | 'registering' | 'registered' | 'failed' | 'expired'

// GET /clusters/register-codes/{id}
// A code that is registered or has expired answers its id, state and expiry only.
export interface RegisterCodeView {
  id: string
  display_name?: string
  state: RegisterCodeState
  expires_at: string
  server_host?: string
  cluster_id?: string
  failure?: string
}

export type DeploymentMode = 'k8s' | 'docker'

export interface DeploymentInfo {
  mode: DeploymentMode
  clusterRegisterCodes: boolean
}

// The server's run ends at 20 s (a cluster that does not answer first takes its 10 s probe): the client waits past that.
export const CONNECTION_CHECK_TIMEOUT_MS = 30_000

export { CLUSTER_PROBE_TIMEOUT_MS }

// GET /cluster/connection-check (k8s-service): what Admin → Clusters → Check shows. Each row is one thing asked of the
// cluster; `verify` is a command to ask the same by hand, `fix` a piece to apply.
export type CheckState = 'ok' | 'warn' | 'missing' | 'off' | 'unchecked' | 'manual'

export interface CheckFix {
  kind: 'yaml' | 'values' | 'command'
  text: string
  // the page and anchor under docs/ (en), and under docs/ko/
  doc?: string
  doc_ko?: string
}

export interface CheckRow {
  id: string
  state: CheckState
  detail: string
  // a missing row of a thing that is there and did not answer
  unanswered?: boolean
  store?: string
  verify?: string
  fix?: CheckFix
  // this cluster's own names, as the `label_names` of a PATCH; the window sends it as it is
  suggest?: ClusterLabelNamesPatch
}

export interface CheckSection {
  id: string
  rows: CheckRow[]
}

export interface ConnectionCheck {
  cluster: string
  checked_at: string
  cached: boolean
  // the answer stands until this time; Run again opens after it
  fresh_until: string
  sections: CheckSection[]
}

export const clustersApi = {
  listClusters: async (accessibleOnly = false): Promise<ClusterMeta[]> => {
    const { data } = await client.get('/clusters', {
      params: accessibleOnly ? { accessibleOnly: 'true' } : undefined,
    })
    return Array.isArray(data?.items) ? data.items : []
  },

  registerCluster: async (input: RegisterClusterInput): Promise<ClusterMeta> => {
    const { data } = await client.post('/clusters', input, { timeout: CLUSTER_PROBE_TIMEOUT_MS })
    return data
  },

  // The install text of the target cluster's RBAC (admin.clusters.create or .update): nothing about any cluster's state.
  targetRbac: async (): Promise<TargetRbac> => {
    const { data } = await client.get('/clusters/target-rbac')
    return data
  },

  createRegisterCode: async (displayName: string): Promise<RegisterCodeMade> => {
    const { data } = await client.post('/clusters/register-codes', { display_name: displayName })
    return data
  },

  getRegisterCode: async (id: string): Promise<RegisterCodeView> => {
    const { data } = await client.get(`/clusters/register-codes/${encodeURIComponent(id)}`)
    return data
  },

  // Register the server a code's script sent. Called only when the administrator presses the button.
  registerWithCode: async (displayName: string, code: string): Promise<ClusterMeta> => {
    const { data } = await client.post('/clusters', { mode: 'external', display_name: displayName, register_code: code }, { timeout: CLUSTER_PROBE_TIMEOUT_MS })
    return data
  },

  deleteCluster: async (id: string): Promise<void> => {
    await client.delete(`/clusters/${id}`)
  },

  updateCluster: async (
    id: string,
    patch: ClusterPatch,
  ): Promise<ClusterMeta> => {
    const { data } = await client.patch(`/clusters/${id}`, patch, { timeout: CLUSTER_PROBE_TIMEOUT_MS })
    return data
  },

  // Validate a kubeconfig BEFORE registering (external dialog "연결 테스트").
  validateCluster: async (kubeconfig: string): Promise<ConnectionResult> => {
    const { data } = await client.post('/clusters/validate', { mode: 'external', kubeconfig }, { timeout: CLUSTER_PROBE_TIMEOUT_MS })
    return data
  },

  // Re-test an already-registered cluster's connectivity.
  testCluster: async (id: string): Promise<ConnectionResult> => {
    const { data } = await client.post(`/clusters/${id}/test`, undefined, { timeout: CLUSTER_PROBE_TIMEOUT_MS })
    return data
  },

  // Ask the cluster what Kubeast needs of it. Pressed, never polled; the server keeps an answer for 30 seconds.
  // `listStatus: false` and `ownsRefusal`: its failure and its refusal are the window's, not the list status or the
  // permission banner of the /cluster/ pages. The wait is the server's own (a cluster that does not answer takes the
  // probe's 10 s, then the rest of the run's 20 s), which the client's 10 s default would cut off first.
  connectionCheck: async (id: string): Promise<ConnectionCheck> => {
    const { data } = await client.get('/cluster/connection-check', { params: { cluster: id }, listStatus: false, ownsRefusal: true, timeout: CONNECTION_CHECK_TIMEOUT_MS })
    return data
  },

  // The install's mode, and whether Register cluster offers its CLI tab (cluster_register_codes: the registration code
  // switch is on and the RBAC text is mounted). Anything but true is off.
  getDeploymentMode: async (): Promise<DeploymentInfo> => {
    const { data } = await client.get('/system/deployment-mode')
    return { mode: data?.mode === 'docker' ? 'docker' : 'k8s', clusterRegisterCodes: data?.cluster_register_codes === true }
  },

  // Audit row for a picker cluster switch (`user.cluster.switch`). Fire-and-forget:
  // the server answers 204 even when the row could not be written, and a
  // network failure must never block the switch itself.
  auditClusterSwitch: async (previousCluster: string, newCluster: string): Promise<void> => {
    await client.post('/audit/cluster-switch', {
      previous_cluster: previousCluster,
      new_cluster: newCluster,
    })
  },
}
