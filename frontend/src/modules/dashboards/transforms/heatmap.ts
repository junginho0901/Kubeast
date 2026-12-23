// Create heatmap: the points of the series counted into cells, a column for each X bucket and a row for each Y bucket,
// written from the transformation's public description (X bucket by Size or Count, Y bucket Linear, Logarithmic or
// Symlog). The result is one table: the start of each X bucket, then a number field for each Y bucket named by the
// bucket's upper bound (bottom row first) — the shape the heatmap panel draws as rows of their own.

import type { Op } from './shape'
import { isNumber, pointCells, timeField, type Field, type Table } from './types'

/** The most X buckets and Y buckets a result holds; a finer asked bucket is widened to fit. */
export const HEATMAP_MAX_X = 2000
export const HEATMAP_MAX_Y = 100
export const HEATMAP_DEFAULT_Y = 20

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

// "15m", "1h", "30s", "2d" or a number of seconds, as milliseconds
export function sizeMs(raw: unknown): number | null {
  const m = typeof raw === 'number' ? [raw, raw, 's'] : /^\s*(\d+(?:\.\d+)?)\s*(ms|s|m|h|d|w)?\s*$/.exec(typeof raw === 'string' ? raw : '')
  if (!m) return null
  const unit = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }[String(m[2] ?? 's')] as number
  const n = Number(m[1]) * unit
  return Number.isFinite(n) && n > 0 ? n : null
}

const positive = (v: unknown): v is number => isNumber(v) && v > 0

// a bucket's value is a text in Grafana's option type ("2"), a number in the ones an import writes: both read as a number
const numberOf = (v: unknown): number | undefined => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v
  return isNumber(n) ? n : undefined
}

export interface HeatPoint { t: number; v: number }
type Point = HeatPoint

/** Every (time, value) pair of the number fields that sit with a time field. */
export function pointsOf(tables: Table[]): Point[] {
  const out: Point[] = []
  for (const t of tables) {
    const time = timeField(t)
    if (!time) continue
    for (const f of t.fields) {
      if (f.type !== 'number') continue
      const cells = pointCells(f)
      for (let i = 0; i < cells.length; i++) {
        const tv = Number(time.values[i])
        const v = cells[i]
        if (Number.isFinite(tv) && isNumber(v)) out.push({ t: tv, v })
      }
    }
  }
  return out
}

/** The X bucket of every point: by Size the points are cut at multiples of the size from the first time, by Count every N distinct times make a bucket. */
function xColumns(points: Point[], o: Record<string, unknown>): { starts: number[]; at: (t: number) => number } {
  const times = [...new Set(points.map((p) => p.t))].sort((a, b) => a - b)
  const first = times[0]
  const last = times[times.length - 1]
  const x = rec(o.xBuckets)
  const size = x.mode === 'count' ? null : sizeMs(x.value)
  if (x.mode === 'count' || size === null) {
    const count = numberOf(x.value)
    const per = positive(count) && x.mode === 'count' ? Math.max(1, Math.round(count)) : 1
    let width = per
    if (Math.ceil(times.length / width) > HEATMAP_MAX_X) width = Math.ceil(times.length / HEATMAP_MAX_X)
    const index = new Map<number, number>()
    const starts: number[] = []
    times.forEach((t, i) => {
      const c = Math.floor(i / width)
      if (c === starts.length) starts.push(t)
      index.set(t, c)
    })
    return { starts, at: (t) => index.get(t) as number }
  }
  let step = size
  if ((last - first) / step + 1 > HEATMAP_MAX_X) step = Math.ceil((last - first) / (HEATMAP_MAX_X - 1))
  const n = Math.floor((last - first) / step) + 1
  return { starts: Array.from({ length: n }, (_, i) => first + step * i), at: (t) => Math.min(n - 1, Math.floor((t - first) / step)) }
}

interface YBins {
  // the bucket's upper bound, bottom first
  uppers: number[]
  at: (v: number) => number
  // how many points fall outside the scale (a log scale has no place for a value of 0 or less)
  skipped: (v: number) => boolean
}

