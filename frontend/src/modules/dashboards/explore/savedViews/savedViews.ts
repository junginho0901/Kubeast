// Explore's saved views: the pure parts. A view is a search kept on the server (dashboards-service, /dashboards/saved-views)
// under the signal it opens on; its state is what Explore's address holds (store, query, kind, range, namespace) plus the
// store's name, so opening it writes those back to the address and Explore runs it as a link does.

import type { QueryStore } from '../completion'
import { addressNamespace } from '../exploreAddress'

export type ViewSignal = 'metrics' | 'logs' | 'traces'
export type Visibility = 'private' | 'shared'

export const VIEW_TITLE_MAX = 100
export const VIEW_STATE_MAX_BYTES = 16 << 10
export const READ = 'resource.dashboard.read'
export const WRITE = 'resource.dashboard.write'

export interface ViewState {
  store: string
  expr: string
  // the store's name; '' is the cluster's default store
  source: string
  from: string
  to: string
  kind?: string
  namespace?: string
}

export interface ViewSummary {
  id: string
  title: string
  signal: string
  cluster: string
  visibility: Visibility
  owner_user_id: string
  // the person may remove it; an older service leaves it out
  can_delete?: boolean
  updated_at: string
}

export interface ViewEnvelope extends ViewSummary {
  state: Partial<ViewState>
}

export interface ViewList {
  items: ViewSummary[]
  total?: number
  // the page was full: more views are kept than are listed
  more?: boolean
  next?: string
}

const SIGNALS: Record<QueryStore, ViewSignal> = { prometheus: 'metrics', loki: 'logs', victorialogs: 'logs', tempo: 'traces' }

/** The signal a store's views are kept under. */
export const signalOf = (store: QueryStore): ViewSignal => SIGNALS[store]

const DEFAULT_RANGE = { from: 'now-1h', to: 'now' }

/** What a view keeps, from the box's text and the address the screen holds (nothing is read from the server). */
export function stateFrom(store: QueryStore, expr: string, source: string, p: URLSearchParams): ViewState {
  const state: ViewState = { store, expr, source, from: p.get('from') ?? DEFAULT_RANGE.from, to: p.get('to') ?? DEFAULT_RANGE.to }
  const kind = p.get('kind')
  if (kind) state.kind = kind
  const ns = addressNamespace(p, store).namespace
  if (ns) state.namespace = ns
  return state
}

/** Whether the state would be sent: a query, and a size the service takes. */
export function stateRefusal(state: ViewState): 'empty' | 'tooBig' | null {
  if (state.expr.trim() === '') return 'empty'
  return new TextEncoder().encode(JSON.stringify(state)).length > VIEW_STATE_MAX_BYTES ? 'tooBig' : null
}

/** A title to start from: the query's first line, cut. */
export function defaultTitle(expr: string): string {
  const line = expr.trim().split('\n')[0] ?? ''
  return line.length > 60 ? `${line.slice(0, 59)}…` : line
}

/** The title as it is sent (trimmed); null when it is empty or longer than the service takes. */
export function titleToSend(title: string): string | null {
  const t = title.trim()
  return t === '' || [...t].length > VIEW_TITLE_MAX ? null : t
}

/** The address a view opens: the same keys Explore writes when it runs a query, for the cluster the view was kept on. */
export function openSearch(v: { cluster: string; state: Partial<ViewState> }): string {
  const s = v.state
  const p = new URLSearchParams()
  if (v.cluster && v.cluster !== '*') p.set('cluster', v.cluster)
  if (s.store) p.set('store', s.store)
  if (s.source) p.set('source', s.source)
  if (s.expr) p.set('expr', s.expr)
  if (s.kind) p.set('kind', s.kind)
  p.set('from', s.from ?? DEFAULT_RANGE.from)
  p.set('to', s.to ?? DEFAULT_RANGE.to)
  if (s.namespace) p.set('namespace', s.namespace)
  return `?${p.toString()}`
}

export interface Gate {
  // resource.dashboard.read / .write on the cluster, and whether a grant there is limited to namespaces
  read: boolean
  write: boolean
  namespaces: string[] | null
}

/** What the tools show: nothing without a cluster or the right to read there; saving only for a writer not limited to namespaces. */
export function viewsGate(g: Gate, cluster: string | undefined): { list: boolean; save: boolean } {
  if (!cluster || !g.read || g.namespaces?.length === 0) return { list: false, save: false }
  return { list: true, save: g.write && !g.namespaces?.length }
}
