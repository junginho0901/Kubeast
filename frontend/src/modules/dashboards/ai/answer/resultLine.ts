// What a query that was run came back with, as the answer card says it: the kind of answer and the few numbers the code
// can stand behind. It never says the answer is right.

import { displayValue } from '../../format'
import { resultIsEmpty } from '../../explore/resultEmpty'
import type { PanelResult } from '../../panels/common'

export type ResultKind = 'series' | 'lines' | 'traces' | 'zeros' | 'nonumber' | 'empty' | 'outOfScope' | 'hidden' | 'error' | 'refused' | 'unavailable' | 'cancelled'

export interface ResultFacts {
  kind: ResultKind
  count: number
  // the series whose latest value is the largest, and that value in the query's unit
  top?: { name: string; value: string }
  // series past the most a panel draws
  more: number
  error?: string
  // metric names outside the person's Namespaces
  names?: string
  // the store answered only in part
  partial?: boolean
  // the store sent a warning of another kind
  warned?: boolean
  // that warning may mean series are missing
  missing?: boolean
  // the search gave as many traces as it was asked for
  atLimit?: boolean
}

export interface ResultRead {
  result?: PanelResult | null
  error?: string
  // the error is the console's own refusal (permission, limit), not the store's words
  refused?: boolean
  unavailable?: boolean
  cancelled?: boolean
  // part of the panel's answer is missing, which this query's rows may be
  gap?: boolean
}

/** Whether a store's warning says the answer is in part. */
export const partialOf = (warnings?: string[]) => (warnings ?? []).some((w) => /partial/i.test(w))
// PromQL's own remarks are on the query, not on the data
const warnedOf = (warnings?: string[]) => (warnings ?? []).some((w) => !/^PromQL (?:warning|info):/.test(w))
/** Whether a store's warnings leave it open that series are missing: any but PromQL's remarks and the note on a Service registration. */
export const mayMiss = (warnings?: string[]) => warnedOf((warnings ?? []).filter((w) => !w.includes('this metrics store is a Service')))

const lastNumber = (values: (number | null)[]): number | null => {
  for (let i = values.length - 1; i >= 0; i--) {
    const v = values[i]
    if (v !== null && Number.isFinite(v)) return v
  }
  return null
}

export function resultFacts(read: ResultRead, unit: string): ResultFacts | null {
  const none = (kind: ResultKind, more: Partial<ResultFacts> = {}): ResultFacts => ({ kind, count: 0, more: 0, ...more })
  if (read.cancelled) return none('cancelled')
  if (read.error) return none(read.refused ? 'refused' : 'error', { error: read.error })
  if (read.unavailable) return none('unavailable')
  const r = read.result
  if (!r) return null
  const partial = partialOf(r.warnings) ? { partial: true } : warnedOf(r.warnings) ? { warned: true } : {}
  const traces = r.traces?.length ?? (r.trace ? 1 : 0)
  if (r.frames.length === 0 && r.logs.length === 0 && traces === 0) {
    if (r.outOfScope?.length) return none('outOfScope', { names: r.outOfScope.join(', ') })
    if (r.hiddenSpans) return none('hidden')
  }
  const finite = r.frames.flatMap((f) => f.values.filter((v): v is number => v !== null && Number.isFinite(v)))
  // series whose points are all NaN or infinite (read as none) are there, without a number
  if (r.frames.length > 0 && finite.length === 0 && r.frames.some((f) => f.values.length > 0)) return { kind: 'nonumber', count: r.frames.length, more: r.moreSeries, ...partial }
  if (resultIsEmpty(r)) return read.gap ? null : none('empty', !partial.partial && mayMiss(r.warnings) ? { warned: true, missing: true } : partial)
  if (r.frames.length === 0) {
    if (r.logs.length > 0) return { kind: 'lines', count: r.logs.length, more: 0, ...partial }
    return { kind: 'traces', count: traces, more: 0, ...partial, ...(r.search && traces >= r.search.limit ? { atLimit: true } : {}) }
  }
  if (finite.length > 0 && finite.every((v) => v === 0)) return read.gap ? null : { kind: 'zeros', count: r.frames.length, more: r.moreSeries, ...partial }
  let top: { name: string; value: number } | undefined
  for (const f of r.frames) {
    const value = lastNumber(f.values)
    if (value !== null && (!top || value > top.value)) top = { name: f.name, value }
  }
  return {
    kind: 'series', count: r.frames.length, more: r.moreSeries, ...partial,
    ...(top ? { top: { name: top.name, value: displayValue(top.value, unit ? { unit } : undefined).text } } : {}),
  }
}

/** A span of time: in its largest whole unit (90m, 1h, 7d), else in its two largest (7h 13m). */
export function spanText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  const units = [[86400, 'd'], [3600, 'h'], [60, 'm'], [1, 's']] as const
  const i = units.findIndex(([size]) => s >= size)
  if (i < 0) return '0s'
  // a whole number of a unit, when it is not too many of them to read at once
  const whole = units.slice(i).find(([size]) => s % size === 0)!
  if (s / whole[0] < 100) return `${s / whole[0]}${whole[1]}`
  const [size, unit] = units[i]
  const next = units[i + 1]
  const rest = next ? Math.floor((s % size) / next[0]) : 0
  return rest > 0 ? `${Math.floor(s / size)}${unit} ${rest}${next[1]}` : `${Math.floor(s / size)}${unit}`
}
