// Which rows of a long list to draw. A list of rows of one height draws only the rows near the viewport (a window);
// a list whose rows wrap (their heights differ) is cut into pages instead. Both only choose what to draw of the lines
// already held: nothing is read, and a page is as many lines as the page size.

export const ROW_HEIGHT = 20
export const OVERSCAN = 8
// a list this long or shorter is drawn whole
export const WINDOW_AFTER = 120
export const PAGE_SIZE = 100

export interface RowWindow {
  start: number
  end: number
  // the space above and below the drawn rows, in px, that keeps the scroll bar and positions true
  before: number
  after: number
}

/** The rows [start, end) to draw for a viewport scrolled to `top` and `height` tall, `overscan` more either side. */
export function windowOf(total: number, top: number, height: number, rowHeight: number = ROW_HEIGHT, overscan: number = OVERSCAN): RowWindow {
  if (total <= WINDOW_AFTER || rowHeight <= 0) return { start: 0, end: total, before: 0, after: 0 }
  const at = Math.min(Math.max(0, top), (total - 1) * rowHeight)
  const first = Math.max(0, Math.floor(at / rowHeight) - overscan)
  const last = Math.min(total, Math.ceil((at + Math.max(0, height)) / rowHeight) + overscan)
  const end = Math.max(first, last)
  return { start: first, end, before: first * rowHeight, after: (total - end) * rowHeight }
}

/** The scroll position that puts row `index` at the top of a viewport of `height` (a little of the row before shows). */
export const topOf = (index: number, rowHeight: number = ROW_HEIGHT): number => Math.max(0, index * rowHeight - rowHeight)

/** The first row to keep in view when `index` is chosen: the window must hold it. */
export function revealed(w: RowWindow, index: number): boolean {
  return index >= w.start && index < w.end
}

/** Rows of page `page` (0-based) of `size`, the page held to the pages there are. */
export function pageOf<T>(rows: readonly T[], page: number, size: number = PAGE_SIZE): { shown: T[]; offset: number; page: number; pages: number } {
  const pages = Math.max(1, Math.ceil(rows.length / size))
  const p = Math.max(0, Math.min(page, pages - 1))
  return { shown: rows.slice(p * size, (p + 1) * size), offset: p * size, page: p, pages }
}
