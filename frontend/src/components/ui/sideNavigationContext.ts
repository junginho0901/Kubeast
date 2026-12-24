import { createContext, useContext } from 'react'

export interface SideNavigationState {
  // icons only
  collapsed: boolean
  // false where the menu is a window over the page
  canToggle: boolean
  toggle: () => void
}

export const SideNavigationContext = createContext<SideNavigationState>({ collapsed: false, canToggle: false, toggle: () => {} })

export const useSideNavigation = () => useContext(SideNavigationContext)
