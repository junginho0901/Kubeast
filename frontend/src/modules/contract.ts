import type { ComponentType, LazyExoticComponent } from 'react'

// What a module writes about itself, one file per module (docs/core-and-modules.md, "To be decided"): the fields
// follow that page; the screens read the menus, the routes and the drawer tabs so far.

// The switches of the console the menus follow, worked out by the layout from /cluster/features, the configs and the
// person's access.
export type MenuSwitch = 'ai' | 'alerts' | 'cost' | 'policyReports' | 'investigations' | 'hygiene' | 'accessRequests' | 'accessReview' | 'networkPath'

export type MenuItem = {
  // the catalog key of the name, and the English text when the catalog may not hold it
  label: string
  defaultLabel?: string
  href: string
  icon?: ComponentType<{ className?: string }>
  exact?: boolean
  match?: (pathname: string, search: string) => boolean
  // a Beta label after the name
  beta?: boolean
  testId?: string
  // shown without the group's menu key: the person holds a key of this entry's own
  ownKey?: boolean
  // shown only while this switch is on
  when?: MenuSwitch
  // a count after the name
  badge?: 'pendingAccessRequests'
  // the place among the group's entries, smallest first
  order: number
}

export type MenuGroup = {
  id: string
  label: string
  // the place among the groups, smallest first
  order: number
  // the one menu key that opens the group
  requiredPermission?: string
  // the admin pages: each entry asks its own key (utils/adminAccess)
  adminOnly?: boolean
  beta?: boolean
  items: MenuItem[]
}

// An address of a module's screen under the layout, which App.tsx serves inside the guards it names.
export type ModuleRoute = {
  // the address without its leading slash; '' is the first page (the index route)
  path: string
  // the page, loaded on demand: a chunk of its own, fetched on the first visit
  page: LazyExoticComponent<ComponentType>
  // an admin page: RequireAdmin asks the keys utils/adminAccess gives its address
  admin?: boolean
  // open while the chart's ai.enabled is on, a notice in its place otherwise (AIGate)
  ai?: boolean
  // open to the person it answers yes for; anyone else goes to the first page
  allows?: (access: RouteAccess) => boolean
}

// An old address of a module's screen, kept so a bookmark or a link in a message still opens it: the browser goes on
// to the screen's address now.
export type ModuleRedirect = {
  // the old address under the layout, without its leading slash
  path: string
  // the address now, or how it follows from the old address's parts (:namespace)
  to: string | ((params: Readonly<Record<string, string | undefined>>) => string)
  // the old address's query and hash go along (utils/movedScreens)
  keepQuery?: boolean
}

// A tab of the resource drawer, in the row above the drawer's content.
export type DrawerTab = {
  id: string
  // the catalog key of the name, with its English text; a name the same in every language (YAML) has no key
  label?: string
  defaultLabel: string
  icon: ComponentType<{ className?: string }>
  // the place among the tabs, smallest first
  order: number
}

// What the alert window hands the panel of a module's tab: the alert as the window read it.
export type AlertTabProps = {
  alert: { id: string; cluster: string; namespace: string; alertname: string; labels: Record<string, string>; starts_at: string; resolved_at: string | null }
}

// A tab of the alert window, in a row above its content. No module on registers one, so the window draws no row.
export type AlertTab = {
  id: string
  label?: string
  defaultLabel: string
  // the place among the tabs, smallest first
  order: number
  // the tab's content, loaded when the tab is first opened
  panel: LazyExoticComponent<ComponentType<AlertTabProps>>
}

// What a route's own check reads of the person: their keys on the selected cluster, and the namespaces a grant limits
// them to there (usePermission).
export type RouteAccess = {
  has: (perm: string) => boolean
  clusterNamespaces: string[] | null
}

export type ModuleStage = 'alpha' | 'beta' | 'stable'

export type ModuleContract = {
  // the module's name: its folder, its chart value key, its table prefix
  name: string
  stage: ModuleStage
  // console is always on; another module follows its chart value
  alwaysOn?: boolean
  enabledByDefault: boolean
  dependsOn?: string[]
  menus: MenuGroup[]
  routes: ModuleRoute[]
  redirects?: ModuleRedirect[]
  drawerTabs?: DrawerTab[]
  alertTabs?: AlertTab[]
}
