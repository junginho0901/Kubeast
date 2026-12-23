import { finite, mean, type AnalysisSeries } from './types'

// more series than this in one grouping is a label of high cardinality: no contribution list is made of it
export const MAX_LABEL_VALUES = 50
export const TOP = 5

export interface Contribution {
  series: string
  before: number
  after: number
  delta: number
  // share of the summed absolute change, 0..1
  share: number
}

export interface Comparison {
  before: number
  after: number
  delta: number
  // null when the earlier mean is 0
  ratio: number | null
  top: Contribution[]
  // index in `current` where the level changes most, null for a short or steady series
  changeAt: number | null
  skipped?: 'high_cardinality'
}

const level = (s: AnalysisSeries | undefined): number => (s ? mean(s.values.filter(finite)) : NaN)

/** The index that splits a series into two stretches whose means differ most (needs 3 points on each side). */
export function changePoint(values: (number | null)[]): number | null {
  const pts = values.map((v, i) => ({ v, i })).filter((p): p is { v: number; i: number } => finite(p.v))
  if (pts.length < 8) return null
  let best = -1
  let bestGap = 0
  for (let k = 3; k <= pts.length - 3; k++) {
    const gap = Math.abs(mean(pts.slice(k).map((p) => p.v)) - mean(pts.slice(0, k).map((p) => p.v)))
    if (gap > bestGap) {
      bestGap = gap
      best = k
    }
  }
  return best < 0 ? null : pts[best].i
}

/**
 * The chosen range against the one before it, series by series (matched by name): which series moved the summed level
 * and where in the chosen range it moved. `previous` is the earlier range read apart, which is the reads of the
 * comparison (two ranges by the grouping) and nothing more.
 */
export function compareRanges(current: AnalysisSeries[], previous: AnalysisSeries[]): Comparison {
  const names = new Set([...current.map((s) => s.name), ...previous.map((s) => s.name)])
  if (names.size > MAX_LABEL_VALUES) return { before: NaN, after: NaN, delta: NaN, ratio: null, top: [], changeAt: null, skipped: 'high_cardinality' }
  const cur = new Map(current.map((s) => [s.name, s]))
  const prev = new Map(previous.map((s) => [s.name, s]))
  const rows = [...names].map((name) => {
    const before = level(prev.get(name))
    const after = level(cur.get(name))
    const b = Number.isFinite(before) ? before : 0
    const a = Number.isFinite(after) ? after : 0
    return { series: name, before: b, after: a, delta: a - b }
  })
  const before = rows.reduce((x, r) => x + r.before, 0)
  const after = rows.reduce((x, r) => x + r.after, 0)
  const spread = rows.reduce((x, r) => x + Math.abs(r.delta), 0)
  const top = rows
    .filter((r) => r.delta !== 0)
    .sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta))
    .slice(0, TOP)
    .map((r) => ({ ...r, share: spread > 0 ? Math.abs(r.delta) / spread : 0 }))
  // the summed series, point by point, where the times line up
  const len = Math.max(0, ...current.map((s) => s.values.length))
  const sum = Array.from({ length: len }, (_, i) => {
    let t = 0
    let any = false
    for (const s of current) {
      const v = s.values[i]
      if (finite(v)) {
        t += v
        any = true
      }
    }
    return any ? t : null
  })
  return { before, after, delta: after - before, ratio: before !== 0 ? after / before : null, top, changeAt: changePoint(sum) }
}
