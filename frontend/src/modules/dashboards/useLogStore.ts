import { useQuery } from '@tanstack/react-query'
import { api, type ClusterFeatures } from '@/services/api'
import { useCluster } from '@/contexts/ClusterContext'
import { useClusterSettled } from '@/hooks/useAccessibleClusterSelection'
import { retryUnlessRefused } from '@/services/queryDefaults'

export type LogStore = 'victorialogs' | 'loki'

// The log store of a cluster, as that cluster's /cluster/features names it (logSearch.backend, set when the cluster's
// store is VictoriaLogs or the install's default is; an answer without it, an earlier server's, is Loki). Each cluster
// has its own answer, so only the answer of the cluster asked for is read, never another cluster's cached one.
export const backendOf = (features: ClusterFeatures | undefined): LogStore => (features?.logSearch?.backend === 'victorialogs' ? 'victorialogs' : 'loki')

// null while the cluster's answer is not in, 'unreadable' when it could not be read: nothing is sent to a store of an
// unknown kind, and the panel says why.
export function useLogStore(cluster?: string): LogStore | 'unreadable' | null {
  const { currentCluster } = useCluster()
  const settled = useClusterSettled()
  const target = cluster || currentCluster
  const features = useQuery<ClusterFeatures>({
    queryKey: ['cluster-features', target],
    queryFn: () => api.getClusterFeatures(target && target !== currentCluster ? target : undefined),
    enabled: settled && !!target,
    staleTime: 5 * 60 * 1000,
    retry: retryUnlessRefused(1),
  })
  if (features.data) return backendOf(features.data)
  return features.isError ? 'unreadable' : null
}
