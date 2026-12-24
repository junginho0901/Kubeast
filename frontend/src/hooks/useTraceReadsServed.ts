import { useQuery } from '@tanstack/react-query'
import { useCluster } from '@/contexts/ClusterContext'
import { usePermission } from '@/hooks/usePermission'
import { traceReadsServed } from '@/utils/signalLinks'

/**
 * False once the dashboards pool is known not to serve this person's trace reads (a grant limited to namespaces on a pool
 * with namespaceScope off): the screens then keep the configured trace backend's links. True while unknown, and for a
 * grant of the whole cluster, which is not asked at all.
 */
export function useTraceReadsServed(enabled: boolean): boolean {
  const { currentCluster } = useCluster()
  const { clusterNamespaces } = usePermission()
  const grant = clusterNamespaces && clusterNamespaces.length > 0 ? [...clusterNamespaces].sort() : null
  const { data } = useQuery({
    queryKey: ['trace-reads-served', currentCluster, grant],
    queryFn: () => traceReadsServed(currentCluster, grant),
    enabled: enabled && !!currentCluster && grant !== null,
    staleTime: 5 * 60_000,
    retry: false,
  })
  return data !== false
}
