import { ROW_PIXELS, type Panel } from './model'
import { pageFitsHeight } from './panels/tableLayout'

// A panel that fits its height to what it holds (the panel's "Fit height to content" choice, ext.autoHeight, off by default so a
// dashboard looks as it was saved). The screen draws the panel as saved, measures the height its content takes on its own, and
// then gives the panel as many 30 px rows as that takes; the panels below move up or down by the same rows. Nothing is read from
// a store for this (the drawing alone is measured) and nothing is written to the dashboard.

export const AUTO_HEIGHT_KEY = 'autoHeight'
// the grid's gap between two rows, in pixels (gap-2)
export const GRID_GAP_PIXELS = 8
// a panel never takes fewer rows than this, or more than this many (a long table scrolls inside its panel past it)
export const AUTO_MIN_ROWS = 3
export const AUTO_MAX_ROWS = 40

export interface FitCell {
  key: string
  x: number
  y: number
  w: number
  h: number
}

/** Whether a panel asks to fit its height (only an explicit true). */
export const fitsHeight = (ext: Record<string, unknown> | undefined): boolean => ext?.[AUTO_HEIGHT_KEY] === true

/** The rows that hold this many pixels of a panel (the frame's header and padding included), within the least and most. */
export function rowsFor(px: number): number {
  if (!Number.isFinite(px) || px <= 0) return AUTO_MIN_ROWS
  // a pixel of rounding in the measure is not a row
  const rows = Math.ceil((px - 1 + GRID_GAP_PIXELS) / (ROW_PIXELS + GRID_GAP_PIXELS))
  return Math.min(AUTO_MAX_ROWS, Math.max(AUTO_MIN_ROWS, rows))
}

/** The key of one drawn panel's measure: the section, the value of a repeated row, and the cell (the copies of a repeated row share their cell keys). */
export const fitKey = (section: number, value: string | undefined, cell: string): string => JSON.stringify([section, value ?? null, cell])

/** The measured rows of one section's cells, by cell key. */
export function measuredRows(cells: readonly FitCell[], rows: Readonly<Record<string, number>>, section: number, value: string | undefined): Record<string, number> {
  const out: Record<string, number> = {}
  for (const c of cells) {
    const n = rows[fitKey(section, value, c.key)]
    if (n !== undefined) out[c.key] = n
  }
  return out
}

/**
 * The cells with the measured rows in place of the saved heights, and each cell moved down (or up) by what changed above it:
 * for a cell, the change in the bottom edge of the cell above it (columns overlapping) that ends lowest, but never into a cell
 * above it. The order and columns of the cells stay; a gap the author left stays as it was.
 */
export function fitCells<T extends FitCell>(cells: readonly T[], rows: Readonly<Record<string, number>>): T[] {
  const order = [...cells].sort((a, b) => a.y - b.y || a.x - b.x)
  const shift = new Map<string, number>()
  const out = new Map<string, T>()
  for (const c of order) {
    // the cell above it that ends lowest keeps its gap to this one; no cell above it may be overlapped
    let blocker: { bottom: number; change: number } | null = null
    let floor = -Infinity
    for (const o of order) {
      if (o === c) break
      const apart = o.x + o.w <= c.x || c.x + c.w <= o.x
      if (apart || o.y + o.h > c.y) continue
      const bottom = o.y + o.h
      const newBottom = o.y + (shift.get(o.key) ?? 0) + (rows[o.key] ?? o.h)
      floor = Math.max(floor, newBottom)
      if (!blocker || bottom > blocker.bottom || (bottom === blocker.bottom && newBottom - bottom > blocker.change)) blocker = { bottom, change: newBottom - bottom }
    }
    const y = blocker ? Math.max(c.y + blocker.change, floor) : c.y
    const h = rows[c.key] ?? c.h
    shift.set(c.key, y - c.y)
    out.set(c.key, { ...c, y, h })
  }
  return cells.map((c) => out.get(c.key) as T)
}

// the kinds whose content has a height of its own; every other kind draws to the room it is given and keeps the saved height
const FIT_KINDS = new Set(['table', 'datagrid', 'logs', 'text', 'alertlist', 'dashlist', 'annolist', 'issues'])

/**
 * Whether a panel takes the rows of its content: it asks to, its kind has a content height, and it is no table that takes its
 * page size from its height (a smaller panel would then hold fewer rows, and ask for less room again).
 */
export const fitsContent = (panel: Panel | undefined): boolean =>
  !!panel && fitsHeight(panel.ext) && FIT_KINDS.has(panel.kind) && !(panel.kind === 'table' && pageFitsHeight(panel))

export interface FitSample {
  rows: number
  width: number
  at: number
}

export const FIT_FLIP_MS = 1000

/**
 * The rows to report for a panel measured at this height and width, after the reports before; undefined keeps the last one
 * (the panel waits for its answer, or is not laid out). A measure that goes back and forth with the width within a second
 * (a page scrollbar that comes and goes wraps the text again) holds the larger of the two.
 */
export function fitReport(trail: readonly FitSample[], measured: { height: number; width: number; waiting: boolean }, at: number): number | undefined {
  if (measured.waiting || !Number.isFinite(measured.height) || measured.height <= 0) return undefined
  const rows = rowsFor(measured.height)
  const [before, last] = trail.slice(-2)
  if (before && last && rows === before.rows && rows !== last.rows && measured.width !== last.width && at - before.at < FIT_FLIP_MS) return Math.max(rows, last.rows)
  return rows
}
