// A panel's query that uses another panel's (Grafana's "-- Dashboard --" share-query): the query says
// ext.sharedFrom = { panel, refId } and reads what that panel's query reads, the text and the store and the way it is
// read (instant, minimum step), so a dashboard with the same query in many panels asks the store for it once where the
// panels' widths give it the same step. Nothing is read for the sharing itself; a source that is missing, is itself
// shared or is hidden leaves the query as it was written. The builder's check finds a query written twice (duplicates)
// and says which panel's it can use.

import type { Panel, Query } from './model'

export interface SharedFrom {
  panel: string
  refId: string
}

export function sharedFromOf(q: Query): SharedFrom | null {
  const s = (q.ext ?? {}) as Record<string, unknown>
  const from = s.sharedFrom as Partial<SharedFrom> | undefined
  return from && typeof from.panel === 'string' && typeof from.refId === 'string' ? { panel: from.panel, refId: from.refId } : null
}

/**
 * The one panel every shown query of this panel shares from, whose width the panel reads with, or null: a stat keeps
 * its own width (its points never pass its box), and a panel with a query of its own or sharing from two panels has no
 * one width to take.
 */
export function sharedWidthSource(panel: Panel): string | null {
  if (panel.kind === 'stat') return null
  const shown = (panel.queries ?? []).filter((q) => !q.hide && q.expr?.trim())
  const from = shown.map(sharedFromOf)
  if (from.length === 0 || from.some((f) => !f)) return null
  const names = new Set(from.map((f) => (f as SharedFrom).panel))
  return names.size === 1 ? [...names][0] : null
}

/** The panel with each shared query written as the source panel's query; its own refId and legend stay. */
export function withSharedQueries(panel: Panel, panels: Record<string, Panel>): Panel {
  if (!(panel.queries ?? []).some((q) => sharedFromOf(q))) return panel
  return {
    ...panel,
    queries: (panel.queries ?? []).map((q) => {
      const from = sharedFromOf(q)
      const source = from ? (panels[from.panel]?.queries ?? []).find((s) => s.refId === from.refId) : undefined
      if (!from || !source || source.hide || sharedFromOf(source)) return q
      return { ...q, store: source.store, ...('source' in source ? { source: (source as Query & { source?: string }).source } : {}), expr: source.expr, instant: source.instant, minStep: source.minStep, exemplar: source.exemplar }
    }),
  }
}

export interface DuplicateQuery {
  panel: string
  refId: string
  // the earlier query it repeats, which it can share
  of: SharedFrom
}

// the store's language, its name (`source`, empty = the cluster's default store), the text and the way it is read
const sameQuery = (q: Query) => JSON.stringify([q.store || 'prometheus', (q as Query & { source?: string }).source ?? '', (q.expr ?? '').trim(), !!q.instant, q.minStep ?? ''])

/** The queries of a dashboard written a second time (or more) in another panel, in the order of the panels. A query already shared, hidden or empty is not one. */
export function duplicateQueries(panels: Record<string, Panel>): DuplicateQuery[] {
  const first = new Map<string, SharedFrom>()
  const out: DuplicateQuery[] = []
  for (const [name, panel] of Object.entries(panels)) {
    if (panel.kind === 'text') continue
    for (const q of panel.queries ?? []) {
      if (q.hide || !q.expr?.trim() || sharedFromOf(q)) continue
      const key = sameQuery(q)
      const known = first.get(key)
      if (known && known.panel !== name) out.push({ panel: name, refId: q.refId, of: known })
      else if (!known) first.set(key, { panel: name, refId: q.refId })
    }
  }
  return out
}

/** The dashboard's panels with one duplicate turned into a shared query (the Share button of the note). */
export function shareDuplicate(panels: Record<string, Panel>, d: DuplicateQuery): Record<string, Panel> {
  const panel = panels[d.panel]
  if (!panel) return panels
  return {
    ...panels,
    [d.panel]: { ...panel, queries: (panel.queries ?? []).map((q) => (q.refId === d.refId ? { ...q, ext: { ...(q.ext ?? {}), sharedFrom: d.of } } : q)) },
  }
}
