import { lazy, Suspense } from 'react'
import { useCluster } from '@/contexts/ClusterContext'
import { MODULES, drawerTabs, enabledModules } from '@/modules/registry'
import { useModulesOn } from '@/modules/useModulesOn'
import { useObsSources } from '@/hooks/useObsSources'
import { usePermission } from '@/hooks/usePermission'
import { useResourceDetail } from './ResourceDetailContext'

// The drawer bundles every resource kind's info panel, the YAML editor and the
// exec terminal; fetch it the first time a resource is opened.
const ResourceDetailDrawer = lazy(() => import('./ResourceDetailDrawer'))

export default function LazyResourceDetailDrawer() {
  const { target } = useResourceDetail()
  // a drawer of another cluster starts again: its tab, a YAML being edited and a message of the cluster before go
  const { currentCluster } = useCluster()
  const modulesOn = useModulesOn().names
  // its tabs are those of the modules on (modules/registry)
  const tabs = drawerTabs(enabledModules(MODULES, modulesOn))
  // the cluster's sources and the person's keys a module's tab asks of (DrawerTab.when): read only while a drawer is open
  // and some tab asks, so with the module off, or no drawer, nothing is read for them
  const { has } = usePermission()
  const obs = useObsSources(currentCluster ?? undefined, { enabled: !!target && tabs.some((x) => !!x.when) })
  if (!target) return null
  return (
    <Suspense fallback={null}>
      <ResourceDetailDrawer key={currentCluster} tabs={tabs} access={{ obs, can: (p) => has(p, currentCluster || undefined) }} />
    </Suspense>
  )
}
