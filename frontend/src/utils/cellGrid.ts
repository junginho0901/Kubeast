// The cells of a map of boxes (Cluster View's node map, a dashboard's host map): as large as fits about TARGET_HEIGHT for
// all the cells, never smaller than the fullest cell's dots need (a dot per item, per × per in a cell), so no item is left out.

export const GAP = 2
const MAX_CELL = 48
const MIN_CELL = 12
const TARGET_HEIGHT = 200

export interface Layout {
  cell: number
  cols: number
  per: number // dots per row inside a cell
  dot: number
  height: number
}

/** What a cell holds: only how many items (dots) it draws. */
export interface CellSize {
  counts: { total: number }
}

export function layoutMap(width: number, entries: CellSize[]): Layout {
  const n = Math.max(entries.length, 1)
  const maxPods = Math.max(1, ...entries.map((e) => e.counts.total))
  const per = Math.ceil(Math.sqrt(maxPods))
  const fit = Math.floor(Math.sqrt((width * TARGET_HEIGHT) / n)) - GAP
  const cell = Math.min(Math.max(fit, MIN_CELL, per + 4), Math.max(MAX_CELL, per + 4))
  const cols = Math.max(1, Math.floor((width + GAP) / (cell + GAP)))
  const rows = Math.ceil(n / cols)
  const dot = Math.max(1, Math.floor((cell - 4) / per))
  return { cell, cols, per, dot, height: rows * (cell + GAP) - GAP }
}
