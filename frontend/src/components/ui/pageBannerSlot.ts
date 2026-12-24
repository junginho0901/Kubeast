import { createContext } from 'react'

// Layout's full-width place above the page's margin; null (no Layout) draws a banner where it is written
export const PageBannerSlot = createContext<HTMLElement | null>(null)
