// Smoothing of a time series, written from the published method "ASAP: Prioritizing Attention via Time Series Smoothing"
// (Rong and Bailis, VLDB 2017) and from the transformation's public description (Resolution 1 to 1000, lower is more
// aggressive; the smoothed line is interpolated back onto all the original time points): the series is first averaged down
// to `resolution` points, then the moving-average window is the one that makes the line smoothest (least roughness, the
// standard deviation of the first differences) while the kurtosis does not fall below the original's, so the large
// deviations that matter stay visible. Candidate windows are the peaks of the autocorrelation, then a binary search for
// the largest window the kurtosis allows, as in the paper. A window given in the options (`windowSize`, ours) is used as it is.

import type { Op } from './shape'
import { isNumber, madeFrom, timeField, type Field, type Table } from './types'

export const DEFAULT_RESOLUTION = 1000
export const MAX_RESOLUTION = 1000

const mean = (v: number[]): number => v.reduce((s, x) => s + x, 0) / (v.length || 1)

export function stdDev(v: number[]): number {
  if (v.length < 2) return 0
  const m = mean(v)
  return Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / v.length)
}

/** Kurtosis (fourth standardised moment); 0 for a constant series. */
export function kurtosis(v: number[]): number {
  const sd = stdDev(v)
  if (sd === 0) return 0
  const m = mean(v)
  return v.reduce((s, x) => s + (x - m) ** 4, 0) / v.length / sd ** 4
}

/** Roughness: the standard deviation of the differences between neighbours. */
export function roughness(v: number[]): number {
  return stdDev(v.slice(1).map((x, i) => x - v[i]))
}

/** The moving average of window w: n - w + 1 values, each the mean of w values ending at its place. */
export function movingAverage(v: number[], w: number): number[] {
  if (w <= 1) return v.slice()
  const out: number[] = []
  let sum = 0
  for (let i = 0; i < v.length; i++) {
    sum += v[i]
    if (i >= w) sum -= v[i - w]
    if (i >= w - 1) out.push(sum / w)
  }
  return out
}

/** The windows at the peaks of the autocorrelation (lags up to maxW), the strongest period first. */
function periodWindows(v: number[], maxW: number): number[] {
  const n = v.length
  const m = mean(v)
  const c = v.map((x) => x - m)
  const denom = c.reduce((s, x) => s + x * x, 0)
  if (denom === 0) return []
  const acf: number[] = [1]
  for (let lag = 1; lag <= maxW; lag++) {
    let s = 0
    for (let i = 0; i + lag < n; i++) s += c[i] * c[i + lag]
    acf.push(s / denom)
  }
  const peaks: number[] = []
  for (let lag = 2; lag < maxW; lag++) if (acf[lag] > acf[lag - 1] && acf[lag] >= acf[lag + 1] && acf[lag] > 0.2) peaks.push(lag)
  return peaks.sort((a, b) => acf[b] - acf[a]).slice(0, 8)
}

/** The window ASAP picks: the smoothest moving average whose kurtosis is not below the series' own. 1 means no smoothing helps. */
export function chooseWindow(v: number[]): number {
  const n = v.length
  if (n < 4) return 1
  const k0 = kurtosis(v)
  let best = 1
  let bestRough = roughness(v)
  const maxW = Math.max(2, Math.floor(n / 10))
  const tryWindow = (w: number): boolean => {
    const s = movingAverage(v, w)
    if (kurtosis(s) < k0) return false
    const r = roughness(s)
    if (r < bestRough) { bestRough = r; best = w }
    return true
  }
  for (const w of periodWindows(v, maxW)) tryWindow(w)
  // the largest window the kurtosis allows, by halving the range (the kurtosis falls as the window grows)
  let lo = 2
  let hi = maxW
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (tryWindow(mid)) lo = mid + 1
    else hi = mid - 1
  }
  return best
}

/** Averages a series down to at most `target` points (buckets of equal size; a point's time is the bucket's mean time). */
export function downsample(times: number[], values: number[], target: number): { times: number[]; values: number[] } {
  const n = values.length
  if (target < 1 || n <= target) return { times, values }
  const size = Math.ceil(n / target)
  const t: number[] = []
  const v: number[] = []
  for (let i = 0; i < n; i += size) {
    t.push(mean(times.slice(i, i + size)))
    v.push(mean(values.slice(i, i + size)))
  }
  return { times: t, values: v }
}

