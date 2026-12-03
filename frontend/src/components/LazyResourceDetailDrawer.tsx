import { lazy, Suspense } from 'react'
import { useCluster } from '@/contexts/ClusterContext'
import { MODULES, drawerTabs, enabledModules } from '@/modules/registry'
import { useModulesOn } from '@/modules/useModulesOn'
import { useResourceDetail } from './ResourceDetailContext'

// The drawer bundles every resource kind's info panel, the YAML editor and the
// exec terminal; fetch it the first time a resource is opened.
const ResourceDetailDrawer = lazy(() => import('./ResourceDetailDrawer'))

export default function LazyResourceDetailDrawer() {
  const { target } = useResourceDetail()
  // a drawer of another cluster starts again: its tab, a YAML being edited and a message of the cluster before go
  const { currentCluster } = useCluster()
  const modulesOn = useModulesOn().names
  if (!target) return null
  // its tabs are those of the modules on (modules/registry)
  return (
    <Suspense fallback={null}>
      <ResourceDetailDrawer key={currentCluster} tabs={drawerTabs(enabledModules(MODULES, modulesOn))} />
    </Suspense>
  )
}
