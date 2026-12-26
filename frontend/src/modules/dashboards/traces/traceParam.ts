// The address of a trace: the query parameter ?trace=<trace ID> that opens the trace drawer (TraceDrawer) on whatever
// screen it is set, over the cluster selected in the console, as ?detail= opens the resource drawer. A parameter of its
// own, so it never reads as a resource kind of ?detail= (a custom resource may be named Trace).

export const TRACE_PARAM = 'trace'

// A trace ID as k8s-service takes it (traces.CheckTraceID): up to 32 hex digits.
const TRACE_ID = /^[0-9a-fA-F]{1,32}$/

/** The trace ID of a query string (with or without its "?") in lower case when it is one, else null. */
export function traceIdOf(search: string): string | null {
  const id = new URLSearchParams(search).get(TRACE_PARAM)
  return id !== null && TRACE_ID.test(id) ? id.toLowerCase() : null
}

// The cluster the trace is read on, when it is not the one selected in the console (an exemplar of a dashboard that reads
// another cluster): the drawer asks that cluster as the person, so what it may read there is the cluster's answer.
export const TRACE_CLUSTER_PARAM = 'traceCluster'

/** The cluster a trace address names, or null for the cluster selected in the console. */
export function traceClusterOf(search: string): string | null {
  const c = new URLSearchParams(search).get(TRACE_CLUSTER_PARAM)
  return c && c.length <= 200 ? c : null
}

// The trace store it is read from, when a search of a store other than the default one found it. Not `source`: on Explore
// that names the store of whatever is on screen, a log store too.
export const TRACE_SOURCE_PARAM = 'traceSource'

/** The trace store a trace address names, or undefined for the default one. */
export function traceSourceOf(search: string): string | undefined {
  const s = new URLSearchParams(search).get(TRACE_SOURCE_PARAM)
  return s && s.length <= 200 ? s : undefined
}

/** The query string with trace=<traceId> set (with the cluster and trace store it is read on, if given) and every other parameter kept, with its "?". */
export function withTrace(search: string, traceId: string, cluster?: string, source?: string): string {
  const params = new URLSearchParams(search)
  params.set(TRACE_PARAM, traceId)
  if (cluster) params.set(TRACE_CLUSTER_PARAM, cluster)
  else params.delete(TRACE_CLUSTER_PARAM)
  if (source) params.set(TRACE_SOURCE_PARAM, source)
  else params.delete(TRACE_SOURCE_PARAM)
  return `?${params.toString()}`
}

/** The query string without trace, with its "?", or "" when nothing is left. */
export function withoutTrace(search: string): string {
  const params = new URLSearchParams(search)
  params.delete(TRACE_PARAM)
  params.delete(TRACE_CLUSTER_PARAM)
  params.delete(TRACE_SOURCE_PARAM)
  const rest = params.toString()
  return rest ? `?${rest}` : ''
}
