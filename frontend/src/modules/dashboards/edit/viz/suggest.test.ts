import { describe, expect, it } from 'vitest'

import { shapeLayer, shapeOfFrames, suggestKinds, type ResultShape } from './suggest'

const frames = (...series: (number | null)[][]) => series.map((values) => ({ values }))
const kinds = (s: ResultShape) => suggestKinds(s).map((k) => k.kind)

describe('the shape of an answer', () => {
  it('counts series and points and finds the range', () => {
    const s = shapeOfFrames(frames([1, 5, 3], [2, null]))
    expect([s.series, s.points, s.min, s.max, s.instant, s.binary, s.many]).toEqual([2, 3, 1, 5, false, false, false])
  })

  it('knows an up metric and a single point', () => {
    const s = shapeOfFrames(frames([1, 0, 1]))
    expect(s.binary).toBe(true)
    expect(shapeOfFrames(frames([7])).instant).toBe(true)
    expect(shapeOfFrames(frames([7, 8]), { instant: true }).instant).toBe(true)
  })

  it('has no range and no binary for no numbers', () => {
    const s = shapeOfFrames(frames([null]))
    expect([s.min, s.max, s.binary]).toEqual([null, null, false])
    expect(shapeOfFrames([]).series).toBe(0)
  })

  it('counts many from twelve series up', () => {
    expect(shapeOfFrames(Array.from({ length: 12 }, () => ({ values: [1, 2] }))).many).toBe(false)
    expect(shapeOfFrames(Array.from({ length: 13 }, () => ({ values: [1, 2] }))).many).toBe(true)
  })
})

describe('the kinds an answer suits', () => {
  it('puts a time series first for series over time', () => {
    expect(kinds(shapeOfFrames(frames([1, 2, 3])))).toEqual(['timeseries', 'stat', 'gauge', 'table'])
    expect(kinds(shapeOfFrames(frames([1, 2, 3], [2, 3, 4])))).toEqual(['timeseries', 'bargauge', 'table'])
  })

  it('puts a gauge first for one value that stays in a bound, a stat for another', () => {
    expect(kinds(shapeOfFrames(frames([0.42]))).slice(0, 2)).toEqual(['gauge', 'stat'])
    expect(kinds(shapeOfFrames(frames([73]))).slice(0, 2)).toEqual(['gauge', 'stat'])
    expect(kinds(shapeOfFrames(frames([123456]))).slice(0, 2)).toEqual(['stat', 'gauge'])
    expect(kinds(shapeOfFrames(frames([-3]))).slice(0, 2)).toEqual(['stat', 'gauge'])
  })

  it('puts bars first for several values at one time and a table for a crowd', () => {
    expect(kinds(shapeOfFrames(frames([1], [2], [3])))).toEqual(['bargauge', 'table', 'stat', 'barchart', 'piechart'])
    const crowd = shapeOfFrames(Array.from({ length: 40 }, () => ({ values: [1] })))
    expect(kinds(crowd)).toEqual(['table', 'bargauge', 'datagrid', 'hostmap', 'barchart'])
  })

  it('puts a table before a crowd of series over time', () => {
    const crowd = shapeOfFrames(Array.from({ length: 40 }, () => ({ values: [1, 2, 3] })))
    expect(kinds(crowd)).toEqual(['table', 'bargauge', 'timeseries', 'datagrid', 'boxplot'])
  })

  it('suggests logs and traces for lines and traces, and nothing for no series', () => {
    const base = shapeOfFrames([])
    expect(kinds({ ...base, data: 'logs' })).toEqual(['logs', 'table'])
    expect(kinds({ ...base, data: 'traces' })).toEqual(['traces', 'table'])
    expect(kinds(base)).toEqual([])
  })

  it('suggests only kinds the panels draw, each once, each with a reason', () => {
    const drawn = new Set(['timeseries', 'stat', 'gauge', 'bargauge', 'table', 'logs', 'traces', 'heatmap', 'histogram', 'barchart', 'piechart'])
    for (const f of [[[1]], [[1, 2]], [[1], [2]], [[1, 2], [3, 4]]]) {
      const list = suggestKinds(shapeOfFrames(frames(...f)))
      expect(new Set(list.map((k) => k.kind)).size).toBe(list.length)
      for (const k of list) {
        expect(drawn.has(k.kind)).toBe(true)
        expect(k.reason.length).toBeGreaterThan(0)
      }
    }
  })

  it('tells the chat the shape and no value', () => {
    expect(Object.keys(shapeLayer(shapeOfFrames(frames([5, 6]))))).toEqual(['data', 'series', 'instant', 'points', 'many', 'binary'])
  })
})
