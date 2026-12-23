import { describe, expect, it } from 'vitest'

import { fieldFor } from '../panels/common'
import { heatmapGrid } from '../panels/distribution'
import { footerOf, tableOfTables } from '../panels/table'
import type { Panel } from '../model'
import { runsTransform, runTransforms } from './index'
import { isNestedField } from './nested'
import { settingsOfFrame, tablesToFrames, type Table } from './types'

const series = (values: number[], refId = 'A', step = 900_000): Table => ({
  refId,
  fields: [
    { name: 'Time', type: 'time', values: values.map((_, i) => i * step) },
    { name: 'Value', type: 'number', values },
  ],
})

const panel = { id: 1, kind: 'heatmap', options: {} } as unknown as Panel

describe('Create heatmap', () => {
  it('is run by the engine', () => {
    expect(runsTransform('heatmap')).toBe(true)
    expect(runsTransform('configFromData')).toBe(true)
  })

  it('counts the points into X buckets of a size and linear Y buckets', () => {
    const run = runTransforms([series([5, 10, 15, 8])], [{ id: 'heatmap', options: { xBuckets: { mode: 'size', value: '30m' }, yBuckets: { mode: 'count', value: 2, scale: { type: 'linear' } } } }])
    expect(run.ran).toEqual(['heatmap'])
    const t = run.tables[0]
    expect(t.fields[0].values).toEqual([0, 1_800_000])
    // bins of 5: (5..10] and (10..15]: 5 and 8 in the first row, 10 and 15 in the ...
    expect(t.fields.slice(1).map((f) => f.name)).toEqual(['10', '15'])
    const total = t.fields.slice(1).reduce((n, f) => n + (f.values as number[]).reduce((a, b) => a + b, 0), 0)
    expect(total).toBe(4)
  })

  it('cuts X buckets of a size at multiples of it from the first time, each point into its own', () => {
    // 0, 15, 30, 45 minutes into 30-minute buckets: two points a bucket (a rounded cut would put the 15 minutes in the second)
    const t = runTransforms([series([5, 10, 15, 8])], [{ id: 'heatmap', options: { xBuckets: { mode: 'size', value: '30m' }, yBuckets: { mode: 'count', value: 1 } } }]).tables[0]
    expect(t.fields[1].values).toEqual([2, 2])
    const hours = runTransforms([series([1, 1, 1, 1, 1])], [{ id: 'heatmap', options: { xBuckets: { mode: 'size', value: '1h' }, yBuckets: { mode: 'count', value: 1 } } }]).tables[0]
    expect(hours.fields[1].values).toEqual([4, 1])
  })

  it('reads a bucket value written as a text, as Grafana types it', () => {
    const x = runTransforms([series([5, 10, 15, 8])], [{ id: 'heatmap', options: { xBuckets: { mode: 'count', value: '2' }, yBuckets: { mode: 'count', value: '1' } } }]).tables[0]
    expect(x.fields[0].values).toEqual([0, 1_800_000])
    const y = runTransforms([series([1, 2, 3, 4, 5, 6])], [{ id: 'heatmap', options: { xBuckets: { mode: 'count', value: 6 }, yBuckets: { mode: 'count', value: '2' } } }]).tables[0]
    expect(y.fields).toHaveLength(3)
    const size = runTransforms([series([0, 10, 20, 30])], [{ id: 'heatmap', options: { xBuckets: { mode: 'count', value: 4 }, yBuckets: { mode: 'size', value: '10' } } }]).tables[0]
    expect(size.fields).toHaveLength(4)
  })

  it('a symlog scale puts the middle row at its linear threshold', () => {
    const t = runTransforms([series([-50, 5, 50])], [{ id: 'heatmap', options: { xBuckets: { mode: 'count', value: 3 }, yBuckets: { scale: { type: 'symlog', log: 10, linearThreshold: 10 } } } }]).tables[0]
    expect(t.fields.slice(1).map((f) => f.name)).toEqual(['-10', '10', '100'])
    expect(t.fields.slice(1).reduce((n, f) => n + (f.values as number[])[0], 0)).toBe(3)
  })

  it('names rows of close values apart', () => {
    const t = runTransforms([series([100000, 100000.5, 100001])], [{ id: 'heatmap', options: { xBuckets: { mode: 'count', value: 3 }, yBuckets: { mode: 'count', value: 20 } } }]).tables[0]
    const names = t.fields.slice(1).map((f) => f.name)
    expect(new Set(names).size).toBe(names.length)
  })

  it('does not run on tables with no time field', () => {
    const noTime: Table = { refId: 'A', fields: [{ name: 'x', type: 'number', values: [1, 2] }, { name: 'v', type: 'number', values: [3, 4] }] }
    expect(runTransforms([noTime], [{ id: 'heatmap', options: {} }]).notRun).toEqual(['heatmap'])
  })

  it('counts the same way the heatmap panel does with calculate on', () => {
    const o = { xBuckets: { mode: 'count', value: 2 }, yBuckets: { mode: 'count', value: 3, scale: { type: 'log', log: 10 } } }
    const values = [5, 10, 15, 8]
    const t = runTransforms([series(values)], [{ id: 'heatmap', options: o }]).tables[0]
    const frame = { refId: 'A', name: 'Value', labels: {}, times: values.map((_, i) => (i * 900_000) / 1000), values }
    const grid = heatmapGrid({ id: 1, kind: 'heatmap', options: { calculate: true, calculation: o } } as unknown as Panel, [frame])
    expect(grid.times).toHaveLength(t.fields[0].values.length)
    expect(grid.rows.map((r) => r.label)).toEqual(t.fields.slice(1).map((f) => f.name))
    expect(grid.cells.map((row) => row.map((v) => v ?? 0))).toEqual(t.fields.slice(1).map((f) => f.values))
  })

  it('Count groups that many times into one X bucket', () => {
    const t = runTransforms([series([5, 10, 15, 8])], [{ id: 'heatmap', options: { xBuckets: { mode: 'count', value: 2 }, yBuckets: { mode: 'count', value: 1 } } }]).tables[0]
    expect(t.fields[0].values).toEqual([0, 1_800_000])
    expect(t.fields[1].values).toEqual([2, 2])
  })

  it('log scale puts a power of the base on the row above it, and skips values of 0 or less', () => {
    const t = runTransforms([series([1, 3, 10, 0, -4])], [{ id: 'heatmap', options: { xBuckets: { mode: 'count', value: 10 }, yBuckets: { scale: { type: 'log', log: 10 } } } }]).tables[0]
    expect(t.fields.slice(1).map((f) => f.name)).toEqual(['10', '100'])
    expect(t.fields[1].values).toEqual([2])
    expect(t.fields[2].values).toEqual([1])
  })

  it('symlog keeps negatives and a middle row', () => {
    const t = runTransforms([series([-50, 0.5, 50])], [{ id: 'heatmap', options: { xBuckets: { mode: 'count', value: 3 }, yBuckets: { scale: { type: 'symlog', log: 10 } } } }]).tables[0]
    expect(t.fields.slice(1).map((f) => f.name)).toEqual(['-10', '-1', '1', '10', '100'])
    const sum = t.fields.slice(1).reduce((n, f) => n + (f.values as number[])[0], 0)
    expect(sum).toBe(3)
  })

  it('leaves empty input and unreadable options alone', () => {
    expect(runTransforms([], [{ id: 'heatmap', options: {} }]).tables).toEqual([])
    const t = runTransforms([series([1, 2, 3])], [{ id: 'heatmap', options: { xBuckets: 'x', yBuckets: { mode: 'size', value: -3, scale: { type: 'nope' } } } }]).tables[0]
    expect(t.fields[0].values.length).toBe(3)
  })

  it('draws as the heatmap panel does: a row a bucket, bottom first, a column a moment', () => {
    const t = runTransforms([series([1, 2, 3, 4, 5, 6])], [{ id: 'heatmap', options: { xBuckets: { mode: 'count', value: 2 }, yBuckets: { mode: 'count', value: 3 } } }]).tables
    const grid = heatmapGrid(panel, tablesToFrames(t))
    expect(grid.rows).toHaveLength(3)
    expect(grid.times).toHaveLength(3)
    expect(grid.fromLe).toBe(false)
    expect(grid.rows.map((r) => Number(r.label))).toEqual([...grid.rows.map((r) => Number(r.label))].sort((a, b) => a - b))
    expect(grid.cells.flat().reduce<number>((n, v) => n + (v ?? 0), 0)).toBe(6)
  })

  it('handles a large input in time', () => {
    const big = Array.from({ length: 200_000 }, (_, i) => (i * 7919) % 1000)
    const start = Date.now()
    const t = runTransforms([series(big, 'A', 1000)], [{ id: 'heatmap', options: { xBuckets: { mode: 'size', value: '1h' }, yBuckets: { mode: 'count', value: 50 } } }]).tables[0]
    expect(Date.now() - start).toBeLessThan(1500)
    expect(t.fields.length).toBe(51)
  })
})

