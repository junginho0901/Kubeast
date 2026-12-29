import { drawnOf, type Facts } from '../ai/facts'
import { drawnRange } from '../ai/thresholdScale'
import type { PanelResult } from '../panels/common'
import { allValuesEmpty } from '../panels/emptyReason'

/** A read that came back with nothing to draw: no series, a series of empty values, no log lines, no traces. */
export function resultIsEmpty(result: PanelResult | null | undefined): boolean {
  if (!result) return false
  if ((result.traces?.length ?? 0) > 0 || result.trace || result.logs.length > 0) return false
  return result.frames.length === 0 || allValuesEmpty(result)
}

interface Run { expr: string; cluster?: string }
interface Read { loading: boolean; refreshing: boolean; error?: unknown; result?: PanelResult | null }

// the last run is of the query now in the box, on the cluster now selected, and ended with no error
const ended = (ran: Run | null, read: Read, draft: string, cluster?: string) => !!ran && ran.cluster === cluster && !read.loading && !read.refreshing && !read.error && draft.trim() === ran.expr

/** Whether the last run of the query now in the box ended with no error and nothing to draw. */
export function emptyRun(ran: Run | null, read: Read, draft: string, cluster?: string): boolean {
  return ended(ran, read, draft, cluster) && resultIsEmpty(read.result)
}

/** What the last run of the query now in the box drew, where it is known: never of another query, another cluster or an answer kept from before. */
export function drawnRun(ran: Run | null, read: Read, draft: string, cluster?: string): Facts['drawn'] {
  const r = read.result
  if (!r || !ended(ran, read, draft, cluster) || resultIsEmpty(r)) return undefined
  return drawnOf({ series: r.frames.length, log_lines: r.logs.length, traces: r.traces?.length, spans: r.trace?.spans.length, ...drawnRange(r.frames) })
}
