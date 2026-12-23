import type { RowLink } from './dataLinks'
import type { ValueItems } from './valueItems'

// The data link a click on a point of a time series or a row of a table follows with no menu: the one the panel marked
// `oneClick`, and only while it is among the links the value menu draws (the same address, module and grant rules as
// the menu's own). With none, the click opens the menu as before.

/** The kinds whose click on a point, row, bar, span, cell or slice follows a link marked one click (the editor offers the switch for these only). */
export const ONE_CLICK_KINDS: readonly string[] = [
  'timeseries', 'table', 'barchart', 'piechart', 'state-timeline', 'status-history', 'trend', 'xychart', 'candlestick', 'heatmap', 'histogram', 'geomap', 'canvas',
]

/** The one-click link of a value's items, or null when the panel marked none or the menu would not draw it. */
export function oneClickOf(items: ValueItems): RowLink | null {
  return items.links.find((l) => l.oneClick) ?? null
}

/** Goes where a link leads, as the menu's item and a stat tile do: an outside address and a link marked "new tab" in a new tab, a path of this console in the same tab through the router. */
export function followRowLink(link: RowLink, navigate: (path: string) => void): void {
  const { target, newTab } = link
  if (target.kind === 'external') window.open(target.href, '_blank', 'noopener,noreferrer')
  else if (newTab) window.open(target.path, '_blank', 'noopener,noreferrer')
  else navigate(target.path)
}

/** How long a row click waits for a second click of a double click before it follows its link. */
export const ONE_CLICK_WAIT_MS = 250

/**
 * What a click on a one-click row does in time: the link is followed once the wait has passed with no second click and no
 * text selected, so a double click on a word (which selects it) goes nowhere. A second click (`detail` 2 or more, or any
 * click that does not follow) cancels the one waiting. `cancel` is for when the row goes away.
 */
export function rowFollowGate(wait: number = ONE_CLICK_WAIT_MS) {
  let timer: ReturnType<typeof setTimeout> | null = null
  const cancel = () => { if (timer !== null) { clearTimeout(timer); timer = null } }
  const click = (e: { detail?: number }, follows: boolean, go: () => void) => {
    cancel()
    if ((e.detail ?? 1) >= 2 || !follows) return
    timer = setTimeout(() => { timer = null; if (selectedText() === '') go() }, wait)
  }
  return { click, cancel }
}

const selectedText = () => (typeof window === 'undefined' ? '' : window.getSelection?.()?.toString() ?? '')

/** Whether a click on a row follows its link: it landed inside the row in the page (a menu drawn in a portal is under the row in React's tree, not in the page's), on no control of its own, and ended no selection of text (a drag or a double click on a word). */
export function rowClickFollows(e: { currentTarget: { contains(n: Node | null): boolean }; target: unknown }): boolean {
  if (!e.currentTarget.contains(e.target as Node)) return false
  if (clickedOwnControl(e.target)) return false
  return selectedText() === ''
}

/** Whether a click landed on something that does its own work (a chip, a variable cell, a button, a link, a field), which a row's click leaves alone. */
export function clickedOwnControl(target: unknown): boolean {
  const el = target as { closest?: (selector: string) => unknown } | null
  return !!el?.closest?.('button, a, input, select, textarea, label, [role="menuitem"], [role="button"]')
}
