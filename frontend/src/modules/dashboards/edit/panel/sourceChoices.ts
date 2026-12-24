// What the editor offers to pick, kept to the sources the cluster has (utils/obsSources). A value the panel already
// holds stays in its list, so an old document is never rewritten by opening it.

import type { StoreFeature } from '@/services/api/types'
import { signalOfStore, storeAvailable, type ObsSources } from '@/utils/obsSources'

const STORE_ORDER = ['prometheus', 'loki', 'victorialogs', 'tempo']

/** The stores a new query may pick: those the cluster has, then the query's own store when it is none of them. */
export function storeChoicesFor(s: ObsSources, current?: string): string[] {
  const there = STORE_ORDER.filter((x) => storeAvailable(s, x))
  return current && !there.includes(current) ? [...there, current] : there
}

/** The signal of a held store the cluster answered it has no store for: the card says so in a grey line. Unknown says nothing. */
export function storeMissing(s: ObsSources, store: string | undefined): 'logs' | 'traces' | 'metrics' | null {
  const signal = signalOfStore(store || 'prometheus')
  if (!signal) return null
  return s[signal].state === 'off' ? signal : null
}

/** Whether a panel kind may be picked on a cluster: a kind that reads a store the cluster lacks is left out. */
export function kindThere(s: ObsSources, kind: string): boolean {
  if (kind === 'logs') return s.logs.state === 'on'
  if (kind === 'traces') return s.traces.state === 'on'
  if (kind === 'alertlist') return s.alerts === 'on'
  // a node graph is drawn from the cluster's traces: no call graph, or one not known yet, leaves the kind out
  if (kind === 'nodeGraph') return s.callGraph === 'on'
  return true
}

/** The kinds a panel may be changed to: those the cluster can fill, and the kind the panel already has. */
export function kindsOffered<T extends string>(s: ObsSources, kinds: readonly T[], current?: string): T[] {
  return kinds.filter((k) => k === current || kindThere(s, k))
}

/**
 * The stores of a store's signal a query may be pointed at, by registered name: only while the cluster's answer for that signal is
 * `on` and it names more than one (one store leaves no choice to make, so the picker is not drawn). A name the query already holds
 * that the cluster no longer lists stays in the list, so an old document is shown as it is and never rewritten by opening it.
 */
export function sourceChoicesFor(s: ObsSources, store: string | undefined, current?: string): StoreFeature[] {
  const signal = signalOfStore(store || 'prometheus')
  if (!signal || s[signal].state !== 'on') return []
  const choices = s[signal].choices
  const stale = !!current && !choices.some((c) => c.name === current)
  if (choices.length < 2 && !stale) return []
  return stale ? [...choices, { name: current, kind: store || 'prometheus', default: false, shared: false, nodeGraph: false }] : choices
}

/** What a pick is saved as: the store the cluster marks default is saved as no `source` (the read it always was), another by its name. */
export function sourceToSave(choices: StoreFeature[], picked: string): string | undefined {
  if (!picked || choices.some((c) => c.name === picked && c.default)) return undefined
  return picked
}

/** The name a picker shows selected: the held name, else the default store's. */
export function sourceShown(choices: StoreFeature[], held: string | undefined): string {
  return held || choices.find((c) => c.default)?.name || ''
}

/** A choice's label: the name it shows, else the name it was registered under. */
export function sourceLabel(c: StoreFeature): string {
  return c.displayName || c.name
}

/**
 * Whether a store name an address or a query holds can be read here: `ok` for none (the default store), `wait` while the cluster's
 * answer for the signal is not in (nothing is run on a guess), `missing` when the cluster lists no store of that name.
 */
export function sourceStanding(s: ObsSources, store: string | undefined, source: string | undefined): 'ok' | 'wait' | 'missing' {
  if (!source) return 'ok'
  const signal = signalOfStore(store || 'prometheus')
  if (!signal) return 'missing'
  const state = s[signal].state
  if (state === 'unknown') return 'wait'
  return state === 'on' && s[signal].choices.some((c) => c.name === source) ? 'ok' : 'missing'
}
