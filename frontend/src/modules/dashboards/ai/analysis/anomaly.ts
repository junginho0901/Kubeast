import { finite, mean, stddev, type AnalysisSeries } from './types'

export const MIN_BASELINE = 8
export const DEFAULT_Z = 3

export interface AnomalyPoint {
  index: number
  time: number
  value: number
  z: number
}

/**
 * The points of `s` that stand away from a baseline: the mean and spread of the finite values in `baseline` (the same
 * series read over an earlier range, one more read for a panel that turned this on). A baseline that is too short or
 * flat gives nothing.
 */
export function anomalies(s: AnalysisSeries, baseline: (number | null)[], z = DEFAULT_Z): AnomalyPoint[] {
  const base = baseline.filter(finite)
  if (base.length < MIN_BASELINE) return []
  const m = mean(base)
  const sd = stddev(base)
  if (!(sd > 0)) return []
  const out: AnomalyPoint[] = []
  for (let i = 0; i < s.values.length; i++) {
    const v = s.values[i]
    if (!finite(v)) continue
    const score = (v - m) / sd
    if (Math.abs(score) >= z) out.push({ index: i, time: s.times[i], value: v, z: score })
  }
  return out
}

/** Runs of neighbouring anomaly points as [firstIndex, lastIndex], for the band drawn over the panel. */
export function bands(points: AnomalyPoint[]): [number, number][] {
  const out: [number, number][] = []
  for (const p of points) {
    const last = out[out.length - 1]
    if (last && p.index === last[1] + 1) last[1] = p.index
    else out.push([p.index, p.index])
  }
  return out
}
