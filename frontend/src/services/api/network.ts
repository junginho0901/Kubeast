// Network API — services / ingresses / ingress classes / endpoints /
// endpoint slices / network policies. Gateway API objects (Gateway,
// HTTPRoute, GRPCRoute, ReferenceGrant, BackendTLS/TrafficPolicy)
// live in gateway.ts.

import { client, OF_WINDOW } from './client'
import { toCluster } from './toCluster'
import type {
  EndpointInfo,
  EndpointSliceInfo,
  IngressClassInfo,
  IngressInfo,
  NetflowResult,
  NetdropResult,
  NfmMetric,
  NfmResult,
  NfmView,
  NetpolCheckResult,
  NetworkPathResult,
  TrafficResult,
  NetpolEffective,
  NetworkPolicyInfo,
  ServiceBackendUsage,
  ServiceInfo,
} from './types'

export const networkApi = {
  // Services
  getServices: async (namespace: string, forceRefresh = false): Promise<ServiceInfo[]> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/services`, {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  getAllServices: async (forceRefresh = false): Promise<ServiceInfo[]> => {
    const { data } = await client.get('/cluster/services/all', {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  describeService: async (namespace: string, name: string): Promise<any> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/services/${name}/describe`, OF_WINDOW)
    return data
  },

  serviceBackendUsage: async (namespace: string, name: string): Promise<ServiceBackendUsage> => {
    // a Prometheus read of the drawer, not the Services list: its failure is said in its section (PrometheusSection)
    const { data } = await client.get(`/cluster/namespaces/${encodeURIComponent(namespace)}/services/${encodeURIComponent(name)}/backend-usage`, { listStatus: false })
    return data
  },

  deleteService: async (namespace: string, name: string, cluster?: string): Promise<void> => {
    await client.delete(`/cluster/namespaces/${namespace}/services/${name}`, toCluster(cluster))
  },

  // Ingresses
  getIngresses: async (namespace: string, forceRefresh = false): Promise<IngressInfo[]> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/ingresses`, {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  getAllIngresses: async (forceRefresh = false): Promise<IngressInfo[]> => {
    const { data } = await client.get('/cluster/ingresses/all', {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  getIngressClasses: async (forceRefresh = false): Promise<IngressClassInfo[]> => {
    const { data } = await client.get('/cluster/ingressclasses', {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  describeIngress: async (namespace: string, name: string): Promise<{ events?: Array<Record<string, unknown>>; events_error?: string }> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/ingresses/${name}/describe`, OF_WINDOW)
    return data
  },

  describeIngressClass: async (name: string): Promise<IngressClassInfo & { uid?: string; resource_version?: string; events?: Array<Record<string, unknown>>; events_error?: string }> => {
    const { data } = await client.get(`/cluster/ingressclasses/${name}/describe`, OF_WINDOW)
    return data
  },

  listIngressesByClass: async (name: string): Promise<Array<{ name: string; namespace: string; created_at?: string }>> => {
    const { data } = await client.get(`/cluster/ingressclasses/${name}/ingresses`, OF_WINDOW)
    return data
  },

  deleteIngress: async (namespace: string, name: string, cluster?: string): Promise<void> => {
    await client.delete(`/cluster/namespaces/${namespace}/ingresses/${name}`, toCluster(cluster))
  },

  deleteIngressClass: async (name: string, cluster?: string): Promise<void> => {
    await client.delete(`/cluster/ingressclasses/${name}`, toCluster(cluster))
  },

  // Endpoints
  getEndpoints: async (namespace: string, forceRefresh = false): Promise<EndpointInfo[]> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/endpoints`, {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  getAllEndpoints: async (forceRefresh = false): Promise<EndpointInfo[]> => {
    const { data } = await client.get('/cluster/endpoints/all', {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  describeEndpoint: async (namespace: string, name: string): Promise<any> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/endpoints/${name}/describe`, OF_WINDOW)
    return data
  },

  deleteEndpoint: async (namespace: string, name: string, cluster?: string): Promise<void> => {
    await client.delete(`/cluster/namespaces/${namespace}/endpoints/${name}`, toCluster(cluster))
  },

  // EndpointSlices
  getEndpointSlices: async (namespace: string, forceRefresh = false): Promise<EndpointSliceInfo[]> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/endpointslices`, {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  getAllEndpointSlices: async (forceRefresh = false): Promise<EndpointSliceInfo[]> => {
    const { data } = await client.get('/cluster/endpointslices/all', {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  describeEndpointSlice: async (namespace: string, name: string): Promise<any> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/endpointslices/${name}/describe`, OF_WINDOW)
    return data
  },

  deleteEndpointSlice: async (namespace: string, name: string, cluster?: string): Promise<void> => {
    await client.delete(`/cluster/namespaces/${namespace}/endpointslices/${name}`, toCluster(cluster))
  },

  // NetworkPolicies
  getNetworkPolicies: async (namespace: string, forceRefresh = false): Promise<NetworkPolicyInfo[]> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/networkpolicies`, {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  getAllNetworkPolicies: async (forceRefresh = false): Promise<NetworkPolicyInfo[]> => {
    const { data } = await client.get('/cluster/networkpolicies/all', {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  describeNetworkPolicy: async (namespace: string, name: string): Promise<any> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/networkpolicies/${name}/describe`, OF_WINDOW)
    return data
  },

  deleteNetworkPolicy: async (namespace: string, name: string, cluster?: string): Promise<void> => {
    await client.delete(`/cluster/namespaces/${namespace}/networkpolicies/${name}`, toCluster(cluster))
  },

  getEffectiveNetworkPolicies: async (namespace: string, kind: string, name: string): Promise<NetpolEffective> => {
    const { data } = await client.get(`/cluster/namespaces/${encodeURIComponent(namespace)}/networkpolicies/effective`, { params: { kind, name }, ...OF_WINDOW })
    return data
  },

  // nodes: the server names the node of each end that is a pod of the reader's namespaces (its `node`), for the App map's zones
  getNetworkFlows: async (namespace: string, params: { kind?: string; name?: string; since?: string; verdict?: string; limit?: number; nodes?: boolean }, signal?: AbortSignal): Promise<NetflowResult> => {
    const { nodes, ...rest } = params
    const { data } = await client.get(`/cluster/namespaces/${encodeURIComponent(namespace)}/networkflows`, { params: nodes ? { ...rest, nodes: 1 } : rest, ...(signal ? { signal } : {}) })
    return data
  },

  getNetworkDrops: async (namespace: string, params: { kind?: string; name?: string; range?: string }): Promise<NetdropResult> => {
    const { data } = await client.get(`/cluster/namespaces/${encodeURIComponent(namespace)}/networkdrops`, { params })
    return data
  },

  getNetworkTopFlows: async (namespace: string, params: { kind?: string; name?: string; metric?: NfmMetric; view?: NfmView; range?: string }, signal?: AbortSignal): Promise<NfmResult> => {
    const { data } = await client.get(`/cluster/namespaces/${encodeURIComponent(namespace)}/networktopflows`, { params, ...(signal ? { signal } : {}) })
    return data
  },

  getNetworkTraffic: async (namespaces: string[], params: { source: 'relay' | 'metrics'; since?: string; range?: string }): Promise<TrafficResult> => {
    const { data } = await client.get('/cluster/networktraffic', { params: { namespaces: namespaces.join(','), ...params } })
    return data
  },

  getNetworkPath: async (start: string, port?: string, from?: string): Promise<NetworkPathResult> => {
    const { data } = await client.get('/cluster/networkpath', { params: { start, port: port || undefined, from: from || undefined } })
    return data
  },

  checkNetworkPolicy: async (src: string, dst: string, port?: string, protocol?: string): Promise<NetpolCheckResult> => {
    const { data } = await client.get('/cluster/networkpolicies/check', { params: { src, dst, port: port || undefined, protocol: protocol || undefined } })
    return data
  },
}
