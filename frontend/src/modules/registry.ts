import type { AlertTab, DrawerTab, MenuGroup, MenuSwitch, ModuleContract, ModuleRedirect, ModuleRoute } from '@/modules/contract'
import { consoleModule } from '@/modules/console/contract'
import { movedAddress } from '@/utils/movedScreens'

// The modules the screens know, each by its contract. dashboards, deploy and ci have no screens and no contract here.
export const MODULES: readonly ModuleContract[] = [consoleModule]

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

// The alert window's tabs, those of the modules on, by their order. None is registered yet, so the window draws none.
export function alertTabs(modules: readonly ModuleContract[] = enabledModules()): AlertTab[] {
  return modules.flatMap((m) => m.alertTabs ?? []).sort((a, b) => a.order - b.order)
}

// Where an old address sends the browser, from its parts, its query and its hash.
export function redirectAddress(redirect: ModuleRedirect, params: Readonly<Record<string, string | undefined>>, search: string, hash: string): string {
  const to = typeof redirect.to === 'function' ? redirect.to(params) : redirect.to
  return redirect.keepQuery ? movedAddress(to, search, hash) : to
}