describe('the heatmap panel with calculate and no xBuckets', () => {
  const sumOf = (grid: ReturnType<typeof heatmapGrid>) => grid.cells.flat().reduce<number>((n, v) => n + (v ?? 0), 0)
  const calc = { id: 1, kind: 'heatmap', options: { calculate: true } } as unknown as Panel
  const frameOf = (n: number, name = 'a') => ({ refId: 'A', name, labels: {}, times: Array.from({ length: n }, (_, i) => 1000 + i * 30), values: Array.from({ length: n }, (_, i) => (i * 7919) % 1000) })

  it('counts every point once when there are more moments than columns', () => {
    const grid = heatmapGrid(calc, [frameOf(1000)])
    expect(grid.times.length).toBeLessThanOrEqual(80)
    expect(sumOf(grid)).toBe(1000)
  })

  it('counts every point of 50 series of 4000 points', () => {
    const grid = heatmapGrid(calc, Array.from({ length: 50 }, (_, i) => frameOf(4000, `s${i}`)))
    expect(sumOf(grid)).toBe(200_000)
  })
})

describe('Merge after Group to nested tables', () => {
  it('keeps the field that carries the nested tables marked, so the rows still open', () => {
    const rows: Table = { fields: [{ name: 'pod', type: 'string', values: ['a', 'b', 'a'] }, { name: 'cpu', type: 'number', values: [1, 2, 3] }] }
    const options = { fields: { pod: { operation: 'groupby' }, cpu: { operation: 'aggregate', aggregations: ['sum'] } } }
    const grouped = runTransforms([rows], [{ id: 'groupToNestedTable', options }]).tables
    expect(grouped[0].fields.some(isNestedField)).toBe(true)
    const merged = runTransforms(grouped, [{ id: 'merge', options: {} }]).tables
    const carrier = merged[0].fields.filter(isNestedField)
    expect(carrier).toHaveLength(1)
    expect(Array.isArray(carrier[0].values)).toBe(true)
  })
})

