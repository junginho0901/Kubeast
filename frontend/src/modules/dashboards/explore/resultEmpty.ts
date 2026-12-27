import type { PanelResult } from '../panels/common'
import { allValuesEmpty } from '../panels/emptyReason'

/** A read that came back with nothing to draw: no series, a series of empty values, no log lines, no traces. */
export function resultIsEmpty(result: PanelResult | null | undefined): boolean {
  if (!result) return false
  if ((result.traces?.length ?? 0) > 0 || result.trace || result.logs.length > 0) return false
  return result.frames.length === 0 || allValuesEmpty(result)
}

/** Whether the last run of the query now in the box ended with no error and nothing to draw. */
export function emptyRun(ran: { expr: string } | null, read: { loading: boolean; refreshing: boolean; error?: unknown; result?: PanelResult | null }, draft: string): boolean {
  return !!ran && !read.loading && !read.refreshing && !read.error && draft.trim() === ran.expr && resultIsEmpty(read.result)
}
