// A logs panel's long range is read newest first in growing windows (HyperDX's searchWindows): the last 15 minutes, then
// the 6 hours before, the 12 hours before that and the 24, and the rest, until the lines asked for are in. A range of 15
// minutes or less is one read. A busy stream fills the panel from its first window and never reads the hours behind it.

import { onSessionChange } from '@/services/auth'

const MIN = 60_000
// the age, from the range's end, at which each window ends
export const LOG_WINDOW_AGES_MS = [15 * MIN, 6 * 60 * MIN, 12 * 60 * MIN, 24 * 60 * MIN]

// A range of this length or less is one read: its first window would be a quarter of it, and a second read on a quiet
// stream costs the person's log minute more than the window saves.
export const LOG_WINDOW_MIN_RANGE_MS = 60 * MIN

export interface LogWindow {
  startMs: number
  endMs: number
}

/**
 * The windows of [startMs, endMs], newest first. An older window ends where the newer one starts: the log store reads
 * a window from its start up to, not including, its end, so no line falls between two windows and none is in both.
 * VictoriaLogs' HTTP query says "The `end` arg is exclusive, so the `[start ... end)` time range is matched"
 * (docs.victoriametrics.com/victorialogs/querying, read 2026-12-09) and Loki's query_range returns "results with
 * timestamp lower than" `end` (grafana.com/docs/loki/latest/reference/loki-http-api); the server sends both ends as given.
 */
export function logWindows(startMs: number, endMs: number): LogWindow[] {
  if (endMs - startMs <= LOG_WINDOW_MIN_RANGE_MS) return [{ startMs, endMs }]
  const out: LogWindow[] = []
  let newest = endMs
  for (const age of LOG_WINDOW_AGES_MS) {
    const edge = endMs - age
    if (edge <= startMs) break
    out.push({ startMs: edge, endMs: newest })
    newest = edge
  }
  out.push({ startMs, endMs: newest })
  return out
}

// A stream too quiet to fill the panel would read every window on every refresh (four or five reads where one was).
// What a read of all the windows found is kept for the next one: a query that did not fill its limit is read whole next
// time, one read as before, until a read of it fills the limit again. In this tab's memory only, forgotten with the
// sign-in, and bounded.
const QUIET_MAX = 500
const quiet = new Set<string>()
onSessionChange(() => quiet.clear())

/** The key of a log read for the quiet note: the query, its store and its limit, not its range. */
export const quietKey = (cluster: string, source: string | undefined, expr: string, limit: number): string => JSON.stringify([cluster, source ?? '', expr, limit])

export const isQuiet = (key: string): boolean => quiet.has(key)

export function noteQuiet(key: string, isQuietNow: boolean): void {
  quiet.delete(key)
  if (!isQuietNow) return
  quiet.add(key)
  if (quiet.size > QUIET_MAX) quiet.delete(quiet.values().next().value as string)
}

/** Forgets what was noted (the tests). */
export const clearQuiet = (): void => quiet.clear()
