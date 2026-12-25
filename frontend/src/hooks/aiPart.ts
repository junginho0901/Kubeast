import { createContext } from 'react'

/** True inside a Dock window: what it registers is a part of the page, never the window on top. */
export const AsPartContext = createContext(false)
