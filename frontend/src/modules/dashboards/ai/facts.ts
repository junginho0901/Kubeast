// The facts a screen knows and sends with a screen-assist request (`facts`): one function makes them for every screen, so a
// screen passes what it has and nothing else is built twice. Names and counts, and of the values drawn only the lowest
// and highest; no clock: the server says what time it is.

import type { ObsSources } from '@/utils/obsSources'
import type { Levels } from './levelFit'

export interface StoreFact {
  signal: 'metrics' | 'logs' | 'traces' | 'profiles'
  kind: string
  metrics_query?: boolean
}

export type ListOf = 'metrics' | 'labels' | 'metadata' | `variable:${string}`

export interface FactList {
  of: ListOf
  ref?: string
  state: 'ok' | 'failed' | 'loading' | 'none'
  cut?: boolean
  // the first query's metric and label names go in the body's `metrics` and `labels`, not here
  names?: string[]
  looked_for?: string[]
}

export interface FilterFact { n: number; key: string; op: string; value?: string; fixed: boolean }

export interface Facts {
  time_zone?: string
  namespace?: string
  clusters_named?: { name: string; is: 'this' | 'other' }[]
  stores?: StoreFact[]
  lists?: FactList[]
  levels?: Levels
  result?: { ref: string; rows: number }
  // min and max: the lowest and highest value of the series drawn, as the queries returned them
  drawn?: { series?: number; log_lines?: number; traces?: number; spans?: number; min?: number; max?: number }
  filters?: FilterFact[]
  variables?: { name: string; multi: boolean }[]
}

/** The kinds of the stores the cluster has connected: a trace store that answers no metrics query is told as that. */
export function storeFacts(obs: ObsSources | undefined): StoreFact[] {
  if (!obs) return []
  const out: StoreFact[] = []
  if (obs.metrics.state === 'on') out.push({ signal: 'metrics', kind: 'prometheus' })
  if (obs.logs.state === 'on' && obs.logs.stores[0]) out.push({ signal: 'logs', kind: obs.logs.stores[0] })
  if (obs.traces.state === 'on' && obs.traces.stores[0]) out.push({ signal: 'traces', kind: obs.traces.stores[0], metrics_query: obs.traces.metricsQuery })
  return out
}

/** A cluster as the console lists it: its id and the name people read. */
export type ClusterName = string | { id: string; display_name?: string }

/** Every name of the clusters, for what only asks whether a word is one of them. */
export const clusterWords = (clusters: readonly ClusterName[] = []): string[] => clusters.flatMap((c) => (typeof c === 'string' ? [c] : [c.id, c.display_name ?? ''])).filter((n) => n !== '')

/** The counts of what a panel drew: a count of nothing is left out, and with none of them nothing is said. The lowest and
 *  highest value go beside them where both are numbers. */
export function drawnOf(shown: Facts['drawn'] | null | undefined): Facts['drawn'] {
  const counts = (['series', 'log_lines', 'traces', 'spans'] as const).flatMap((k) => (shown?.[k] ? [[k, shown[k]] as const] : []))
  if (counts.length === 0) return undefined
  const { min, max } = shown!
  return { ...Object.fromEntries(counts), ...(Number.isFinite(min) && Number.isFinite(max) ? { min, max } : {}) }
}

export interface FactsInput {
  // the zone the screen draws times in ('' or 'browser' is the browser's own); left out by a screen that says no time
  timeZone?: string
  namespace?: string
  // the person's words, the screen's cluster and every cluster's name: only the names the words hold are sent
  text?: string
  cluster?: string
  clusters?: readonly ClusterName[]
  stores?: readonly StoreFact[]
  lists?: readonly FactList[]
  levels?: Levels
  result?: Facts['result']
  drawn?: Facts['drawn']
  // the filters on the view, in their order; a value goes only when it is one of the choices already sent
  filters?: readonly { key: string; op: string; value: string; fixed?: boolean; choices?: readonly string[] }[]
  variables?: Facts['variables']
}

/** The most bytes of JSON the facts take. */
export const FACTS_MAX = 16 * 1024
const NAME_MAX = 200

function zoneOf(zone: string): string {
  if (zone === 'utc') return 'UTC'
  if (zone === '' || zone === 'browser') return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  return zone
}

/** Whether the words hold the name as a whole one: not a part of a longer name (a Korean particle after it is no part). */
function holdsName(text: string, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?<![A-Za-z0-9_-]|[A-Za-z0-9]\\.)${escaped}(?![A-Za-z0-9_-]|\\.[A-Za-z0-9])`, 'i').test(text)
}

const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length

/** Cuts names from the end of the longest list until the facts fit, and says which list was cut. */
function fit(facts: Facts): Facts {
  let over = bytes(facts) - FACTS_MAX
  while (over > 0) {
    const longest = (facts.lists ?? []).reduce<FactList | undefined>((a, b) => ((b.names?.length ?? 0) > (a?.names?.length ?? 0) ? b : a), undefined)
    if (!longest?.names?.length) break
    longest.cut = true
    while (over > 0 && longest.names.length > 0) over -= bytes(longest.names.pop()) + 1
    over = bytes(facts) - FACTS_MAX
  }
  return facts
}

export function factsOf(i: FactsInput): Facts {
  const out: Facts = {}
  if (i.timeZone !== undefined) out.time_zone = zoneOf(i.timeZone)
  if (i.namespace) out.namespace = i.namespace
  const text = i.text ?? ''
  // the screen's cluster has two names, its id and the one people read: a word that is either is this cluster
  const own = new Set(clusterWords((i.clusters ?? []).filter((c) => (typeof c === 'string' ? c : c.id) === i.cluster)))
  const named = [...new Set(clusterWords(i.clusters))].filter((name) => holdsName(text, name))
  if (named.length > 0) out.clusters_named = named.map((name) => ({ name, is: own.has(name) ? 'this' : 'other' }))
  if (i.stores?.length) out.stores = i.stores.map((s) => ({ ...s }))
  if (i.lists?.length) {
    out.lists = i.lists.map((l) => {
      const { names, ...rest } = l
      // a list that was not read has no names, whatever the screen still holds
      return l.state === 'ok' && names ? { ...rest, names: [...new Set(names)].filter((n) => n && n.length <= NAME_MAX) } : rest
    })
  }
  if (i.levels) out.levels = i.levels
  if (i.result) out.result = i.result
  if (i.drawn) out.drawn = i.drawn
  if (i.filters?.length) {
    out.filters = i.filters.map((f, at) => ({
      n: at + 1, key: f.key, op: f.op, fixed: !!f.fixed,
      ...(f.choices?.includes(f.value) ? { value: f.value } : {}),
    }))
  }
  if (i.variables?.length) out.variables = i.variables.map((v) => ({ name: v.name, multi: v.multi }))
  return fit(out)
}
