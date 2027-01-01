// The console reads the self-reading panels make besides the alert inbox and the dashboard list: the cluster's
// timeline (events and rollouts, the annotations list), a namespace's Resource Graph with its calls (the node graph) and
// the cluster's issue check (the checks list).
// Both are routes the console's own pages read, asked as the signed-in person for the panel's own cluster; nothing here
// is a route of the dashboards module, and a failure stays the panel's (listStatus false) and out of the list status.

import { client } from '@/services/api/client'
import { TIMELINE_TIMEOUT_MS } from '@/services/api/topology'
import type { ClusterIssuesResponse, TimelineResult } from '@/services/api/types'

export async function readTimeline(cluster: string, hours: number, limit: number, type: string, signal?: AbortSignal): Promise<TimelineResult> {
  const { data } = await client.get('/cluster/timeline', { params: { hours, limit, ...(type ? { type } : {}), cluster }, listStatus: false as const, signal, timeout: TIMELINE_TIMEOUT_MS })
  return data
}

// The calls of GET /namespaces/{namespace}/resource-graph?include=calls (k8s-service internal/callgraph.Result), the
// fields the graph draws.
export interface CallEnd {
  id?: string
  namespace?: string
  kind?: string
  name?: string
  // a trace service that fits no workload
  service?: string
  // what is outside the pods (a database, another namespace)
  outside?: string
  unnamed?: boolean
  // how a trace service was placed; ends in _unscoped when the metric named no namespace for this end
  matched_by?: string
}

export interface CallEdge {
  from: CallEnd
  to: CallEnd
  sources: string[]
  requests?: number
  errors?: number | null
  error_ratio?: number | null
  p90_ms?: number
  connections?: number
  dropped?: number
  // calls by answer code, when the source counts them: the service map then works out the failed ones by slo.ts's rule
  codes?: Record<string, number>
  // set by the graph on a grouped line where some calls' failures were not read: the failed calls that were
  errors_at_least?: number
}

export interface CallSource {
  source: string
  read: boolean
  reason?: string
  detail?: string
  // what a read source left out (nettraffic's notes)
  notes?: string[]
}

export interface CallsAnswer {
  available: boolean
  // off, no_prometheus, no_metrics, namespace_limited, permission, failed
  reason?: string
  range?: string
  sources: CallSource[]
  paths: string[][]
  suspects: { id: string; health?: string; signals: string[] }[]
  edges: CallEdge[]
  edges_total: number
  truncated?: boolean
  // what the metrics store both sources are read from says about its registration
  warnings?: string[]
}

// timeout: the caller's, where it does not read again by itself; left out, the client's limit ends the read
export async function readCalls(cluster: string, namespace: string, window: { start: string; end: string }, signal?: AbortSignal, timeout?: number): Promise<CallsAnswer | null> {
  const { data } = await client.get(`/cluster/namespaces/${encodeURIComponent(namespace)}/resource-graph`, { params: { include: 'calls', start: window.start, end: window.end, cluster }, listStatus: false as const, signal, timeout })
  const calls = (data as { calls?: Partial<CallsAnswer> } | null)?.calls
  if (!calls) return null
  return { available: !!calls.available, reason: calls.reason, range: calls.range, sources: calls.sources ?? [], paths: calls.paths ?? [], suspects: calls.suspects ?? [], edges: calls.edges ?? [], edges_total: calls.edges_total ?? (calls.edges ?? []).length, truncated: calls.truncated, warnings: calls.warnings }
}

/** The console's issue check (GET /cluster/issues, the rows the `issues` AI tool reads too), for the panel's own cluster and, when it names one, a namespace. */
export async function readIssues(cluster: string, namespace: string, signal?: AbortSignal): Promise<ClusterIssuesResponse> {
  const { data } = await client.get('/cluster/issues', { params: { cluster, shared: true, ...(namespace ? { namespace } : {}) }, listStatus: false as const, signal })
  return data
}
