import { finite, mean, median, type AnalysisSeries } from './types'

export const MIN_GROUP = 4
// the robust z of 0.6745 * (x - median) / MAD
export const DEFAULT_THRESHOLD = 3.5

export interface Outlier {
  series: string
  level: number
  score: number
  direction: 'high' | 'low'
}

/**
 * The series that sit away from the others of their group: each series' mean against the group's median, scaled by
 * the median absolute deviation. A group under MIN_GROUP, or one whose members are all alike, has none.
 */
export function outliers(group: AnalysisSeries[], threshold = DEFAULT_THRESHOLD): Outlier[] {
  const levels = group
    .map((s) => ({ name: s.name, level: mean(s.values.filter(finite)) }))
    .filter((l) => Number.isFinite(l.level))
  if (levels.length < MIN_GROUP) return []
  const mid = median(levels.map((l) => l.level))
  const mad = median(levels.map((l) => Math.abs(l.level - mid)))
  if (!(mad > 0)) return []
  const out: Outlier[] = []
  for (const l of levels) {
    const score = (0.6745 * (l.level - mid)) / mad
    if (Math.abs(score) >= threshold) out.push({ series: l.name, level: l.level, score, direction: score > 0 ? 'high' : 'low' })
  }
  return out.sort((a, b) => Math.abs(b.score) - Math.abs(a.score))
}