describe('Config from query results', () => {
  const data = series([10, 30], 'A')
  const config: Table = { refId: 'B', fields: [{ name: 'Max', type: 'number', values: [100] }, { name: 'Unit', type: 'string', values: ['percent'] }] }

  it('puts the config query\'s values on the other queries\' number fields and drops the config table', () => {
    const run = runTransforms([data, config], [{ id: 'configFromData', options: { configRefId: 'B' } }])
    expect(run.ran).toEqual(['configFromData'])
    expect(run.tables).toHaveLength(1)
    expect(run.tables[0].fields[1].config).toEqual({ max: 100, unit: 'percent' })
    const frame = tablesToFrames(run.tables)[0]
    expect(settingsOfFrame(frame)).toEqual({ max: 100, unit: 'percent' })
    const field = fieldFor({ ...panel, fieldDefaults: { max: 5, unit: 'bytes' } } as unknown as Panel, frame, 0)
    expect(field.max).toBe(100)
    expect(field.unit).toBe('percent')
  })

  it('reads mappings and a reducer; a threshold mapping is one step, not a step for each row', () => {
    const cfg: Table = { refId: 'B', fields: [{ name: 'limit', type: 'number', values: [4, 8, 6] }, { name: 'warn', type: 'number', values: [70, 90] }] }
    const options = { configRefId: 'B', mappings: [{ fieldName: 'limit', handlerKey: 'max', reducerId: 'max' }, { fieldName: 'warn', handlerKey: 'threshold1' }, { fieldName: 'nope', handlerKey: 'min' }] }
    const t = runTransforms([data, cfg], [{ id: 'configFromData', options }]).tables[0]
    const c = t.fields[1].config
    expect(c?.max).toBe(8)
    expect(c?.thresholds?.steps.map((s) => s.value)).toEqual([null, 90])
    expect(c?.min).toBeUndefined()
  })

  it('joins the threshold mappings into steps, each in its colour, in the order of their values', () => {
    const cfg: Table = { refId: 'B', fields: [{ name: 'HH', type: 'number', values: [90] }, { name: 'H', type: 'number', values: [70] }] }
    const options = { configRefId: 'B', mappings: [
      { fieldName: 'HH', handlerKey: 'threshold1', handlerArguments: { threshold: { color: '#F2495C' } } },
      { fieldName: 'H', handlerKey: 'threshold1', handlerArguments: { threshold: { color: 'orange' } } },
    ] }
    const steps = runTransforms([data, cfg], [{ id: 'configFromData', options }]).tables[0].fields[1].config?.thresholds?.steps
    expect(steps).toEqual([{ value: null, color: 'green' }, { value: 70, color: 'orange' }, { value: 90, color: '#F2495C' }])
  })

  it('reads every table of a config query that gave a table a series, and drops them all', () => {
    const second: Table = { refId: 'B', fields: [{ name: 'Max', type: 'number', values: [200] }] }
    const run = runTransforms([data, config, second], [{ id: 'configFromData', options: { configRefId: 'B' } }])
    expect(run.tables.map((t) => t.refId)).toEqual(['A'])
    expect(run.tables[0].fields[1].config?.max).toBe(200)
  })

  it('applies to the fields of a query by its refId, and does not run for a way it does not read', () => {
    const other = series([1, 2], 'C')
    const byQuery = runTransforms([data, other, config], [{ id: 'configFromData', options: { configRefId: 'B', applyTo: { id: 'byFrameRefID', options: 'A' } } }])
    expect(byQuery.ran).toEqual(['configFromData'])
    expect(byQuery.tables.map((t) => t.fields[1].config?.max)).toEqual([100, undefined])
    const unknown = runTransforms([data, config], [{ id: 'configFromData', options: { configRefId: 'B', applyTo: { id: 'byWhat', options: 'A' } } }])
    expect(unknown.notRun).toEqual(['configFromData'])
  })

  it('a table panel shows the unit and decimals a Config from query results step gave', () => {
    const cfg: Table = { refId: 'B', fields: [{ name: 'Unit', type: 'string', values: ['percent'] }, { name: 'Decimals', type: 'number', values: [2] }, { name: 'Max', type: 'number', values: [100] }] }
    const tables = runTransforms([series([10, 30, 20]), cfg], [{ id: 'configFromData', options: { configRefId: 'B' } }]).tables
    const { rows, columns } = tableOfTables(tables, { id: 1, kind: 'table', options: {} } as unknown as Panel)
    expect(rows.map((r) => r.cells['field:Value'])).toEqual(['10.00%', '30.00%', '20.00%'])
    expect(rows[1].shares['field:Value']).toBeCloseTo(0.3)
    const footer = footerOf({ id: 1, kind: 'table', options: {} } as unknown as Panel, [], columns, rows, 'max')
    expect(footer.cells['field:Value']).toBe('30.00%')
  })

  it('keeps the panel\'s base threshold step and takes the steps above it from the config', () => {
    const p = { id: 1, kind: 'stat', options: {}, fieldDefaults: { thresholds: { mode: 'absolute', steps: [{ value: null, color: 'blue' }, { value: 50, color: 'yellow' }] } } } as unknown as Panel
    const field = fieldFor(p, { refId: 'A', name: 'v', labels: {}, times: [], values: [] }, 0, { thresholds: { mode: 'absolute', steps: [{ value: null, color: 'green' }, { value: 80, color: 'red' }] } })
    expect(field.thresholds?.steps.map((s) => s.value)).toEqual([null, 80])
    const own = fieldFor(p, { refId: 'A', name: 'v', labels: {}, times: [], values: [] }, 0)
    expect(field.thresholds?.steps[0]).toEqual(own.thresholds?.steps[0])
    expect(field.thresholds?.steps[1].color).not.toBe(own.thresholds?.steps[1].color)
  })

  it('keeps the settings through a merge', () => {
    const t = runTransforms([data, config], [{ id: 'configFromData', options: { configRefId: 'B' } }, { id: 'merge', options: {} }]).tables
    expect(t[0].fields.find((f) => f.name === 'Value')?.config?.max).toBe(100)
  })

  it('applies by field name and counts the step as not run when the config query is missing', () => {
    const byName = runTransforms([data, config], [{ id: 'configFromData', options: { configRefId: 'B', applyTo: { id: 'byName', options: 'Nope' } } }]).tables[0]
    expect(byName.fields[1].config).toBeUndefined()
    const none = runTransforms([data], [{ id: 'configFromData', options: {} }])
    expect(none.notRun).toEqual(['configFromData'])
    expect(none.tables).toEqual([data])
  })

  it('takes the last row of a long config column quickly', () => {
    const long: Table = { refId: 'B', fields: [{ name: 'max', type: 'number', values: Array.from({ length: 100_000 }, (_, i) => i) }] }
    const t = runTransforms([data, long], [{ id: 'configFromData', options: { configRefId: 'B' } }]).tables[0]
    expect(t.fields[1].config?.max).toBe(99_999)
  })
})
