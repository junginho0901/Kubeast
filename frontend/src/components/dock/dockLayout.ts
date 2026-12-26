// The two sizes a person may set, kept in this browser; the windows themselves are not kept.

export interface DockSizes {
  dockHeight: number
  splitWidth: number
}

export const LAYOUT_KEY = 'kubeast.dock.layout'
export const DEFAULTS: DockSizes = { dockHeight: 320, splitWidth: 480 }
export const DOCK_MIN = 160
export const SPLIT_MIN = 360
// what the page beside a Split keeps
const PAGE_MIN = 640
// an arrow key on a resize handle
export const RESIZE_STEP = 16

export function readDockSizes(): DockSizes {
  try {
    const kept = JSON.parse(window.localStorage.getItem(LAYOUT_KEY) ?? '') as Partial<DockSizes> | null
    const size = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback)
    return { dockHeight: size(kept?.dockHeight, DEFAULTS.dockHeight), splitWidth: size(kept?.splitWidth, DEFAULTS.splitWidth) }
  } catch {
    return DEFAULTS
  }
}

export function saveDockSizes(sizes: DockSizes): void {
  try {
    window.localStorage.setItem(LAYOUT_KEY, JSON.stringify(sizes))
  } catch {
    // storage off: the sizes last as long as the page
  }
}

/** The highest the Dock goes: three quarters of the screen. */
export const dockMax = (screenHeight: number) => (screenHeight > 0 ? Math.floor(screenHeight * 0.75) : DEFAULTS.dockHeight)

export const dockHeight = (kept: number, screenHeight: number) => Math.min(Math.max(kept, DOCK_MIN), dockMax(screenHeight))

/** The widest the Split goes beside a sidebar of `left`; under SPLIT_MIN there is no Split. */
export const splitMax = (screenWidth: number, left: number) => Math.max(0, Math.min(Math.floor(screenWidth * 0.75), Math.floor(screenWidth - left - PAGE_MIN)))

export const splitWidth = (kept: number, max: number): number | null => (max < SPLIT_MIN ? null : Math.min(Math.max(kept, SPLIT_MIN), max))
