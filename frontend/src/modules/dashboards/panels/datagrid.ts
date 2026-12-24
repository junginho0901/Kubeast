// The datagrid's cells: the answer's series on one time axis, a row a moment and a column a series, as read — no value is
// made or changed here. Grafana's datagrid also edits its cells; this one only shows them (an edit would be a value the
// store never held), and the table panel gives the row-per-series view.

import type { Panel } from '../model'
import { alignFrames, type Frame } from '../queries'
import { displayValue } from '../format'
import { fieldFor, optionsOf } from './common'

// the most rows and columns drawn: the newest rows, the first columns; the rest are counted
export const GRID_ROWS_MAX = 200
export const GRID_COLUMNS_MAX = 50

export interface GridColumn {
  // A, B, … Z, AA, … as a spreadsheet names them
  letter: string
  name: string
}

export interface GridData {
  columns: GridColumn[]
  // the time of the row (seconds since 1970) and its cells' texts, one a column
  rows: { at: number; cells: string[]; raw: (number | null)[] }[]
  rowsLeft: number
  columnsLeft: number
}

/** A column's letter: 0 is A, 25 is Z, 26 is AA. */
export function columnLetter(i: number): string {
  let n = i
  let out = ''
  do {
    out = String.fromCharCode(65 + (n % 26)) + out
    n = Math.floor(n / 26) - 1
  } while (n >= 0)
  return out
}

/** Grafana's selectedSeries: the one series (by its place in the answer) the grid shows; null shows them all. */
export function selectedSeries(panel: Panel): number | null {
  const v = optionsOf(panel).selectedSeries
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null
}

/** The grid of the panel's frames (or of the one it selects): each cell is its value in its field's unit, a blank one the panel's no-value text. */
export function gridOf(panel: Panel, frames: Frame[]): GridData {
  const pick = selectedSeries(panel)
  const chosen = pick === null ? frames : frames.slice(pick, pick + 1)
  const shownFrames = chosen.slice(0, GRID_COLUMNS_MAX)
  const { times, series } = alignFrames(shownFrames)
  const fields = shownFrames.map((f, i) => fieldFor(panel, f, i))
  const first = Math.max(0, times.length - GRID_ROWS_MAX)
  const rows = times.slice(first).map((at, k) => ({
    at,
    cells: fields.map((field, c) => displayValue(series[c][first + k], field, panel.fieldDefaults?.noValue).text),
    raw: fields.map((_, c) => series[c][first + k] ?? null),
  }))
  return {
    columns: fields.map((f, i) => ({ letter: columnLetter(i), name: f.name })),
    rows, rowsLeft: first, columnsLeft: Math.max(0, chosen.length - shownFrames.length),
  }
}

export interface GridSort {
  // -1 is the time column, else a series column's place
  column: number
  desc: boolean
}

/** The drawn rows in a column's order (a blank value last whichever way), or as they are with no sort; the rows themselves are not changed. */
export function sortedRows(rows: GridData['rows'], sort: GridSort | null): GridData['rows'] {
  if (!sort) return rows
  const key = (r: GridData['rows'][number]): number | null => (sort.column < 0 ? r.at : r.raw[sort.column] ?? null)
  const sign = sort.desc ? -1 : 1
  return [...rows].sort((a, b) => {
    const x = key(a)
    const y = key(b)
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1
    return (x - y) * sign
  })
}
