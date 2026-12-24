// Sorting of the Monitoring tabs' tables, in the browser (the rows are all there; the tab refreshes every 5 s and the
// chosen order is kept through it). The value compared is the number the cell was made from, never its text. A value
// the cell shows as "-" is last whichever way the column is turned, and rows with the same value go by name, so a
// refresh does not move them.

export type SortDir = 'asc' | 'desc'
export interface SortState<K extends string> {
  key: K
  dir: SortDir
}

export type PodSortKey = 'name' | 'namespace' | 'cpu' | 'cpuLimit' | 'memory' | 'memoryLimit'
export type NodeSortKey = 'name' | 'cpu' | 'cpuPct' | 'memory' | 'memoryPct'

const BIGGEST_FIRST: ReadonlySet<string> = new Set(['cpu', 'cpuLimit', 'cpuPct', 'memory', 'memoryLimit', 'memoryPct'])

/** The sort after a press on a header: the column's first order (usage: biggest first; names: A to Z), then the other, then the list as it came. */
export function nextSort<K extends string>(current: SortState<K> | null, key: K): SortState<K> | null {
  const first: SortDir = BIGGEST_FIRST.has(key) ? 'desc' : 'asc'
  if (!current || current.key !== key) return { key, dir: first }
  if (current.dir === first) return { key, dir: first === 'asc' ? 'desc' : 'asc' }
  return null
}

type Value = number | string | null | undefined

// One comparer for every compare: localeCompare with options builds a new one on each call (208 ms for 5 000 rows, twice
// every 5 s refresh), and a collator made once gives the same order.
const collator = new Intl.Collator(undefined, { numeric: true })
export const compareText = (a: string, b: string): number => collator.compare(a, b)

const isMissing = (v: Value) => v === null || v === undefined || (typeof v === 'number' && Number.isNaN(v))

/** `rows` in the chosen order, a copy; with no sort the rows as they are. */
export function sortRows<T, K extends string>(rows: readonly T[], sort: SortState<K> | null, valueOf: (row: T, key: K) => Value, nameOf: (row: T) => string): T[] {
  if (!sort) return rows.slice()
  const sign = sort.dir === 'asc' ? 1 : -1
  return rows.slice().sort((a, b) => {
    const va = valueOf(a, sort.key)
    const vb = valueOf(b, sort.key)
    const ma = isMissing(va)
    const mb = isMissing(vb)
    if (ma !== mb) return ma ? 1 : -1
    if (!ma && !mb && va !== vb) {
      const c = typeof va === 'number' && typeof vb === 'number' ? va - vb : compareText(String(va), String(vb))
      if (c !== 0) return c * sign
    }
    return compareText(nameOf(a), nameOf(b))
  })
}

/** What a header says to a screen reader and the floating chat of the order. */
export const ariaSortOf = <K extends string>(sort: SortState<K> | null, key: K): 'ascending' | 'descending' | undefined =>
  sort?.key === key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined

export const sortForChat = <K extends string>(sort: SortState<K> | null) => (sort ? { by: sort.key, direction: sort.dir } : null)

export const percentOf = (v?: string): number | null => {
  if (!v) return null
  const m = String(v).match(/(-?\d+(?:\.\d+)?)/)
  return m ? Number(m[1]) : null
}
