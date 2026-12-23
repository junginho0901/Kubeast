import { describe, expect, it } from 'vitest'

import { runTransforms } from './index'
import { framesToTables, fieldName } from './types'
import type { Frame } from '../queries'

const series = (refId: string, name: string, values: number[]): Frame => ({ refId, name, labels: {}, times: values.map((_, i) => i * 60), values })
const calc = (options: Record<string, unknown>) => [{ id: 'calculateField', options }]
const columns = (frames: Frame[], options: Record<string, unknown>) => {
  const run = runTransforms(framesToTables(frames), calc(options))
  return { notRun: run.notRun, tables: run.tables.map((t) => Object.fromEntries(t.fields.filter((f) => f.type !== 'time').map((f) => [fieldName(f), f.values]))) }
}

describe('Add field from calculation across series, as Grafana 13.4.0 draws it', () => {
  it('adds three pods into one Total at each time', () => {
    const out = columns([series('A', 'p1', [1, 1]), series('B', 'p2', [2, 2]), series('C', 'p3', [3, 3])], { mode: 'reduceRow', reduce: { reducer: 'sum' }, alias: 'Total', replaceFields: true })
    expect(out.tables).toEqual([{ Total: [6, 6] }])
  })

  it('divides one query by another: 5 errors of 100 is 0.05', () => {
    const out = columns([series('A', 'err', [5]), series('B', 'all', [100])], { mode: 'binary', binary: { left: 'err', operator: '/', right: 'all' }, replaceFields: true })
    expect(out.tables).toEqual([{ 'err / all': [0.05] }])
  })

  it('leaves the series apart where the step says they are no time series', () => {
    const out = columns([series('A', 'p1', [1]), series('B', 'p2', [2])], { mode: 'reduceRow', reduce: { reducer: 'sum' }, alias: 'Total', timeSeries: false })
    expect(out.tables).toHaveLength(2)
  })

  it('says it did not run where a named field is in no table', () => {
    const out = columns([series('A', 'err', [5]), series('B', 'all', [100])], { mode: 'binary', binary: { left: 'err', operator: '/', right: 'nope' }, replaceFields: true })
    expect(out.notRun).toEqual(['calculateField'])
  })
})
