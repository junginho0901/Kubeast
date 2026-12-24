// What a native histogram panel draws, from the samples a series' frame holds (Frame.histograms): the bars of one
// sample (an instant read) and the time × bucket grid of many (a range read). Nothing here reads a store.

import type { HistogramBucket, HistogramSample } from '@/services/api/types'
import { frameSteps } from '../gaps'

export const HEAT_MAX_COLUMNS = 100
export const HEAT_MAX_ROWS = 60
export const BARS_MAX_FRAMES = 6

export interface AreaBar {
  lower: number
  upper: number
  count: number
  // count per unit of the value axis: on a linear axis a bar's area (width × height) is its count
  density: number
}

/** The zero bucket (Prometheus's closed bucket around 0, as narrow as 2^-128 or as 0), drawn apart from the area bars. */
export interface ZeroBucket {
  count: number
  lower: number
  upper: number
}

export interface AreaBars {
  // the buckets other than the zero bucket
  bars: AreaBar[]
  zero: ZeroBucket | null
  // the value axis, which holds 0 where there is a zero bucket
  min: number
  max: number
  // the largest density of the bars at least one unit wide of AXIS_UNITS: a narrower bar never sets the scale
  maxDensity: number
  // the largest count of the bars and the zero bucket: the zero bucket's height is its count on this scale
  maxCount: number
  // buckets with an open end or no observations, not drawn
  undrawn: number
}

/** The width of the drawing the bars are laid out on, in units; a bar under one unit wide does not set the scale. */
export const AXIS_UNITS = 400
/** The zero bucket's own width, as a part of the axis. */
export const ZERO_WIDTH = 0.02

/** The zero bucket: closed on both sides and holding 0. */
export const isZeroBucket = (b: HistogramBucket): boolean => b.rule === 3 && b.lower !== null && b.upper !== null && b.lower <= 0 && b.upper >= 0

/**
 * One sample as bars on a linear value axis, each as wide as its bucket and as high as its density, so an area is a count.
 * The zero bucket is no area bar: it is as narrow as 2^-128 in client_golang's default and its density is astronomical,
 * so it is drawn as a marker of fixed width at 0, as high as its count.
 */
export function areaBars(sample: HistogramSample): AreaBars {
  const bars: AreaBar[] = []
  let zero: ZeroBucket | null = null
  let undrawn = 0
  for (const b of sample.buckets) {
    if (b.lower === null || b.upper === null || !(b.upper >= b.lower) || !(b.count > 0)) {
      undrawn++
      continue
    }
    if (isZeroBucket(b)) {
      zero = zero ? { count: zero.count + b.count, lower: Math.min(zero.lower, b.lower), upper: Math.max(zero.upper, b.upper) } : { count: b.count, lower: b.lower, upper: b.upper }
      continue
    }
    if (!(b.upper > b.lower)) {
      undrawn++
      continue
    }
    bars.push({ lower: b.lower, upper: b.upper, count: b.count, density: b.count / (b.upper - b.lower) })
  }
  bars.sort((a, b) => a.lower - b.lower || a.upper - b.upper)
  let min = bars.length ? bars[0].lower : 0
  let max = bars.length ? Math.max(...bars.map((b) => b.upper)) : 0
  if (zero) {
    min = Math.min(min, 0)
    max = Math.max(max, 0)
  }
  if (!(max > min)) {
    min = -1
    max = 1
  }
  const span = max - min
  const wide = bars.filter((b) => ((b.upper - b.lower) / span) * AXIS_UNITS >= 1)
  const scaleSet = wide.length ? wide : bars
  return {
    bars,
    zero,
    min,
    max,
    maxDensity: scaleSet.length ? Math.max(...scaleSet.map((b) => b.density)) : 0,
    maxCount: Math.max(zero?.count ?? 0, ...bars.map((b) => b.count)),
    undrawn,
  }
}

export interface HeatRow {
  lower: number | null
  upper: number | null
}

export interface HeatGrid {
  // Unix seconds of each column
  times: number[]
  // buckets from the lowest to the highest
  rows: HeatRow[]
  // counts[row][column], 0 where a sample has no such bucket
  counts: number[][]
  max: number
  // buckets past maxRows (those with the fewest observations), left out
  rowsCut: number
}

