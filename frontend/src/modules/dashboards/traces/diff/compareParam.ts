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

/** The query string with compare=<a>,<b> set, every other parameter kept, with its "?". */
export function withCompare(search: string, a: string, b: string): string {
  const params = new URLSearchParams(search)
  params.set(COMPARE_PARAM, `${a},${b}`)
  return `?${params.toString()}`
}

/** The query string without compare, with its "?", or "" when nothing is left. */
export function withoutCompare(search: string): string {
  const params = new URLSearchParams(search)
  params.delete(COMPARE_PARAM)
  const rest = params.toString()
  return rest ? `?${rest}` : ''
}
