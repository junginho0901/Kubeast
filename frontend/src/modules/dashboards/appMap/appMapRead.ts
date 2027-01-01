import { useQuery, type UseQueryResult } from '@tanstack/react-query'

import { client } from '@/services/api/client'
import { GRAPH_TIMEOUT_MS } from '@/services/api/topology'
import type { ResourceGraphEdge, ResourceGraphNode } from '@/services/api/types'
import type { CallsAnswer } from '../panels/consoleReads'
import { GRAPH_EVERY_MS } from '../panels/listKinds'
import { useHeldWindow } from '../serviceMap/heldWindow'
import type { AppMapAnswer, ServiceMapRange } from './appMap'

// The App map's one read: the namespace's Resource Graph with its calls and its healthy pods folded by node, asked as the
// signed-in person for the cluster the screen is on. The pods come from the same answer's owns lines, so nothing else is read.

export async function readAppMap(cluster: string, namespace: string, window: { start: string; end: string }, signal?: AbortSignal): Promise<AppMapAnswer> {
  const { data } = await client.get(`/cluster/namespaces/${encodeURIComponent(namespace)}/resource-graph`, {
    params: { include: 'calls', group_pods: '1', group_by: 'node', start: window.start, end: window.end, cluster },
    listStatus: false as const,
    signal,
    timeout: GRAPH_TIMEOUT_MS,
  })
  const answer = (data ?? {}) as { nodes?: ResourceGraphNode[]; edges?: ResourceGraphEdge[]; forbidden_kinds?: string[]; calls?: Partial<CallsAnswer> }
  const c = answer.calls
  const calls: CallsAnswer | null = c
    ? { available: !!c.available, reason: c.reason, range: c.range, sources: c.sources ?? [], paths: c.paths ?? [], suspects: c.suspects ?? [], edges: c.edges ?? [], edges_total: c.edges_total ?? (c.edges ?? []).length, truncated: c.truncated, warnings: c.warnings }
    : null
  return { calls, nodes: answer.nodes ?? [], edges: answer.edges ?? [], forbidden: answer.forbidden_kinds ?? [] }
}

/**
 * The read of the screen and of the drawer's tab. The key holds the namespace, not the app, so putting another app of the
 * namespace in the middle draws from what is held; a press on "Read again" asks once more, nothing is polled.
 */
export function useAppMap(cluster: string, namespace: string, range: ServiceMapRange, enabled = true): { read: UseQueryResult<AppMapAnswer>; reread: () => void } {
  // whole minutes, held until a press: a render the pointer causes does not move the key
  const { window, renew } = useHeldWindow(range)
  const read = useQuery<AppMapAnswer>({
    queryKey: ['dashboards', 'appmap', cluster, namespace, range, window.start, window.end],
    queryFn: ({ signal }) => readAppMap(cluster, namespace, window, signal),
    enabled: enabled && !!cluster && namespace !== '',
    retry: false,
    staleTime: GRAPH_EVERY_MS,
    refetchOnWindowFocus: false,
  })
  return { read, reread: () => { if (!renew()) void read.refetch() } }
}
