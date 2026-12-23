import type { PanelResult } from '../panels/common'
import { allValuesEmpty } from '../panels/emptyReason'

/** A read that came back with nothing to draw: no series, a series of empty values, no log lines, no traces. */
export function resultIsEmpty(result: PanelResult | null | undefined): boolean {
  if (!result) return false
  if ((result.traces?.length ?? 0) > 0 || result.trace || result.logs.length > 0) return false
  return result.frames.length === 0 || allValuesEmpty(result)
}
