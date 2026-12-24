import { createContext } from 'react'

/** What a MenuItem calls before its own action: closes the menu, giving the focus back to its button. */
export const MenuContext = createContext<(restoreFocus?: boolean) => void>(() => {})
