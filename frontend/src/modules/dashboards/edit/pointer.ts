// A pointer drag on the editor's grid: how far the pointer went in cells, and where that puts the panel it holds —
// its top-left corner for a move, its bottom-right corner for a resize. The grid's cells are its width in 24 columns
// with the gaps between them, and rows of 30 px with the same gap.

import { GRID_COLUMNS, GRID_GAP_PIXELS, ROW_PIXELS } from '../model'
import type { Rect } from './layoutEdit'

export const GAP_PIXELS = GRID_GAP_PIXELS

export interface GridMetrics {
  // one column and the gap after it, one row and the gap under it
  colPx: number
  rowPx: number
}

/** The cell sizes of a grid this wide. */
export function gridMetrics(widthPx: number): GridMetrics {
  return { colPx: (widthPx + GAP_PIXELS) / GRID_COLUMNS, rowPx: ROW_PIXELS + GAP_PIXELS }
}

/** The pointer's way from where it went down, in whole cells. */
export function cellDelta(dxPx: number, dyPx: number, m: GridMetrics): { dx: number; dy: number } {
  const cells = (px: number, size: number) => (size > 0 ? Math.round(px / size) : 0) || 0
  return { dx: cells(dxPx, m.colPx), dy: cells(dyPx, m.rowPx) }
}

/** Where a drag that started on `start` asks the panel to go. */
export function dragTarget(start: Rect, mode: 'move' | 'resize', d: { dx: number; dy: number }): Rect {
  if (mode === 'move') return { ...start, x: start.x + d.dx, y: start.y + d.dy }
  return { ...start, w: Math.max(1, Math.min(start.w + d.dx, GRID_COLUMNS - start.x)), h: Math.max(1, start.h + d.dy) }
}
