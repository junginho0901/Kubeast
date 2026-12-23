import { useCallback, useMemo, useState } from 'react'
import { BULK_MAX } from '@/utils/bulkRun'

/** What a bulk action is sent for: the object as it was when it was chosen. */
export interface BulkTarget {
  namespace: string
  name: string
  /** the object's creation time, as the list gave it: the same name made later is another object */
  createdAt?: string
}

export const bulkKey = (t: BulkTarget) => `${t.namespace}/${t.name}`

/** The pure part of the choice: a map of `namespace/name` to the creation time chosen. */
export type BulkChoice = ReadonlyMap<string, BulkTarget>

/** Chooses or drops one object; past the most, a new one is not taken. */
export function toggled(choice: BulkChoice, t: BulkTarget, max = BULK_MAX): BulkChoice {
  const next = new Map(choice)
  if (isChosen(choice, t)) next.delete(bulkKey(t))
  else if (next.size < max) next.set(bulkKey(t), t)
  return next
}

/** Chooses a whole page or drops it: all of it is dropped when all of it was chosen, else as many as fit. */
export function pageToggled(choice: BulkChoice, page: readonly BulkTarget[], max = BULK_MAX): BulkChoice {
  const next = new Map(choice)
  if (page.length > 0 && page.every((t) => isChosen(choice, t))) {
    for (const t of page) next.delete(bulkKey(t))
    return next
  }
  for (const t of page) {
    if (next.size >= max) break
    if (!isChosen(next, t)) next.set(bulkKey(t), t)
  }
  return next
}

const EMPTY: BulkChoice = new Map()

/** Chosen means chosen at that creation time: a row of the same name made later is not chosen. */
export function isChosen(choice: BulkChoice, t: BulkTarget): boolean {
  const chosen = choice.get(bulkKey(t))
  return !!chosen && chosen.createdAt === t.createdAt
}

/** The choice without the entries the live rows show as another object (same name, other creation time). */
export function withoutReplaced(choice: BulkChoice, rows: readonly BulkTarget[]): BulkChoice {
  let next: Map<string, BulkTarget> | null = null
  for (const row of rows) {
    const chosen = choice.get(bulkKey(row))
    if (chosen && chosen.createdAt !== row.createdAt) {
      next ??= new Map(choice)
      next.delete(bulkKey(row))
    }
  }
  return next ?? choice
}

/** The choice without the entries the live rows no longer hold at all (deleted, or cut out of the list): they are not sent. */
export function withoutGone(choice: BulkChoice, rows: readonly BulkTarget[]): BulkChoice {
  const live = new Set(rows.map(bulkKey))
  let next: Map<string, BulkTarget> | null = null
  for (const key of choice.keys()) {
    if (!live.has(key)) {
      next ??= new Map(choice)
      next.delete(key)
    }
  }
  return next ?? choice
}

/**
 * What of the held choice the list still shows: an entry another object has taken the name of leaves; so does one the list
 * no longer holds when `rows` is the whole list. This is the one thing the action window may list and send.
 */
export function liveChoice(held: BulkChoice, rows: readonly BulkTarget[], complete: boolean): BulkChoice {
  return withoutReplaced(complete ? withoutGone(held, rows) : held, rows)
}

/**
 * The rows a list screen has chosen, kept while the page, the sort or an automatic refresh changes and dropped when
 * what the list shows changes (the search, the namespaces, the state, the cluster: `scope`). What is chosen is what the
 * action window lists and what it sends; nothing else.
 */
export function useBulkSelection(scope: string, rows: readonly BulkTarget[], opts: { complete?: boolean } = {}) {
  const [state, setState] = useState<{ scope: string; choice: BulkChoice }>({ scope, choice: new Map() })
  // another list under the same screen: nothing carries over (set while rendering, not after, so no frame shows the old choice)
  if (state.scope !== scope) setState({ scope, choice: new Map() })
  const held = state.scope === scope ? state.choice : EMPTY
  // the same name made since is another object: it leaves the choice as soon as the list shows it
  // and so does one the list no longer holds, where `rows` is the whole list (a Pods answer that holds only a block of it cannot say)
  const complete = opts.complete === true
  const choice = useMemo(() => liveChoice(held, rows, complete), [held, rows, complete])
  // what left is forgotten, not hidden: a row that comes back later is not chosen again behind the person's back
  if (state.scope === scope && choice !== state.choice) setState({ scope, choice })
  const toggle = useCallback((t: BulkTarget) => setState((s) => ({ scope: s.scope, choice: toggled(s.choice, t) })), [])
  const togglePage = useCallback((page: readonly BulkTarget[]) => setState((s) => ({ scope: s.scope, choice: pageToggled(s.choice, page) })), [])
  const clear = useCallback(() => setState((s) => ({ scope: s.scope, choice: new Map() })), [])
  const keepOnly = useCallback((keys: readonly string[]) => setState((s) => ({
    scope: s.scope,
    choice: new Map([...s.choice].filter(([k]) => keys.includes(k))),
  })), [])
  const targets = useMemo(() => [...choice.values()], [choice])
  return { choice, targets, count: choice.size, full: choice.size >= BULK_MAX, toggle, togglePage, clear, keepOnly }
}
