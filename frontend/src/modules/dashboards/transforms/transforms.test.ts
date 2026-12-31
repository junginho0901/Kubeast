import { describe, expect, it } from 'vitest'

import type { Frame } from '../queries'
import type { Panel } from '../model'
import { tableOfTables } from '../panels/table'
import type { Transform } from '../model'
import type { PanelResult } from '../panels/common'
import { RUN_TRANSFORMS, runTransforms, runsTransform, transformResult } from './index'
import { calc, reducerName } from './reducers'
import { framesToTables, tablesToFrames, fieldName, type Table } from './types'

const frame = (name: string, refId: string, values: (number | null)[], labels: Record<string, string> = {}): Frame => ({
  refId, name, labels, times: values.map((_, i) => 100 + i * 10), values,
})
const A = frame('cpu a', 'A', [1, 2, 3, 4], { pod: 'a' })
const B = frame('cpu b', 'B', [10, 20, null, 40], { pod: 'b' })
const tables = (): Table[] => framesToTables([A, B])
const run = (t: Transform[], input: Table[] = tables()) => runTransforms(input, t)
const col = (t: Table, name: string) => t.fields.find((f) => fieldName(f) === name)?.values
// the tables with each field's values behind a stand-in that counts the reads of an element: what a step reads is a count that does not depend on how busy the machine is
const counted = (input: Table[], counter: { reads: number }): Table[] => input.map((t) => ({
  ...t,
  fields: t.fields.map((f) => ({ ...f, values: new Proxy(f.values as unknown[], { get(target, key, receiver) { if (typeof key === 'string' && /^\d+$/.test(key)) counter.reads++; return Reflect.get(target, key, receiver) } }) })),
}))

