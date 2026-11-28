import type { MenuGroup, MenuSwitch, ModuleContract, ModuleRoute } from '@/modules/contract'
import { consoleModule } from '@/modules/console/contract'

// The modules the screens know, each by its contract. dashboards, deploy and ci have no screens and no contract here.
export const MODULES: readonly ModuleContract[] = [consoleModule]

// The modules on: console always. Another follows its chart value, which the chart does not have (modules.*), so it
// stays off with all its menus.
export function enabledModules(modules: readonly ModuleContract[] = MODULES): ModuleContract[] {
  return modules.filter((m) => m.alwaysOn)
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
