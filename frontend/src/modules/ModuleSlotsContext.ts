import { createContext, useContext } from 'react'
import type { AlertTab } from '@/modules/contract'

// What the modules on put in screens that load after the first one: the shell (Layout) reads the registry and hands
// the answer down, so a screen loaded on demand never imports the registry (and the console module's menus behind it).
export type ModuleSlots = { routes: readonly string[]; alertTabs: readonly AlertTab[] }

const NONE: ModuleSlots = { routes: [], alertTabs: [] }

export const ModuleSlotsContext = createContext<ModuleSlots>(NONE)

export function useModuleSlots(): ModuleSlots {
  return useContext(ModuleSlotsContext)
}
