// A dashboard's alert lane: the alerts of its cluster as the alert inbox lists them (firing, stale, resolved: the states the
// inbox gives and no other), the ones that overlap the time range shown, each opening the alert in the inbox, where
// "Investigate now" is. The lane reads the inbox once for the dashboard (not per panel, not per range change) and asks
// again every 60 s while the tab is shown. A dashboard asks for it in its `ext` (`kubeast.alertLane`); one that does not asks nothing.

import type { Spec } from './model'
import type { AlertInboxItem, AlertInboxStatus } from '@/services/api/alertInbox'

export const ALERT_LANE_KEY = 'kubeast.alertLane'

/** How often the lane asks again while shown, and how many alerts one read asks for (the inbox's most recent). */
export const LANE_EVERY_MS = 60_000
export const LANE_READ_LIMIT = 100
/** The most rows the lane draws. */
export const LANE_ROWS_MAX = 20

/** Whether the dashboard asks for the lane: only `{ "enabled": true }` does. */
export function alertLaneOn(spec: Pick<Spec, 'ext'>): boolean {
  const raw = (spec.ext ?? {})[ALERT_LANE_KEY] as { enabled?: unknown } | undefined
  return !!raw && typeof raw === 'object' && raw.enabled === true
}

const ORDER: AlertInboxStatus[] = ['firing', 'stale', 'resolved']

export interface LaneView {
  rows: AlertInboxItem[]
  counts: Record<AlertInboxStatus, number>
  /** alerts in the range beyond the rows drawn */
  more: number
}

/** The alerts that were open at some time in the range (started before its end, not resolved before its start), firing first, then stale, then resolved, newest first in each. */
export function laneOf(items: readonly AlertInboxItem[], fromMs: number, toMs: number): LaneView {
  const inRange = items.filter((a) => {
    const start = Date.parse(a.starts_at)
    if (!Number.isFinite(start) || start > toMs) return false
    if (a.status !== 'resolved' || !a.resolved_at) return true
    const end = Date.parse(a.resolved_at)
    return !Number.isFinite(end) || end >= fromMs
  })
  const counts: Record<AlertInboxStatus, number> = { firing: 0, stale: 0, resolved: 0 }
  for (const a of inRange) if (a.status in counts) counts[a.status]++
  const known = inRange.filter((a) => a.status in counts)
  known.sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || Date.parse(b.starts_at) - Date.parse(a.starts_at))
  return { rows: known.slice(0, LANE_ROWS_MAX), counts, more: Math.max(0, known.length - LANE_ROWS_MAX) }
}

/**
 * Whether the read alerts cover the range: false when the inbox holds more than was read and the oldest read one is newer
 * than the range's start (the inbox lists firing ones first, then the rest newest first, so what was left out is older),
 * or when open ones that went quiet were left out. A lane over such a read cannot say "none".
 */
export function laneCovers(items: readonly AlertInboxItem[], total: number, counts: Partial<Record<AlertInboxStatus, number>>, fromMs: number): boolean {
  if (total <= items.length) return true
  if ((counts.stale ?? 0) > items.filter((a) => a.status === 'stale').length) return false
  const rest = items.filter((a) => a.status !== 'firing').map((a) => Date.parse(a.last_received_at))
  if (rest.length === 0 || rest.some((n) => !Number.isFinite(n))) return false
  return Math.min(...rest) < fromMs
}

/** Which reads the lane makes: none unless asked for, permitted, settled and with a range; the inbox itself only once the cluster's features say it is on. */
export function laneReads(a: { on: boolean; permitted: boolean; settled: boolean; fromMs: number; toMs: number; inbox: 'wait' | 'on' | 'off' | 'aiOff' }): { features: boolean; inbox: boolean } {
  const valid = a.on && a.permitted && a.settled && a.fromMs > 0 && a.toMs > a.fromMs
  return { features: valid, inbox: valid && a.inbox === 'on' }
}
