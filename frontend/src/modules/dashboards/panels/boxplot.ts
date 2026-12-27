// A box plot's numbers, made from the series a panel's queries already read (no query of its own): for each series the
// quartiles of its values over the range, the whiskers (the furthest values within 1.5 times the box's height) and the
// values beyond them.

import type { Frame } from '../queries'

/** The most boxes drawn; a series past it is counted, not drawn. */
export const BOX_MAX = 50
/** The most values past a whisker one box draws as points. */
export const OUTLIERS_MAX = 20

export interface BoxStats {
  name: string
  // the values the box was made from (not null, not NaN)
  count: number
  min: number
  q1: number
  median: number
  q3: number
  max: number
  whiskerLow: number
  whiskerHigh: number
  outliers: number[]
}

/** A quantile of an ascending list by linear interpolation between the two nearest values (as Prometheus's quantile_over_time). */
export function quantileOf(sorted: number[], q: number): number {
  if (sorted.length === 1) return sorted[0]
  const at = q * (sorted.length - 1)
  const lo = Math.floor(at)
  const hi = Math.ceil(at)
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo)
}

/** At most `max` of the values past the whiskers (ascending): the furthest of each side in turn, so neither side is dropped. */
function outliersOf(outside: number[], q1: number, max: number): number[] {
  if (outside.length <= max) return outside
  const low = outside.filter((v) => v < q1)
  const high = outside.filter((v) => v >= q1).reverse()
  const kept: number[] = []
  for (let i = 0; kept.length < max; i++) {
    if (i < low.length) kept.push(low[i])
    if (i < high.length && kept.length < max) kept.push(high[i])
  }
  return kept.sort((a, b) => a - b)
}

/** One series' box, or none when it has no value. */
export function boxStats(name: string, values: (number | null)[]): BoxStats | null {
  const real = values.filter((v): v is number => v !== null && Number.isFinite(v)).sort((a, b) => a - b)
  if (real.length === 0) return null
  const q1 = quantileOf(real, 0.25)
  const median = quantileOf(real, 0.5)
  const q3 = quantileOf(real, 0.75)
  const reach = 1.5 * (q3 - q1)
  const inside = real.filter((v) => v >= q1 - reach && v <= q3 + reach)
  const outside = real.filter((v) => v < q1 - reach || v > q3 + reach)
  return {
    name, count: real.length, min: real[0], q1, median, q3, max: real[real.length - 1],
    whiskerLow: inside[0], whiskerHigh: inside[inside.length - 1],
    outliers: outliersOf(outside, q1, OUTLIERS_MAX),
  }
}

/** The boxes of a panel's series (at most BOX_MAX, in the order read) and how many series were left out, those with no value not counted. */
export function boxesOf(frames: { name: string; values: Frame['values'] }[]): { boxes: BoxStats[]; left: number } {
  const all = frames.map((f) => boxStats(f.name, f.values)).filter((b): b is BoxStats => b !== null)
  return { boxes: all.slice(0, BOX_MAX), left: Math.max(0, all.length - BOX_MAX) }
}

/** The position of a value on a line from 0 to `width` over the domain; the domain of no spread is the middle. */
export function scaleOf(value: number, lo: number, hi: number, width: number): number {
  return hi > lo ? ((value - lo) / (hi - lo)) * width : width / 2
}