/** The line through (xs, ys) read at each of `at`: linear between points, the end values beyond them. xs ascend. */
export function interpolate(xs: number[], ys: number[], at: number[]): number[] {
  const out: number[] = []
  let j = 0
  for (const x of at) {
    while (j < xs.length - 1 && xs[j + 1] <= x) j++
    if (x <= xs[0]) out.push(ys[0])
    else if (j >= xs.length - 1) out.push(ys[ys.length - 1])
    else out.push(ys[j] + ((ys[j + 1] - ys[j]) * (x - xs[j])) / (xs[j + 1] - xs[j]))
  }
  return out
}

// the window chosen for a series is the dear part: kept for the same values at the same resolution, so a refresh that
// gives the same answer does not choose it again
const CHOSEN = new WeakMap<number[], Map<number, number>>()
function chosenWindow(source: number[], resolution: number, reduced: number[], choose: (v: number[]) => number): number {
  let per = CHOSEN.get(source)
  if (!per) CHOSEN.set(source, (per = new Map()))
  const known = per.get(resolution)
  if (known !== undefined) return known
  const w = choose(reduced)
  per.set(resolution, w)
  return w
}

const ascending = (v: number[]): boolean => v.every((x, i) => i === 0 || x >= v[i - 1])

/** The resolution asked for, 1 to 1000 (lower is more aggressive); none asked is 1000. */
export function resolutionOf(o: unknown): number {
  return typeof o === 'number' && Number.isFinite(o) ? Math.min(MAX_RESOLUTION, Math.max(1, Math.floor(o))) : DEFAULT_RESOLUTION
}

/** How many series of one run get a window chosen for them; the rest take the median of those windows (about 1 ms a series). */
export const SMOOTH_CHOOSE_MAX = 50

const median = (v: number[]): number => {
  const s = [...v].sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)] ?? 1
}

/** The time points a table's number fields are smoothed over; null where the table has no time field, too few points, or times that are not in order. */
function smoothingTimes(t: Table): number[] | null {
  const time = timeField(t)
  if (!time) return null
  const times = time.values.map(Number)
  return times.length < 4 || !times.every(Number.isFinite) || !ascending(times) ? null : times
}

const canSmooth = (f: Field, n: number): boolean => f.type === 'number' && f.values.length === n && f.values.every(isNumber)

/** How many number fields a run of smoothing smooths in these tables. */
export function smoothableCount(tables: Table[]): number {
  return tables.reduce((n, t) => {
    const times = smoothingTimes(t)
    return times ? n + t.fields.filter((f) => canSmooth(f, times.length)).length : n
  }, 0)
}

/**
 * smoothing: each number field of a table with a time field is replaced by its smoothed line, read back at every original
 * time point; the time field and every field it cannot smooth (a text field, a number field with a gap, fewer than 4 points)
 * stay as they were.
 */
export const smoothing: Op = (tables, o) => smoothingWith(chooseWindow)(tables, o)

/** smoothing with the function that chooses a series' window given (a test counts its calls). */
export const smoothingWith = (choose: (v: number[]) => number): Op => (tables, o) => {
  const resolution = resolutionOf(o.resolution)
  const fixed = typeof o.windowSize === 'number' && Number.isFinite(o.windowSize) && o.windowSize >= 1 ? Math.floor(o.windowSize) : 0
  // the windows chosen so far in this run: past SMOOTH_CHOOSE_MAX series the rest take their median
  const chosen: number[] = []
  return tables.map((t): Table => {
    const times = smoothingTimes(t)
    if (!times) return t
    let changed = false
    const fields = t.fields.map((f): Field => {
      if (!canSmooth(f, times.length)) return f
      const source = f.values as number[]
      const d = downsample(times, source, resolution)
      let w: number
      if (fixed > 0) w = Math.min(fixed, d.values.length)
      else if (chosen.length < SMOOTH_CHOOSE_MAX) {
        w = chosenWindow(source, resolution, d.values, choose)
        chosen.push(w)
      } else w = Math.min(median(chosen), d.values.length)
      const line = movingAverage(d.values, w)
      const at = movingAverage(d.times, w)
      changed = true
      return madeFrom({ ...f, values: interpolate(at, line, times) }, [f])
    })
    return changed ? { ...t, fields } : t
  })
}
