// Multi-cluster registry CRUD (step 07 backend). Distinct from cluster.ts,
// which serves cluster *resources* (nodes/overview). These land on
// /api/v1/clusters* + /api/v1/system/deployment-mode → auth-service.
// Registration is rollout-free: a new cluster is usable the moment it's added.

import { client } from './client'

export type ClusterMode = 'external' | 'self' | 'in_cluster'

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
  prometheus_url?: string
  prometheus_cluster_label?: string
  prometheus_auth?: { type: 'none' | 'bearer' | 'basic'; token?: string; username?: string; password?: string }
  prometheus_tenant?: string
  prometheus_service?: string
  log_search_url?: string
  log_search_tenant?: string
  log_search_cluster_label?: string
  log_search_auth?: { type: 'none' | 'bearer' | 'basic'; token?: string; username?: string; password?: string }
  log_search_service?: string
  trace_store_url?: string
  trace_store_service?: string
  trace_store_auth?: { type: 'none' | 'bearer' | 'basic'; token?: string; username?: string; password?: string }
  trace_store_tenant?: string
  trace_store_cluster_value?: string
}

// model.ClusterConnectionResult: why it failed is `message`; `server` is the API server address the probe saw.
export interface ConnectionResult {
  healthy: boolean
  server_version?: string
  server?: string
  message?: string
}

export type DeploymentMode = 'k8s' | 'docker'

export const clustersApi = {
  listClusters: async (accessibleOnly = false): Promise<ClusterMeta[]> => {
    const { data } = await client.get('/clusters', {
      params: accessibleOnly ? { accessibleOnly: 'true' } : undefined,
    })
    return Array.isArray(data?.items) ? data.items : []
  },

  registerCluster: async (input: RegisterClusterInput): Promise<ClusterMeta> => {
    const { data } = await client.post('/clusters', input)
    return data
  },

  deleteCluster: async (id: string): Promise<void> => {
    await client.delete(`/clusters/${id}`)
  },

  updateCluster: async (
    id: string,
    patch: ClusterPatch,
  ): Promise<ClusterMeta> => {
    const { data } = await client.patch(`/clusters/${id}`, patch)
    return data
  },

  // Validate a kubeconfig BEFORE registering (external dialog "연결 테스트").
  validateCluster: async (kubeconfig: string): Promise<ConnectionResult> => {
    const { data } = await client.post('/clusters/validate', { mode: 'external', kubeconfig })
    return data
  },

  // Re-test an already-registered cluster's connectivity.
  testCluster: async (id: string): Promise<ConnectionResult> => {
    const { data } = await client.post(`/clusters/${id}/test`)
    return data
  },

  getDeploymentMode: async (): Promise<DeploymentMode> => {
    const { data } = await client.get('/system/deployment-mode')
    return data?.mode === 'docker' ? 'docker' : 'k8s'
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
