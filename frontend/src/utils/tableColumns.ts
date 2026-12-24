import { useSyncExternalStore } from 'react'

// Which columns of a list table the person hid, kept in this browser per table (utils/pageSize is the model): a
// column's key is its header cell's `data-col` (sortHeaderProps puts it on every sortable header; the others carry it
// by hand). The stored value is a JSON array of keys; anything else in the storage reads as nothing hidden.

export const MAX_HIDDEN_KEYS = 40
// index.css hides by position and spells out this many (a table has no more columns than that on a screen)
export const MAX_COLUMN_POSITION = 24

const PREFIX = 'kubeast.listColumns.'
const listeners = new Set<() => void>()
const NONE: readonly string[] = Object.freeze([])
const cache = new Map<string, { raw: string | null; keys: readonly string[] }>()

/** The keys a stored value holds: a JSON array of up to 40 strings; broken JSON, another shape or a non-string reads as none. */
export function parseHidden(raw: string | null): readonly string[] {
  if (raw === null) return NONE
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return NONE
  }
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_HIDDEN_KEYS) return NONE
  if (!value.every((k) => typeof k === 'string' && k !== '')) return NONE
  return Array.from(new Set(value as string[]))
}

// what a blocked storage could not keep: held here, for this page only
const memory = new Map<string, string | null>()

function read(id: string): string | null {
  try {
    return localStorage.getItem(PREFIX + id)
  } catch {
    return memory.get(id) ?? null
  }
}

export function getHidden(id: string): readonly string[] {
  const raw = read(id)
  const hit = cache.get(id)
  if (hit && hit.raw === raw) return hit.keys
  const keys = parseHidden(raw)
  cache.set(id, { raw, keys })
  return keys
}

export function setHidden(id: string, keys: readonly string[]): void {
  const next = Array.from(new Set(keys)).slice(0, MAX_HIDDEN_KEYS)
  try {
    if (next.length === 0) localStorage.removeItem(PREFIX + id)
    else localStorage.setItem(PREFIX + id, JSON.stringify(next))
  } catch {
    memory.set(id, next.length ? JSON.stringify(next) : null)
  }
  listeners.forEach((l) => l())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key.startsWith(PREFIX)) listener()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

export function useHiddenColumns(id: string): readonly string[] {
  return useSyncExternalStore(subscribe, () => getHidden(id), () => NONE)
}

/** What the floating chat is told while columns are hidden, as English words. */
export const hiddenColumnsSummary = (labels: readonly string[]) => `columns hidden on this list: ${labels.join(', ')}`

export interface ColumnInfo {
  key: string
  label: string
  /** 1-based place among the header's cells, what index.css counts */
  position: number
  /** why it cannot be hidden: the name column always shows, the one the list is sorted by shows while it is */
  locked: 'name' | 'sorted' | null
}

const isName = (cell: Element, key: string) => key === 'name' || cell.hasAttribute('data-col-name')

/** A header cell that is a column of the list: it has text, and holds no checkbox (a select column that comes with
 *  list selection has neither a name nor a place in this list). */
const isColumn = (cell: HTMLTableCellElement) =>
  (cell.textContent ?? '').trim() !== '' && !cell.querySelector('input, [role="checkbox"]') && !cell.hasAttribute('data-col-skip')

/** The columns of a table that can be told apart, in header order. The key is the header cell's `data-col` (every sortable
 *  header has one; a column that may come and go, Namespace, carries it by hand), else `col:<place>` — stable for a
 *  column no conditional one stands before. A cell with no text or with a checkbox (a select column, an empty actions
 *  column) is skipped: never listed, never hidden. The one called `name` is the name column; a table without one
 *  (its headers cannot be sorted) keeps its first listed column that way. Past the 24th place a column is not offered. */
export function listColumns(table: HTMLTableElement | null): ColumnInfo[] {
  const cells = table?.tHead?.rows[0]?.cells
  if (!cells) return []
  const out: ColumnInfo[] = []
  for (let i = 0; i < cells.length && i < MAX_COLUMN_POSITION; i++) {
    const cell = cells[i]
    if (cell.colSpan > 1) break
    const own = cell.getAttribute('data-col')
    if (!own && !isColumn(cell)) continue
    const key = own || `col:${i + 1}`
    const sorted = (cell.getAttribute('aria-sort') ?? 'none') !== 'none'
    out.push({ key, label: (cell.textContent ?? '').trim() || key, position: i + 1, locked: isName(cell, key) ? 'name' : sorted ? 'sorted' : null })
  }
  if (out.length > 0 && !out.some((c) => c.locked === 'name')) out[0] = { ...out[0], locked: 'name' }
  return out
}

/** The places to hide for the stored keys: a key this table has no column for is skipped, and so is a locked column. */
export function hiddenPositions(columns: readonly ColumnInfo[], hidden: readonly string[]): number[] {
  const set = new Set(hidden)
  return columns.filter((c) => set.has(c.key) && !c.locked).map((c) => c.position)
}

/** Writes the places to hide on the table's scroll box (`data-hide="3 5"`, which index.css reads and useAdaptiveTable
 *  fits around); returns the columns hidden. Writes only on a change. */
export function applyHidden(table: HTMLTableElement | null, hidden: readonly string[]): ColumnInfo[] {
  const box = table?.parentElement
  if (!table || !box) return []
  const columns = listColumns(table)
  const positions = hiddenPositions(columns, hidden)
  const next = positions.join(' ')
  if ((box.getAttribute('data-hide') ?? '') !== next) {
    if (next) box.setAttribute('data-hide', next)
    else box.removeAttribute('data-hide')
  }
  return columns.filter((c) => positions.includes(c.position))
}
