import { useCallback, useEffect, useMemo, type SetStateAction } from 'react'
import { useSearchParams } from 'react-router-dom'

/** The most namespaces one list can show at once. */
export const MAX_NAMESPACES = 20

/** What the namespace setter takes: one name ('all' for none), a list of names, or an updater of the address's text. */
export type NamespaceSetter = (value: SetStateAction<string> | string[]) => void

/** The names in ?namespace=a,b: trimmed, no empty, no 'all', no repeat, the first 20. */
export function parseNamespaces(raw: string | null | undefined): string[] {
  if (!raw) return []
  const seen = new Set<string>()
  for (const part of raw.split(',')) {
    const name = part.trim()
    if (name && name !== 'all') seen.add(name)
    if (seen.size >= MAX_NAMESPACES) break
  }
  return Array.from(seen)
}

/** The namespace the screen reads by: the one chosen, 'all' for none or for two or more (the screen then keeps the chosen ones). */
export function namespaceRead(names: string[]): string {
  return names.length === 1 ? names[0] : 'all'
}

/** Whether the address names more namespaces than a list can show: the ones past the first 20 are not read. */
export function namespacesPastTheMost(raw: string | null | undefined): boolean {
  if (!raw) return false
  const names = new Set<string>()
  for (const part of raw.split(',')) {
    const name = part.trim()
    if (name && name !== 'all') names.add(name)
  }
  return names.size > MAX_NAMESPACES
}

/** The address's parameters with the namespace chosen; 'all' (or none) drops ?namespace=, a list is written as a,b, the rest stays. */
export function withNamespace(prev: URLSearchParams, value: SetStateAction<string> | string[]): URLSearchParams {
  const next = new URLSearchParams(prev)
  let names: string[]
  if (Array.isArray(value)) names = parseNamespaces(value.join(','))
  else {
    const text = typeof value === 'function' ? value(prev.get('namespace') || 'all') : value
    names = parseNamespaces(text)
  }
  if (names.length === 0) next.delete('namespace')
  else next.set('namespace', names.join(','))
  return next
}

/** The rows in the chosen namespaces; with fewer than two chosen the rows are returned as they are (the read was already narrowed). */
export function inNamespaces<T>(rows: T[] | undefined, names: string[], namespaceOf: (row: T) => string | undefined): T[] | undefined {
  if (!Array.isArray(rows) || names.length < 2) return rows
  const chosen = new Set(names)
  return rows.filter((row) => chosen.has(namespaceOf(row) ?? ''))
}

/**
 * A query's `select` that cuts a list's rows to the chosen namespaces (two or more) in the browser: one read and one
 * watch of every namespace, whatever is chosen. One namespace or none is read by the page already.
 */
export function namespaceSelect(names: string[]) {
  return <T extends { namespace?: string }>(rows: T[]): T[] => inNamespaces(rows, names, (row) => row.namespace) ?? rows
}

// The namespace a list page shows, kept in the address as ?namespace= so a link or a reload opens the same one;
// 'all' (no parameter) is every namespace. One name is that namespace; two or more read as 'all' (so the queries, the
// watch, the create rights and the namespace column stay as they are) and the third value holds the names chosen.
// `multi: false` is for a screen that shows one namespace: a list in the address is read as 'all' and taken out.
// Other parameters (cluster, detail) stay as they are.
export function useNamespaceParam(options?: { multi?: boolean }): [string, NamespaceSetter, string[]] {
  const [params, setParams] = useSearchParams()
  const multi = options?.multi !== false
  const raw = params.get('namespace')
  const parsed = useMemo(() => parseNamespaces(raw), [raw])
  const names = useMemo(() => (multi || parsed.length < 2 ? parsed : []), [multi, parsed])
  const selected = namespaceRead(names)
  const select = useCallback<NamespaceSetter>(
    (value) => setParams((prev) => withNamespace(prev, value), { replace: true }),
    [setParams],
  )
  // a list in the address of a one-namespace screen is dropped, so the address says what the screen shows
  const dropList = !multi && parsed.length > 1
  useEffect(() => {
    if (dropList) setParams((prev) => withNamespace(prev, 'all'), { replace: true })
  }, [dropList, setParams])
  // more than the most in the address: it is cut to the 20 read, so the address says what the screen shows
  const pastTheMost = namespacesPastTheMost(raw)
  useEffect(() => {
    if (pastTheMost) setParams((prev) => withNamespace(prev, parseNamespaces(prev.get('namespace'))), { replace: true })
  }, [pastTheMost, setParams])
  return [selected, select, names]
}
