import { useQuery } from '@tanstack/react-query'
import { api, type ClusterFeatures } from '@/services/api'
import { useCluster } from '@/contexts/ClusterContext'
import { useClusterSettled } from '@/hooks/useAccessibleClusterSelection'
import { retryUnlessRefused, unlessRefused } from '@/services/queryDefaults'
import { unreadListInterval } from '@/utils/obsSources'

export type TraceStore = 'tempo' | 'jaeger' | 'victoriatraces'

// The trace store of a cluster, as that cluster's /cluster/features names it (traceStore.backend, set only for a store
// that is not Tempo; an answer without it, an earlier server's, is Tempo). Each cluster has its own answer, so only the
// answer of the cluster asked for is read, never another cluster's cached one.
export const traceBackendOf = (features: ClusterFeatures | undefined): TraceStore => {
  const backend = features?.traceStore?.backend
  return backend === 'jaeger' || backend === 'victoriatraces' ? backend : 'tempo'
}

// An answer that does not name the cluster because the list of registered clusters was not read says nothing of its store.
export const traceStoreOf = (features: ClusterFeatures | undefined, cluster: string): TraceStore | 'unreadable' =>
  features?.traceStore?.clustersUnread && !features.traceStore.clusters.includes(cluster) ? 'unreadable' : traceBackendOf(features)

// null while the cluster's answer is not in, 'unreadable' when it could not be read: nothing is sent to a store of an
// unknown kind, and the panel says why.
export function useTraceStore(cluster?: string): TraceStore | 'unreadable' | null {
  const { currentCluster } = useCluster()
  const settled = useClusterSettled()
  const target = cluster || currentCluster
  const features = useQuery<ClusterFeatures>({
    queryKey: ['cluster-features', target],
    queryFn: () => api.getClusterFeatures(target && target !== currentCluster ? target : undefined),
    enabled: settled && !!target,
    staleTime: 5 * 60 * 1000,
    refetchInterval: (query) => unlessRefused(query.state.error, unreadListInterval(query)),
    retry: retryUnlessRefused(1),
  })
  if (features.data) return traceStoreOf(features.data, target)
  return features.isError ? 'unreadable' : null
}
