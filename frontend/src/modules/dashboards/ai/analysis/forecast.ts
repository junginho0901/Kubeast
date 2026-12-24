import { finite, mean, type AnalysisSeries } from './types'

export const MIN_POINTS = 6
export const MIN_FIT = 0.5
// a crossing further away than this is not told
export const MAX_HORIZON_SEC = 30 * 24 * 3600

export interface Trend {
  series: string
  slopePerSec: number
  // share of the variance the line explains, 0..1
  fit: number
  points: number
  // when the line reaches the limit, seconds; null when it does not within the horizon, goes away from it, or fits badly
  crossesAt: number | null
}

/** Least squares line over the finite points. Null when there are too few points or the times do not move. */
export function fitLine(s: AnalysisSeries): { slope: number; intercept: number; fit: number; points: number } | null {
  const xs: number[] = []
  const ys: number[] = []
  for (let i = 0; i < s.times.length; i++) {
    const v = s.values[i]
    if (finite(v) && finite(s.times[i])) {
      xs.push(s.times[i])
      ys.push(v)
    }
  }
  if (xs.length < MIN_POINTS) return null
  const x0 = xs[0]
  const mx = mean(xs.map((x) => x - x0))
  const my = mean(ys)
  let sxx = 0
  let sxy = 0
  let syy = 0
  for (let i = 0; i < xs.length; i++) {
    const dx = xs[i] - x0 - mx
    const dy = ys[i] - my
    sxx += dx * dx
    sxy += dx * dy
    syy += dy * dy
  }
  if (sxx === 0) return null
  const slope = sxy / sxx
  const intercept = my - slope * mx - slope * x0
  const fit = syy === 0 ? 0 : (sxy * sxy) / (sxx * syy)
  return { slope, intercept, fit, points: xs.length }
}

/** The straight-line trend of a series and, given a limit, when it is reached. */
export function forecast(s: AnalysisSeries, limit?: number): Trend | null {
  const line = fitLine(s)
  if (!line) return null
  let crossesAt: number | null = null
  if (limit !== undefined && Number.isFinite(limit) && line.fit >= MIN_FIT && line.slope !== 0) {
    const last = s.times[s.times.length - 1]
    const at = (limit - line.intercept) / line.slope
    if (at > last && at - last <= MAX_HORIZON_SEC) crossesAt = at
  }
  return { series: s.name, slopePerSec: line.slope, fit: line.fit, points: line.points, crossesAt }
}
