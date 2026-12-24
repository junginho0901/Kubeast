import { createContext, useContext } from 'react'

/** The z-index of the window or drawer a part is drawn in; null on the page. Each of them provides its own. */
export const LayerContext = createContext<number | null>(null)

/** Where a menu opened from `from` is drawn: the window that holds it, else the page. */
export function menuHost(from: Element | null | undefined): Element {
  return from?.closest?.('[role="dialog"], [role="alertdialog"]') ?? document.body
}

/** Whether a scroll moves an open row menu's button, and so the place the menu was put at: a scroll of the page or of a box
 * that holds the button. A scroll elsewhere (the sidebar keeping the page's entry in view while the page opens) does not.
 * A button no longer on the page (drawn again since) holds no place, so any scroll counts. */
export function scrollMovesButton(target: EventTarget | null, button: Node | null): boolean {
  if (button?.isConnected === false) return true
  if (!button || !target || !('contains' in target) || typeof target.contains !== 'function') return false
  return (target as Node).contains(button)
}

/** The z-index of a menu drawn on the page (a portal): above the window or drawer that holds what opened it. */
export function useMenuLayer(): number {
  const layer = useContext(LayerContext)
  return layer === null ? 50 : layer + 1
}
