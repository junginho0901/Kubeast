// Pods API — list / describe / logs / delete / RBAC.
// Pod exec / logs WS streams are not in this file (they go through
// the dedicated WebSocket multiplexer in /api/v1/ws).

import { client, OF_WINDOW } from './client'
import { POD_MAP_PATH } from './podMapPath'
import type { LogFileContent, LogFileList, LogQLParams, LogSearchParams, LogSearchResult, LogSearchStatus, NodeBoxPod, PodInfo, PodMap, PodNodeSummary, PodPage, PodPageParams, PodRbacResponse, PodLabelNames, PodLabelValues } from './types'

export const podsApi = {
  // `ofWindow`: a drawer's own read of the pods that use its object — its refusal and failure are the drawer's to say
  // (`ownsRefusal`, `listStatus: false`), not the Pods list's behind it.
  getPods: async (namespace: string, labelSelector?: string, forceRefresh = false, ofWindow = false): Promise<PodInfo[]> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/pods`, {
      params: { label_selector: labelSelector, force_refresh: forceRefresh },
      ...(ofWindow ? { ownsRefusal: true as const, listStatus: false as const } : {}),
    })
    return data
  },

  /** One page of the Pods list: the server filters, sorts and counts (k8s-service pods_page.go). */
  getPodPage: async (params: PodPageParams, ofWindow = false, limits?: { signal?: AbortSignal; timeout?: number }): Promise<PodPage> => {
    const { data } = await client.get('/cluster/pods/page', { params, ...limits, ...(ofWindow ? { ownsRefusal: true as const, listStatus: false as const } : {}) })
    return data
  },

  /** The label names of the pods the caller may see, or with `key` one name's values (k8s-service pods_labels.go). */
  getPodLabels: async <T extends PodLabelNames | PodLabelValues>(params: { namespace?: string; namespaces?: string; key?: string; q?: string }, signal?: AbortSignal): Promise<T> => {
    const { data } = await client.get('/cluster/pods/labels', { params, signal, ownsRefusal: true as const, listStatus: false as const })
    return data
  },

  /** The Cluster View node map: each node's pods by colour (k8s-service pods_nodes.go). */
  getPodNodeSummary: async (params: { namespace?: string; q?: string; revision?: string }): Promise<PodNodeSummary> => {
    const { data } = await client.get('/cluster/pods/nodes', { params })
    return data
  },

  /** The Infra Map's pods: every one the caller may see, or their count alone when over the limit (k8s-service pods_map.go). */
  getPodMap: async (params: { namespace?: string; revision?: string }): Promise<PodMap> => {
    const { data } = await client.get(POD_MAP_PATH, { params })
    return data
  },

  /** A Cluster View box: the pods on one node ("" = not scheduled) the caller may list, as the box draws them. */
  getPodsOnNode: async (node: string, namespace?: string): Promise<NodeBoxPod[]> => {
    const { data } = await client.get('/cluster/pods/on-node', { params: { node, namespace } })
    return data
  },

  describePod: async (namespace: string, name: string): Promise<any> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/pods/${name}/describe`)
    return data
  },

  getPodLogs: async (
    namespace: string,
    podName: string,
    container?: string,
    tailLines: number = 100,
    // the container before its last restart (the pod's logs route, previous=1)
    previous = false,
    // only the lines of the last `sinceSeconds` (1 to 604800); `timestamps` puts each line's time before it
    // `cluster` is named by a Dock window, which reads its own cluster and not the one selected
    options?: { sinceSeconds?: number; timestamps?: boolean; cluster?: string },
  ): Promise<string> => {
    const { data } = await client.get(
      `/cluster/namespaces/${namespace}/pods/${podName}/logs`,
      {
        ...OF_WINDOW,
        params: {
          container,
          tail_lines: tailLines,
          ...(previous ? { previous: '1' } : {}),
          ...(options?.sinceSeconds ? { since_seconds: options.sinceSeconds } : {}),
          ...(options?.timestamps ? { timestamps: 'true' } : {}),
          ...(options?.cluster ? { cluster: options.cluster } : {}),
        },
      },
    )
    return typeof data === 'string' ? data : (data.logs ?? data.data ?? '')
  },

  // Log files inside the container (features.logFiles): the files the
  // configured patterns cover, and the last lines of one of them.
  listLogFiles: async (namespace: string, podName: string, container: string): Promise<LogFileList> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/pods/${podName}/logfiles`, {
      ...OF_WINDOW,
      params: { container },
    })
    return data
  },

  getLogFileContent: async (
    namespace: string,
    podName: string,
    container: string,
    path: string,
    lines: number,
  ): Promise<LogFileContent> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/pods/${podName}/logfiles/content`, {
      ...OF_WINDOW,
      params: { container, path, lines },
    })
    return data
  },

  // Where a cluster's log search reads from (the admin page asks about one cluster explicitly).
  getLogSearchStatus: async (cluster?: string, source?: string): Promise<LogSearchStatus> => {
    const { data } = await client.get('/cluster/logsearch/status', { params: cluster || source ? { ...(cluster ? { cluster } : {}), ...(source ? { source } : {}) } : undefined })
    return data
  },

  // LogQL written by hand (features.logSearch.logql): the server adds the cluster and namespace matchers.
  queryLogQL: async ({ namespace, ...params }: LogQLParams): Promise<LogSearchResult> => {
    const { data } = await client.get(`/cluster/namespaces/${encodeURIComponent(namespace)}/logsearch/query`, { params })
    return data
  },

  // Log store search (features.logSearch): one namespace's container logs, kept after the pods are gone.
  searchLogs: async ({ namespace, ...params }: LogSearchParams): Promise<LogSearchResult> => {
    const { data } = await client.get(`/cluster/namespaces/${encodeURIComponent(namespace)}/logsearch`, { params })
    return data
  },

  // `created` (the pod's creation time, unix seconds): the server refuses with 409 when the pod of that name was replaced since
  // `cluster` names the cluster the call goes to (a bulk window names the one it opened on; else the selected one at send time)
  deletePod: async (namespace: string, podName: string, force: boolean = false, created?: number, cluster?: string): Promise<void> => {
    await client.delete(`/cluster/namespaces/${namespace}/pods/${podName}`, {
      params: { force, ...(created ? { created } : {}), ...(cluster ? { cluster } : {}) },
    })
  },

  /** Removes a pod through the eviction API, which keeps to PodDisruptionBudgets: 409 `pdb_blocked` when one does not allow it now. */
  evictPod: async (namespace: string, podName: string, created?: number, cluster?: string): Promise<void> => {
    const params = { ...(created ? { created } : {}), ...(cluster ? { cluster } : {}) }
    await client.post(`/cluster/namespaces/${namespace}/pods/${podName}/evict`, null, created || cluster ? { params } : undefined)
  },

  getPodRbac: async (
    namespace: string,
    podName: string,
    params?: { include_authenticated?: boolean },
  ): Promise<PodRbacResponse> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/pods/${podName}/rbac`, { params, ...OF_WINDOW })
    return data
  },
}