describe('transformation engine', () => {
  it('runs every id of the priority list and the rest it names', () => {
    for (const id of ['reduce', 'calculateField', 'organize', 'filterFieldsByName', 'filterByValue', 'limit', 'sortBy', 'joinByField', 'seriesToRows', 'merge', 'labelsToFields', 'groupBy', 'convertFieldType', 'renameByRegex', 'extractFields', 'histogram']) {
      expect(runsTransform(id), id).toBe(true)
    }
    expect(runsTransform('fieldLookup') && runsTransform('spatial')).toBe(true)
    expect(runsTransform('noSuchTransformation')).toBe(false)
    expect(RUN_TRANSFORMS.length).toBeGreaterThanOrEqual(24)
  })

  it('reduce series to rows: a row a series with the reducer columns Grafana names', () => {
    const out = run([{ id: 'reduce', options: { reducers: ['max', 'lastNotNull', 'mean'] } }])
    const t = out.tables[0]
    expect(col(t, 'Field')).toEqual(['cpu a', 'cpu b'])
    expect(col(t, 'Max')).toEqual([4, 40])
    expect(col(t, 'Last *')).toEqual([4, 40])
    expect(col(t, 'Mean')).toEqual([2.5, 70 / 3])
  })

  it('reduce fields keeps a field a series with one value', () => {
    const out = run([{ id: 'reduce', options: { mode: 'reduceFields', reducers: ['sum'] } }])
    expect(out.tables.map((t) => t.fields.map((f) => f.values))).toEqual([[[10]], [[70]]])
  })

  it('join by field is an outer join on time that fills what a table lacks with null', () => {
    const c = frame('c', 'C', [7, 8])
    const t = run([{ id: 'joinByField' }], framesToTables([A, c])).tables[0]
    expect(col(t, 'Time')).toEqual([100000, 110000, 120000, 130000])
    expect(col(t, 'c')).toEqual([7, 8, null, null])
    const inner = run([{ id: 'joinByField', options: { mode: 'inner' } }], framesToTables([A, c])).tables[0]
    expect(col(inner, 'cpu a')).toEqual([1, 2])
  })

  it('calculate field: row reduce, binary with a field and a number, and replaceFields', () => {
    const j = { id: 'joinByField' }
    const sum = run([j, { id: 'calculateField', options: { mode: 'reduceRow', reduce: { reducer: 'sum' }, alias: 'total' } }]).tables[0]
    expect(col(sum, 'total')).toEqual([11, 22, 3, 44])
    const bin = run([j, { id: 'calculateField', options: { mode: 'binary', binary: { left: { matcher: { id: 'byName', options: 'cpu b' } }, operator: '/', right: { fixed: '10' } }, alias: 'tenth', replaceFields: true } }]).tables[0]
    expect(col(bin, 'tenth')).toEqual([1, 2, null, 4])
    expect(bin.fields.map(fieldName)).toEqual(['Time', 'tenth'])
  })

  it('organize hides, orders and renames', () => {
    const t = run([{ id: 'joinByField' }, { id: 'organize', options: { excludeByName: { Time: true }, indexByName: { 'cpu b': 0, 'cpu a': 1 }, renameByName: { 'cpu b': 'B' } } }]).tables[0]
    expect(t.fields.map(fieldName)).toEqual(['B', 'cpu a'])
  })

  it('filter fields by name, by pattern and exclusion; by ref id', () => {
    const named = run([{ id: 'filterFieldsByName', options: { include: { names: ['Time'] } } }]).tables
    expect(named.every((t) => t.fields.length === 1)).toBe(true)
    const pat = run([{ id: 'filterFieldsByName', options: { exclude: { pattern: '/^T/' } } }]).tables
    expect(pat.every((t) => t.fields.length === 1 && t.fields[0].type === 'number')).toBe(true)
    expect(run([{ id: 'filterByRefId', options: { include: 'A' } }]).tables).toHaveLength(1)
  })

  it('filter by value: include any and exclude all', () => {
    const t = (o: object) => run([{ id: 'filterByValue', options: o }], framesToTables([A])).tables[0]
    expect(col(t({ type: 'include', match: 'any', filters: [{ fieldName: 'cpu a', config: { id: 'greater', options: { value: 2 } } }] }), 'cpu a')).toEqual([3, 4])
    expect(col(t({ type: 'exclude', match: 'all', filters: [{ fieldName: 'cpu a', config: { id: 'lowerOrEqual', options: { value: 2 } } }, { fieldName: 'cpu a', config: { id: 'isNotNull' } }] }), 'cpu a')).toEqual([3, 4])
  })

  it('limit keeps the first 10 by default and the last ones for a negative number; sort by orders the rows', () => {
    const many = frame('m', 'A', Array.from({ length: 25 }, (_, i) => i))
    expect(run([{ id: 'limit' }], framesToTables([many])).tables[0].fields[0].values).toHaveLength(10)
    expect(col(run([{ id: 'limit', options: { limitField: -2 } }], framesToTables([A])).tables[0], 'cpu a')).toEqual([3, 4])
    expect(col(run([{ id: 'sortBy', options: { sort: [{ field: 'cpu a', desc: true }] } }], framesToTables([A])).tables[0], 'cpu a')).toEqual([4, 3, 2, 1])
  })

  it('series to rows stacks the series by time, newest first', () => {
    const t = run([{ id: 'seriesToRows' }]).tables[0]
    expect(col(t, 'Time')?.slice(0, 3)).toEqual([130000, 130000, 120000])
    expect(col(t, 'Value')?.slice(0, 2)).toEqual([4, 40])
    expect(col(t, 'Time')).toHaveLength(8)
  })

  it('merge puts rows of the same time together', () => {
    const t = run([{ id: 'merge' }]).tables[0]
    expect(col(t, 'Time')).toHaveLength(4)
    expect(col(t, 'cpu b')).toEqual([10, 20, null, 40])
  })

  it('labels to fields makes a column of each label and group by aggregates', () => {
    const l = run([{ id: 'labelsToFields' }]).tables[0]
    expect(col(l, 'pod')).toEqual(['a', 'a', 'a', 'a'])
    const g = run([{ id: 'labelsToFields' }, { id: 'merge' }, { id: 'groupBy', options: { fields: { pod: { operation: 'groupby' }, Value: { operation: 'aggregate', aggregations: ['sum', 'max'] } } } }]).tables[0]
    expect(col(g, 'pod')).toEqual(['a', 'b'])
    expect(col(g, 'Value (sum)')).toEqual([10, 70])
    expect(col(g, 'Value (max)')).toEqual([4, 40])
  })

  it('convert field type, rename by regex and extract fields', () => {
    const conv = run([{ id: 'convertFieldType', options: { conversions: [{ targetField: 'cpu a', destinationType: 'string' }] } }], framesToTables([A])).tables[0]
    expect(col(conv, 'cpu a')).toEqual(['1', '2', '3', '4'])
    const ren = run([{ id: 'renameByRegex', options: { regex: 'cpu (.*)', renamePattern: 'x-$1' } }], framesToTables([A])).tables[0]
    expect(ren.fields.map(fieldName)).toEqual(['Time', 'x-a'])
    const text: Table = { fields: [{ name: 'line', type: 'string', values: ['{"a":1,"b":"x"}', 'k=v n=2'] }] }
    const ex = run([{ id: 'extractFields', options: { source: 'line' } }], [text]).tables[0]
    expect(col(ex, 'a')).toEqual([1, null])
    expect(col(ex, 'n')).toEqual([null, '2'])
  })

  it('histogram counts by bucket and caps the buckets at 1000', () => {
    const f = frame('h', 'A', [1, 2, 2, 3, 9])
    const t = run([{ id: 'histogram', options: { bucketSize: 2 } }], framesToTables([f])).tables[0]
    expect(col(t, 'xMin')).toEqual([0, 2, 4, 6, 8])
    expect(col(t, 'h')).toEqual([1, 3, 0, 0, 1])
    const wide = run([{ id: 'histogram', options: { bucketSize: 0.001 } }], framesToTables([frame('w', 'A', [0, 1e6])])).tables[0]
    expect(wide.fields[0].values).toHaveLength(1000)
  })

  it('order and rename, group to matrix, rows to fields, format time', () => {
    const o = run([{ id: 'order', options: { indexByName: { 'cpu a': 0 } } }], framesToTables([A])).tables[0]
    expect(o.fields.map(fieldName)).toEqual(['cpu a', 'Time'])
    const r = run([{ id: 'rename', options: { renameByName: { 'cpu a': 'A' } } }], framesToTables([A])).tables[0]
    expect(r.fields.map(fieldName)).toEqual(['Time', 'A'])
    const long: Table = { fields: [
      { name: 'host', type: 'string', values: ['h1', 'h1', 'h2'] }, { name: 'mode', type: 'string', values: ['u', 's', 'u'] }, { name: 'v', type: 'number', values: [1, 2, 3] },
    ] }
    const m = run([{ id: 'groupingToMatrix', options: { rowField: 'host', columnField: 'mode', valueField: 'v', emptyValue: 'null' } }], [long]).tables[0]
    expect(m.fields.map(fieldName)).toEqual(['host\\mode', 'u', 's'])
    expect(col(m, 'u')).toEqual([1, 3])
    expect(col(m, 's')).toEqual([2, null])
    const kv: Table = { fields: [{ name: 'k', type: 'string', values: ['a', 'b'] }, { name: 'v', type: 'number', values: [5, 6] }] }
    const rf = run([{ id: 'rowsToFields', options: { mappings: [{ fieldName: 'k', handlerKey: 'field.name' }, { fieldName: 'v', handlerKey: 'field.value' }] } }], [kv]).tables[0]
    expect(rf.fields.map((f) => [f.name, f.values])).toEqual([['a', [5]], ['b', [6]]])
    const ft = run([{ id: 'formatTime', options: { timeField: 'Time', outputFormat: 'YYYY' } }], framesToTables([A])).tables[0]
    expect(col(ft, 'Time')?.[0]).toBe('1970')
    // read off Grafana 13.4 (TestData csv_content): an empty output format writes empty text
    const empty = run([{ id: 'formatTime', options: { timeField: 'Time', outputFormat: '' } }], framesToTables([A])).tables[0]
    expect(col(empty, 'Time')?.every((v) => v === '')).toBe(true)
  })

  it('formatTime writes moment\'s tokens for the field it names, leaves the rest, and is not run for a token it cannot write', () => {
    const at = new Date(2026, 11, 9, 1, 2, 3, 456).getTime()
    const t: Table = { fields: [{ name: 'Time', type: 'time', values: [at] }, { name: 'v', type: 'number', values: [1] }] }
    expect(run([{ id: 'formatTime', options: {} }], [t]).tables[0].fields[0].type).toBe('time')
    const out = run([{ id: 'formatTime', options: { timeField: 'Time', outputFormat: 'MMM D, HH:mm:ss.SSS [at] dddd, h A' } }], [t])
    expect(out.tables[0].fields[0].values).toEqual(['Dec 9, 01:02:03.456 at Wednesday, 1 AM'])
    const week = run([{ id: 'formatTime', options: { timeField: 'Time', outputFormat: 'GGGG-[W]WW' } }], [t])
    expect(week.notRun).toEqual(['formatTime'])
    expect(week.tables[0].fields[0].type).toBe('time')
  })

  it('rowsToFields takes the first text field as the name and the first number field as the value, and groupingToMatrix defaults to Time, Time and Value', () => {
    const t: Table = { fields: [{ name: 'Time', type: 'time', values: [1, 2] }, { name: 'pod', type: 'string', values: ['p1', 'p2'] }, { name: 'Value', type: 'number', values: [7, 8] }] }
    const two: Table = { fields: [t.fields[1], t.fields[2]] }
    expect(run([{ id: 'rowsToFields', options: {} }], [two]).tables[0].fields.map((f) => [f.name, f.values])).toEqual([['p1', [7]], ['p2', [8]]])
    expect(run([{ id: 'rowsToFields', options: {} }], [t]).notRun).toEqual(['rowsToFields'])
    expect(run([{ id: 'rowsToFields', options: { mappings: [{ fieldName: 'v', handlerKey: 'config.unit' }] } }], [two]).notRun).toEqual(['rowsToFields'])
    const m = run([{ id: 'groupingToMatrix', options: { columnField: 'pod' } }], [t]).tables[0]
    expect(m.fields.map(fieldName)).toEqual(['Time\\pod', 'p1', 'p2'])
    expect(m.fields[0].type).toBe('time')
    expect(m.fields.map((f) => f.values)).toEqual([[1, 2], [7, ''], ['', 8]])
    const b = run([{ id: 'groupingToMatrix', options: { columnField: 'pod', emptyValue: 'false' } }], [t]).tables[0]
    expect(b.fields[1].values).toEqual([7, false])
  })

  it('formatTime reads the timezone option (Grafana\'s own test input) and is not run for a zone it does not know', () => {
    const t: Table = { fields: [{ name: 'time', type: 'time', values: [1612939600000] }] }
    const out = (timezone: string) => run([{ id: 'formatTime', options: { timeField: 'time', outputFormat: 'YYYY-MM h:mm:ss a', timezone } }], [t])
    expect(out('utc').tables[0].fields[0].values).toEqual(['2021-02 6:46:40 am'])
    expect(out('Asia/Seoul').tables[0].fields[0].values).toEqual(['2021-02 3:46:40 pm'])
    expect(out('Mars/Base').notRun).toEqual(['formatTime'])
  })

  it('applies a transformation to one query only and skips a disabled one', () => {
    const t = run([{ id: 'limit', options: { limitField: 1 }, ext: { filter: { id: 'byRefId', options: 'A' } } }, { id: 'sortBy', disabled: true }])
    expect(t.tables.map((x) => x.fields[0].values.length).sort()).toEqual([1, 4])
    expect(t.ran).toEqual(['limit'])
  })

  it('reports an id it does not run and keeps the answer as read', () => {
    const r: PanelResult = { frames: [A], moreSeries: 0, logs: [], logsTruncated: false }
    const out = transformResult(r, [{ id: 'spatial' }])
    expect(out.result).toBe(r)
    expect(out.run?.notRun).toEqual(['spatial'])
  })

  it('gives the other panel kinds frames made from the tables', () => {
    const r: PanelResult = { frames: [A, B], moreSeries: 0, logs: [], logsTruncated: false }
    const out = transformResult(r, [{ id: 'reduce', options: { reducers: ['max'] } }])
    expect(out.result.tables).toBeDefined()
    expect(out.result.frames.map((f) => f.values)).toEqual([[4, 40]])
    expect(tablesToFrames(framesToTables([A]))[0].times).toEqual(A.times)
  })

  it('runs a join, a calculation and a sort in time that grows with the rows, not with their square', () => {
    const steps = [{ id: 'joinByField' }, { id: 'calculateField', options: { mode: 'binary', binary: { left: 'a', operator: '+', right: 'b' } } }, { id: 'sortBy', options: { sort: [{ field: 'a', desc: true }] } }]
    // the reads of the input's values are counted, not the time they take, so the machine's load moves nothing: eight times the rows costs about 8x the reads for a pass over them and 64x for a square, the limit 24 sits between
    const readsFor = (rows: number) => {
      const big = (n: string) => frame(n, n, Array.from({ length: rows }, (_, i) => i))
      const counter = { reads: 0 }
      runTransforms(counted(framesToTables([big('a'), big('b')]), counter), steps)
      return counter.reads
    }
    const small = readsFor(5_000)
    const large = readsFor(40_000)
    expect(small).toBeGreaterThan(5_000)
    expect(large / small).toBeLessThan(24)
  })

  it('reduces with Grafana\'s calculations', () => {
    const v = [3, 1, 2, null]
    expect([calc('median', v), calc('range', v), calc('diff', v), calc('count', v), calc('countAll', v), calc('p50', v), calc('allIsNull', [null])]).toEqual([2, 2, -1, 3, 4, 2, true])
    expect(calc('stdDev', [2, 4])).toBe(1)
  })
})

