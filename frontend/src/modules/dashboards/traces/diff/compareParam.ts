// The address of a comparison: ?compare=<trace ID>,<trace ID> opens the two traces side by side (TraceCompareDrawer) over
// whatever screen it is set, as ?trace= opens one. Two IDs and no more; anything else is no comparison.

import { TRACE_ID } from '../traceModel'

export const COMPARE_PARAM = 'compare'

/** The two trace IDs (lower case) of a query string, or null unless it holds exactly two different valid ones. */
export function compareIdsOf(search: string): [string, string] | null {
  const raw = new URLSearchParams(search).get(COMPARE_PARAM)
  if (raw === null) return null
  const ids = raw.split(',')
  if (ids.length !== 2 || !ids.every((i) => TRACE_ID.test(i))) return null
  const [a, b] = ids.map((i) => i.toLowerCase())
  return a === b ? null : [a, b]
}

// Where each of the two is read, in their order: the cluster and trace store of the search row it was picked from (empty:
// the cluster selected in the console, and its default store), as ?trace= carries them for the drawer.
const CLUSTER_PARAM = 'compareCluster'
const SOURCE_PARAM = 'compareSource'

export interface ComparedFrom {
  cluster?: string
  source?: string
}

export function compareFromOf(search: string): [ComparedFrom, ComparedFrom] {
  const params = new URLSearchParams(search)
  const clusters = params.getAll(CLUSTER_PARAM)
  const sources = params.getAll(SOURCE_PARAM)
  const at = (i: number): ComparedFrom => ({
    ...(clusters[i] && clusters[i].length <= 200 ? { cluster: clusters[i] } : {}),
    ...(sources[i] && sources[i].length <= 200 ? { source: sources[i] } : {}),
  })
  return [at(0), at(1)]
}

/** The query string with compare=<a>,<b> set (and where each is read, if given), every other parameter kept, with its "?". */
export function withCompare(search: string, a: string, b: string, from: readonly (ComparedFrom | undefined)[] = []): string {
  const params = new URLSearchParams(search)
  params.set(COMPARE_PARAM, `${a},${b}`)
  params.delete(CLUSTER_PARAM)
  params.delete(SOURCE_PARAM)
  if (from.some((f) => f?.cluster || f?.source)) {
    for (const i of [0, 1]) {
      params.append(CLUSTER_PARAM, from[i]?.cluster ?? '')
      params.append(SOURCE_PARAM, from[i]?.source ?? '')
    }
  }
  return `?${params.toString()}`
}

/** The query string without compare, with its "?", or "" when nothing is left. */
export function withoutCompare(search: string): string {
  const params = new URLSearchParams(search)
  params.delete(COMPARE_PARAM)
  params.delete(CLUSTER_PARAM)
  params.delete(SOURCE_PARAM)
  const rest = params.toString()
  return rest ? `?${rest}` : ''
}
