import type { ComponentType, LazyExoticComponent } from 'react'
import type { ChatChartQuery } from '@/utils/chatChart'
import type { ObsSources } from '@/utils/obsSources'

// What a module writes about itself, one file per module (docs/core-and-modules.md, "To be decided"): the fields
// follow that page; the screens read the menus, the routes, the drawer tabs and the chat graphs' actions so far.

// The switches of the console the menus follow, worked out by the layout from /cluster/features, the configs and the
// person's access.
// The obs* ones follow the cluster's data sources (utils/obsSources): any readable source, or one signal's store.
export type MenuSwitch =
  | 'ai'
  | 'alerts'
  // the person has two clusters or more
  | 'fleet'
  | 'cost'
  | 'policyReports'
  | 'investigations'
  | 'hygiene'
  | 'accessRequests'
  | 'accessReview'
  | 'networkPath'
  | 'obsAny'
  | 'obsMetrics'
  | 'obsLogs'
  | 'obsTraces'
  | 'obsProfiles'
  // the call graph is on and a metrics store reads it (the Service map line)
  | 'obsCalls'
  // a store is there and the person's grant holds no namespace limit (the Coverage line, as the screen's own `limited` rule)
  | 'obsCoverage'
  // the person may list clusters (admin.clusters.list), where each cluster's stores are kept (the Data sources line)
  | 'obsStores'
  // the same with chart alerting.mode b: the line is in the Admin group and leads to Admin → Data sources, in place of obsStores
  | 'alertTargets'

// What a menu entry's `below` slot is given: whether the entry's group is the one open in the sidebar.
export type MenuBelowProps = { open: boolean }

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
  // lines drawn under this entry, in a chunk of their own that reads nothing while the group is closed
  below?: LazyExoticComponent<ComponentType<MenuBelowProps>>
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

// What a drawer tab's `when` is asked of the cluster the drawer is on: its data sources and the person's keys there. The
// shell works these out once (LazyResourceDetailDrawer), reading the sources only while a drawer is open and some tab asks.
export type DrawerTabAccess = {
  obs: ObsSources
  can: (permission: string) => boolean
}

// What a drawer tab's `when` reads: the object the drawer is on, with the cluster's sources and the person's keys.
export type DrawerTabContext = DrawerTabAccess & {
  kind: string
  namespace?: string
}

// What a drawer tab's content is given: the object the drawer is on and what its row held of it.
export type DrawerTabProps = {
  kind: string
  name: string
  namespace?: string
  cluster: string
  rawJson?: Record<string, unknown>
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
  // the tab is in the row only where this says yes (a tab with none is in every drawer); unknown reads as no
  when?: (ctx: DrawerTabContext) => boolean
  // the tab's content, loaded when the tab is first opened (Info and YAML are drawn by the drawer itself)
  panel?: LazyExoticComponent<ComponentType<DrawerTabProps>>
}

// An action under a graph the AI drew in a chat answer from a query a tool ran (utils/chatChart chartQueryOf): drawn
// only for a graph whose query is known, and while the module is on.
export type ChatChartAction = {
  id: string
  // the place among the actions, smallest first
  order: number
  // the action, loaded on demand: a chunk of its own, fetched when a graph with a known query is first drawn; it gets
  // the query and the cluster the chat's conversation was started on (null while not known)
  action: LazyExoticComponent<ComponentType<{ query: ChatChartQuery; sessionCluster: string | null; captured?: ChatCaptured }>>
}

// A saved answer's graph or read as the conversation was reopened: the time the message was stored. Given only for a
// saved message of the person's own conversation (a streaming answer has none), so a module offers nothing that
// re-reads on the strength of a value that was never saved.
export type ChatCaptured = { at: string }

// A window a module draws over any screen of the layout while the module is on, as the resource drawer is drawn for
// ?detail= (the dashboards module's trace view for ?trace=): drawn only while `when` says the address asks for it, its
// code a chunk of its own fetched then.
export type ModuleOverlay = {
  id: string
  // the place among the overlays, smallest first
  order: number
  // whether the address (its query string, with its "?") asks for this window now
  when: (search: string) => boolean
  overlay: LazyExoticComponent<ComponentType>
}

// What the alert window hands the panel of a module's tab: the alert as the window read it.
export type AlertTabProps = {
  alert: { id: string; cluster: string; namespace: string; alertname: string; labels: Record<string, string>; starts_at: string; resolved_at: string | null }
}

// What the alert window hands the panel a module draws in its Details (not in a tab of its own): the alert as the
// window read it, with its status and annotations.
export type AlertPanelProps = {
  alert: AlertTabProps['alert'] & { status: string; annotations: Record<string, string> }
}

// A panel a module draws inside the alert window's Details, above the handling section, while the module is on.
// Drawn once the window has read the alert; its code is a chunk of its own, fetched then.
export type AlertPanel = {
  id: string
  // the place among the panels, smallest first
  order: number
  panel: LazyExoticComponent<ComponentType<AlertPanelProps>>
}

// What Admin > AI usage hands a panel a module draws under its table: the period it shows, as it asks it (RFC3339, from
// the first day's start to the day after the last).
export type AIUsagePanelProps = { since: string; until: string }

// A panel a module draws under the table of Admin > AI usage while the module is on, read once when the screen opens
// (no polling). Its code is a chunk of its own, fetched then.
export type AIUsagePanel = {
  id: string
  // the place among the panels, smallest first
  order: number
  panel: LazyExoticComponent<ComponentType<AIUsagePanelProps>>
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

// A tab of the Alerts screen itself (beside Incidents and Silences), not of the alert window. The panel is drawn, and its
// code fetched, only once the tab is pressed; nothing is read to decide whether the tab shows.
export type AlertScreenTab = {
  id: string
  // the catalog key of the name, and the English text when the catalog may not hold it
  label: string
  defaultLabel: string
  // the place among the tabs, smallest first
  order: number
  testId: string
  panel: LazyExoticComponent<ComponentType<Record<string, never>>>
}

// What a route's own check reads of the person: their keys on the selected cluster, and the namespaces a grant limits
// them to there (usePermission).
export type RouteAccess = {
  has: (perm: string) => boolean
  clusterNamespaces: string[] | null
}

export type ModuleStage = 'alpha' | 'beta' | 'stable'

// A line a module adds to the Go to window (Ctrl+K): it only goes to an address of the console.
export type ModuleGoToItem = { id: string; label: string; detail?: string; to: string }

// A group of lines a module adds to the Go to window while the module is on. `load` is asked once when the first letter
// is typed (the window keeps its answer 60 seconds), never while the window is closed; `permission` is the key that reads
// what it lists: a person without it sees no such group.
export type ModuleGoTo = {
  group: string
  permission?: string
  // The lines, or the lines with a note the window shows under them (the read was cut: the lines are not all there is)
  load: () => Promise<ModuleGoToItem[] | { items: ModuleGoToItem[]; note?: string }>
}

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
  chatChartActions?: ChatChartAction[]
  overlays?: ModuleOverlay[]
  alertTabs?: AlertTab[]
  alertScreenTabs?: AlertScreenTab[]
  alertPanels?: AlertPanel[]
  aiUsagePanels?: AIUsagePanel[]
  goTo?: ModuleGoTo
}
