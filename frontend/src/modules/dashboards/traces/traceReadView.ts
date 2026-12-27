// What the trace drawer draws for one read: a read that failed after an earlier one succeeded keeps that trace on screen
// with a note (the trace did not change because a second read failed); a read that never succeeded shows its failure.

export type TraceReadView = 'no_cluster' | 'loading' | 'shown' | 'stale' | 'not_found' | 'failed'

/** Whether a failed read says the trace is not there: the store's own answer, not another 404 (no store, no such store, a Service that is gone). */
export const isTraceNotFound = (status: number | undefined, reason: string): boolean => status === 404 && reason === 'trace not found'

export function traceReadView(input: { cluster: string; hasData: boolean; failed: boolean; notFound: boolean }): TraceReadView {
  if (!input.cluster) return 'no_cluster'
  if (input.hasData) return input.failed ? 'stale' : 'shown'
  if (input.failed) return input.notFound ? 'not_found' : 'failed'
  return 'loading'
}