function yBuckets(values: number[], o: Record<string, unknown>): YBins {
  const y = rec(o.yBuckets)
  const scale = rec(y.scale)
  const type = scale.type === 'log' || scale.type === 'symlog' ? scale.type : 'linear'
  const base = scale.log === 10 ? 10 : 2
  let lo = Infinity
  let hi = -Infinity
  for (const v of values) {
    if (v < lo) lo = v
    if (v > hi) hi = v
  }
  if (type === 'linear') {
    let bins = HEATMAP_DEFAULT_Y
    const given = numberOf(y.value)
    if (y.mode === 'size' && positive(given)) bins = Math.ceil((hi - lo) / given) || 1
    else if (y.mode === 'count' && positive(given)) bins = Math.round(given)
    bins = Math.min(HEATMAP_MAX_Y, Math.max(1, bins))
    const size = (hi - lo) / bins || 1
    return { uppers: Array.from({ length: bins }, (_, b) => lo + size * (b + 1)), at: (v) => Math.min(bins - 1, Math.max(0, Math.floor((v - lo) / size))), skipped: () => false }
  }
  // log: bucket k holds [base^(k-1), base^k); symlog adds the mirror for negatives and a middle bucket for |v| below the linear threshold (1 unless the scale names one)
  const threshold = type === 'symlog' && positive(numberOf(scale.linearThreshold)) ? (numberOf(scale.linearThreshold) as number) : 1
  const kOf = (v: number): number => {
    const a = Math.abs(v)
    if (type === 'symlog' && a < threshold) return 0
    const k = Math.floor(Math.log(a / (type === 'symlog' ? threshold : 1)) / Math.log(base) + 1e-12) + 1
    return type === 'symlog' && v < 0 ? -k : k
  }
  const ok = (v: number) => (type === 'log' ? v > 0 : true)
  const ks = values.filter(ok).map(kOf)
  let kLo = Infinity
  let kHi = -Infinity
  for (const k of ks) {
    if (k < kLo) kLo = k
    if (k > kHi) kHi = k
  }
  if (!Number.isFinite(kLo)) return { uppers: [], at: () => 0, skipped: () => true }
  if (kHi - kLo + 1 > HEATMAP_MAX_Y) kLo = kHi - HEATMAP_MAX_Y + 1
  const unit = type === 'symlog' ? threshold : 1
  const upperOf = (k: number) => (k >= 0 ? unit * Math.pow(base, k) : -unit * Math.pow(base, -k - 1))
  return {
    uppers: Array.from({ length: kHi - kLo + 1 }, (_, i) => upperOf(kLo + i)),
    at: (v) => Math.max(0, kOf(v) - kLo),
    skipped: (v) => !ok(v),
  }
}

/** The row names: the upper bounds to four digits, with more digits until no two rows read the same. */
export function labelsOf(uppers: number[]): string[] {
  let labels: string[] = []
  for (let digits = 4; digits <= 15; digits++) {
    labels = uppers.map((n) => String(Number(n.toPrecision(digits))))
    if (new Set(labels).size === labels.length) break
  }
  return labels
}

/** The counts of (time, value) points: the start of each X bucket, each Y bucket's upper bound (bottom first) and the count of each cell (row, then column). The one rule the transformation and the heatmap panel's calculate share. */
export function heatmapCounts(points: HeatPoint[], o: Record<string, unknown>): { starts: number[]; uppers: number[]; counts: number[][]; skipped: number } | null {
  if (points.length === 0) return null
  const cols = xColumns(points, o)
  const rows = yBuckets(points.map((p) => p.v), o)
  if (rows.uppers.length === 0) return null
  const counts = rows.uppers.map(() => new Array<number>(cols.starts.length).fill(0))
  let skipped = 0
  for (const p of points) {
    if (rows.skipped(p.v)) {
      skipped++
      continue
    }
    counts[rows.at(p.v)][cols.at(p.t)]++
  }
  return { starts: cols.starts, uppers: rows.uppers, counts, skipped }
}

/** Whether a table holds what the heatmap counts: a time field and a number field. */
export const canCount = (tables: Table[]): boolean => tables.some((t) => timeField(t) && t.fields.some((f) => f.type === 'number'))

export const createHeatmap: Op = (tables, o) => {
  const made = heatmapCounts(pointsOf(tables), o)
  if (!made) return tables
  const names = labelsOf(made.uppers)
  const fields: Field[] = [
    { name: 'xMin', type: 'time', values: made.starts },
    ...names.map((name, b) => ({ name, type: 'number' as const, values: made.counts[b] })),
  ]
  return [{ name: 'heatmap', fields }]
}
