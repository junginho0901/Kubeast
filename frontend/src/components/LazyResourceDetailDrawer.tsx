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

// what the details of the target in reach are drawn with, in the drawer and in a Dock window
function useDrawerTabs() {
  const { target } = useResourceDetail()
  const { currentCluster } = useCluster()
  const modulesOn = useModulesOn().names
  // its tabs are those of the modules on (modules/registry)
  const tabs = drawerTabs(enabledModules(MODULES, modulesOn))
  // the cluster's sources and the person's keys a module's tab asks of (DrawerTab.when): read only while a drawer is open
  // and some tab asks, so with the module off, or no drawer, nothing is read for them
  const { has } = usePermission()
  const obs = useObsSources(currentCluster ?? undefined, { enabled: !!target && tabs.some((x) => !!x.when) })
  return { target, currentCluster, tabs, access: { obs, can: (p: string) => has(p, currentCluster || undefined) } }
}

export default function LazyResourceDetailDrawer() {
  // a drawer of another cluster starts again: its tab, a YAML being edited and a message of the cluster before go
  const { target, currentCluster, tabs, access } = useDrawerTabs()
  if (!target) return null
  return (
    <Suspense fallback={null}>
      <ResourceDetailDrawer key={currentCluster} tabs={tabs} access={access} />
    </Suspense>
  )
}

/** The same details inside a Dock window: the Dock gives it the window's target and frame. */
export function DockDetail() {
  const { tabs, access } = useDrawerTabs()
  return (
    <Suspense fallback={null}>
      <ResourceDetailDrawer tabs={tabs} access={access} />
    </Suspense>
  )
}
