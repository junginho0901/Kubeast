import { useSyncExternalStore } from 'react'
import { keepTabIn } from '@/utils/focusables'

// The sidebar folds under this width (CSS px): the menu is a window over the page opened from a bar's button, so a
// screen keeps the whole width (WCAG 2.2 SC 1.4.10 Reflow). From the width up it is the fixed 16 rem bar. The query is
// the range form (Media Queries 4), so 1023.99 px is narrow and 1024 px is not.
export const SIDEBAR_BREAKPOINT_PX = 1024
export const NARROW_QUERY = `(width < ${SIDEBAR_BREAKPOINT_PX}px)`

export const SIDEBAR_ID = 'app-sidebar'

type MediaList = { matches: boolean; addEventListener(type: 'change', fn: () => void): void; removeEventListener(type: 'change', fn: () => void): void }

// made once: a snapshot read on every render asks the browser for the same list
let narrowList: MediaList | null = null

function query(): MediaList | null {
  if (narrowList) return narrowList
  try {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') narrowList = window.matchMedia(NARROW_QUERY)
  } catch {
    narrowList = null
  }
  return narrowList
}

/** For tests: forget the list made for the first read, so the next read asks `window.matchMedia` again. */
export function forgetNarrowQueryForTests(): void {
  narrowList = null
}

function subscribe(onChange: () => void): () => void {
  const list = query()
  list?.addEventListener('change', onChange)
  return () => list?.removeEventListener('change', onChange)
}

/** The window is narrower than the sidebar's breakpoint (never while the page is drawn on a server). */
export function useNarrowScreen(): boolean {
  return useSyncExternalStore(subscribe, () => query()?.matches ?? false, () => false)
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

/** The two lengths the rest of the page reads: the bar above the page and the sidebar beside it (0 where there is none). */
export function layoutLengths(narrow: boolean, kiosk: boolean): { bar: string; sidebar: string } {
  return { bar: narrow && !kiosk ? BAR_HEIGHT : '0px', sidebar: narrow || kiosk ? '0px' : SIDEBAR_WIDTH }
}
