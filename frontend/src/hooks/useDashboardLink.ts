import { useQuery } from '@tanstack/react-query'

import { useCluster } from '@/contexts/ClusterContext'
import { useClusterFeatures, prometheusReadable } from '@/hooks/usePrometheusQuery'
import { usePermission } from '@/hooks/usePermission'
import { MODULES, enabledModules, moduleRoutes } from '@/modules/registry'
import { useModulesOn } from '@/modules/useModulesOn'
import { api } from '@/services/api'
import { DASHBOARDS_MODULE, METRICS_PATH, dashboardLinkOn } from '@/utils/dashboardLink'

// Whether a console screen may link into the dashboards module's screens. Reads what the shell already holds
// (/cluster/features, /auth/me) and this cluster's metrics status, under the key the Resource Graph uses, so the
// two share one read. The status is asked only while every other condition holds.
export function useDashboardLink(): boolean {
  const features = useClusterFeatures()
  const modules = useModulesOn()
  const { has } = usePermission()
  const { currentCluster } = useCluster()
  const routes = moduleRoutes(enabledModules(MODULES, modules.names)).map((r) => r.path)
  const f = features.isPlaceholderData ? undefined : features.data
  const mayRead = has('resource.pod.read')
  const status = useQuery({
    queryKey: ['prometheus-status', currentCluster],
    queryFn: () => api.getPrometheusStatus(),
    enabled:
      mayRead &&
      routes.includes(METRICS_PATH.slice(1)) &&
      modules.names.includes(DASHBOARDS_MODULE) &&
      f?.prometheus?.enabled === true &&
      prometheusReadable(f),
    staleTime: 60_000,
    retry: false,
  })
  return dashboardLinkOn(modules.names, f, mayRead, routes, status.data)
}
