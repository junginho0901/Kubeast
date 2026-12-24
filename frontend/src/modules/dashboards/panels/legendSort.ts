// The order of the rows of a time series legend table, chosen by a click on a column head: a first click sorts the
// column descending, a second ascending, a third puts the rows back in the order of the answer; a click on another head
// starts that head from the first state. Pure: it changes the order of the rows the legend lists, never the plot, and the
// choice is kept in the panel while it is shown only.

/** The column a sort is by: the name, or the index of a value column. */
export type SortKey = 'name' | number

export interface LegendSort {
  key: SortKey
  desc: boolean
}

/** The sort after a click on a head: descending, then ascending, then none; another head starts again at descending. */
export function nextSort(was: LegendSort | null, key: SortKey): LegendSort | null {
  if (!was || was.key !== key) return { key, desc: true }
  return was.desc ? { key, desc: false } : null
}

// The names Grafana writes in `legend.sortBy` (the column's display name) and the calculation each stands for here. The
// table is fixed, not read from the screen's texts, so a panel starts in the same order in every language.
const GRAFANA_CALC_NAMES: Readonly<Record<string, string>> = {
  'last *': 'lastNotNull', last: 'last', 'first *': 'firstNotNull', first: 'first', min: 'min', max: 'max', mean: 'mean',
  total: 'sum', count: 'count', range: 'range', difference: 'diff', delta: 'delta',
}

/**
 * The order a panel's options ask for before anyone clicks: `legend.sortBy` names a value column, by Grafana's display
 * name ("Last *" for the last value that is not null, "Total" for the sum) or by the calculation's own name, and
 * `legend.sortDesc` says descending (else ascending). A name no column has, or no name, asks for none.
 */
export function initialSort(legend: { sortBy?: unknown; sortDesc?: unknown } | undefined, calcs: readonly string[]): LegendSort | null {
  if (typeof legend?.sortBy !== 'string') return null
  const want = legend.sortBy.trim().toLowerCase()
  const calc = GRAFANA_CALC_NAMES[want]
  const key = calcs.findIndex((c) => c.toLowerCase() === want || (calc !== undefined && c === calc))
  return key < 0 ? null : { key, desc: legend.sortDesc === true }
}

/** What a head says to a screen reader: the order of the column, or none. */
export function ariaSortOf(sort: LegendSort | null, key: SortKey): 'ascending' | 'descending' | 'none' {
  if (!sort || sort.key !== key) return 'none'
  return sort.desc ? 'descending' : 'ascending'
}

/**
 * The rows in the order of the sort. A row with no number in the column goes last whichever way the column is sorted,
 * and rows that read equal keep the order they had.
 */
export function sortedRows(rows: readonly number[], names: readonly string[], values: ReadonlyArray<ReadonlyArray<number | null>>, sort: LegendSort | null): number[] {
  if (!sort) return [...rows]
  const dir = sort.desc ? -1 : 1
  const at = (i: number): number | null => (sort.key === 'name' ? null : values[i]?.[sort.key] ?? null)
  return rows
    .map((row, place) => ({ row, place }))
    .sort((a, b) => {
      if (sort.key === 'name') {
        const c = (names[a.row] ?? '').localeCompare(names[b.row] ?? '', undefined, { numeric: true, sensitivity: 'base' })
        return c !== 0 ? c * dir : a.place - b.place
      }
      const x = at(a.row)
      const y = at(b.row)
      // a number that is not a number (NaN) counts as no value
      if (x === null || y === null || Number.isNaN(x) || Number.isNaN(y)) {
        const nx = x === null || Number.isNaN(x)
        const ny = y === null || Number.isNaN(y)
        return nx === ny ? a.place - b.place : nx ? 1 : -1
      }
      return x === y ? a.place - b.place : (x < y ? -1 : 1) * dir
    })
    .map((e) => e.row)
}
