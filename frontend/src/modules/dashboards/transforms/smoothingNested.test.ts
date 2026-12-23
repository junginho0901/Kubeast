import { describe, expect, it } from 'vitest'

import { runsTransform, runTransforms } from './index'
import { nestedOf, visibleFields } from './nested'
import { chooseWindow, downsample, interpolate, kurtosis, movingAverage, resolutionOf, roughness, smoothingWith } from './smoothing'
import { fieldName, type Table } from './types'

const series = (values: number[]): Table => ({
  fields: [
    { name: 'Time', type: 'time', values: values.map((_, i) => 1000 * i) },
    { name: 'Value', type: 'number', values },
  ],
})

const noisy = (n: number, seed = 0): number[] => Array.from({ length: n }, (_, i) => Math.sin(i / 20) * 10 + Math.sin(i * 7.3 + seed) * 15)

describe('smoothing', () => {
  it('is run by the engine', () => {
    expect(runsTransform('smoothing')).toBe(true)
    expect(runsTransform('groupToNestedTable')).toBe(true)
  })

  it('moving average: n - w + 1 values, each the mean of its window', () => {
    expect(movingAverage([1, 2, 3, 4, 5], 2)).toEqual([1.5, 2.5, 3.5, 4.5])
    expect(movingAverage([1, 2, 3], 1)).toEqual([1, 2, 3])
  })

  it('kurtosis of a constant is 0 and a spike raises it', () => {
    expect(kurtosis([2, 2, 2, 2])).toBe(0)
    expect(kurtosis([0, 0, 0, 0, 0, 0, 0, 9])).toBeGreaterThan(kurtosis([1, 2, 3, 4, 5, 6, 7, 8]))
  })

  it('picks a window that lowers the roughness of a noisy line, keeps the kurtosis, and 1 for a short one', () => {
    const v = noisy(200)
    const w = chooseWindow(v)
    expect(w).toBeGreaterThan(1)
    expect(kurtosis(movingAverage(v, w))).toBeGreaterThanOrEqual(kurtosis(v))
    expect(roughness(movingAverage(v, w))).toBeLessThan(roughness(v))
    expect(chooseWindow([1, 2, 3])).toBe(1)
  })

  it('averages down to the resolution, a point at its bucket\'s mean time', () => {
    const d = downsample([0, 1, 2, 3, 4, 5], [1, 3, 5, 7, 9, 11], 3)
    expect(d.values).toEqual([2, 6, 10])
    expect(d.times).toEqual([0.5, 2.5, 4.5])
  })

  it('reads a line at other times, linearly, the end values beyond its ends', () => {
    expect(interpolate([10, 20], [0, 10], [0, 10, 15, 20, 30])).toEqual([0, 0, 5, 10, 10])
  })

  it('takes a resolution of 1 to 1000, none asked is 1000', () => {
    expect(resolutionOf(undefined)).toBe(1000)
    expect(resolutionOf(0)).toBe(1)
    expect(resolutionOf(50_000)).toBe(1000)
    expect(resolutionOf(2.9)).toBe(2)
  })

  it('keeps every original time point: a fixed window gives the smoothed line read at each of them', () => {
    const run = runTransforms([series([1, 2, 3, 4, 5, 6])], [{ id: 'smoothing', options: { windowSize: 3 } }])
    expect(run.ran).toEqual(['smoothing'])
    const t = run.tables[0]
    expect(t.fields[0].values).toEqual([0, 1000, 2000, 3000, 4000, 5000])
    expect(t.fields[1].values).toEqual([2, 2, 3, 4, 5, 5])
  })

  it('a lower resolution smooths harder: 1 is the mean line', () => {
    const v = noisy(120)
    const at = (resolution: number) => runTransforms([series(v)], [{ id: 'smoothing', options: { resolution, windowSize: 1 } }]).tables[0].fields[1].values as number[]
    const mean = v.reduce((s, x) => s + x, 0) / v.length
    const one = at(1)
    expect(one).toHaveLength(120)
    expect(new Set(one).size).toBe(1)
    expect(one[0]).toBeCloseTo(mean, 6)
    expect(roughness(at(10))).toBeLessThan(roughness(at(100)))
  })

  it('smooths what it can in a table and leaves the rest as it was: a field with a gap, a text field', () => {
    const n = 100
    const a = noisy(n)
    const b = noisy(n, 1) as (number | null)[]
    b[40] = null
    const table: Table = {
      fields: [
        { name: 'Time', type: 'time', values: a.map((_, i) => i * 1000) },
        { name: 'a', type: 'number', values: a },
        { name: 'b', type: 'number', values: b },
        { name: 'pod', type: 'string', values: a.map((_, i) => `p${i}`) },
      ],
    }
    const out = runTransforms([table], [{ id: 'smoothing', options: {} }])
    expect(out.tables).toHaveLength(1)
    const t = out.tables[0]
    expect(t.fields.map(fieldName)).toEqual(['Time', 'a', 'b', 'pod'])
    expect(t.fields[1].values).toHaveLength(n)
    expect(t.fields[1].values).not.toEqual(a)
    expect(t.fields[2]).toBe(table.fields[2])
    expect(t.fields[3]).toBe(table.fields[3])
    expect(t.fields[0]).toBe(table.fields[0])
  })

  it('leaves a table without a time field, or with nothing to smooth, as it was', () => {
    const noTime: Table = { fields: [{ name: 'Value', type: 'number', values: [1, 2, 3, 4, 5] }] }
    expect(runTransforms([noTime], [{ id: 'smoothing', options: {} }]).tables[0]).toBe(noTime)
    const gap = series([1, 2, 3, 4, 5])
    gap.fields[1].values[2] = null
    expect(runTransforms([gap], [{ id: 'smoothing', options: {} }]).tables[0]).toBe(gap)
  })

  it('chooses windows for the first 50 series only: 300 series cost about as much as 50, and the step says so', () => {
    const fresh = (n: number, from: number) => Array.from({ length: n }, (_, k) => series(noisy(1000, from + k)))
    const time = (tables: Table[]) => ({ run: runTransforms(tables, [{ id: 'smoothing', options: {} }]) })
    const few = time(fresh(50, 2000))
    const many = time(fresh(300, 3000))
    // the dear part is choosing a window: it is called once for each of the first 50 series and never for the rest
    let calls = 0
    smoothingWith((v) => { calls++; return chooseWindow(v) })(fresh(300, 5000), {})
    expect(calls).toBe(50)
    let fewCalls = 0
    smoothingWith((v) => { fewCalls++; return chooseWindow(v) })(fresh(50, 7000), {})
    expect(fewCalls).toBe(50)
    expect(few.run.steps[0].capped).toBeUndefined()
    expect(many.run.steps[0].capped).toEqual({ chosen: 50, total: 300 })
    // a series after the 50th is still smoothed: its line is not its input
    const last = many.run.tables[299].fields[1].values
    expect(last).toHaveLength(1000)
    expect(last).not.toEqual(noisy(1000, 3299))
  })
})

