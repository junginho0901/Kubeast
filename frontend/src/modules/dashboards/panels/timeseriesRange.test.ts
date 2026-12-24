import { describe, expect, it } from 'vitest'
import type uPlot from 'uplot'

import { isolatedIndexes, plotOptions, roomyRange, type PlotArgs } from './timeseries'
import { capReadout } from './seriesDraw'

// A y range with room, the samples a line cannot show and the tooltip's row cap: the plain functions and their place in plotOptions.

const args = (custom: PlotArgs['custom'], first: Record<string, unknown> = {}): PlotArgs => ({
  width: 300, height: 100, fields: [{ name: 'a', token: 'series-1', unit: 'none', ...first }], colors: ['red'], fills: [undefined],
  axis: 'grey', grid: 'grey', custom, hidden: new Set(), forced: false, fromSec: 0, toSec: 100,
})
const rangeOf = (o: uPlot.Options, min: number, max: number) => (o.scales?.y as { range: (u: unknown, a: number, b: number) => [number, number] }).range(null, min, max)

describe('a y range with room', () => {
  it('widens a hard min of 0 over values that are all 0', () => {
    const [lo, hi] = roomyRange(0, 0, true, false, 0, 0)
    expect(lo).toBe(0)
    expect(hi).toBeGreaterThan(0)
  })

  it('gives up two hard sides that are reversed for the data range', () => {
    expect(roomyRange(10, 5, true, true, 1, 4)).toEqual([1, 4])
    const [lo, hi] = roomyRange(10, 5, true, true, 2, 2)
    expect(lo).toBeLessThan(hi)
  })

  it('keeps a hard max that the data went over', () => {
    const [lo, hi] = roomyRange(7, 5, false, true, 7, 9)
    expect(hi).toBe(5)
    expect(lo).toBeLessThan(5)
  })

  it('gives 0 to 1 where there is no number and leaves a good range alone', () => {
    expect(roomyRange(NaN, NaN, false, false, NaN, NaN)).toEqual([0, 1])
    expect(roomyRange(0, 5, true, false, 0, 5)).toEqual([0, 5])
  })

  it('reaches the axis: a hard min of 0 over zeros is a range with room', () => {
    const [lo, hi] = rangeOf(plotOptions(args({}, { min: 0 })), 0, 0)
    expect(lo).toBe(0)
    expect(hi).toBeGreaterThan(lo)
    const [a, b] = rangeOf(plotOptions(args({}, { min: 10, max: 5 })), 0, 3)
    expect(a).toBeLessThan(b)
  })
})

describe('the samples a line cannot show', () => {
  it('finds a sample alone between holes and a series of one sample', () => {
    expect(isolatedIndexes([null, 5, null])).toEqual([1])
    expect(isolatedIndexes([7])).toEqual([0])
    expect(isolatedIndexes([1, 2, 3])).toBeNull()
    expect(isolatedIndexes([1, null, 3, 4])).toEqual([0])
    expect(isolatedIndexes([null, null])).toBeNull()
  })

  it('with spanGaps only a series of one sample is such', () => {
    expect(isolatedIndexes([null, 5, null, 6], true)).toBeNull()
    expect(isolatedIndexes([null, 5, null], true)).toEqual([1])
  })

  it('is the points filter of a line drawn with no points, and of nothing else', () => {
    const filter = (o: uPlot.Options) => (o.series?.[1].points as { filter?: (u: unknown, si: number) => number[] | null }).filter
    const u = { data: [[1, 2, 3], [null, 5, null]] }
    expect(filter(plotOptions(args({})))?.(u, 1)).toEqual([1])
    expect(filter(plotOptions(args({ showPoints: 'always' })))).toBeUndefined()
    expect(filter(plotOptions(args({ drawStyle: 'bars' })))).toBeUndefined()
  })
})

describe('the tooltip rows', () => {
  const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ i, v: n - i }))

  it('lists up to ten as they are', () => {
    expect(capReadout(rows(10), null)).toEqual({ rows: rows(10), more: 0 })
  })

  it('cuts fifteen to nine and counts the other six', () => {
    const c = capReadout(rows(15), null)
    expect(c.rows.map((r) => r.i)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8])
    expect(c.more).toBe(6)
  })

  it('keeps the series under the pointer in its own place', () => {
    const c = capReadout(rows(15), 12)
    expect(c.rows.map((r) => r.i)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 12])
    expect(c.more).toBe(6)
    expect(capReadout(rows(15), 3).rows.map((r) => r.i)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8])
  })
})