describe('as Grafana 13.4 reads and computes them', () => {
  it('percentiles take the sorted value at the rounded index, with Grafana names', () => {
    expect(calc('p50', [1, 2, 3, 4])).toBe(3)
    expect(calc('p95', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])).toBe(10)
    expect([reducerName('p95'), reducerName('p1'), reducerName('p2'), reducerName('p11'), reducerName('p23')]).toEqual(['95th %', '1st %', '2nd %', '11th %', '23rd %'])
  })

  it('delta adds the value after a counter reset', () => {
    expect(calc('delta', [1, 5, 2, 4])).toBe(8)
  })

  it('renameByRegex defaults and anchoring follow stringToJsRegex', () => {
    const cpu = framesToTables([frame('cpu', 'A', [1])])
    expect(runTransforms(cpu, [{ id: 'renameByRegex', options: { regex: '(.*)', renamePattern: 'pre $1' } }]).tables[0].fields.map(fieldName)).toEqual(['pre Time', 'pre cpu'])
    expect(runTransforms(cpu, [{ id: 'renameByRegex', options: {} }]).tables[0].fields.map(fieldName)).toEqual(['Time', 'cpu'])
  })

  it('field and query patterns: plain text matches whole, /…/ is an expression', () => {
    const two = framesToTables([frame('cpu', 'A', [1]), frame('cpu_total', 'B', [1])])
    const names = (pattern: string) => runTransforms(two, [{ id: 'filterFieldsByName', options: { include: { pattern } } }]).tables.flatMap((t) => t.fields.map(fieldName))
    expect(names('cpu')).toEqual(['cpu'])
    expect(names('/cpu.*/')).toEqual(['cpu', 'cpu_total'])
    const applied = (filter: unknown) => runTransforms(two, [{ id: 'limit', options: { limitField: 0 }, ext: { filter } }]).tables.map((t) => t.fields[0].values.length)
    expect(applied({ id: 'byRefId', options: '/^(?:A|B)$/' })).toEqual([0, 0])
    expect(applied({ id: 'byRefId', options: 'A' })).toEqual([0, 1])
    expect(runTransforms(two, [{ id: 'limit', ext: { filter: { id: 'byRefId', options: '/(/' } } }]).notRun).toEqual(['limit'])
  })

  it('join by labels: join labels as columns, a column for each value of the value label, a row for each value', () => {
    const f = (job: string, mode: string, values: (number | null)[]): Frame => frame('s', job + mode, values, { job, mode })
    const input = framesToTables([f('a', 'cpu', [1, 2]), f('a', 'mem', [10, 20]), f('b', 'cpu', [3, 4])])
    const out = runTransforms(input, [{ id: 'joinByLabels', options: { value: 'mode' } }]).tables[0]
    expect(out.fields.map(fieldName)).toEqual(['job', 'cpu', 'mem'])
    expect(out.fields.map((x) => x.values)).toEqual([['a', 'a', 'b', 'b'], [1, 2, 3, 4], [10, 20, null, null]])
    expect(runTransforms(input, [{ id: 'joinByLabels', options: { value: 'nope' } }]).tables[0].fields[0].values).toEqual(['Value label not found'])
  })

  it('trendline: a new table of 100 predicted points appended, named as Grafana names it', () => {
    // rows on y = 2x + 1 and on y = x^2 are fitted exactly by a line and a quadratic, which is what Grafana's fit gives
    const line = framesToTables([{ refId: 'A', name: 'v', labels: {}, times: [0, 1, 2, 3, 4], values: [1, 3, 5, 7, 9] }])
    const out = runTransforms(line, [{ id: 'regression', options: { xFieldName: 'Time', yFieldName: 'v', predictionCount: 5 } }]).tables
    expect(out).toHaveLength(2)
    expect(out[1].name).toBe('Linear regression')
    expect(out[1].fields.map(fieldName)).toEqual(['Time', 'Linear regression v'])
    expect(out[1].fields[0].values).toEqual([0, 1000, 2000, 3000, 4000])
    expect(out[1].fields[1].values.map((v) => Math.round((v as number) * 1e6) / 1e6)).toEqual([1, 3, 5, 7, 9])
    const sq = framesToTables([{ refId: 'A', name: 'v', labels: {}, times: [1, 2, 3, 4, 5], values: [1, 4, 9, 16, 25] }])
    const quad = runTransforms(sq, [{ id: 'regression', options: { modelType: 'polynomial', degree: 2, xFieldName: 'Time', yFieldName: 'v' } }]).tables[1]
    expect(quad.name).toBe('Quadratic polynomial regression')
    expect(quad.fields[1].values).toHaveLength(100)
    expect(Math.round((quad.fields[1].values[0] as number) * 1e4) / 1e4).toBe(1)
    expect(Math.round((quad.fields[1].values[99] as number) * 1e4) / 1e4).toBe(25)
  })

  it('time series to table: a row a series with its labels and a trend cell that holds the series and its reduced value', () => {
    const a = frame('x', 'A', [1, 2, 3], { pod: 'a' })
    const b = frame('y', 'A', [5, 6, null], { pod: 'b' })
    const out = runTransforms(framesToTables([a, b]), [{ id: 'timeSeriesTable', options: { A: { stat: 'max' } } }]).tables
    expect(out).toHaveLength(1)
    expect(out[0].fields.map(fieldName)).toEqual(['pod', 'Trend #A'])
    expect(out[0].fields[0].values).toEqual(['a', 'b'])
    expect((out[0].fields[1].values as { value: number }[]).map((c) => c.value)).toEqual([3, 6])
    expect(tableOfTables(out).rows.map((r) => r.cells['field:Trend #A'])).toEqual(['3', '6'])
  })

  it('prepare time series: wide joins on time, long is one table; multi and a table with text columns are not run', () => {
    const a = frame('x', 'A', [1, 2], { pod: 'a' })
    const b = frame('x', 'B', [3, 4], { pod: 'b' })
    const wide = runTransforms(framesToTables([a, b]), [{ id: 'prepareTimeSeries', options: { format: 'wide' } }])
    expect(wide.tables).toHaveLength(1)
    expect(wide.tables[0].fields).toHaveLength(3)
    const asLong = runTransforms(framesToTables([a, b]), [{ id: 'prepareTimeSeries', options: { format: 'long' } }])
    expect(asLong.tables.map((t) => t.fields[0].values.length)).toEqual([4])
    for (const format of ['multi', 'many']) expect(runTransforms(framesToTables([a, b]), [{ id: 'prepareTimeSeries', options: { format } }]).notRun).toEqual(['prepareTimeSeries'])
    const longTable: Table = { fields: [{ name: 'Time', type: 'time', values: [1] }, { name: 'pod', type: 'string', values: ['a'] }, { name: 'v', type: 'number', values: [1] }] }
    expect(runTransforms([longTable], [{ id: 'prepareTimeSeries', options: { format: 'wide' } }]).notRun).toEqual(['prepareTimeSeries'])
  })

  it('a join on a key many rows share is one row a key and does not multiply', () => {
    const rows = (refId: string) => ({ refId, fields: [
      { name: 'job', type: 'string' as const, values: Array.from({ length: 20_000 }, () => 'x') },
      { name: refId, type: 'number' as const, values: Array.from({ length: 20_000 }, (_, i) => i) },
    ] })
    // reads of the input are counted: a pass over 40 000 values is a few times that, a square of the 20 000 rows of a key is 400 000 000
    const outerReads = { reads: 0 }
    const outer = runTransforms(counted([rows('a'), rows('b')], outerReads), [{ id: 'joinByField', options: { byField: 'job' } }])
    expect(outer.tables[0].fields[0].values).toEqual(['x'])
    expect(outerReads.reads).toBeLessThan(400_000)
    const innerReads = { reads: 0 }
    const inner = runTransforms(counted([rows('a'), rows('b')], innerReads), [{ id: 'joinByField', options: { byField: 'job', mode: 'inner' } }])
    expect(inner.truncated).toBe(true)
    expect(inner.tables[0].fields[0].values.length).toBeLessThanOrEqual(100_001)
    // bounded by the row limit (each row one read of each field), not by the product of the rows
    expect(innerReads.reads).toBeLessThan(1_000_000)
  })

  it('a table panel is read in table format: a row a series, label columns, Value #A per query', () => {
    const f = (refId: string, container: string, value: number): Frame => ({ refId, name: container, labels: { container }, times: [1, 2], values: [value - 1, value] })
    const result: PanelResult = { frames: [f('A', 'c1', 3), f('A', 'c2', 5), f('B', 'c1', 7), f('B', 'c2', 9)], moreSeries: 0, logs: [], logsTruncated: false }
    const out = transformResult(result, [
      { id: 'joinByField', options: { byField: 'container' } },
      { id: 'organize', options: { excludeByName: { 'Time 1': true, 'Time 2': true }, renameByName: { container: 'Container', 'Value #A': 'CPU Usage' } } },
    ], 'table', [{ refId: 'A', ext: { format: 'table' } }, { refId: 'B', ext: { format: 'table' } }] as never)
    const t = out.result.tables?.[0]
    expect(t?.fields.map(fieldName)).toEqual(['Container', 'CPU Usage', 'Value #B'])
    expect(t?.fields.map((x) => x.values)).toEqual([['c1', 'c2'], [3, 5], [7, 9]])
  })

  it('joined tables show a name they share with its place (workload_type 1, 2), so a rename of it finds it', () => {
    const f = (refId: string, workload: string, type: string, value: number): Frame => ({ refId, name: workload, labels: { workload, workload_type: type }, times: [1], values: [value] })
    const result: PanelResult = { frames: [f('A', 'w1', 'deployment', 1), f('B', 'w1', 'deployment', 2)], moreSeries: 0, logs: [], logsTruncated: false }
    const out = transformResult(result, [
      { id: 'joinByField', options: { byField: 'workload' } },
      { id: 'organize', options: { excludeByName: { 'Time 1': true, 'Time 2': true, 'workload_type 2': true }, renameByName: { workload: 'Workload', 'workload_type 1': 'Type' } } },
    ], 'table', [{ refId: 'A', ext: { format: 'table' } }, { refId: 'B', ext: { format: 'table' } }] as never)
    expect(out.result.tables?.[0].fields.map(fieldName)).toEqual(['Workload', 'Type', 'Value #A', 'Value #B'])
  })

  it('a table panel reads a query that is not Format Table as series: Series to rows gives every point', () => {
    const range: PanelResult = { frames: [frame('up', 'A', [1, 2, 3, 4])], moreSeries: 0, logs: [], logsTruncated: false }
    const rows = (queries: unknown) => transformResult(range, [{ id: 'seriesToRows', options: {} }], 'table', queries as never).result.tables?.[0]
    expect(rows([{ refId: 'A' }])?.fields[0].values).toHaveLength(4)
    expect(rows([{ refId: 'A', ext: { format: 'time_series' } }])?.fields[0].values).toHaveLength(4)
    // Format Table is a row a series: the last point
    expect(rows([{ refId: 'A', ext: { format: 'table' } }])?.fields[0].values).toHaveLength(1)
  })

  it('series that carry the same legend name are not numbered by a join', () => {
    const f = (refId: string): Frame => ({ refId, name: 'i1', labels: {}, times: [1], values: [1] })
    const out = runTransforms(framesToTables([f('A'), f('B')]), [{ id: 'joinByField', options: { byField: 'Time' } }])
    expect(out.tables[0].fields.map(fieldName)).toEqual(['Time', 'i1', 'i1'])
  })

  it('a table draws a number column in the unit of the defaults and of the override that matches it', () => {
    const t: Table = { fields: [
      { name: 'container', type: 'string', values: ['c1'] },
      { name: 'Value #A', displayName: 'CPU %', type: 'number', values: [0.5], refId: 'A' },
      { name: 'Value #B', type: 'number', values: [2048], refId: 'B' },
    ] }
    const panel = { fieldDefaults: { unit: 'short' }, overrides: [{ matcher: { kind: 'byRegexp', value: '/%/' }, set: { unit: 'percentunit' } }] } as unknown as Panel
    const out = tableOfTables([t], panel)
    expect(out.rows[0].cells['field:CPU %']).toBe('50%')
  })
})
