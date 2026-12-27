// What a query that was run came back with, as the answer card says it: the kind of answer and the few numbers the code
// can stand behind. It never says the answer is right.

import { displayValue } from '../../format'
import { resultIsEmpty } from '../../explore/resultEmpty'
import type { PanelResult } from '../../panels/common'

export type ResultKind = 'series' | 'lines' | 'traces' | 'zeros' | 'empty' | 'error'

export interface ResultFacts {
  kind: ResultKind
  count: number
  // the series whose latest value is the largest, and that value in the query's unit
  top?: { name: string; value: string }
  // series past the most a panel draws
  more: number
  error?: string
}

const lastNumber = (values: (number | null)[]): number | null => {
  for (let i = values.length - 1; i >= 0; i--) {
    const v = values[i]
    if (v !== null && Number.isFinite(v)) return v
  }
  return null
}

export function resultFacts(read: { result?: PanelResult | null; error?: string }, unit: string): ResultFacts | null {
  if (read.error) return { kind: 'error', count: 0, more: 0, error: read.error }
  const r = read.result
  if (!r) return null
  if (resultIsEmpty(r)) return { kind: 'empty', count: 0, more: 0 }
  const traces = r.traces?.length ?? (r.trace ? 1 : 0)
  if (r.frames.length === 0) return r.logs.length > 0 ? { kind: 'lines', count: r.logs.length, more: 0 } : { kind: 'traces', count: traces, more: 0 }
  const finite = r.frames.flatMap((f) => f.values.filter((v): v is number => v !== null && Number.isFinite(v)))
  if (finite.length > 0 && finite.every((v) => v === 0)) return { kind: 'zeros', count: r.frames.length, more: r.moreSeries }
  let top: { name: string; value: number } | undefined
  for (const f of r.frames) {
    const value = lastNumber(f.values)
    if (value !== null && (!top || value > top.value)) top = { name: f.name, value }
  }
  return {
    kind: 'series', count: r.frames.length, more: r.moreSeries,
    ...(top ? { top: { name: top.name, value: displayValue(top.value, unit ? { unit } : undefined).text } } : {}),
  }
}

/** A span of time in its largest whole unit: 90m, 1h, 7d. */
export function spanText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  for (const [size, unit] of [[86400, 'd'], [3600, 'h'], [60, 'm']] as const) if (s >= size && s % size === 0) return `${s / size}${unit}`
  return `${s}s`
}