const key = (lower: number | null, upper: number | null) => `${lower}|${upper}`
// an open end sorts past every number
const at = (v: number | null, open: number) => (v === null ? open : v)

/**
 * The samples on a time axis of columns of one width: a step without a sample is an empty column, so a hole keeps its
 * place (gaps.ts), and past maxColumns a column spans several steps and averages the samples in it — none is left out.
 */
export function timeColumns(samples: HistogramSample[], step?: number, maxColumns = HEAT_MAX_COLUMNS): HistogramSample[] {
  if (samples.length < 2) return samples
  const [own] = frameSteps([{ refId: '', name: '', labels: {}, times: samples.map((s) => s.t), values: samples.map(() => 0), step }])
  const first = samples.reduce((n, s) => Math.min(n, s.t), Infinity)
  const last = samples.reduce((n, s) => Math.max(n, s.t), -Infinity)
  if (!own || !(last > first)) return samples
  const slots = Math.round((last - first) / own) + 1
  const per = Math.max(1, Math.ceil(slots / maxColumns))
  const columns: HistogramSample[][] = Array.from({ length: Math.ceil(slots / per) }, () => [])
  for (const s of samples) columns[Math.floor(Math.round((s.t - first) / own) / per)].push(s)
  return columns.map((held, c) => {
    if (held.length === 1) return held[0]
    if (held.length === 0) return { t: first + c * per * own, count: null, sum: null, buckets: [] }
    // the average of the samples, as a heatmap of `le` series folds its columns: a column holding fewer reads no lower
    const mean = (of: (s: HistogramSample) => number | null) => held.reduce((n, s) => n + (of(s) ?? 0), 0) / held.length
    return { t: first + c * per * own, count: mean((s) => s.count), sum: mean((s) => s.sum), buckets: held.flatMap((s) => s.buckets.map((b) => ({ ...b, count: b.count / held.length }))) }
  })
}

/** Samples as columns and distinct buckets as rows; at most maxRows (the busiest). */
export function heatGrid(samples: HistogramSample[], maxRows = HEAT_MAX_ROWS): HeatGrid {
  const cols = samples
  const total = new Map<string, { row: HeatRow; sum: number }>()
  for (const s of cols) {
    for (const b of s.buckets) {
      const k = key(b.lower, b.upper)
      const held = total.get(k) ?? { row: { lower: b.lower, upper: b.upper }, sum: 0 }
      held.sum += b.count
      total.set(k, held)
    }
  }
  let held = [...total.values()].filter((h) => h.sum > 0)
  const rowsCut = Math.max(0, held.length - maxRows)
  if (rowsCut > 0) held = held.sort((a, b) => b.sum - a.sum).slice(0, maxRows)
  const rows = held.map((h) => h.row).sort((a, b) => at(a.upper, Infinity) - at(b.upper, Infinity) || at(a.lower, -Infinity) - at(b.lower, -Infinity))
  const index = new Map(rows.map((r, i) => [key(r.lower, r.upper), i]))
  const counts = rows.map(() => cols.map(() => 0))
  let max = 0
  cols.forEach((s, c) => {
    for (const b of s.buckets) {
      const r = index.get(key(b.lower, b.upper))
      if (r === undefined) continue
      counts[r][c] += b.count
      max = Math.max(max, counts[r][c])
    }
  })
  return { times: cols.map((s) => s.t), rows, counts, max, rowsCut }
}

/** A bucket's range as the API's boundary rule writes it: (1, 2] open left, [1, 2) open right, … */
export function bucketLabel(b: HistogramBucket): string {
  const open = b.rule === 0 || b.rule === 2 ? '(' : '['
  const close = b.rule === 1 || b.rule === 2 ? ')' : ']'
  const num = (v: number | null, inf: string) => (v === null ? inf : String(v))
  return `${open}${num(b.lower, '-Inf')}, ${num(b.upper, '+Inf')}${close}`
}

/** A row's range with no rule (the grid merges the samples' buckets by their ends). */
export const rowLabel = (r: HeatRow): string => `${r.lower === null ? '-Inf' : r.lower} … ${r.upper === null ? '+Inf' : r.upper}`
