import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import { usePermission } from '@/hooks/usePermission'
import { MODULES, enabledModules, moduleRoutes } from '@/modules/registry'
import { useModulesOn } from '@/modules/useModulesOn'
import { dashboardLinkOn } from '@/utils/dashboardLink'

// Whether a console screen may link into the dashboards module's screens. Reads only what the shell already holds
// (/cluster/features, /auth/me), so it adds no request.
export function useDashboardLink(): boolean {
  const features = useClusterFeatures()
  const modules = useModulesOn()
  const { has } = usePermission()
  const routes = moduleRoutes(enabledModules(MODULES, modules.names)).map((r) => r.path)
  return dashboardLinkOn(modules.names, features.isPlaceholderData ? undefined : features.data, has('resource.pod.read'), routes)
}
