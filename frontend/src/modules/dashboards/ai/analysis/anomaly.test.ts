import { describe, expect, it } from 'vitest'
import { anomalies, bands } from './anomaly'
import type { AnalysisSeries } from './types'

const base = Array.from({ length: 20 }, (_, i) => 10 + (i % 2))

const series = (values: (number | null)[]): AnalysisSeries => ({ name: 's', times: values.map((_, i) => i * 60), values })

describe('anomalies', () => {
  it('marks the points far from the baseline', () => {
    const found = anomalies(series([10, 11, 10, 40, 41, 10, -30]), base)
    expect(found.map((p) => p.index)).toEqual([3, 4, 6])
    expect(found[2].z).toBeLessThan(0)
  })

  it('gives nothing for a short or flat baseline, and skips gaps', () => {
    expect(anomalies(series([100]), [1, 2, 3])).toEqual([])
    expect(anomalies(series([100]), Array(20).fill(5))).toEqual([])
    expect(anomalies(series([null, 100]), base).map((p) => p.index)).toEqual([1])
  })

  it('joins neighbouring points into bands', () => {
    const found = anomalies(series([10, 40, 41, 10, 10, 40]), base)
    expect(bands(found)).toEqual([[1, 2], [5, 5]])
  })
})
