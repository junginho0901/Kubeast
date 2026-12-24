// What Explore's address holds, and when a change of it is a new run: a link opened from inside the console (a span's
// logs) changes the address of the page that is already drawn, so the query, range, store and cluster are read from it
// again, not only when the page first opens.

import { useEffect } from 'react'

/** What a run was made of, as far as the address says. */
export interface RunOf {
  store: string
  // the registered name of the store read ('' = the cluster's default)
  source?: string
  expr: string
  from: string
  to: string
  // the one namespace a log or trace read is made for ('' = none), by that namespace's console route
  namespace: string
}

const NAMESPACE = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/

/**
 * The namespace an address names for its store. `refused` when it names one that cannot be used: a namespace is a
 * Kubernetes name, and only a log or trace read goes through a namespace's route, so a metrics query with one does not run.
 */
export function addressNamespace(p: URLSearchParams, store: string): { namespace: string; refused: boolean } {
  const named = p.get('namespace')?.trim() ?? ''
  if (!named) return { namespace: '', refused: false }
  const usable = store !== 'prometheus' && NAMESPACE.test(named)
  return { namespace: usable ? named : '', refused: !usable }
}

/**
 * The namespace a Metrics address names (/metrics?from=&to=&namespace=): a valid name is kept for the page to show and to
 * start a query from, and no read is made through a namespace route. `named` is '' when the address has none or a bad one.
 */
export function metricsAddressNamespace(p: URLSearchParams): { named: string; refused: boolean } {
  const named = p.get('namespace')?.trim() ?? ''
  if (!named) return { named: '', refused: false }
  return NAMESPACE.test(named) ? { named, refused: false } : { named: '', refused: true }
}

/** A query to start from for a namespace: the memory its pods hold, a point to edit, never run by itself. */
export function namespaceStarterQuery(namespace: string): string {
  return `sum by (pod) (container_memory_working_set_bytes{namespace="${namespace}",container!=""})`
}

/** The run the address asks for, or null when it holds no query. */
export function addressRun(p: URLSearchParams, defaults: { from: string; to: string }, fallbackStore: (v: string | null) => string): RunOf | null {
  const expr = p.get('expr')?.trim()
  if (!expr) return null
  const store = fallbackStore(p.get('store'))
  const source = p.get('source')?.trim()
  return { store, ...(source ? { source } : {}), expr, from: p.get('from') ?? defaults.from, to: p.get('to') ?? defaults.to, namespace: addressNamespace(p, store).namespace }
}

/**
 * Whether the address asks for a run other than the one on screen: it holds a query, the cluster it names (if any) is the
 * one the console has chosen, and what ran differs in store, query or range (a cluster switched on the page alone does
 * not run the query again). A run the page made itself writes its own values to the address, so it is the same run and
 * nothing starts again.
 */
export function addressStartsRun(asked: RunOf | null, urlCluster: string | null, cluster: string, ran: RunOf | null): boolean {
  if (!asked || !cluster) return false
  if (urlCluster && urlCluster !== cluster) return false
  if (!ran) return true
  return ran.store !== asked.store || (ran.source ?? '') !== (asked.source ?? '') || ran.expr !== asked.expr || ran.from !== asked.from || ran.to !== asked.to || ran.namespace !== asked.namespace
}

export interface AddressRunInput {
  params: URLSearchParams
  defaults: { from: string; to: string }
  storeOf: (v: string | null) => string
  // the page has made its first run (or has none to make) and knows the kind of its store
  ready: boolean
  cluster: string
  ran: RunOf | null
  start: (asked: RunOf) => void
}

/**
 * An address changed under the open page (a span's "Logs for this span") asks for its query: `start` is called with the
 * run the address holds when it differs from the one on screen, so the box and the result follow the address as they do
 * when the page opens on it.
 */
export function useAddressRun(o: AddressRunInput): void {
  const key = o.params.toString()
  useEffect(() => {
    if (!o.ready) return
    const asked = addressRun(o.params, o.defaults, o.storeOf)
    if (asked && addressStartsRun(asked, o.params.get('cluster'), o.cluster, o.ran)) o.start(asked)
    // `o` is made again each render; the address, the store kinds and the cluster are what start a run
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, o.ready, o.cluster])
}
