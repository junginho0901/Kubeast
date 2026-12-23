import { describe, expect, it } from 'vitest'

import { METRIC_TAG, outlierNames, outlierQuery, rankByOutlier } from './outlierSort'

const r = (metric: string, pod: string, value: number) => ({ metric: { [METRIC_TAG]: metric, pod }, value })

describe('the metrics by outlier', () => {
  it('asks one query for at most ten metrics, counters as rates and buckets by their +Inf bucket', () => {
    const names = outlierNames(['a_total', 'b_bucket', 'c', 'bad name', ...Array.from({ length: 12 }, (_, i) => `m${i}`)])
    expect(names).toHaveLength(10)
    expect(names).not.toContain('bad name')
    const q = outlierQuery(names.slice(0, 3))
    expect(q).toContain('topk(20, rate(a_total[5m]))')
    expect(q).toContain('topk(20, rate(b_bucket{le="+Inf"}[5m]))')
    expect(q).toContain(`label_replace(topk(20, c), "${METRIC_TAG}", "c", "", "")`)
    expect(q.split(' or ')).toHaveLength(3)
  })

  it('puts the metric with a series unlike the rest first and keeps the others as named', () => {
    const flat = (m: string) => ['a', 'b', 'c', 'd', 'e'].map((p, i) => r(m, p, 10 + i))
    const results = [...flat('steady'), r('few', 'a', 1), r('few', 'b', 100), ...flat('spiky'), r('spiky', 'z', 900)]
    const rows = rankByOutlier(['steady', 'few', 'spiky'], results)
    expect(rows.map((x) => x.name)).toEqual(['spiky', 'steady', 'few'])
    expect(rows[0].series).toBe(6)
    expect(rows[0].outliers).toEqual([expect.objectContaining({ series: 'pod="z"', direction: 'high' })])
    expect(rows[1].tooFew).toBe(false)
    expect(rows[2].tooFew).toBe(true)
  })

  it('finds the odd series of a metric that is otherwise one value, and none in a metric that is all one value', () => {
    const of = (m: string, values: number[]) => values.map((v, i) => r(m, `p${i}`, v))
    const rows = rankByOutlier(['same', 'graded', 'zeros', 'ones'], [...of('same', [5, 5, 5, 5]), ...of('graded', [1, 2, 3, 4, 500]), ...of('zeros', [...Array<number>(19).fill(0), 900]), ...of('ones', [1, 1, 1, 1, 50])])
    expect(rows.map((x) => x.name)).toEqual(['graded', 'zeros', 'ones', 'same'])
    expect(rows[1].differ).toEqual({ count: 1, series: 'pod="p19"' })
    expect(rows[3].differ).toBeUndefined()
  })

  it('ranks by how far the series stand, and takes a difference in the last digits for none', () => {
    const of = (m: string, values: number[]) => values.map((v, i) => r(m, `p${i}`, v))
    const u = 0.06666666666666667
    const noise = rankByOutlier(['noise_total', 'real'], [...of('noise_total', [u, u, u, u, 0.0666666666666667, 0.06666713]), ...of('real', [10, 11, 12, 13, 14, 9000])])
    expect(noise.map((x) => x.name)).toEqual(['real', 'noise_total'])
    expect(noise[1].differ).toBeUndefined()
    expect(noise[1].outliers).toEqual([])
    const split = rankByOutlier(['split', 'spike'], [...of('split', [...Array<number>(11).fill(1), ...Array<number>(9).fill(2)]), ...of('spike', [...Array<number>(19).fill(0), 900])])
    expect(split.map((x) => x.name)).toEqual(['spike', 'split'])
  })

  it('holds a gauge to its last digits only: a Unix time days apart is found, a float\'s last digit is not', () => {
    const of = (m: string, values: number[]) => values.map((v, i) => r(m, `p${i}`, v))
    const started = 1_766_000_000
    const u = 0.06666666666666667
    const [times, floats] = rankByOutlier(['pod_start_time_seconds', 'ratio'], [...of('pod_start_time_seconds', [...Array.from({ length: 19 }, (_, i) => started + i), started + 432_000]), ...of('ratio', [u, u, u, u, u, 0.0666666666666667])])
    expect(times.name).toBe('pod_start_time_seconds')
    expect(times.outliers.map((o) => o.series)).toEqual(['pod="p19"'])
    expect(floats.differ).toBeUndefined()
    expect(floats.score).toBe(0)
  })
})
