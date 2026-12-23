// Windowing and keyboard moves of a table panel. A table of up to this many rows on a page is drawn whole (find in page,
// copy and text selection see every row); a longer one draws only the rows in view.
export const VIRTUAL_MIN_ROWS = 200

export const virtualizeRows = (count: number): boolean => count > VIRTUAL_MIN_ROWS

// the height a row is guessed to have before it is measured: its cell padding (py-1, py-2, py-3), one line of text-xs and the border
const ROW_HEIGHT = { sm: 25, md: 33, lg: 41 } as const
export const estimateRowHeight = (cellHeight: keyof typeof ROW_HEIGHT): number => ROW_HEIGHT[cellHeight]

// How many opened nested rows lie above row `index` (`open` holds the shown indexes of the opened rows, ascending).
export function openBefore(open: readonly number[], index: number): number {
  let n = 0
  for (const at of open) { if (at < index) n++; else break }
  return n
}

// aria-rowindex of the row at `index` (0 based among the shown rows): the header row, when drawn, is row 1, and each opened nested row above is a row
export const ariaRowIndexAt = (index: number, hasHeader: boolean, open: readonly number[] = []): number => index + (hasHeader ? 2 : 1) + openBefore(open, index)

// aria-rowcount: the shown rows, the opened nested rows, the header and the footer's lines (a line a calculation, and the count of rows)
export const ariaRowCountOf = (count: number, hasHeader: boolean, footerLines: number, nestedOpen = 0): number => count + nestedOpen + (hasHeader ? 1 : 0) + footerLines

// The row a key moves to from row `at` of `count`: arrows by one, PageUp/PageDown by `step`, Home/End to the ends.
// null where the key is no move of ours or the row is already where it would go (nothing moves, so nothing is to be focused later).
export function nextRowOf(key: string, at: number, count: number, step: number): number | null {
  if (count <= 0) return null
  const last = count - 1
  const page = Math.max(1, Math.floor(step))
  const clamp = (n: number): number => Math.min(last, Math.max(0, n))
  let to: number
  switch (key) {
    case 'ArrowDown': to = clamp(at + 1); break
    case 'ArrowUp': to = clamp(at - 1); break
    case 'PageDown': to = clamp(at + page); break
    case 'PageUp': to = clamp(at - page); break
    case 'Home': to = 0; break
    case 'End': to = last; break
    default: return null
  }
  return to === at ? null : to
}

// PageUp/PageDown skip the rows in view less one, not the rows drawn past the edges of the view
export const pageStepOf = (firstInView: number, lastInView: number): number => Math.max(1, lastInView - firstInView)

// The row in the tab order: the active one, else the first drawn when the active one is scrolled out of the drawn rows.
export const tabStopOf = (active: number, drawn: readonly number[]): number => (drawn.length === 0 || drawn.includes(active) ? active : drawn[0])

// Reads of a row's value by key, made when first asked for and kept.
export function lazyByKey<R extends { key: string }, T>(rows: readonly R[], make: (row: R) => T): { get: (key: string) => T | undefined } {
  const byKey = new Map(rows.map((r) => [r.key, r]))
  const made = new Map<string, T>()
  return {
    get: (key) => {
      if (made.has(key)) return made.get(key)
      const row = byKey.get(key)
      if (!row) return undefined
      const value = make(row)
      made.set(key, value)
      return value
    },
  }
}
