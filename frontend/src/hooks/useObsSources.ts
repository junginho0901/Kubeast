import { useQuery } from '@tanstack/react-query'
import { api, type ClusterFeatures } from '@/services/api'
import { useCluster } from '@/contexts/ClusterContext'
import { useClusterSettled } from '@/hooks/useAccessibleClusterSelection'
import { usePermission } from '@/hooks/usePermission'
import { retryUnlessRefused, unlessRefused } from '@/services/queryDefaults'
import { obsSourcesOf, unreadListInterval, type ObsSources } from '@/utils/obsSources'

/**
 * The data sources of a cluster (obsSources.ts). It reads the cluster's /cluster/features, which the console already
 * holds, and the cluster's Prometheus status once a minute, only when the features do not say there is none. A read
 * that has not come in, or failed, leaves that source unknown.
 */
export function useObsSources(cluster?: string, opts: { metrics?: boolean; enabled?: boolean } = {}): ObsSources & { grantLimited?: boolean } {
  const { currentCluster } = useCluster()
  const settled = useClusterSettled()
  const { has, permissions, namespacesOn } = usePermission()
  const target = cluster || currentCluster
  const other = target && target !== currentCluster ? target : undefined
  const features = useQuery<ClusterFeatures>({
    queryKey: ['cluster-features', target],
    queryFn: () => api.getClusterFeatures(other),
    enabled: opts.enabled !== false && settled && !!target,
    staleTime: 5 * 60 * 1000,
    refetchInterval: (query) => unlessRefused(query.state.error, unreadListInterval(query)),
    retry: retryUnlessRefused(1),
  })
  // opts.metrics false: the caller reads logs or traces only, so the Prometheus status is not asked for it
  const askProm = opts.enabled !== false && opts.metrics !== false && !!features.data && features.data.prometheus?.enabled !== false
  const prom = useQuery({
    queryKey: ['obs-prometheus-status', target],
    queryFn: () => api.getPrometheusStatus(other),
    enabled: askProm && !!target,
    staleTime: 60 * 1000,
    retry: retryUnlessRefused(1),
  })
  const sources = obsSourcesOf({
    cluster: target ?? '',
    features: features.data,
    featuresFailed: features.isError,
    prometheus: prom.data,
    prometheusFailed: prom.isError,
    readError: features.isError ? features.error : prom.isError ? prom.error : undefined,
    permissionsReady: Object.keys(permissions).length > 0,
    can: (p) => has(p, target || undefined),
  })
  // the grant on this cluster is held to namespaces: every store's reads are narrowed to them
  return { ...sources, grantLimited: (namespacesOn?.(target ?? '') ?? []).length > 0 }
}
