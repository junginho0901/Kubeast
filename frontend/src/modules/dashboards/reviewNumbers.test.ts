import { describe, expect, it, vi } from 'vitest'

vi.mock('./api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))

import { redRows } from './drilldown/model'
import { FILTER_CONDITIONS } from './edit/transforms/transformEdit'
import { evalMath } from './expressions'
import { joinRows, withGaps } from './gaps'
import type { Panel } from './model'
import { heatmapGrid } from './panels/distribution'
import { heatGrid, HEAT_MAX_COLUMNS, timeColumns } from './panels/nativeHistogram'
import { footerOf, tableViewOf } from './panels/table'
import { oneValue, pinnedRequests } from './pins'
import { panelRequests, type Frame, type PanelContext } from './queries'
import { COMPARE_MARK, mergeCompare } from './timeCompare'
import { runTransforms } from './transforms'
import { stringToJsRegex } from './transforms/pattern'
import { calc } from './transforms/reducers'
import { framesToTables, tablesToFrames } from './transforms/types'

const frame = (times: number[], values: (number | null)[], step?: number, extra: Partial<Frame> = {}): Frame => ({ refId: 'A', name: 'a', labels: {}, times, values, step, ...extra })

describe('one value of a variable, pinned or repeated', () => {
  const TO = Date.UTC(2026, 11, 3, 6, 0, 0)
  const value = '10.0.0.1:9100'
  const ctx = {
    cluster: 'c', fromMs: TO - 3_600_000, toMs: TO, widthPx: 600, utcOffsetSec: 0, logStore: 'loki',
    scope: { variables: [{ name: 'i', kind: 'query', multi: true, value: ['z'], text: ['z'], options: [value] }], fromMs: TO - 3_600_000, toMs: TO },
  } as PanelContext
  const sent = (expr: string, store?: 'loki') => {
    const p = { kind: 'timeseries', queries: [{ refId: 'A', expr, store }], ext: { pins: { variable: 'i', values: [value] } } } as Panel
    return pinnedRequests(p, ctx, panelRequests(p, ctx)).map((r) => (r as { expr: string }).expr)
  }

  it('is written as it is where the query compares it as text, and escaped where it reads a pattern', () => {
    expect(sent('up{instance="$i"}')).toEqual([`up{instance="${value}"}`])
    expect(sent('up{instance=~"$i"}')).toEqual(['up{instance=~"10\\\\.0\\\\.0\\\\.1:9100"}'])
    expect(sent('sum(count_over_time({instance="$i"}[5m]))', 'loki')).toEqual([`sum(count_over_time({instance="${value}"}[5m]))`])
  })

  it('stays the pattern it is for a variable that only holds one value', () => {
    const single = { ...ctx, scope: { ...ctx.scope, variables: [{ name: 'i', kind: 'query', value: ['2..'], text: ['2..'], options: ['2..', '5..'] }] } } as PanelContext
    const p = { kind: 'timeseries', queries: [{ refId: 'A', expr: 'm{code=~"$i",other!~"$i"}' }], ext: { pins: { variable: 'i', values: ['5..'] } } } as Panel
    expect(pinnedRequests(p, single, panelRequests(p, single)).map((r) => (r as { expr: string }).expr)).toEqual(['m{code=~"5..",other!~"5.."}'])
    expect(oneValue({ name: 'i', includeAll: true }, value)).toMatchObject({ one: true, includeAll: false, value: [value] })
    expect(oneValue({ name: 'i' }, value)).not.toHaveProperty('one')
  })
})

describe('a hole stays a hole', () => {
  const holed = frame([0, 60, 600, 660], [1, 2, 3, 4], 60)

  it('after a transformation', () => {
    const [back] = tablesToFrames(framesToTables([holed]))
    expect(back.step).toBe(60)
    expect(withGaps([back])[0].values).toContain(null)
  })

  it('in a heatmap that counts its own buckets', () => {
    const grid = heatmapGrid({ kind: 'heatmap', title: '', queries: [], options: { calculate: true } } as Panel, [holed])
    expect(grid.times).toHaveLength(12)
    expect(grid.cells.every((row) => !row[5])).toBe(true)
  })

  it('in a native histogram', () => {
    const at = (t: number) => ({ t, count: 1, sum: 1, buckets: [] })
    const filled = timeColumns([at(0), at(60), at(600)], 60)
    expect(filled).toHaveLength(11)
    expect(filled[5].count).toBeNull()
  })

  it('in a native histogram without leaving a sample out for it', () => {
    const at = (t: number, count = 1) => ({ t, count, sum: 1, buckets: [{ rule: 0, lower: 1, upper: 2, count }] })
    // long holes in more samples than there are columns, the largest one among them
    for (const [n, holes] of [[82, 1], [100, 1], [240, 10], [1000, 3]]) {
      const samples = Array.from({ length: n }, (_, i) => at((i + 60 * Math.floor((i * (holes + 1)) / n)) * 60, i === 7 ? 500 : 1))
      const grid = heatGrid(timeColumns(samples, 60))
      expect(grid.times.length).toBeLessThanOrEqual(HEAT_MAX_COLUMNS)
      // every hole is drawn, and a column is the same span of time everywhere
      const empty = grid.counts[0].map((c) => c === 0)
      expect(empty.filter((e, i) => e && !empty[i - 1])).toHaveLength(holes)
      const width = Math.ceil(((samples[n - 1].t - samples[0].t) / 60 + 1) / HEAT_MAX_COLUMNS) * 60
      grid.times.forEach((t, i) => expect(Math.floor((t - samples[0].t) / width)).toBe(i))
      // a column is the average of its samples: none is left out, and one holding fewer reads no lower
      grid.times.forEach((_, i) => {
        const held = samples.filter((s) => Math.floor((s.t - samples[0].t) / width) === i)
        expect(grid.counts[0][i]).toBeCloseTo(held.length ? held.reduce((a, s) => a + s.count, 0) / held.length : 0, 9)
      })
    }
  })

  it('in a native histogram as in a heatmap of le series of the same numbers', () => {
    // 361 samples: more than the columns, the last one alone in its column
    const times = Array.from({ length: 361 }, (_, i) => i * 30).filter((t) => t < 3000 || t > 4800)
    for (const count of [(i: number) => (i < 0 ? 0 : 10), (i: number) => (i * 7) % 13 + 1]) {
      const low = times.map((_, i) => count(i))
      const high = times.map((_, i) => count(i + 5))
      const native = heatGrid(timeColumns(times.map((t, i) => ({ t, count: low[i] + high[i], sum: 0, buckets: [{ rule: 0, lower: 0, upper: 1, count: low[i] }, { rule: 0, lower: 1, upper: 2, count: high[i] }] })), 30, 80))
      const le = (bound: string, values: number[]) => frame(times, values, 30, { name: bound, labels: { le: bound } })
      const series = heatmapGrid({ kind: 'heatmap', title: '', queries: [], options: {} } as unknown as Panel, [le('1', low), le('2', low.map((v, i) => v + high[i])), le('+Inf', low.map((v, i) => v + high[i]))])
      expect(native.times).toEqual(series.times)
      native.counts.forEach((row, r) => row.forEach((n, c) => expect(n, `${r} ${c}`).toBeCloseTo(series.cells[r][c] ?? 0, 9)))
    }
  })

  it('in a counted heatmap of few moments with columns set but no size', () => {
    const times = [...Array.from({ length: 11 }, (_, i) => i * 60), ...Array.from({ length: 11 }, (_, i) => 3000 + i * 60)]
    for (const xBuckets of [{}, { mode: 'size', value: '' }, { mode: 'count', value: '' }]) {
      const grid = heatmapGrid({ kind: 'heatmap', title: '', queries: [], options: { calculate: true, calculation: { xBuckets } } } as Panel, [frame(times, times.map(() => 1), 60)])
      expect(grid.times, JSON.stringify(xBuckets)).toHaveLength(61)
    }
  })

  it('in a counted heatmap whose columns are set but take no size', () => {
    const times = [...Array.from({ length: 51 }, (_, i) => i * 60), ...Array.from({ length: 51 }, (_, i) => 30_000 + i * 60)]
    for (const xBuckets of [{}, { mode: 'size', value: '' }, { mode: 'size' }, { mode: 'count', value: '' }, { mode: 'size', value: '5m' }]) {
      const grid = heatmapGrid({ kind: 'heatmap', title: '', queries: [], options: { calculate: true, calculation: { xBuckets } } } as Panel, [frame(times, times.map(() => 1), 60)])
      expect(grid.times.length, JSON.stringify(xBuckets)).toBeLessThanOrEqual(80)
      const steps = grid.times.slice(1).map((t, i) => t - grid.times[i])
      expect(Math.max(...steps), JSON.stringify(xBuckets)).toBeLessThan(2 * Math.min(...steps))
      expect(grid.cells.flat().reduce((n: number, c) => n + (c ?? 0), 0)).toBe(102)
    }
  })

  it('in a counted heatmap with more moments than columns', () => {
    const times = [...Array.from({ length: 51 }, (_, i) => i * 60), ...Array.from({ length: 51 }, (_, i) => 30_000 + i * 60)]
    const grid = heatmapGrid({ kind: 'heatmap', title: '', queries: [], options: { calculate: true } } as Panel, [frame(times, times.map(() => 1), 60)])
    const steps = grid.times.slice(1).map((t, i) => t - grid.times[i])
    expect(Math.max(...steps)).toBe(Math.min(...steps))
    expect(grid.times.length).toBeLessThanOrEqual(80)
    expect(grid.cells.flat().reduce((n: number, v) => n + (v ?? 0), 0)).toBe(times.length)
  })

  it('but none between rows sorted by value', () => {
    const sorted = frame([120, 0, 180, 60], [1, 2, 3, 4], 60)
    expect(withGaps([sorted])[0]).toBe(sorted)
  })

  it('and one in rows sorted by value or backwards, put in time order to find it', () => {
    for (const [times, values] of [[[300, 0, 540, 60], [1, 2, 3, 4]], [[600, 540, 60, 0], [4, 3, 2, 1]]]) {
      const [drawn] = withGaps([frame(times, values, 60)])
      expect(drawn.times).toEqual([...drawn.times].sort((a, b) => a - b))
      expect(drawn.values).toContain(null)
      expect(drawn.values.filter((v) => v !== null)).toHaveLength(4)
    }
  })

  it('and one where both series of a merge are empty together', () => {
    const run = runTransforms(framesToTables([frame([0, 60, 600], [1, 1, 1], 60), frame([30, 90, 630], [2, 2, 2], 60, { refId: 'B', name: 'b' })]), [{ id: 'merge', options: {} }])
    for (const drawn of withGaps(tablesToFrames(run.tables))) expect(drawn.values).toContain(null)
  })

  it('and one where a filter took rows out', () => {
    const run = runTransforms(framesToTables([frame([0, 60, 120, 180, 240], [1, 0, 0, 0, 1], 60)]), [{ id: 'filterByValue', options: { type: 'include', match: 'any', filters: [{ fieldName: 'a', config: { id: 'greater', options: { value: 0 } } }] } }])
    const [out] = withGaps(tablesToFrames(run.tables))
    expect(out.values).toEqual([1, null, null, null, 1])
  })

  it('and none between the samples of a longer step after a join', () => {
    const run = runTransforms(framesToTables([frame([0, 15, 30, 45, 60], [1, 1, 1, 1, 1], 15), frame([0, 60], [5, 7], 60, { refId: 'B', name: 'b' })]), [{ id: 'joinByField', options: {} }])
    expect(withGaps(tablesToFrames(run.tables))[1]).toMatchObject({ times: [0, 60], values: [5, 7] })
  })
})

describe('series of different steps', () => {
  const fine = frame([0, 15, 30, 45, 60], [10, 10, 10, 10, 10], 15, { name: 'a', labels: { s: 'a' } })
  const coarse = frame([0, 60], [5, 5], 60, { refId: 'B', name: 'b', labels: { s: 'b' } })

  it('adds up to the same total at every time', () => {
    const run = runTransforms(framesToTables([fine, coarse]), [{ id: 'calculateField', options: { mode: 'reduceRow', reduce: { reducer: 'sum' }, replaceFields: true } }])
    expect(run.tables[0].fields.at(-1)?.values).toEqual([15, 15, 15, 15, 15])
  })

  it('an expression across them runs at the steps\' common multiple', () => {
    const step = (a: number, b: number) => evalMath('$A / $B', new Map([['A', [{ ...fine, labels: {}, step: a }]], ['B', [{ ...coarse, labels: {}, step: b }]]]))![0].step
    expect([step(15, 60), step(40, 60), step(90, 60)]).toEqual([60, 120, 180])
  })

  it('adds up the same after a second calculation, a join, a wide step and a merge', () => {
    const third = frame([0, 60], [7, 7], 60, { refId: 'C', name: 'c' })
    const total = { id: 'calculateField', options: { mode: 'reduceRow', reduce: { reducer: 'sum' }, alias: 'Total' } }
    const two = { id: 'calculateField', options: { mode: 'binary', binary: { left: 'a', operator: '+', right: 'b' }, alias: 'AB' } }
    const three = { id: 'calculateField', options: { mode: 'binary', binary: { left: 'AB', operator: '+', right: 'c' }, alias: 'Total' } }
    for (const chain of [[two, three], [{ id: 'joinByField', options: {} }, total], [{ id: 'prepareTimeSeries', options: { format: 'wide' } }, total], [{ id: 'merge', options: {} }, total], [{ id: 'joinByField', options: {} }, { id: 'sortBy', options: { sort: [{ field: 'Time', desc: true }] } }, total]]) {
      const table = runTransforms(framesToTables([fine, coarse, third]), chain).tables[0]
      expect(table.fields.at(-1)?.values, JSON.stringify(chain.map((c) => c.id))).toEqual([22, 22, 22, 22, 22])
    }
  })

  const total = (include?: string[]) => ({ id: 'calculateField', options: { mode: 'reduceRow', reduce: { reducer: 'sum', ...(include ? { include } : {}) }, alias: 'Total' } })
  const sumOf = (tables: ReturnType<typeof runTransforms>['tables']) => tables[0].fields.find((f) => f.name === 'Total')!

  it('adds up the same after a column made from one series, and after a merge of series without a step', () => {
    const abs = { id: 'calculateField', options: { mode: 'unary', unary: { fieldName: 'b', operator: 'abs' }, alias: 'm' } }
    const moving = { id: 'calculateField', options: { mode: 'windowFunctions', window: { field: 'b', reducer: 'mean', windowSize: 3, windowAlignment: 'trailing' }, alias: 'm' } }
    for (const made of [abs, moving]) {
      const run = runTransforms(framesToTables([fine, coarse]), [{ id: 'joinByField', options: {} }, made, total(['a', 'm'])])
      expect(sumOf(run.tables).values, made.options.mode).toEqual([15, 15, 15, 15, 15])
    }
    const bare = runTransforms(framesToTables([{ ...fine, step: undefined }, { ...coarse, step: undefined }]), [{ id: 'merge', options: {} }, total()])
    expect(sumOf(bare.tables).values).toEqual([15, 15, 15, 15, 15])
  })

  it('invents no value between the rows of a table with a row a label', () => {
    const rows = (value: string, times: number[], pods: string[], values: number[]) => ({ refId: value, fields: [{ name: 'Time', type: 'time' as const, values: times }, { name: 'pod', type: 'string' as const, values: pods }, { name: value, type: 'number' as const, values }] })
    const tables = [rows('v', [1000, 2000, 3000], ['x', 'y', 'z'], [1, 2, 3]), rows('w', [1000, 3000], ['x', 'z'], [10, 30])]
    for (const join of [{ id: 'joinByField', options: { byField: 'pod' } }, { id: 'merge', options: {} }]) {
      const made = sumOf(runTransforms(tables, [join, total(['v', 'w'])]).tables)
      expect(made.values, join.id).toEqual([11, 2, 33])
    }
  })

  it('takes no value of another series between the rows of merged tables with label columns and steps', () => {
    const of = (name: string, pod: string, value: number, step: number) => {
      const times = Array.from({ length: 60 / step + 1 }, (_, i) => i * step)
      return frame(times, times.map(() => value), step, { refId: name, name: `${name} ${pod}`, labels: { __name__: name, pod } })
    }
    const tables = framesToTables([of('usage', 'x', 5, 15), of('usage', 'y', 500, 15), of('limit', 'x', 10, 60), of('limit', 'y', 1000, 60)])
    const ratio = (keepLabels?: string[]) => {
      const run = runTransforms(tables, [
        { id: 'labelsToFields', options: { valueLabel: '__name__', ...(keepLabels ? { keepLabels } : {}) } },
        { id: 'merge', options: {} },
        { id: 'calculateField', options: { mode: 'binary', binary: { left: 'usage', operator: '/', right: 'limit' }, alias: 'ratio' } },
      ])
      return tablesToFrames(run.tables).find((f) => f.name === 'ratio')!.values.filter((v) => v !== null)
    }
    // one row a pod and moment: the two moments both pods have a limit at
    expect(ratio(['pod'])).toEqual([0.5, 0.5, 0.5, 0.5])
    // the label that names the field is no column, so usage and limit meet in the rows of their pod
    expect(ratio()).toEqual([0.5, 0.5, 0.5, 0.5])
  })

  it('leaves the rows of other series out of a Reduce, a group by, a footer, a trend and a histogram', () => {
    const hour = (name: string, value: number, step: number | undefined) => {
      const times = Array.from({ length: 3600 / (step ?? (name === 'a' ? 15 : 60)) + 1 }, (_, i) => i * (step ?? (name === 'a' ? 15 : 60)))
      return frame(times, times.map(() => value), step, { refId: name, name })
    }
    const sum = { id: 'calculateField', options: { mode: 'binary', binary: { left: 'b', operator: '+', right: 'c' }, alias: 'm' } }
    for (const stepped of [true, false]) {
      const tables = framesToTables([hour('a', 1, stepped ? 15 : undefined), hour('b', 5, stepped ? 60 : undefined), hour('c', 7, stepped ? 60 : undefined)])
      const made = runTransforms(tables, [sum]).tables
      const label = stepped ? 'with steps' : 'without'
      expect(calc('sum', tablesToFrames(made).find((f) => f.name === 'm')!.values), label).toBe(732)
      const reduced = runTransforms(made, [{ id: 'reduce', options: { reducers: ['sum', 'count'] } }]).tables[0]
      const row = reduced.fields[0].values.indexOf('m')
      expect(reduced.fields.slice(1).map((f) => f.values[row]), label).toEqual([732, 61])
      const each = runTransforms(made, [{ id: 'reduce', options: { mode: 'reduceFields', reducers: ['sum'] } }]).tables[0]
      expect(each.fields.find((f) => f.name === 'm')!.values, label).toEqual([732])
      for (const id of ['groupBy', 'groupToNestedTable']) {
        const grouped = runTransforms(made, [{ id, options: { fields: { Time: { operation: 'groupby' }, m: { operation: 'aggregate', aggregations: ['sum'] } } } }]).tables[0]
        expect(calc('sum', grouped.fields.find((f) => f.name === 'm (sum)')!.values), `${label} ${id}`).toBe(732)
      }
      const view = tableViewOf({ kind: 'table' } as Panel, { frames: [], tables: made })
      expect(footerOf({ kind: 'table' } as Panel, [], view.columns, view.rows, 'sum').cells['field:m'], label).toBe('732')
      const trend = runTransforms(made, [{ id: 'timeSeriesTable', options: {} }]).tables.flatMap((t) => t.fields.filter((f) => f.name.startsWith('Trend')).flatMap((f) => f.values)) as { length: number }[]
      expect(trend.map((c) => c.length), label).toContain(61)
      const counts = runTransforms(made, [{ id: 'histogram', options: { combine: false, bucketSize: 1 } }]).tables[0]
      expect(calc('sum', counts.fields.find((f) => f.name === 'm')!.values), label).toBe(61)
      // only the made column, and without Time: the rows stay, the values of other series' rows are none
      const bare = runTransforms(made, [{ id: 'organize', options: { excludeByName: { Time: true, a: true, b: true, c: true } } }]).tables
      const timeless = tablesToFrames(bare).find((f) => f.name === 'm')!.values
      expect([calc('sum', timeless), calc('count', timeless), timeless.length], label).toEqual([732, 61, 241])
      const list = runTransforms(made, [{ id: 'filterFieldsByName', options: { include: { names: ['Time', 'm'] } } }, { id: 'seriesToRows', options: {} }]).tables[0]
      const values = list.fields.find((f) => f.name === 'Value')!.values
      expect([values.length, calc('sum', values)], label).toEqual([61, 732])
      const map = runTransforms(made, [{ id: 'filterFieldsByName', options: { include: { names: ['Time', 'm'] } } }, { id: 'heatmap', options: { xBuckets: { mode: 'count', value: '1' }, yBuckets: { mode: 'size', value: '1' } } }]).tables[0]
      expect(map.fields.filter((f) => f.type === 'number').reduce((n, f) => n + Number(calc('sum', f.values)), 0), label).toBe(61)
      const turned = runTransforms(made, [{ id: 'filterFieldsByName', options: { include: { names: ['Time', 'm'] } } }, { id: 'transpose', options: {} }]).tables[0]
      expect(calc('sum', turned.fields.slice(1).flatMap((f) => f.values)), `${label} transpose`).toBe(732)
    }
  })

  it('counts all of a column made from two series of one step without the empty rows of others', () => {
    const gappy = (name: string, value: number, step: number) => {
      const times = Array.from({ length: 3600 / step + 1 }, (_, i) => i * step)
      return frame(times, times.map((_, i) => (name !== 'a' && i % 3 === 2 ? null : value)), step, { refId: name, name })
    }
    const sum = { id: 'calculateField', options: { mode: 'binary', binary: { left: 'b', operator: '+', right: 'c' }, alias: 'm' } }
    const made = runTransforms(framesToTables([gappy('a', 1, 15), gappy('b', 5, 60), gappy('c', 7, 60)]), [sum]).tables
    const m = tablesToFrames(made).find((f) => f.name === 'm')!.values
    expect([calc('countAll', m), calc('count', m)]).toEqual([61, 41])
  })

  it('keeps the marks of a join through a concatenate, and merges tables whose columns were moved', () => {
    const run = runTransforms(framesToTables([fine, coarse]), [{ id: 'joinByField', options: {} }, { id: 'concatenate', options: {} }, total()])
    expect(sumOf(run.tables).values).toEqual([15, 15, 15, 15, 15])
    const moved = runTransforms(framesToTables(['s0', 's1', 's2'].map((name) => ({ ...coarse, name, refId: name, labels: { id: name, job: 'j' } }))), [
      { id: 'organize', options: { indexByName: { s1: 0, s0: 2 } } },
      { id: 'labelsToFields', options: { valueLabel: 'id' } },
      { id: 'merge', options: {} },
    ])
    expect(moved.tables[0].fields[0].values).toHaveLength(2)
  })

  it('counts a column made from two series at their own samples only, whatever else the panel reads', () => {
    const hour = (name: string, value: number, step: number) => {
      const times = Array.from({ length: 3600 / step + 1 }, (_, i) => i * step)
      return frame(times, times.map(() => value), step, { refId: name, name })
    }
    const sum = { id: 'calculateField', options: { mode: 'binary', binary: { left: 'b', operator: '+', right: 'c' }, alias: 'm' } }
    const running = { id: 'calculateField', options: { mode: 'cumulativeFunctions', cumulative: { field: 'm', reducer: 'sum' }, alias: 'up' } }
    for (const other of [[], [hour('a', 1, 15)]]) {
      const tables = framesToTables([...other, hour('b', 5, 60), hour('c', 7, 60)])
      const then: Record<string, { id: string; options: Record<string, unknown> }[]> = { alone: [], 'a merge': [{ id: 'merge', options: {} }], 'a join': [{ id: 'joinByField', options: {} }] }
      for (const [name, after] of Object.entries(then)) {
        const frames = tablesToFrames(runTransforms(tables, [sum, ...after, running]).tables)
        const m = frames.find((f) => f.name === 'm')!.values
        const up = frames.find((f) => f.name === 'up')!.values
        const got = [calc('sum', m), calc('count', m), calc('mean', m), calc('lastNotNull', m), calc('count', up), calc('lastNotNull', up)]
        expect(got, `${other.length} other, then ${name}`).toEqual([732, 61, 12, 12, 61, 732])
      }
    }
  })

  it('keeps the rows a join left empty through a second join and a merge', () => {
    const third = frame([0, 30, 60], [7, 7, 7], 30, { refId: 'C', name: 'c' })
    const [a, b, c] = framesToTables([fine, coarse, third])
    const once = runTransforms([a, b], [{ id: 'joinByField', options: {} }]).tables[0]
    const twice = runTransforms([once, c], [{ id: 'joinByField', options: {} }, total()])
    expect(sumOf(twice.tables).values).toEqual([22, 22, 22, 22, 22])
    const merged = runTransforms([a, b], [{ id: 'joinByField', options: {} }, { id: 'merge', options: {} }, total()])
    expect(sumOf(merged.tables).values).toEqual([15, 15, 15, 15, 15])
  })

  it('gives a made column the longest step of the columns it read, and no other', () => {
    const made = sumOf(runTransforms(framesToTables([fine, coarse]), [{ id: 'joinByField', options: {} }, total()]).tables)
    expect(made.step).toBe(60)
    const hole = (name: string) => frame([0, 15, 30, 600, 615], [1, 1, 1, 1, 1], 15, { name })
    const hourly = frame([0, 3600], [1, 1], 3600, { refId: 'C', name: 'c' })
    const run = runTransforms(framesToTables([hole('a'), hole('b'), hourly]), [total(['a', 'b'])])
    expect(sumOf(run.tables).step).toBe(15)
    expect(withGaps(tablesToFrames(run.tables)).find((f) => f.name === 'Total')!.values.slice(3, 4)).toEqual([null])
  })

  it('draws a series of a longer step as a line after a merge, a conversion and a sort backwards', () => {
    const join = { id: 'joinByField', options: {} }
    for (const chain of [[{ id: 'merge', options: {} }], [join, { id: 'convertFieldType', options: { conversions: [{ targetField: 'b', destinationType: 'number' }] } }], [join, { id: 'sortBy', options: { sort: [{ field: 'Time', desc: true }] } }]]) {
      const frames = withGaps(tablesToFrames(runTransforms(framesToTables([fine, coarse]), chain).tables))
      const times = [0, 15, 30, 45, 60]
      const rows = frames.map((f) => times.map((t) => (f.times.includes(t) ? f.values[f.times.indexOf(t)] : null)))
      expect(joinRows(times, rows, frames, [false, false])[1], JSON.stringify(chain.map((c) => c.id))).toEqual([5, undefined, undefined, undefined, 5])
    }
  })

  it('keeps the series\' own columns as read when a sum fills between samples', () => {
    const run = runTransforms(framesToTables([fine, { ...coarse, values: [0, 100] }]), [{ id: 'calculateField', options: { mode: 'reduceRow', reduce: { reducer: 'sum' } } }])
    expect(run.tables[0].fields[2].values).toEqual([0, null, null, null, 100])
    expect(run.tables[0].fields[3].values).toEqual([10, 35, 60, 85, 110])
  })
})

describe('the rest of the review', () => {
  const table = (refId: string, names: string[]) => ({ refId, fields: names.map((name, i) => ({ name, type: 'number' as const, values: [i + 1] })) })

  it('works a calculation out in the table that has its fields', () => {
    const run = runTransforms([table('A', ['used', 'max']), table('B', ['cpu'])], [{ id: 'calculateField', options: { mode: 'binary', binary: { left: 'used', operator: '/', right: 'max' } } }])
    expect(run.notRun).toEqual([])
    expect(run.tables[0].fields.at(-1)?.values).toEqual([0.5])
    expect(run.tables[1].fields).toHaveLength(1)
  })

  it('keeps a reduced column of numbers and text a number column, so it keeps its unit', () => {
    const mixed = { refId: 'A', fields: [{ name: 'host', type: 'string' as const, values: ['a'] }, { name: 'mem', type: 'number' as const, values: [5] }] }
    expect(runTransforms([mixed], [{ id: 'reduce', options: { reducers: ['lastNotNull'] } }]).tables[0].fields.at(-1)?.type).toBe('number')
  })

  it('moves an earlier series by the span even where the step is over twice as long', () => {
    const out = mergeCompare({ frames: [frame([0], [1], 14400, { refId: `A${COMPARE_MARK}` })], moreSeries: 0, logs: [], logsTruncated: false }, 3_600_000, '1h')
    expect(out.frames[0].times).toEqual([3600])
    const two = mergeCompare({ frames: [frame([0], [1], 7200, { refId: `A${COMPARE_MARK}` })], moreSeries: 0, logs: [], logsTruncated: false }, 3_600_000, '1h')
    expect(two.frames[0].times).toEqual([3600])
  })

  it('takes a plain pattern with a choice in it over the whole name', () => {
    expect(stringToJsRegex('api|web')?.test('api-server')).toBe(false)
    expect(stringToJsRegex('api|web')?.test('web')).toBe(true)
    expect(stringToJsRegex('a)(b')).toBeNull()
  })

  it('counts only increments in delta where values are below zero', () => {
    expect(calc('delta', [-5, -3, -4])).toBe(2)
  })

  it('offers the range condition as between', () => {
    expect(FILTER_CONDITIONS).toContain('between')
    expect(FILTER_CONDITIONS).not.toContain('range')
  })

  it('divides a rate by the buckets of the range, not those of the answer', () => {
    const one = frame([100], [20], undefined, { labels: { 'resource.service.name': 's', name: 'n' } })
    expect(redRows([one], 20, false, 10)[0]?.rate).toBe(2)
  })
})
