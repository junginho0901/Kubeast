// Why a panel has nothing to draw, told from what it already holds (no query is added for it).

import { NUMERIC_KINDS, type PanelRequest } from '../queries'
import type { PanelResult } from './common'

/** How many of the requests were sent: the ones that were not skipped. */
export const sentCount = (requests: PanelRequest[]): number => requests.filter((r) => r.kind !== 'skipped').length

/** Series came back and every value in them is empty: the line is there, nothing on it. */
export function allValuesEmpty(result: PanelResult | null | undefined): boolean {
  const frames = result?.frames ?? []
  return frames.length > 0 && frames.every((f) => f.text === undefined && !f.histograms?.length && f.values.every((v) => v === null || v === undefined || Number.isNaN(v)))
}

/** A 32-hex trace ID or a trace_id field in a log query: the lines were asked for by a trace. */
const TRACE_IN_QUERY = /\b[0-9a-f]{32}\b|\btrace[_.]?id\b/i

export type StoreEmpty = 'traceLogs' | 'logs' | 'traces'

/** What the requests sent read from, when an empty answer should say more than "No data": a log search (by a trace or not) or a trace search. */
export function storeEmptyOf(requests: PanelRequest[]): StoreEmpty | null {
  const logs = requests.find((r) => r.kind === 'logs')
  if (logs && logs.kind === 'logs') return TRACE_IN_QUERY.test(logs.expr) ? 'traceLogs' : 'logs'
  if (requests.some((r) => r.kind === 'traceSearch')) return 'traces'
  return null
}

/** The sent queries as an error block lists them: reference and expression, the expression cut at `chars`. */
export function sentQueriesOf(requests: PanelRequest[], chars = 300): { refId: string; expr: string }[] {
  // cut by code points, so a surrogate pair is never split
  const cut = (expr: string): string => {
    const points = Array.from(expr)
    return points.length > chars ? `${points.slice(0, chars).join('')}…` : expr
  }
  return requests.flatMap((r) => (r.kind !== 'skipped' && 'expr' in r && r.expr ? [{ refId: r.refId, expr: cut(r.expr) }] : []))
}

// kinds that draw numbers: an answer of text only has nothing for them but a table (the table panel writes text itself)
const NUMBER_KINDS = NUMERIC_KINDS.filter((k) => k !== 'table' && k !== 'datagrid')

/**
 * The data shape an answer has when a panel of a number kind gets frames and not one number: every frame is the text of
 * an instant string query (the "no numeric field" branch). The frames of this console always hold times and a name, so
 * "no string field" cannot arise; "no time field" arises only after a transformation (noTimeField); a query that was
 * not sent says why as a skipped note ("cannot draw").
 */
export function noNumericField(result: PanelResult | null | undefined, kind: string): boolean {
  const frames = result?.frames ?? []
  return NUMBER_KINDS.includes(kind) && frames.length > 0 && frames.every((f) => f.text !== undefined && f.values.every((v) => v === null || v === undefined || Number.isNaN(v)))
}

// kinds that draw values over time
const TIME_KINDS = ['timeseries', 'state-timeline', 'status-history', 'heatmap', 'candlestick']

/**
 * The data shape a transformation can leave: the frames come from tables that hold no time field (their times are row
 * numbers), for a kind that draws over time. The answer read always holds times, so this needs a transformation.
 */
export function noTimeField(result: PanelResult | null | undefined, kind: string): boolean {
  return timelessQueries(result, kind).all
}

/** The queries (refIds) whose frames hold no time field, for a kind over time, and whether that is every frame. */
export function timelessQueries(result: PanelResult | null | undefined, kind: string, known?: string[]): { all: boolean; refIds: string[]; others: boolean } {
  const frames = result?.frames ?? []
  if (!TIME_KINDS.includes(kind) || frames.length === 0) return { all: false, refIds: [], others: false }
  const found = [...new Set(frames.filter((f) => f.timeless === true).map((f) => f.refId))]
  // a name that is not one of the panel's queries (a transformation's own output) is not shown as a query
  const refIds = known ? found.filter((r) => known.includes(r)) : found
  return { all: frames.every((f) => f.timeless === true), refIds, others: refIds.length < found.length }
}
