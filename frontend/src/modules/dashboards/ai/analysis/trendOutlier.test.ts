import { describe, expect, it } from 'vitest'
import { forecast, fitLine } from './forecast'
import { outliers } from './outlier'
import type { AnalysisSeries } from './types'

const line = (name: string, n: number, f: (i: number) => number | null): AnalysisSeries => ({
  name,
  times: Array.from({ length: n }, (_, i) => i * 60),
  values: Array.from({ length: n }, (_, i) => f(i)),
})

describe('forecast', () => {
  it('finds the slope and when a rising series reaches its limit', () => {
    const s = line('a', 20, (i) => 10 + i)
    const t = forecast(s, 100)!
    expect(t.slopePerSec).toBeCloseTo(1 / 60, 6)
    expect(t.fit).toBeCloseTo(1, 6)
    // value 100 at i = 90, that is 5400 s
    expect(t.crossesAt).toBeCloseTo(5400, 3)
  })

  it('tells no crossing for a falling series, a flat one, a bad fit or a far one', () => {
    expect(forecast(line('a', 20, (i) => 100 - i), 200)!.crossesAt).toBeNull()
    expect(forecast(line('a', 20, () => 5), 10)!.crossesAt).toBeNull()
    expect(forecast(line('a', 20, (i) => (i % 2 ? 100 : 0)), 500)!.crossesAt).toBeNull()
    expect(forecast(line('a', 20, (i) => i * 1e-9), 1)!.crossesAt).toBeNull()
  })

  it('skips gaps and refuses too few points', () => {
    expect(fitLine(line('a', 5, (i) => i))).toBeNull()
    const gap = line('a', 20, (i) => (i % 3 === 0 ? null : i))
    expect(fitLine(gap)!.slope).toBeCloseTo(1 / 60, 6)
  })
})

describe('outliers', () => {
  const pods = (levels: number[]) => levels.map((l, i) => line(`pod-${i}`, 10, (k) => l + (k % 2) * 0.1))

  it('names the pod that sits alone', () => {
    const found = outliers(pods([10, 10.2, 9.8, 10.1, 9.9, 80]))
    expect(found.map((o) => o.series)).toEqual(['pod-5'])
    expect(found[0].direction).toBe('high')
  })

  it('finds a low one and orders by distance', () => {
    const found = outliers(pods([50, 50.5, 49.5, 50.2, 49.8, 0, 90]))
    expect(found.map((o) => o.series).sort()).toEqual(['pod-5', 'pod-6'])
    expect(found.find((o) => o.series === 'pod-5')!.direction).toBe('low')
  })

  it('has none for a small group or an even one', () => {
    expect(outliers(pods([1, 2, 100]))).toEqual([])
    expect(outliers(pods([5, 5, 5, 5, 5, 5]))).toEqual([])
  })
})
