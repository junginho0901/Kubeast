/** An option picked: the value the field already has is no change (as in a native select, whose `change` does not fire), so `onChange` is not called. */
export function pickOption(current: string, picked: string, onChange: (value: string) => void): void {
  if (picked !== current) onChange(picked)
}

/** Where a list's scroll box must stand to show `item` whole, moving as little as it can; the page itself is left alone. */
export function scrollTopToShow(box: { scrollTop: number; clientHeight: number }, item: { offsetTop: number; offsetHeight: number }): number {
  const bottom = item.offsetTop + item.offsetHeight
  if (item.offsetTop < box.scrollTop) return item.offsetTop
  if (bottom > box.scrollTop + box.clientHeight) return bottom - box.clientHeight
  return box.scrollTop
}

/** Room a list keeps from the edge of what clips it (the screen, or a scroll box of a window). */
export const LIST_EDGE_GAP = 8
/** A list's own height limit (`max-h-[260px]`), and the least a squeezed list is given before it scrolls. */
export const LIST_MAX_HEIGHT = 260
export const LIST_MIN_HEIGHT = 96

/**
 * Which side an opened list takes when the field is set to `auto`: below, unless the room below cannot hold it and the
 * room above can (a flip never goes where the list would be cut at the top). When neither side holds it, the side with
 * more room, and `maxHeight` says how tall the list may be there before it scrolls. Rects are in screen coordinates:
 * `clip` is the nearest scroll box of the field (or the screen) cut to the screen.
 */
export function placeList(trigger: { top: number; bottom: number }, clip: { top: number; bottom: number }, listHeight: number, minHeight = LIST_MIN_HEIGHT): { side: 'down' | 'up'; maxHeight: number | null } {
  const need = Math.min(listHeight, LIST_MAX_HEIGHT)
  const below = clip.bottom - trigger.bottom - LIST_EDGE_GAP
  const above = trigger.top - clip.top - LIST_EDGE_GAP
  if (below >= need) return { side: 'down', maxHeight: null }
  if (above >= need) return { side: 'up', maxHeight: null }
  const side = above > below ? 'up' : 'down'
  return { side, maxHeight: Math.max(minHeight, Math.floor(Math.max(above, below))) }
}

/** The nearest ancestor that scrolls (a window's scroll box) or the screen, as the rect that clips a list, cut to the screen. */
export function clipOf(el: HTMLElement | null, screen: { height: number }): { top: number; bottom: number } {
  let top = 0
  let bottom = screen.height
  for (let at = el?.parentElement ?? null; at; at = at.parentElement) {
    const overflow = getComputedStyle(at).overflowY
    if (overflow === 'auto' || overflow === 'scroll' || overflow === 'hidden') {
      const r = at.getBoundingClientRect()
      top = Math.max(top, r.top)
      bottom = Math.min(bottom, r.bottom)
    }
  }
  return { top, bottom }
}

/** Moves the focus to an option and shows it: the scroll boxes around it (the list, a window, the page) move as little as they must, so an option below the screen is not left out of sight. */
export function showOption(button: { focus(o?: { preventScroll?: boolean }): void; scrollIntoView?: (o: { block: 'nearest' }) => void }): void {
  button.focus({ preventScroll: true })
  button.scrollIntoView?.({ block: 'nearest' })
}

/** The option the focus moves to for a key in the open list (`at` = the one focused now, -1 for none), -1 for a key that moves nothing. */
export function nextOptionIndex(key: string, at: number, count: number): number {
  if (count === 0) return -1
  if (key === 'ArrowDown') return at < 0 ? 0 : Math.min(at + 1, count - 1)
  if (key === 'ArrowUp') return at < 0 ? count - 1 : Math.max(at - 1, 0)
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  return -1
}
