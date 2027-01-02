// Cluster API — overview / namespaces / nodes / api-resources /
// component statuses / generic resource (yaml/json) / search.
// Pod / workload / network / storage etc. live in their own
// domain files even though the gateway URL is rooted at /cluster.

import axios from 'axios'

import { client, CLUSTER_PROBE_TIMEOUT_MS, OF_WINDOW } from './client'
import { toCluster } from './toCluster'
import type { DrainStatusAnswer, YamlApplied, YamlOpened, YamlPreviewAnswer } from './types'
import type {
  ClusterIssuesResponse,
  ClusterOverview,
  NamespaceDescribe,
  NamespaceInfo,
  NamespaceLimitRange,
  NamespacePod,
  NamespaceResourceQuota,
  OptimizationResponse,
  PodInfo,
  ResizeRequest,
  ResizeResult,
} from './types'

// One cluster's line of the Fleet screen. A null count is not known, which is not 0: the kind may not be listed (named
// in refused) or the API server did not say how many there are. estimated names the counts that may be a little off.
export interface ClusterCounts {
  cluster_version: string
  node_count: number | null
  pod_count: number | null
  refused?: string[]
  estimated?: string[]
  // counts that leave out namespaces the person may not list: at least this many
  partial?: string[]
}

export const clusterApi = {
  // a named cluster, not the selected one: its refusal or failure is the Fleet cell's to say
  getClusterCounts: async (cluster: string): Promise<ClusterCounts> => {
    const { data } = await client.get('/cluster/cluster-counts', { ...OF_WINDOW, params: { cluster } })
    return data
  },

  getClusterOverview: async (forceRefresh = false): Promise<ClusterOverview> => {
    const { data } = await client.get('/cluster/overview', {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  // Dashboard "Check issues". Omitted window = the server default
  // (features.issues.eventWindowMinutes).
  getClusterIssues: async (opts: { windowMinutes?: number; includeRestartHistory?: boolean } = {}): Promise<ClusterIssuesResponse> => {
    const { data } = await client.get('/cluster/issues', {
      params: { window: opts.windowMinutes, include_restart_history: opts.includeRestartHistory || undefined },
    })
    return data
  },

  // Dashboard "Optimization" table. Omitted window = the server default
  // (features.optimization.windowHours).
  getClusterOptimization: async (namespace: string, windowHours?: number): Promise<OptimizationResponse> => {
    const { data } = await client.get('/cluster/optimization', { params: { namespace, window: windowHours }, timeout: 30000 })
    return data
  },

  // "Apply without restart": the row's recommendation on the workload's running pods (resize subresource).
  resizeOptimization: async (namespace: string, body: ResizeRequest, cluster?: string): Promise<ResizeResult> => {
    const { data } = await client.post(`/cluster/namespaces/${namespace}/optimization/resize`, body, toCluster(cluster))
    return data
  },

  // A picker's read: names only, which a grant limited to namespaces is answered without asking the cluster.
  getNamespaces: async (forceRefresh = false): Promise<Pick<NamespaceInfo, 'name'>[]> => {
    const { data } = await client.get('/cluster/namespaces', {
      params: { force_refresh: forceRefresh, names_only: 1 },
    })
    return data
  },

  // With each namespace's status, age and labels, for a screen that shows them. Kept under a query key of its own.
  getNamespaceRows: async (forceRefresh = false): Promise<NamespaceInfo[]> => {
    const { data } = await client.get('/cluster/namespaces', {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  describeNamespace: async (namespace: string): Promise<NamespaceDescribe> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/describe`, OF_WINDOW)
    return data
  },

  getNamespaceYaml: async (name: string, forceRefresh: boolean = false): Promise<{ yaml: string }> => {
    const { data } = await client.get(`/cluster/namespaces/${name}/yaml`, {
      params: { force_refresh: forceRefresh },
      ...OF_WINDOW,
    })
    return data
  },

  applyNamespaceYaml: async (name: string, yaml: string, opened?: YamlOpened, cluster?: string): Promise<{ status: string; unchanged?: boolean }> => {
    const { data } = await client.post(`/cluster/namespaces/${name}/yaml/apply`, { yaml, opened }, toCluster(cluster))
    return data
  },

  getNamespaceResourceQuotas: async (namespace: string): Promise<NamespaceResourceQuota[]> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/resource-quotas`, OF_WINDOW)
    return data
  },

  getNamespaceLimitRanges: async (namespace: string): Promise<NamespaceLimitRange[]> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/limit-ranges`, OF_WINDOW)
    return data
  },

  getNamespacePods: async (namespace: string): Promise<NamespacePod[]> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/owned-pods`, OF_WINDOW)
    return data
  },

  createNamespace: async (name: string): Promise<{ status: string; name: string }> => {
    const { data } = await client.post('/cluster/namespaces', { name })
    return data
  },

  deleteNamespace: async (name: string, cluster?: string): Promise<{ deleted: boolean }> => {
    const { data } = await client.delete(`/cluster/namespaces/${name}`, toCluster(cluster))
    return data
  },

  // Generic resource (yaml / json / apply / multi-create) — shared
  // pathway used by ResourceDetailDrawer / yaml editors. Stays here
  // because the URL surface is /cluster/resources/*.
  getResourceYaml: async (resourceType: string, name: string, namespace?: string): Promise<{ yaml: string; hidden_keys?: string[] }> => {
    const { data } = await client.get('/cluster/resources/yaml', {
      ...OF_WINDOW,
      params: {
        resource_type: resourceType,
        resource_name: name,
        ...(namespace && namespace !== '-' ? { namespace } : {}),
      },
    })
    return typeof data === 'string' ? { yaml: data } : data
  },

  // the fallback drawer's read: the object's fields and the events about it
  describeGenericResource: async (resourceType: string, name: string, namespace?: string): Promise<{ events?: unknown[]; events_error?: string }> => {
    const { data } = await client.get('/cluster/resources/describe', {
      ...OF_WINDOW,
      params: {
        resource_type: resourceType,
        resource_name: name,
        ...(namespace && namespace !== '-' ? { namespace } : {}),
      },
    })
    return data
  },

  getResourceJson: async (resourceType: string, name: string, namespace?: string): Promise<Record<string, unknown>> => {
    const { data } = await client.get('/cluster/resources/json', {
      ...OF_WINDOW,
      params: {
        resource_type: resourceType,
        resource_name: name,
        ...(namespace && namespace !== '-' ? { namespace } : {}),
      },
    })
    return data
  },

  applyResourceYaml: async (resourceType: string, name: string, yaml: string, namespace?: string, opened?: YamlOpened, cluster?: string): Promise<YamlApplied & { kept_masked?: string[] }> => {
    const { data } = await client.post('/cluster/resources/yaml/apply', {
      resource_type: resourceType,
      resource_name: name,
      namespace: namespace && namespace !== '-' ? namespace : undefined,
      yaml,
      opened,
    }, toCluster(cluster))
    return data
  },

  // what applyResourceYaml would change, worked out by the cluster without saving anything
  previewResourceYaml: async (resourceType: string, name: string, yaml: string, namespace?: string, opened?: YamlOpened, cluster?: string): Promise<YamlPreviewAnswer> => {
    const { data } = await client.post('/cluster/resources/yaml/preview', {
      resource_type: resourceType,
      resource_name: name,
      namespace: namespace && namespace !== '-' ? namespace : undefined,
      yaml,
      opened,
    }, toCluster(cluster))
    return data
  },

  // the answer is what was made, one entry an object; a refusal after some were made holds them as `created`
  createResourcesFromYaml: async (
    yaml: string,
    namespace?: string,
  ): Promise<Array<{ api_version: string; kind: string; name: string; namespace?: string | null; message: string }>> => {
    const { data } = await client.post('/cluster/resources/yaml/create', {
      yaml,
      namespace: namespace && namespace !== '-' ? namespace : undefined,
    })
    return data
  },

  // Cluster View — node + cluster-wide
  getNodes: async (forceRefresh: boolean = false): Promise<any[]> => {
    const { data } = await client.get('/cluster/nodes', {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  describeNode: async (name: string): Promise<any> => {
    // the drawer lists the events by itself (getNodeEvents), and this read comes again as the node's pods change
    const { data } = await client.get(`/cluster/nodes/${name}/describe`, { params: { events: 0 }, ...OF_WINDOW })
    return data
  },

  getComponentStatuses: async (): Promise<any[]> => {
    const { data } = await client.get('/cluster/componentstatuses')
    return data
  },

  // the Node window's own read of the pods on the node: its refusal and failure are the window's to say, not the Nodes list's
  getNodePods: async (name: string): Promise<PodInfo[]> => {
    const { data } = await client.get(`/cluster/nodes/${name}/pods`, OF_WINDOW)
    return data
  },

  getNodeEvents: async (name: string): Promise<any[]> => {
    const { data } = await client.get(`/cluster/nodes/${name}/events`, OF_WINDOW)
    return data
  },

  getNodeYaml: async (name: string, forceRefresh: boolean = false): Promise<{ yaml: string }> => {
    const { data } = await client.get(`/cluster/nodes/${name}/yaml`, {
      params: { force_refresh: forceRefresh },
      ...OF_WINDOW,
    })
    return data
  },

  applyNodeYaml: async (name: string, yaml: string, opened?: YamlOpened, cluster?: string): Promise<YamlApplied> => {
    const { data } = await client.post(`/cluster/nodes/${name}/yaml/apply`, { yaml, opened }, toCluster(cluster))
    return data
  },

  deleteNode: async (name: string, cluster?: string): Promise<void> => {
    await client.delete(`/cluster/nodes/${name}`, toCluster(cluster))
  },

  cordonNode: async (name: string, cluster?: string): Promise<{ status: string; unschedulable: boolean }> => {
    const { data } = await client.post(`/cluster/nodes/${name}/cordon`, undefined, toCluster(cluster))
    return data
  },

  uncordonNode: async (name: string, cluster?: string): Promise<{ status: string; unschedulable: boolean }> => {
    const { data } = await client.post(`/cluster/nodes/${name}/uncordon`, undefined, toCluster(cluster))
    return data
  },

  drainNode: async (name: string, cluster?: string): Promise<{ status: string; drain_id: string }> => {
    const { data } = await client.post(`/cluster/nodes/${name}/drain`, undefined, toCluster(cluster))
    return data
  },

  getNodeDrainStatus: async (
    name: string,
    drainId: string,
  ): Promise<DrainStatusAnswer> => {
    const { data } = await client.get(`/cluster/nodes/${name}/drain/status`, {
      ...OF_WINDOW,
      params: { drain_id: drainId },
    })
    return data
  },

  // Cluster Setup — public: only whether a cluster is registered yet.
  getSetupStatus: async (): Promise<{ configured: boolean }> => {
    const { data } = await client.get('/auth/setup')
    return data
  },

  // Admin: mode + connection status for the wizard.
  getSetupStatusFull: async (): Promise<{
    configured: boolean
    mode?: string
    connection_status?: string
    connection_message?: string | null
  }> => {
    const { data } = await client.get('/auth/setup/status')
    return data
  },

  submitSetup: async (payload: { mode: 'in_cluster' | 'external'; kubeconfig?: string }) => {
    const { data } = await client.post('/auth/setup', payload, { timeout: CLUSTER_PROBE_TIMEOUT_MS })
    return data
  },

  /** 롤아웃 상태 확인 — Setup에서 서비스 재시작 완료 여부 확인 */
  getRolloutStatus: async (): Promise<{ ready: boolean; deployments: Record<string, any> }> => {
    const { data } = await client.get('/auth/setup/rollout-status')
    return data
  },

  // Health check — /health는 /api/v1가 아닌 루트에 있음
  getHealth: async (): Promise<{ status: string; kubernetes: string }> => {
    const { data } = await axios.get('/health', {
      baseURL: '',
    })
    return data
  },

  // Advanced Search
  // The server lists in pages and stops at limit objects (at most 10 000), saying truncated (and remaining when known),
  // with each object's kubectl STATUS in printer_status (null where the kind prints none).
  searchResources: async (resourceType: string, namespace?: string, signal?: AbortSignal, limit?: number): Promise<any> => {
    const { data } = await client.get('/cluster/resources', {
      params: {
        resource_type: resourceType,
        all_namespaces: !namespace,
        namespace: namespace || undefined,
        output: 'json',
        limit,
      },
      timeout: 30000,
      signal,
    })
    return data
  },

  getApiResources: async (forceRefresh = false): Promise<any[]> => {
    const { data } = await client.get('/cluster/api-resources', {
      params: { force_refresh: forceRefresh },
    })
    return data
  },
}

