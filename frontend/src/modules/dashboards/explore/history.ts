// Explore's history and stars: the queries a person ran and the ones they marked, kept in this browser only (local
// storage, per person), under the cluster, the store's name and the query language they were written for. Nothing here is sent to a
// server, to the AI or to a dashboard: the AI help reads the box's text when a button is pressed, never this list.

import { personStorage } from '@/services/personStorage'

export const HISTORY_KEY = 'kubeast.explore.history.v1'
export const HISTORY_MAX = 30
export const STARS_MAX = 50
export const QUERY_MAX = 4000

export type HistoryStore = 'prometheus' | 'loki' | 'victorialogs' | 'tempo'

export interface HistoryScope {
  store: HistoryStore
  cluster: string
  // the store's name; '' is the cluster's default store
  source: string
}

export interface HistoryEntry extends HistoryScope {
  query: string
  at: number
  starred: boolean
}

export interface KeyValueStore {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

const STORES = new Set<string>(['prometheus', 'loki', 'victorialogs', 'tempo'])

export const sameScope = (a: HistoryScope, b: HistoryScope) => a.store === b.store && a.cluster === b.cluster && a.source === b.source
const sameEntry = (a: HistoryEntry, b: HistoryScope & { query: string }) => sameScope(a, b) && a.query === b.query

/** The list a browser holds; anything unreadable or of another shape is no list (never an error). */
export function loadHistory(storage: KeyValueStore | null): HistoryEntry[] {
  if (!storage) return []
  try {
    const raw = JSON.parse(storage.getItem(HISTORY_KEY) ?? '[]') as unknown
    if (!Array.isArray(raw)) return []
    const out: HistoryEntry[] = []
    for (const e of raw) {
      const x = e as Partial<HistoryEntry>
      if (!x || typeof x.query !== 'string' || x.query === '' || x.query.length > QUERY_MAX) continue
      if (typeof x.store !== 'string' || !STORES.has(x.store) || typeof x.cluster !== 'string' || typeof x.source !== 'string') continue
      out.push({ store: x.store as HistoryStore, cluster: x.cluster, source: x.source, query: x.query, at: typeof x.at === 'number' ? x.at : 0, starred: x.starred === true })
    }
    return out
  } catch {
    return []
  }
}

/** Keeps the starred entries (at most STARS_MAX, newest first) and per scope the HISTORY_MAX newest others. */
export function trimHistory(entries: HistoryEntry[]): HistoryEntry[] {
  const sorted = [...entries].sort((a, b) => b.at - a.at)
  const stars = sorted.filter((e) => e.starred).slice(0, STARS_MAX)
  const seen = new Map<string, number>()
  const recent = sorted.filter((e) => {
    if (e.starred) return false
    const k = `${e.store}\u0000${e.cluster}\u0000${e.source}`
    const n = (seen.get(k) ?? 0) + 1
    seen.set(k, n)
    return n <= HISTORY_MAX
  })
  return [...stars, ...recent].sort((a, b) => b.at - a.at)
}

/** A run of `query` under `scope` at `at`: an empty or oversized text is not kept, a repeat moves to the top keeping its star. */
export function recordRun(entries: HistoryEntry[], scope: HistoryScope, query: string, at: number): HistoryEntry[] {
  const q = query.trim()
  if (q === '' || q.length > QUERY_MAX) return entries
  const had = entries.find((e) => sameEntry(e, { ...scope, query: q }))
  const rest = entries.filter((e) => e !== had)
  return trimHistory([{ ...scope, query: q, at, starred: had?.starred ?? false }, ...rest])
}

/** Marks or unmarks the entry (made if it is not in the list yet, when marking). */
export function toggleStar(entries: HistoryEntry[], scope: HistoryScope, query: string, at: number): HistoryEntry[] {
  const q = query.trim()
  if (q === '' || q.length > QUERY_MAX) return entries
  const had = entries.find((e) => sameEntry(e, { ...scope, query: q }))
  if (!had) return trimHistory([{ ...scope, query: q, at, starred: true }, ...entries])
  return trimHistory(entries.map((e) => (e === had ? { ...e, starred: !e.starred } : e)))
}

export function forScope(entries: HistoryEntry[], scope: HistoryScope): { starred: HistoryEntry[]; recent: HistoryEntry[] } {
  const mine = entries.filter((e) => sameScope(e, scope))
  return { starred: mine.filter((e) => e.starred), recent: mine.filter((e) => !e.starred) }
}

export function saveHistory(storage: KeyValueStore | null, entries: HistoryEntry[]): void {
  if (!storage) return
  try {
    storage.setItem(HISTORY_KEY, JSON.stringify(entries))
  } catch {
    // a full or refused store: the list lives on in the page until it is closed
  }
}

export function browserStorage(): KeyValueStore | null {
  try {
    return typeof window === 'undefined' ? null : personStorage
  } catch {
    return null
  }
}

/** The one call a run makes: reads the list, records the query, writes it back. */
export function recordRunInBrowser(scope: HistoryScope, query: string, now = Date.now()): void {
  const s = browserStorage()
  saveHistory(s, recordRun(loadHistory(s), scope, query, now))
}

/** A press of the Run button: the query goes to the history as an Enter run puts it, then the run starts. */
export function pressRun(source: { scope?: { cluster: string; source: string } }, store: HistoryStore, query: string, run: () => void): void {
  if (source.scope) recordRunInBrowser({ store, cluster: source.scope.cluster, source: source.scope.source }, query)
  run()
}
