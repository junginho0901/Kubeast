// GPU + DRA (Dynamic Resource Allocation) + Prometheus API.
// Mixes three related but distinct concerns because they all back the
// GPU dashboard page. DeviceClasses / ResourceClaims / ResourceSlices
// are upstream DRA objects (alpha/beta in recent k8s).

import { client, OF_WINDOW } from './client'
import { toCluster } from './toCluster'
import type {
  PrometheusStatus,
  ClusterFeatures,
  DeviceClassItem,
  GPUDashboardData,
  GPUMetricsData,
  PrometheusQueryResponse,
  PrometheusRangeResponse,
  ResourceClaimItem,
  ResourceClaimTemplateItem,
  ResourceSliceItem,
} from './types'

export const gpuApi = {
  // GPU Dashboard
  // podsOnly: the pods the caller may see and nothing about the nodes, for whoever may not list those
  // draPublication: for the screen that shows dra_publication, which the server lists ResourceSlices for only then.
  // That screen is also the one that shows the device plugins and time-slicing; the others (GPU Nodes, GPU Pods) say
  // without_setup, and the server looks for neither.
  getGPUDashboard: async (podsOnly = false, draPublication = false): Promise<GPUDashboardData> => {
    const params = podsOnly ? { pods_only: 1 } : draPublication ? { dra_publication: 1 } : { without_setup: 1 }
    const { data } = await client.get('/cluster/gpu/dashboard', { params })
    return data
  },

  // GPU Metrics (Prometheus / DCGM). Not the GPU lists: its failure is said in the metrics' place, not in their empty row.
  getGPUMetrics: async (): Promise<GPUMetricsData> => {
    const { data } = await client.get('/cluster/gpu/metrics', { listStatus: false })
    return data
  },

  // Prometheus (generic)
  // cluster: ask about one cluster explicitly (the admin page); otherwise the selected one.
  getPrometheusStatus: async (cluster?: string): Promise<PrometheusStatus> => {
    const { data } = await client.get('/cluster/prometheus/status', { params: cluster ? { cluster } : undefined })
    return data
  },

  // A cluster of its own (the Fleet screen's) is named, and its refusal or failure is then that cell's to say.
  prometheusQuery: async (query: string, cluster?: string): Promise<PrometheusQueryResponse> => {
    const { data } = await client.get('/cluster/prometheus/query', cluster ? { ...OF_WINDOW, params: { query, cluster } } : { params: { query } })
    return data
  },

  // Range query — Prometheus /api/v1/query_range. start/end are unix seconds;
  // step is the resolution in seconds. Defaults backend-side: 24h window, 5m step.
  prometheusQueryRange: async (
    query: string,
    opts?: { start?: number; end?: number; step?: number },
  ): Promise<PrometheusRangeResponse> => {
    const params: Record<string, string | number> = { query }
    if (opts?.start != null) params.start = opts.start
    if (opts?.end != null) params.end = opts.end
    if (opts?.step != null) params.step = opts.step
    const { data } = await client.get('/cluster/prometheus/query_range', { params })
    return data
  },

  // Operator-opt-in feature flags, read once at app boot.
  // A cluster of its own (one the dashboard draws, not the one selected) is named; none = the selected one, as before.
  getClusterFeatures: async (cluster?: string): Promise<ClusterFeatures> => {
    const { data } = await client.get('/cluster/features', cluster ? { params: { cluster } } : undefined)
    return data
  },

  // DeviceClasses (DRA)
  getDeviceClasses: async (forceRefresh = false): Promise<DeviceClassItem[]> => {
    const { data } = await client.get('/cluster/deviceclasses', {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  describeDeviceClass: async (name: string): Promise<any> => {
    const { data } = await client.get(`/cluster/deviceclasses/${name}/describe`)
    return data
  },

  deleteDeviceClass: async (name: string, cluster?: string): Promise<void> => {
    await client.delete(`/cluster/deviceclasses/${name}`, toCluster(cluster))
  },

  // ResourceClaims (DRA)
  getAllResourceClaims: async (forceRefresh = false): Promise<ResourceClaimItem[]> => {
    const { data } = await client.get('/cluster/resourceclaims/all', {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  getResourceClaims: async (namespace: string, forceRefresh = false): Promise<ResourceClaimItem[]> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/resourceclaims`, {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  describeResourceClaim: async (namespace: string, name: string): Promise<any> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/resourceclaims/${name}/describe`)
    return data
  },

  deleteResourceClaim: async (namespace: string, name: string, cluster?: string): Promise<void> => {
    await client.delete(`/cluster/namespaces/${namespace}/resourceclaims/${name}`, toCluster(cluster))
  },

  // ResourceClaimTemplates (DRA)
  getAllResourceClaimTemplates: async (forceRefresh = false): Promise<ResourceClaimTemplateItem[]> => {
    const { data } = await client.get('/cluster/resourceclaimtemplates/all', {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  getResourceClaimTemplates: async (namespace: string, forceRefresh = false): Promise<ResourceClaimTemplateItem[]> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/resourceclaimtemplates`, {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  describeResourceClaimTemplate: async (namespace: string, name: string): Promise<any> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/resourceclaimtemplates/${name}/describe`)
    return data
  },

  deleteResourceClaimTemplate: async (namespace: string, name: string, cluster?: string): Promise<void> => {
    await client.delete(`/cluster/namespaces/${namespace}/resourceclaimtemplates/${name}`, toCluster(cluster))
  },

  // ResourceSlices (DRA)
  getResourceSlices: async (forceRefresh = false): Promise<ResourceSliceItem[]> => {
    const { data } = await client.get('/cluster/resourceslices', {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  describeResourceSlice: async (name: string): Promise<any> => {
    const { data } = await client.get(`/cluster/resourceslices/${name}/describe`)
    return data
  },

  deleteResourceSlice: async (name: string, cluster?: string): Promise<void> => {
    await client.delete(`/cluster/resourceslices/${name}`, toCluster(cluster))
  },
}
