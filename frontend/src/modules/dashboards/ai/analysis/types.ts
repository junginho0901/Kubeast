// What the deterministic analyses read: a series the panel already holds. No analysis in this folder reads anything
// more, asks a model, or sends a value anywhere (C1, C7).
export interface AnalysisSeries {
  name: string
  // seconds, ascending
  times: number[]
  // one per time; null or NaN for a gap
  values: (number | null)[]
  // the query it came from and what its labels make, where known: a series is told from another of the same name by them
  ref?: string
  key?: string
  // how its numbers are written, where the panel says
  unit?: string
  decimals?: number
}

export const finite = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v)

export const mean = (xs: number[]): number => (xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length)

export const median = (xs: number[]): number => {
  if (xs.length === 0) return NaN
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

export const stddev = (xs: number[]): number => {
  if (xs.length < 2) return NaN
  const m = mean(xs)
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1))
}