describe('groupToNestedTable', () => {
  const rows: Table = {
    fields: [
      { name: 'pod', type: 'string', values: ['a', 'b', 'a', 'b', 'a'] },
      { name: 'cpu', type: 'number', values: [1, 10, 3, 20, 5] },
      { name: 'node', type: 'string', values: ['n1', 'n2', 'n1', 'n2', 'n1'] },
    ],
  }
  const options = { fields: { pod: { operation: 'groupby' }, cpu: { operation: 'aggregate', aggregations: ['sum', 'max'] } } }
  const shown = (t: Table) => visibleFields(t).map(fieldName)

  it('makes a row for each group with its aggregates and keeps the group\'s rows as a nested table', () => {
    const t = runTransforms([rows], [{ id: 'groupToNestedTable', options }]).tables[0]
    expect(shown(t)).toEqual(['pod', 'cpu (sum)', 'cpu (max)'])
    expect(t.fields[0].values).toEqual(['a', 'b'])
    expect(t.fields[1].values).toEqual([9, 30])
    expect(t.fields[2].values).toEqual([5, 20])
    const inner = nestedOf(t, 0)
    expect(inner?.fields.map(fieldName)).toEqual(['cpu', 'node'])
    expect(inner?.fields[0].values).toEqual([1, 3, 5])
    expect(nestedOf(t, 1)?.fields[1].values).toEqual(['n2', 'n2'])
    expect(nestedOf(rows, 0)).toBeUndefined()
  })

  it('does nothing without a group-by field', () => {
    const t = runTransforms([rows], [{ id: 'groupToNestedTable', options: {} }]).tables[0]
    expect(t).toBe(rows)
  })

  it('keeps each group\'s rows with their row through a later sortBy, limit and organize', () => {
    const group = { id: 'groupToNestedTable', options }
    const sorted = runTransforms([rows], [group, { id: 'sortBy', options: { sort: [{ field: 'cpu (sum)', desc: true }] } }]).tables[0]
    expect(sorted.fields[0].values).toEqual(['b', 'a'])
    expect(nestedOf(sorted, 0)?.fields[1].values).toEqual(['n2', 'n2'])
    expect(nestedOf(sorted, 1)?.fields[1].values).toEqual(['n1', 'n1', 'n1'])
    const cut = runTransforms([rows], [group, { id: 'sortBy', options: { sort: [{ field: 'cpu (sum)', desc: true }] } }, { id: 'limit', options: { limitField: 1 } }]).tables[0]
    expect(cut.fields[0].values).toEqual(['b'])
    expect(nestedOf(cut, 0)?.fields[1].values).toEqual(['n2', 'n2'])
    expect(nestedOf(cut, 1)).toBeUndefined()
    const org = runTransforms([rows], [group, { id: 'organize', options: { excludeByName: { 'cpu (max)': true }, renameByName: { pod: 'Pod' } } }]).tables[0]
    expect(shown(org)).toEqual(['Pod', 'cpu (sum)'])
    expect(nestedOf(org, 1)?.fields[0].values).toEqual([10, 20])
  })
})
