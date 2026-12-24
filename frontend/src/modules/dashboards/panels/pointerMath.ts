// The arithmetic of the pointer and the wheel in the node graph, the geomap and the canvas, apart from any element, so the
// panels' handlers only pass what the event holds and the rules can be tested without a browser.

export const TIP_OFFSET = 12

/** Which way the wheel zooms: 'in' or 'out' for a press of Ctrl (or Cmd) with the wheel, null for a plain wheel, which scrolls the page. */
export function wheelZoomDir(e: { ctrlKey: boolean; metaKey: boolean; deltaY: number }): 'in' | 'out' | null {
  if (!e.ctrlKey && !e.metaKey) return null
  return e.deltaY < 0 ? 'in' : 'out'
}

/** Whether a press starts a drag of the picture: the main button, on an empty place (not on a box, a line, a marker or a button). */
export function startsDrag(e: { button: number }, onItem: boolean): boolean {
  return e.button === 0 && !onItem
}

/** The scroll position a drag leads to: the picture follows the pointer, so the scroll moves against it. */
export function dragScroll(start: { x: number; y: number; left: number; top: number }, now: { x: number; y: number }): { left: number; top: number } {
  return { left: start.left - (now.x - start.x), top: start.top - (now.y - start.y) }
}

/** Where a tooltip goes: a little below and right of the pointer, measured from the top left of the frame it sits in (a frame not measured counts as the page's). */
export function tipPlace(pointer: { clientX: number; clientY: number }, frame?: { left: number; top: number }): { left: number; top: number } {
  return { left: pointer.clientX - (frame?.left ?? 0) + TIP_OFFSET, top: pointer.clientY - (frame?.top ?? 0) + TIP_OFFSET }
}

/** The least gap a placed tooltip keeps from the edge of the window. */
export const TIP_EDGE = 5

/**
 * Where a tooltip sits in the window (`position: fixed`, both numbers measured from the window's top left): first up and to the right of the
 * pointer; past the window's right edge it goes to the pointer's left, past the top it goes below the pointer; if it still does not fit it is
 * pushed in until TIP_EDGE is kept (a box larger than the window starts at TIP_EDGE).
 */
export function placeTip(pointer: { x: number; y: number }, size: { width: number; height: number }, viewport: { width: number; height: number }): { left: number; top: number } {
  let left = pointer.x + TIP_OFFSET
  if (left + size.width + TIP_EDGE > viewport.width) left = pointer.x - TIP_OFFSET - size.width
  let top = pointer.y - TIP_OFFSET - size.height
  if (top < TIP_EDGE) top = pointer.y + TIP_OFFSET
  left = Math.max(TIP_EDGE, Math.min(left, viewport.width - size.width - TIP_EDGE))
  top = Math.max(TIP_EDGE, Math.min(top, viewport.height - size.height - TIP_EDGE))
  return { left, top }
}

/** Whether a point (window coordinates) is on screen: a pinned box whose graph has scrolled away is hidden, not held at the window's edge. */
export function anchorOnScreen(anchor: { x: number; y: number }, viewport: { width: number; height: number }): boolean {
  return anchor.x >= 0 && anchor.x <= viewport.width && anchor.y >= 0 && anchor.y <= viewport.height
}
