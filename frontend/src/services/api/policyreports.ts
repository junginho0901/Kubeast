// Policy reports (wgpolicyk8s.io, features.policyReports). A cluster without the CRD answers the
// data routes with an empty array and the not-installed header; the page asks status first.
import { client, OF_WINDOW } from './client'
import type { PolicyReportResource, PolicyReportResults, PolicyReportStatus, PolicyReportSummary } from './types'

export interface PolicyReportResultsQuery {
  namespace?: string
  policy?: string
  source?: string
  kind?: string
  search?: string
  result?: string
  severity?: string
  offset?: number
  limit?: number
  sort?: 'result' | 'policy' | 'namespace' | 'name'
  dir?: 'asc' | 'desc'
}

// force: read the cluster again instead of the server's one-minute cache (the refresh button).
export const policyReportsApi = {
  getPolicyReportStatus: async (): Promise<PolicyReportStatus> => {
    const { data } = await client.get('/cluster/policyreports/status')
    return data
  },

  getPolicyReportSummary: async (namespace?: string, force = false): Promise<PolicyReportSummary | unknown[]> => {
    const { data } = await client.get('/cluster/policyreports/summary', { params: { namespace: namespace || undefined, force_refresh: force || undefined } })
    return data
  },

  getPolicyReportResults: async (q: PolicyReportResultsQuery, force = false): Promise<PolicyReportResults | unknown[]> => {
    const { data } = await client.get('/cluster/policyreports/results', {
      params: {
        namespace: q.namespace || undefined,
        policy: q.policy || undefined,
        source: q.source || undefined,
        kind: q.kind || undefined,
        search: q.search || undefined,
        result: q.result || undefined,
        severity: q.severity || undefined,
        offset: q.offset || undefined,
        limit: q.limit,
        sort: q.sort || undefined,
        dir: q.sort ? q.dir : undefined,
        force_refresh: force || undefined,
      },
    })
    return data
  },

  // apiVersion (a custom resource's, a built-in workload's) leaves out what an object of another group with the same
  // Kind and name holds
  getResourcePolicyReports: async (namespace: string, kind: string, name: string, force = false, apiVersion?: string): Promise<PolicyReportResource | unknown[]> => {
    const { data } = await client.get(`/cluster/namespaces/${encodeURIComponent(namespace)}/policyreports/resource`, { ...OF_WINDOW, params: { kind, name, force_refresh: force || undefined, ...(apiVersion ? { api_version: apiVersion } : {}) } })
    return data
  },

  // A cluster-scoped resource (a Namespace, a Node, a ClusterRole …): the ClusterPolicyReports' rows about it.
  getClusterResourcePolicyReports: async (kind: string, name: string, force = false, apiVersion?: string): Promise<PolicyReportResource | unknown[]> => {
    const { data } = await client.get('/cluster/policyreports/resource', { ...OF_WINDOW, params: { kind, name, force_refresh: force || undefined, ...(apiVersion ? { api_version: apiVersion } : {}) } })
    return data
  },
}
