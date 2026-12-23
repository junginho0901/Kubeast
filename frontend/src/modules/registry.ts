import type { AIUsagePanel, ModuleGoTo, AlertPanel, AlertScreenTab, AlertTab, ChatChartAction, DrawerTab, MenuGroup, MenuSwitch, ModuleContract, ModuleOverlay, ModuleRedirect, ModuleRoute } from '@/modules/contract'
import { consoleModule } from '@/modules/console/contract'
import { dashboardsModule } from '@/modules/dashboards/contract'
import { movedAddress } from '@/utils/movedScreens'

// The modules the screens know, each by its contract. deploy and ci have no screens and no contract here.
export const MODULES: readonly ModuleContract[] = [consoleModule, dashboardsModule]

// The modules on: console always, another while its chart value is on (modules.<name>.enabled), which /cluster/features
// names (useModulesOn). Until that answer is in, none but console.
export function enabledModules(modules: readonly ModuleContract[] = MODULES, on: readonly string[] = []): ModuleContract[] {
  return modules.filter((m) => m.alwaysOn || on.includes(m.name))
}

// The menu groups of the modules on, by their order, each with the entries whose switch is on, by theirs.
export function menuGroups(on: Record<MenuSwitch, boolean>, modules: readonly ModuleContract[] = enabledModules()): MenuGroup[] {
  return modules
    .flatMap((m) => m.menus)
    .sort((a, b) => a.order - b.order)
    .map((group) => ({ ...group, items: group.items.filter((item) => !item.when || on[item.when]).sort((a, b) => a.order - b.order) }))
}

// The addresses of the modules on, each with the page it opens: a module that is not on has none, so the browser never
// asks for its pages.
export function moduleRoutes(modules: readonly ModuleContract[] = enabledModules()): ModuleRoute[] {
  return modules.flatMap((m) => m.routes)
}

// The old addresses of the modules on.
export function moduleRedirects(modules: readonly ModuleContract[] = enabledModules()): ModuleRedirect[] {
  return modules.flatMap((m) => m.redirects ?? [])
}

// The resource drawer's tabs, those of the modules on, by their order.
export function drawerTabs(modules: readonly ModuleContract[] = enabledModules()): DrawerTab[] {
  return modules.flatMap((m) => m.drawerTabs ?? []).sort((a, b) => a.order - b.order)
}

// The actions under a chat answer's graph, those of the modules on, by their order.
export function chatChartActions(modules: readonly ModuleContract[] = enabledModules()): ChatChartAction[] {
  return modules.flatMap((m) => m.chatChartActions ?? []).sort((a, b) => a.order - b.order)
}

// The windows over every screen, those of the modules on, by their order.
export function moduleOverlays(modules: readonly ModuleContract[] = enabledModules()): ModuleOverlay[] {
  return modules.flatMap((m) => m.overlays ?? []).sort((a, b) => a.order - b.order)
}

// The alert window's tabs, those of the modules on, by their order. None is registered yet, so the window draws none.
export function alertTabs(modules: readonly ModuleContract[] = enabledModules()): AlertTab[] {
  return modules.flatMap((m) => m.alertTabs ?? []).sort((a, b) => a.order - b.order)
}

// The tabs of the Alerts screen beside Incidents and Silences, those of the modules on, by their order.
export function alertScreenTabs(modules: readonly ModuleContract[] = enabledModules()): AlertScreenTab[] {
  return modules.flatMap((m) => m.alertScreenTabs ?? []).sort((a, b) => a.order - b.order)
}

// The panels the alert window draws in its Details, those of the modules on, by their order.
export function alertPanels(modules: readonly ModuleContract[] = enabledModules()): AlertPanel[] {
  return modules.flatMap((m) => m.alertPanels ?? []).sort((a, b) => a.order - b.order)
}

// The panels under Admin > AI usage's table, those of the modules on, by their order.
export function aiUsagePanels(modules: readonly ModuleContract[] = enabledModules()): AIUsagePanel[] {
  return modules.flatMap((m) => m.aiUsagePanels ?? []).sort((a, b) => a.order - b.order)
}

// The groups the Go to window lists from the modules on, each with the module's name for its read key.
export function goToSources(modules: readonly ModuleContract[] = enabledModules()): (ModuleGoTo & { module: string })[] {
  return modules.flatMap((m) => (m.goTo ? [{ ...m.goTo, module: m.name }] : []))
}

// Where an old address sends the browser, from its parts, its query and its hash.
export function redirectAddress(redirect: ModuleRedirect, params: Readonly<Record<string, string | undefined>>, search: string, hash: string): string {
  const to = typeof redirect.to === 'function' ? redirect.to(params) : redirect.to
  return redirect.keepQuery ? movedAddress(to, search, hash) : to
}
