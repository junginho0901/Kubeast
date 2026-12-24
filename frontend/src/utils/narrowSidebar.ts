import { useSyncExternalStore } from 'react'
import { keepTabIn } from '@/utils/focusables'

// Three shapes (CSS px): from 1280 up the 16 rem bar, from 768 an icon rail, under that a window over the page opened
// from a bar's button, so a screen keeps the whole width (WCAG 2.2 SC 1.4.10 Reflow). The queries are the range form
// (Media Queries 4), so 767.99 px is narrow and 768 px is not. A person's own choice of bar or rail wins over the width.
export const SIDEBAR_BREAKPOINT_PX = 768
export const EXPANDED_BREAKPOINT_PX = 1280
export const NARROW_QUERY = `(width < ${SIDEBAR_BREAKPOINT_PX}px)`
export const RAIL_QUERY = `(width < ${EXPANDED_BREAKPOINT_PX}px)`

export const SIDEBAR_ID = 'app-sidebar'
export const SIDEBAR_CHOICE_KEY = 'kubeast.sidebar'

export type SidebarChoice = 'expanded' | 'collapsed'

export function readSidebarChoice(): SidebarChoice | null {
  try {
    const v = window.localStorage.getItem(SIDEBAR_CHOICE_KEY)
    return v === 'expanded' || v === 'collapsed' ? v : null
  } catch {
    return null
  }
}

export function saveSidebarChoice(choice: SidebarChoice): void {
  try {
    window.localStorage.setItem(SIDEBAR_CHOICE_KEY, choice)
  } catch {
    // storage off: the choice lasts as long as the page
  }
}

type MediaList = { matches: boolean; addEventListener(type: 'change', fn: () => void): void; removeEventListener(type: 'change', fn: () => void): void }

// made once each: a snapshot read on every render asks the browser for the same list
const lists = new Map<string, MediaList>()

function query(text: string): MediaList | null {
  const made = lists.get(text)
  if (made) return made
  try {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      const list = window.matchMedia(text)
      lists.set(text, list)
      return list
    }
  } catch {
    return null
  }
  return null
}

/** For tests: forget the lists made for the first read, so the next read asks `window.matchMedia` again. */
export function forgetNarrowQueryForTests(): void {
  lists.clear()
}

const subscribeTo = (text: string) => (onChange: () => void): (() => void) => {
  const list = query(text)
  list?.addEventListener('change', onChange)
  return () => list?.removeEventListener('change', onChange)
}
const subscribeNarrow = subscribeTo(NARROW_QUERY)
const subscribeRail = subscribeTo(RAIL_QUERY)

/** The window is narrower than the sidebar's breakpoint (never while the page is drawn on a server). */
export function useNarrowScreen(): boolean {
  return useSyncExternalStore(subscribeNarrow, () => query(NARROW_QUERY)?.matches ?? false, () => false)
}

/** The window has no room for the full bar by default. */
export function useRailScreen(): boolean {
  return useSyncExternalStore(subscribeRail, () => query(RAIL_QUERY)?.matches ?? false, () => false)
}

// Whether the menu window is open, for what sits outside the page it covers: the floating chat's shortcut is off and the
// layers beside the page are inert while it is (the same kind of flag as `modalOpen` of the modal stack).
let windowOpen = false
const listeners = new Set<() => void>()

export function setMenuWindowOpen(open: boolean): void {
  if (windowOpen === open) return
  windowOpen = open
  for (const fn of listeners) fn()
}

export function menuWindowOpen(): boolean {
  return windowOpen
}

export function useMenuWindowOpen(): boolean {
  return useSyncExternalStore((fn) => { listeners.add(fn); return () => { listeners.delete(fn) } }, () => windowOpen, () => false)
}

type KeyEvent = Pick<KeyboardEvent, 'key' | 'isComposing' | 'shiftKey' | 'defaultPrevented' | 'preventDefault' | 'stopPropagation'>

/**
 * The keys of the open menu, heard after the lists inside it (the listener is on the bubble phase; a cluster list's
 * Escape, which is heard first and goes no further, never gets here): Escape closes it and goes no further, so a window
 * or drawer under it stays; Tab stays inside it (W3C APG Dialog (Modal)).
 */
export function menuKeyDown(e: KeyEvent, panel: HTMLElement | null, active: Element | null, close: () => void): void {
  if (e.defaultPrevented) return
  if (e.key === 'Escape' && !e.isComposing) {
    e.stopPropagation()
    close()
    return
  }
  if (e.key === 'Tab' && panel) keepTabIn(panel, e, active)
}

type Press = { target: EventTarget | null; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean; button?: number }

/** A plain press on a link inside the menu, which goes to a page, closes it; a press that opens a new tab or window does not. */
export function pressClosesMenu(e: Press): boolean {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || (e.button ?? 0) !== 0) return false
  const el = e.target as { closest?: (selector: string) => unknown } | null
  return typeof el?.closest === 'function' && !!el.closest('a[href], [data-testid^="cluster-option-"]')
}

/** The entry of the page on screen is brought into view in the menu's scrolling list, as it opens. */
export function showCurrentItem(panel: Pick<HTMLElement, 'querySelector'> | null): void {
  if (!panel || typeof panel.querySelector !== 'function') return
  panel.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' })
}

const BAR_HEIGHT = '3.5rem'
const SIDEBAR_WIDTH = '16rem'
// SEED's collapsed side navigation (56 px) at 0.9
const RAIL_WIDTH = '3.15rem'

/** The two lengths the rest of the page reads: the bar above the page and the sidebar beside it (0 where there is none). */
export function layoutLengths(narrow: boolean, kiosk: boolean, collapsed = false): { bar: string; sidebar: string } {
  return { bar: narrow && !kiosk ? BAR_HEIGHT : '0px', sidebar: narrow || kiosk ? '0px' : collapsed ? RAIL_WIDTH : SIDEBAR_WIDTH }
}
