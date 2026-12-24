// What the second pane of a split Explore holds in the address, so a link opens both panes and a reload keeps them.
// The page's own values (store, expr, kind, from, to) are the first pane's; the second pane's are split_*. While the
// two are linked (the default) the second pane reads the first pane's range; unlinked, it keeps its own (split_from,
// split_to). A pane that holds no query is a box to write one in.

import type { QueryStore } from '../completion'

export interface SplitState {
  store: QueryStore
  expr: string
  kind: string
  // the second pane reads the first pane's range (a change of the range moves both)
  linked: boolean
  // the second pane's own range, read only while unlinked
  from: string
  to: string
}

const STORES: QueryStore[] = ['prometheus', 'loki', 'victorialogs', 'tempo']
const KEYS = ['split', 'split_store', 'split_expr', 'split_kind', 'split_unlinked', 'split_from', 'split_to']
const EXPR_MAX = 4000

/** The second pane the address asks for, or null when it asks for none. `page` is the first pane's range, taken where the second has none. */
export function readSplit(p: URLSearchParams, page: { from: string; to: string }): SplitState | null {
  if (p.get('split') !== '1') return null
  const asked = p.get('split_store')
  const store = (STORES as string[]).includes(asked ?? '') ? (asked as QueryStore) : 'prometheus'
  const unlinked = p.get('split_unlinked') === '1'
  return {
    store,
    expr: (p.get('split_expr') ?? '').slice(0, EXPR_MAX),
    kind: p.get('split_kind') ?? '',
    linked: !unlinked,
    from: unlinked ? p.get('split_from') ?? page.from : page.from,
    to: unlinked ? p.get('split_to') ?? page.to : page.to,
  }
}

/** Writes the second pane into p (null removes it): nothing else of the address is touched. */
export function writeSplit(p: URLSearchParams, s: SplitState | null): void {
  for (const k of KEYS) p.delete(k)
  if (!s) return
  p.set('split', '1')
  p.set('split_store', s.store)
  if (s.expr) p.set('split_expr', s.expr.slice(0, EXPR_MAX))
  if (s.kind) p.set('split_kind', s.kind)
  if (!s.linked) {
    p.set('split_unlinked', '1')
    p.set('split_from', s.from)
    p.set('split_to', s.to)
  }
}

/** The range the second pane reads: the first pane's while linked, its own when not. */
export function paneRange(s: SplitState, page: { from: string; to: string }): { from: string; to: string } {
  return s.linked ? page : { from: s.from, to: s.to }
}

/** The pane's reads at one time: one per pane that holds a run, the first pane's and the second's. */
export function readsOf(first: boolean, second: boolean): number {
  return (first ? 1 : 0) + (second ? 1 : 0)
}
