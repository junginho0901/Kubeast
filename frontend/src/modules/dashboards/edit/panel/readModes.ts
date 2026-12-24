// What a query card says about its own read (series, time taken, the step sent, a one-line error) and the rows of the
// result table, made from the requests the preview sent and the answers the query cache holds. Nothing here reads a store.

import type { Frame, PanelRequest, RequestResult } from '../../queries'
import { errorText } from '../../variableState'
import { wholeReadSamples } from '../../queryOptions'

/** The kinds whose "Auto" read is an instant one: a table and a gauge show one value a series. */
export const autoInstant = (kind: string): boolean => kind === 'table' || kind === 'gauge'

/** The queries with every Auto card's instant set for the kind; the same array when none differs. */
export function followKind<Q extends { readAs?: string; instant?: boolean }>(queries: Q[], kind: string): Q[] {
  const want = autoInstant(kind)
  if (!queries.some((q) => q.readAs === 'auto' && !!q.instant !== want)) return queries
  return queries.map((q) => (q.readAs === 'auto' && !!q.instant !== want ? { ...q, instant: want } : q))
}

/** A step in seconds as the person writes it: 15 -> 15s, 300 -> 5m, 3600 -> 1h, 90 -> 90s. */
export function formatStep(sec: number): string {
  if (sec >= 86400 && sec % 86400 === 0) return `${sec / 86400}d`
  if (sec >= 3600 && sec % 3600 === 0) return `${sec / 3600}h`
  if (sec >= 60 && sec % 60 === 0) return `${sec / 60}m`
  return `${sec}s`
}

const ERROR_CHARS = 160

/** The first line of a failure, cut so that it stays one line on the card head. */
export function oneLine(err: unknown): string {
  const first = errorText(err).split('\n').find((l) => l.trim() !== '') ?? ''
  const line = first.trim()
  return line.length > ERROR_CHARS ? `${line.slice(0, ERROR_CHARS - 1)}…` : line
}

/** What the query cache holds for one request (a disabled observer of its key). */
export interface ReadSnap {
  isFetching: boolean
  isError: boolean
  error?: unknown
  data?: RequestResult
}

export interface CardStatus {
  refId: string
  reading: boolean
  // the answer's series (a log query: lines); none while there is no answer
  series?: number
  lines?: number
  tookMs?: number
  // the step sent, in seconds: a range read only
  stepSec?: number
  instant?: boolean
  // the samples the store said it read for the last answer (stats=all); null when it said none, none for a read that has no such count
  samples?: number | null
  // the first line of the failure
  error?: string
}

/** The card head's state of one request. A request that was not sent has none. */
export function cardStatus(request: PanelRequest, snap: ReadSnap | undefined): CardStatus | null {
  if (request.kind === 'skipped') return null
  const out: CardStatus = { refId: request.refId, reading: !!snap?.isFetching }
  if ('step' in request && !('instant' in request && request.instant)) out.stepSec = request.step
  if ('instant' in request && request.instant) out.instant = true
  if (snap?.isError) out.error = oneLine(snap.error)
  else if (snap?.data) {
    if (snap.data.logs !== undefined && snap.data.frames.length === 0) out.lines = snap.data.logs.length
    else out.series = snap.data.frames.length + (snap.data.moreSeries ?? 0)
    if (snap.data.tookMs !== undefined) out.tookMs = snap.data.tookMs
    const said = wholeReadSamples(snap.data.cost)
    if (said !== undefined) out.samples = said
  }
  return out
}

/** The statuses by query letter; a letter sent twice keeps the last. */
export function cardStatuses(requests: PanelRequest[], snaps: (ReadSnap | undefined)[]): Record<string, CardStatus> {
  const out: Record<string, CardStatus> = {}
  requests.forEach((r, i) => {
    const s = cardStatus(r, snaps[i])
    if (s) out[r.refId] = s
  })
  return out
}

export interface ResultRow {
  refId: string
  name: string
  // seconds since 1970; none for an instant read
  time?: number
  value: number | null
}

export interface ResultRows {
  rows: ResultRow[]
  // the points the frames hold in all: more than the rows when the table was cut
  total: number
}

/** The answer's points as rows, series after series, at most `limit` of them. An instant read is one row a series without a time. */
export function resultRows(frames: readonly Frame[], limit: number): ResultRows {
  const rows: ResultRow[] = []
  let total = 0
  for (const f of frames) {
    const instant = f.number === true || (f.values.length <= 1 && f.times.length <= 1 && f.text !== undefined)
    for (let i = 0; i < f.values.length; i++) {
      total += 1
      if (rows.length >= limit) continue
      rows.push({ refId: f.refId, name: f.name, ...(instant ? {} : { time: f.times[i] }), value: f.values[i] })
    }
  }
  return { rows, total }
}
