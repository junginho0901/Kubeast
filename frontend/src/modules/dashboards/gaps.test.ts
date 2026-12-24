import { describe, expect, it } from 'vitest'

import { joinRows, withGaps } from './gaps'
import { alignFrames, seriesResult, type Frame } from './queries'
import { decimate, stackData } from './panels/seriesDraw'
import { isolatedIndexes } from './panels/timeseries'
import { xySeries } from './panels/xy'
import { heatmapGrid } from './panels/distribution'
import { COMPARE_MARK, mergeCompare } from './timeCompare'

const frame = (times: number[], values: (number | null)[], refId = 'A', step?: number): Frame => ({ refId, name: refId, labels: {}, times, values, ...(step ? { step } : {}) })
const every = (step: number, last: number) => Array.from({ length: last / step + 1 }, (_, i) => i * step)
const flat = (step: number, last: number, v: number, refId: string) => frame(every(step, last), every(step, last).map(() => v), refId, step)

const drawn = (frames: Frame[], stacked: boolean) => {
  const gapped = withGaps(frames)
  const { times, series } = alignFrames(gapped)
  return { times, read: series, rows: joinRows(times, series, gapped, frames.map(() => stacked)) }
}

describe('a time with no data breaks the line', () => {
  it('writes the 118 missing minutes of a two hour hole as empty values', () => {
    const f = frame([3600, 3660, 10800], [10, 10, 0], 'A', 60)
    const [out] = withGaps([f])
    expect(out.times).toHaveLength(121)
    expect(out.times[2]).toBe(3720)
    expect(out.times[119]).toBe(10740)
    expect(out.values.slice(2, 120).every((v) => v === null)).toBe(true)
    expect(f.times).toHaveLength(3)
  })

  it('takes the step from the samples where the frame names none, and leaves a whole series as it is', () => {
    expect(withGaps([frame([0, 60, 240], [1, 1, 1])])[0].times).toEqual([0, 60, 120, 180, 240])
    const whole = frame([0, 60, 120], [1, 2, 3])
    expect(withGaps([whole])[0]).toBe(whole)
    const one = frame([0], [1])
    expect(withGaps([one])[0]).toBe(one)
  })

  it('keeps one empty value in a hole too long to write out', () => {
    expect(withGaps([frame([0, 1_000_000], [1, 1], 'A', 1)])[0].times).toEqual([0, 500_000, 1_000_000])
  })

  it('sets the step of a range read, and of no instant or trace metrics read', () => {
    const results = [{ metric: {}, points: [{ t: 0, v: 1 }] }]
    expect(seriesResult({ refId: 'A', end: 0, step: 60 }, results, 0).frames[0].step).toBe(60)
    expect(seriesResult({ refId: 'A', end: 0, step: 60, instant: true }, results, 0).frames[0].step).toBeUndefined()
    expect(seriesResult({ refId: 'A', end: 0, step: 60, kind: 'traceMetric' }, results, 0).frames[0].step).toBeUndefined()
  })
})

describe('series at different steps', () => {
  it('leaves a longer step series with no sample, not a hole, between its own', () => {
    const { rows, read } = drawn([flat(15, 120, 10, 'A'), flat(60, 120, 5, 'B')], false)
    expect(rows[1]).toEqual([5, undefined, undefined, undefined, 5, undefined, undefined, undefined, 5])
    expect(read[1]).toEqual([5, null, null, null, 5, null, null, null, 5])
  })

  it('stacks to 15 at every time, past the last sample of the longer step too', () => {
    const { rows } = drawn([flat(15, 150, 10, 'A'), frame([0, 60, 120], [5, 5, 5], 'B', 60)], true)
    const stacked = stackData(rows, 'normal')
    expect(stacked[1]).toEqual(Array(11).fill(15))
  })

  it('still breaks at a real hole of the longer step', () => {
    const { rows, times } = drawn([flat(15, 240, 10, 'A'), frame([0, 60, 240], [5, 5, 5], 'B', 60)], false)
    expect(rows[1][times.indexOf(75)]).toBeNull()
    expect(rows[1][times.indexOf(120)]).toBeNull()
    expect(rows[1][times.indexOf(45)]).toBeUndefined()
  })

  it('is not cut into dots or breaks when the drawing takes a min and max per pixel', () => {
    const times = every(1, 999)
    const cut = decimate(times, [times.map(() => 1), times.map((t) => (t % 40 === 0 ? 2 : (undefined as unknown as null)))], 100)!
    expect(cut.series[1].every((v) => v !== null)).toBe(true)
  })

  it('keeps a hole narrower than a pixel column', () => {
    const times = every(1, 999)
    const cut = decimate(times, [times.map((t) => (t >= 503 && t <= 505 ? null : 1))], 100)!
    expect(cut.series[0]).toContain(null)
  })

  it('draws no lone point for a sample whose neighbours are on another series time', () => {
    const skip = undefined as unknown as null
    expect(isolatedIndexes([1, skip, skip, 2])).toBeNull()
    expect(isolatedIndexes([1, skip, null, 2])).toEqual([0, 3])
  })

  it('moves a comparison by whole steps: 2505.577 s at a 15 s step is 167 steps', () => {
    const out = mergeCompare({ frames: [frame([1000], [1], `A${COMPARE_MARK}`, 15)], moreSeries: 0 } as never, 2_505_577, 'x')
    expect(out.frames[0].times).toEqual([1000 + 2505])
  })
})

describe('other panels along time', () => {
  it('breaks a trend line at a step with no data', () => {
    const { series } = xySeries({ kind: 'trend' } as never, [frame([0, 10, 20, 100, 110], [1, 2, 3, 4, 5])])
    expect(series[0].points.filter((p) => p.gapBefore).map((p) => p.x)).toEqual([100])
  })

  it('keeps the columns of a time no bucket has', () => {
    const bucket = (le: string): Frame => ({ ...frame([0, 60, 300], [1, 1, 1], 'A', 60), labels: { le } })
    const grid = heatmapGrid({ kind: 'heatmap' } as never, [bucket('1'), bucket('+Inf')])
    expect(grid.times).toEqual([0, 60, 120, 180, 240, 300])
  })
})
