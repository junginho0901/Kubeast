// The series that have no value at the end of the range: a number, a gauge or a table cell shows their last one, which
// may be long past. Told from the answer already held (no query is added).

import type { PanelRequest } from '../queries'
import type { PanelResult } from './common'

/** How many series of range reads stopped more than two steps before the end, and the oldest such last value (seconds); null when none did. */
export function endedSeries(requests: PanelRequest[], result: PanelResult | null | undefined): { count: number; oldest: number } | null {
  let count = 0
  let oldest = Infinity
  for (const f of result?.frames ?? []) {
    const r = requests.find((x) => x.refId === f.refId)
    // a range read only: an instant read holds no time of its own
    if (!r || (r.kind !== 'prometheus' && r.kind !== 'logMetric') || r.instant || !f.step) continue
    let at = -1
    for (let i = f.values.length - 1; i >= 0; i--) if (f.values[i] !== null) { at = i; break }
    // the end the frame was read to: the requests may be of a fresher range whose answer is on its way
    if (at < 0 || (f.end ?? r.end) - f.times[at] <= 2 * f.step) continue
    count++
    oldest = Math.min(oldest, f.times[at])
  }
  return count > 0 ? { count, oldest } : null
}
