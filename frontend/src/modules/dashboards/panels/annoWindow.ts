// The range a click on a row of an annotations list moves the dashboard to: the time of the row with a span before and
// after it (the panel's options navigateBefore and navigateAfter, written as 10m, 1h; 10 minutes each by default).

import { parseSpan } from '../timeCompare'

export const ANNO_WINDOW_DEFAULT_MS = 10 * 60_000
/** The longest span taken before or after a row, so a mistyped option is no range of years. */
export const ANNO_WINDOW_MAX_MS = 30 * 86_400_000

function spanOf(v: unknown): number {
  const ms = typeof v === 'string' ? parseSpan(v) : null
  return ms !== null && ms > 0 ? Math.min(ms, ANNO_WINDOW_MAX_MS) : ANNO_WINDOW_DEFAULT_MS
}

export function annoWindow(atMs: number, options: Record<string, unknown> | undefined, nowMs: number): { fromMs: number; toMs: number } {
  const before = spanOf(options?.navigateBefore)
  const after = spanOf(options?.navigateAfter)
  // never past now: a range with no time yet to read
  return { fromMs: atMs - before, toMs: Math.min(atMs + after, Math.max(nowMs, atMs)) }
}
