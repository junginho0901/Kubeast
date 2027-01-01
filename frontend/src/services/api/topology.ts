// Topology API — namespace / storage topology, resource graph, and
// the per-namespace / per-resource event timeline.

import { client } from './client'
import { AxiosError, type AxiosRequestConfig, type AxiosResponse } from 'axios'
import type { ResourceGraphOptions, ResourceGraphResponse, TimelineResult, TimelineStillReading, TopologyGraph } from './types'

// The first read of a large cluster's timeline takes longer than the client's 10 s; 60 s is what the gateway waits.
export const TIMELINE_TIMEOUT_MS = 60_000
// How long a screen keeps asking for a list the server is still reading, and the least time from one ask to the next.
export const TIMELINE_READ_LIMIT_MS = 300_000
const TIMELINE_ASK_GAP_MS = 1_000
// A large cluster's graph, asked for by several at once, takes longer than the client's 10 s; 60 s is what the gateway waits.
export const GRAPH_TIMEOUT_MS = 60_000

/** A screen that waits for a list being read: signal stops the asking, onReading is given each still-reading answer. */
export interface TimelineWatch {
  signal: AbortSignal
  onReading: (answer: TimelineStillReading) => void
}

// Without watch, one request. With it the server may answer that it is still reading (progress_ok); then it is asked
// again, until the whole list comes. A server that does not know progress_ok answers the list at once.
// Each caller writes its own client.get, so that gatewayRoutes.test.ts reads the path.
async function readTimelineList(get: (config: AxiosRequestConfig) => Promise<AxiosResponse>, params: object, watch?: TimelineWatch): Promise<TimelineResult> {
  if (!watch) return (await get({ params, timeout: TIMELINE_TIMEOUT_MS })).data
  const deadline = Date.now() + TIMELINE_READ_LIMIT_MS
  const timedOut = () => new AxiosError(`timeout of ${TIMELINE_READ_LIMIT_MS}ms exceeded`, AxiosError.ECONNABORTED)
  for (;;) {
    const askedAt = Date.now()
    const { data } = await get({
      params: { ...params, progress_ok: true },
      timeout: Math.max(1, Math.min(TIMELINE_TIMEOUT_MS, deadline - askedAt)),
      signal: watch.signal,
    }).catch((error) => { throw Date.now() < deadline ? error : timedOut() })
    if (!data?.reading) return data
    watch.signal.throwIfAborted()
    watch.onReading(data)
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, askedAt + TIMELINE_ASK_GAP_MS - Date.now())))
    watch.signal.throwIfAborted()
    if (Date.now() >= deadline) throw timedOut()
  }
}

export const topologyApi = {
  // Topology (graph)
  getNamespaceTopology: async (namespace: string): Promise<TopologyGraph> => {
    const { data } = await client.get(`/topology/namespace/${namespace}`)
    return data
  },

  getStorageTopology: async (): Promise<TopologyGraph> => {
    const { data } = await client.get('/topology/storage')
    return data
  },

  // Timeline
  // type (Normal, Warning) lists only those events, the newest of them; the counts stay the window's
  // shared: a dashboard's annotations take one read made for everyone who may list what the timeline reads
  // lateOk: the caller shows when the list was read, so it may be given one past its time while the next takes long
  getClusterTimeline: async (hours: number = 24, limit: number = 500, type?: string, shared?: boolean, lateOk?: boolean, watch?: TimelineWatch): Promise<TimelineResult> =>
    readTimelineList((config) => client.get('/cluster/timeline', config), { hours, limit, type, shared, late_ok: lateOk }, watch),

  getNamespaceTimeline: async (namespace: string, hours: number = 24, limit: number = 500, type?: string, shared?: boolean, lateOk?: boolean, watch?: TimelineWatch): Promise<TimelineResult> =>
    readTimelineList((config) => client.get(`/cluster/namespaces/${namespace}/timeline`, config), { hours, limit, type, shared, late_ok: lateOk }, watch),

  getResourceTimeline: async (namespace: string, kind: string, name: string, hours: number = 24, limit: number = 500): Promise<TimelineResult> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/timeline/${kind}/${name}`, {
      params: { hours, limit },
      timeout: TIMELINE_TIMEOUT_MS,
    })
    return data
  },

  // Resource Graph
  getResourceGraph: async (namespaces?: string[], opts: ResourceGraphOptions = {}, signal?: AbortSignal): Promise<ResourceGraphResponse> => {
    const params: Record<string, string> = {}
    if (namespaces?.length) params.namespaces = namespaces.join(',')
    if (opts.groupBy && opts.groupBy !== 'none') params.group_by = opts.groupBy
    if (opts.groupPods) {
      params.group_pods = '1'
      if (opts.expand?.length) params.expand = opts.expand.join(',')
    }
    const { data } = await client.get('/resource-graph', { params, signal, timeout: GRAPH_TIMEOUT_MS })
    return data
  },

  getNamespaceResourceGraph: async (namespace: string): Promise<ResourceGraphResponse> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/resource-graph`, { timeout: GRAPH_TIMEOUT_MS })
    return data
  },
}
