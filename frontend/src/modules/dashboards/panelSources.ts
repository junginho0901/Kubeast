// Which of the cluster's stores a panel reads, against the sources the cluster has (utils/obsSources).

import { signalOfStore, type ObsSources } from '@/utils/obsSources'
import { sourceStanding } from './edit/panel/sourceChoices'
import type { Panel } from './model'
import { feedsOf, isExpression } from './expressions'

/** The signals of a panel's shown queries: a query with no store is a Prometheus query. */
function signalsOf(panel: Panel): Array<'metrics' | 'logs' | 'traces' | null> {
  return (panel.queries ?? []).filter((q) => !q.hide).map((q) => signalOfStore(q.store || 'prometheus'))
}

/** Every shown query reads a log or trace store the cluster answered it has none of (unknown does not count). */
export function storesAbsent(panel: Panel, sources: ObsSources): boolean {
  const signals = signalsOf(panel)
  if (signals.length === 0) return false
  return signals.every((s) => (s === 'logs' ? sources.logs.state === 'off' : s === 'traces' ? sources.traces.state === 'off' : false))
}

/**
 * Whether a query's signal lists stores of the cluster by name and the name is not one of them: a log or trace signal that is `on`
 * (an `off` one has no store at all, which its own "no store" line says, and a default store to read from does not exist), a metrics
 * signal whose features name stores (the answer of the Prometheus status is not needed to know the names).
 * A name read while the cluster's answer is not in yet is not counted.
 */
function nameMissing(sources: ObsSources, store: string, name: string): boolean {
  const signal = signalOfStore(store)
  if (signal === 'metrics') return sources.metrics.choices.length > 0 && !sources.metrics.choices.some((c) => c.name === name)
  if (signal === 'logs' || signal === 'traces') return sources[signal].state === 'on' && sourceStanding(sources, store, name) === 'missing'
  return false
}

/**
 * The queries (by letter) that name a store by its registered name which the cluster does not list: they are not sent (a name never
 * falls back to another store by itself). A hidden query is counted when an expression reads it, as it is then sent.
 */
export function missingSourcesOf(panel: Panel, sources: ObsSources): Map<string, string> {
  const out = new Map<string, string>()
  const fed = feedsOf(panel.queries)
  for (const q of panel.queries ?? []) {
    if ((q.hide && !fed.has(q.refId)) || !q.source || isExpression(q)) continue
    if (nameMissing(sources, q.store || 'prometheus', q.source)) out.set(q.refId, q.source)
  }
  return out
}

/** The registered names of the stores the cluster does list for the signals of the given queries, for the line that says which are there. */
export function storesThere(panel: Panel, sources: ObsSources, refIds: Iterable<string>): string[] {
  const want = new Set(refIds)
  const names = new Set<string>()
  for (const q of panel.queries ?? []) {
    if (!want.has(q.refId)) continue
    const signal = signalOfStore(q.store || 'prometheus')
    if (signal) for (const c of sources[signal].choices) names.add(c.name)
  }
  return [...names]
}

/** The panel with the names of the given queries left out, so each reads its signal's default store (what "Read from the default store" does, on screen only). */
export function withoutSources(panel: Panel, refIds: ReadonlySet<string>): Panel {
  if (refIds.size === 0) return panel
  return { ...panel, queries: (panel.queries ?? []).map((q) => { if (!refIds.has(q.refId)) return q; const { source: _source, ...rest } = q; return rest }) }
}

/** Which store a panel with no store says is missing: the server's own words first, else what the panel reads. */
export function missingStoreOf(panel: Panel, err: unknown): 'logs' | 'traces' {
  const detail = (err as { response?: { data?: { detail?: unknown } } } | null | undefined)?.response?.data?.detail
  if (typeof detail === 'string') {
    if (/trace store/i.test(detail)) return 'traces'
    if (/log search/i.test(detail)) return 'logs'
  }
  // no words from the server: the first shown query's signal (a panel of both says the one it lists first)
  return panel.kind === 'traces' || signalsOf(panel).find((s) => s === 'logs' || s === 'traces') === 'traces' ? 'traces' : 'logs'
}
