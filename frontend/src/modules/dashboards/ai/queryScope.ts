// What the two query tasks send beside the query, so the server can hold an answer to the cluster: the namespaces the
// person can see (checked by code, never given to the model), the label a log store names them by, and the other kinds
// of store the cluster has connected.
import type { QueryClient } from '@tanstack/react-query'

import { client } from '@/services/api/client'
import { toCluster } from '@/services/api/toCluster'
import { signalOfStore, type ObsSources } from '@/utils/obsSources'
import type { QueryStore } from '../explore/completion'
import { storesOffered } from '../explore/explorePanel'

/** The most namespace names one press sends; past it the list is said to be cut. */
export const NAMESPACES_MAX = 500

export type StoreSignal = 'metrics' | 'logs' | 'traces'

export interface QueryScope {
  // left out when the list could not be read: the server then says nothing is missing
  namespaces?: string[]
  namespaces_truncated?: boolean
  namespace_label: string
  // left out while it is not known what else can be asked (an answer not in yet)
  other_stores?: StoreSignal[]
}

/** The namespaces of a cluster the person can see: the list a screen already holds, else one read kept a minute. null:
 *  it could not be read. */
export async function readNamespaces(queryClient: Pick<QueryClient, 'fetchQuery' | 'getQueryData'>, cluster: string): Promise<string[] | null> {
  try {
    const rows = queryClient.getQueryData<{ name: string }[]>(['dashboards', 'servicemap', 'namespaces', cluster])
      ?? await queryClient.fetchQuery({
        queryKey: ['dashboards', 'ai', 'namespaces', cluster],
        queryFn: async () => (await client.get<{ name: string }[]>('/cluster/namespaces', { ...toCluster(cluster), listStatus: false })).data,
        staleTime: 60_000,
        retry: false,
      })
    return Array.isArray(rows) ? rows.map((r) => r.name).filter(Boolean) : null
  } catch {
    return null
  }
}

/** The kinds of data, other than the store's own, that the person can ask for here; undefined while that is not known. */
export function otherSignals(obs: ObsSources, store: QueryStore): StoreSignal[] | undefined {
  if (obs.write === 'unknown' || [obs.metrics, obs.logs, obs.traces].some((s) => s.state === 'unknown')) return undefined
  const own = signalOfStore(store)
  return [...new Set(storesOffered(obs).map((s) => signalOfStore(s) as StoreSignal))].filter((s) => s !== own)
}

/** The store of a kind on this cluster, as storesOffered names it. */
export const storeOfSignal = (obs: ObsSources, signal: StoreSignal): QueryStore | undefined => storesOffered(obs).find((s) => signalOfStore(s) === signal)

export async function queryScope(queryClient: Pick<QueryClient, 'fetchQuery' | 'getQueryData'>, cluster: string, obs: ObsSources, store: QueryStore): Promise<QueryScope> {
  const names = await readNamespaces(queryClient, cluster)
  const others = otherSignals(obs, store)
  return {
    ...(names ? { namespaces: names.slice(0, NAMESPACES_MAX), namespaces_truncated: names.length > NAMESPACES_MAX } : {}),
    namespace_label: obs.logs.names.namespace,
    ...(others ? { other_stores: others } : {}),
  }
}
