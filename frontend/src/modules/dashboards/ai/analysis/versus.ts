import { outliers } from './outlier'
import { finite, mean, median, type AnalysisSeries } from './types'

// One series of a panel against the others it draws: worked out by code from the series held, with no read and no model.

/** How many series the picker lists at once; a name typed in the box narrows them. */
export const CHOICES = 50

export interface Versus {
  series: string
  // the mean over the range, the gaps left out
  level: number
  // the other series that have a value; their means give the numbers below
  others: number
  median: number
  q1: number
  q3: number
  low: number
  high: number
  // 1 = the highest of them all, this one counted
  rank: number
  // the robust test of "Trend and outlier series", over the whole group
  outlier: 'high' | 'low' | null
  // point by point, at the times where another series has a value too
  compared: number
  above: number
  below: number
  // the times another series of the same query has a value at and this one has none (a store leaves such points out)
  gaps: number
}

const levelOf = (s: AnalysisSeries): number => mean(s.values.filter(finite))

const quantile = (sorted: number[], q: number): number => {
  const at = (sorted.length - 1) * q
  const lo = Math.floor(at)
  return sorted[lo] + (sorted[Math.ceil(at)] - sorted[lo]) * (at - lo)
}

/** The series that have a value, the farthest from the group's median first: the order the picker lists them in. */
export function byDistance(group: AnalysisSeries[]): number[] {
  const levels = group.map((s, i) => ({ i, level: levelOf(s) })).filter((l) => Number.isFinite(l.level))
  const mid = median(levels.map((l) => l.level))
  return levels.sort((a, b) => Math.abs(b.level - mid) - Math.abs(a.level - mid)).map((l) => l.i)
}

/** Series `index` against the rest; null when it holds no value or no other series does. */
export function versusRest(group: AnalysisSeries[], index: number): Versus | null {
  const chosen = group[index]
  if (!chosen) return null
  const level = levelOf(chosen)
  const rest = group.filter((_, i) => i !== index)
  const levels = rest.map(levelOf).filter(Number.isFinite).sort((a, b) => a - b)
  if (!Number.isFinite(level) || levels.length === 0) return null
  // the lowest and highest of the others at each time
  const range = new Map<number, [number, number]>()
  for (const s of rest) {
    s.values.forEach((v, i) => {
      if (!finite(v)) return
      const at = range.get(s.times[i])
      if (!at) range.set(s.times[i], [v, v])
      else {
        at[0] = Math.min(at[0], v)
        at[1] = Math.max(at[1], v)
      }
    })
  }
  let compared = 0
  let above = 0
  let below = 0
  const has = new Set(chosen.times.filter((_, i) => finite(chosen.values[i])))
  const missed = new Set<number>()
  for (const s of rest) {
    if (s.ref !== chosen.ref) continue
    s.times.forEach((t, i) => {
      if (finite(s.values[i]) && !has.has(t)) missed.add(t)
    })
  }
  chosen.values.forEach((v, i) => {
    if (!finite(v)) return
    const at = range.get(chosen.times[i])
    if (!at) return
    compared++
    if (v > at[1]) above++
    else if (v < at[0]) below++
  })
  // by place, not by name: two series of one panel can share a name
  const found = outliers(group.map((s, i) => ({ ...s, name: String(i) }))).find((o) => o.series === String(index))
  return {
    series: chosen.name,
    level,
    others: levels.length,
    median: median(levels),
    q1: quantile(levels, 0.25),
    q3: quantile(levels, 0.75),
    low: levels[0],
    high: levels[levels.length - 1],
    rank: 1 + levels.filter((l) => l > level).length,
    outlier: found?.direction ?? null,
    compared,
    above,
    below,
    gaps: missed.size,
  }
}
