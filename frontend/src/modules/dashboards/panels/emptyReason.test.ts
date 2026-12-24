import { describe, expect, it } from 'vitest'

import type { Frame, PanelRequest } from '../queries'
import type { PanelResult } from './common'
import { tablesToFrames } from '../transforms/types'
import { allValuesEmpty, noNumericField, noTimeField, sentCount, sentQueriesOf, storeEmptyOf, timelessQueries } from './emptyReason'

const frame = (values: (number | null)[], text?: string) => ({ refId: 'A', name: 'a', labels: {}, times: values.map((_, i) => i), values, text })
const result = (frames: ReturnType<typeof frame>[]): PanelResult => ({ frames, moreSeries: 0, logs: [], logsTruncated: false })

describe('emptyReason', () => {
  it('counts the requests that were sent', () => {
    const rs = [{ kind: 'prometheus' }, { kind: 'skipped' }, { kind: 'logs' }] as unknown as PanelRequest[]
    expect(sentCount(rs)).toBe(2)
    expect(sentCount([])).toBe(0)
  })

  it('says series with nothing on them only when every value is empty', () => {
    expect(allValuesEmpty(result([frame([null, null]), frame([null])]))).toBe(true)
    expect(allValuesEmpty(result([frame([null, 0])]))).toBe(false)
    expect(allValuesEmpty(result([]))).toBe(false)
    expect(allValuesEmpty(null)).toBe(false)
    expect(allValuesEmpty(result([frame([null], 'up')]))).toBe(false)
  })
})

describe('emptyReason: no time field after a transformation', () => {
  const numbers = { name: 'Value', type: 'number' as const, values: [1, 2] }
  const time = { name: 'Time', type: 'time' as const, values: [1000, 2000] }
  it('marks frames made from a table with no time field, and only those', () => {
    expect(tablesToFrames([{ refId: 'A', fields: [numbers] }])[0].timeless).toBe(true)
    expect(tablesToFrames([{ refId: 'A', fields: [time, numbers] }])[0].timeless).toBeUndefined()
  })
  const result = (frames: Frame[]): PanelResult => ({ frames, moreSeries: 0, logs: [], logsTruncated: false })
  it('says it for a kind over time when every frame is timeless', () => {
    const timeless = result(tablesToFrames([{ refId: 'A', fields: [numbers] }]))
    expect(noTimeField(timeless, 'timeseries')).toBe(true)
    expect(noTimeField(timeless, 'state-timeline')).toBe(true)
    expect(noTimeField(timeless, 'stat')).toBe(false)
    expect(noTimeField(result(tablesToFrames([{ refId: 'A', fields: [time, numbers] }])), 'timeseries')).toBe(false)
    const mixed = result([...tablesToFrames([{ refId: 'A', fields: [numbers] }]), ...tablesToFrames([{ refId: 'B', fields: [time, numbers] }])])
    expect(noTimeField(mixed, 'timeseries')).toBe(false)
    expect(timelessQueries(mixed, 'timeseries')).toEqual({ all: false, refIds: ['A'], others: false })
    expect(timelessQueries(timeless, 'timeseries')).toEqual({ all: true, refIds: ['A'], others: false })
    expect(timelessQueries(mixed, 'stat')).toEqual({ all: false, refIds: [], others: false })
    // N2b: a name outside the panel's queries (a transformation's output, like "reduce") is never given as a query
    const viaReduce = result([...tablesToFrames([{ refId: 'reduce', fields: [numbers] }]), ...tablesToFrames([{ refId: 'B', fields: [time, numbers] }])])
    expect(timelessQueries(viaReduce, 'timeseries', ['A', 'B'])).toEqual({ all: false, refIds: [], others: true })
    expect(timelessQueries(mixed, 'timeseries', ['A', 'B'])).toEqual({ all: false, refIds: ['A'], others: false })
    const both = result([...tablesToFrames([{ refId: 'A', fields: [numbers] }]), ...tablesToFrames([{ refId: 'histogram', fields: [numbers] }])])
    expect(timelessQueries(both, 'timeseries', ['A', 'B'])).toMatchObject({ refIds: ['A'], others: true })
    expect(noTimeField(result([]), 'timeseries')).toBe(false)
    expect(noTimeField(null, 'timeseries')).toBe(false)
  })
})

describe('emptyReason: log and trace searches', () => {
  const logs = (expr: string) => ({ kind: 'logs', refId: 'A', expr }) as unknown as PanelRequest
  it('tells a log search by a trace from one that is not', () => {
    expect(storeEmptyOf([logs('{app="x"} |= "0123456789abcdef0123456789abcdef"')])).toBe('traceLogs')
    expect(storeEmptyOf([logs('{app="x"} | trace_id="$id"')])).toBe('traceLogs')
    expect(storeEmptyOf([logs('{app="x"}')])).toBe('logs')
    expect(storeEmptyOf([{ kind: 'traceSearch', refId: 'A' } as unknown as PanelRequest])).toBe('traces')
    expect(storeEmptyOf([{ kind: 'prometheus', refId: 'A' } as unknown as PanelRequest])).toBeNull()
  })
  it('does not take a word that only starts with trace id for a trace ID', () => {
    expect(storeEmptyOf([logs('{app="x"} | traceidentifier="a"')])).toBe('logs')
    expect(storeEmptyOf([logs('{app="x"} | traceID="a"')])).toBe('traceLogs')
  })
  it('cuts a query by code points, not through a surrogate pair', () => {
    const out = sentQueriesOf([logs('😀😀😀😀😀')], 3)
    expect(out[0].expr).toBe('😀😀😀…')
  })
  it('names the answer that holds frames and no number, for a kind that draws numbers only', () => {
    const text = result([frame([null], 'v1.2.3')])
    expect(noNumericField(text, 'stat')).toBe(true)
    expect(noNumericField(text, 'timeseries')).toBe(true)
    expect(noNumericField(text, 'table')).toBe(false)
    expect(noNumericField(text, 'logs')).toBe(false)
    expect(noNumericField(result([frame([null, null])]), 'stat')).toBe(false)
    expect(noNumericField(result([frame([1], 'x')]), 'stat')).toBe(false)
    expect(noNumericField(result([]), 'stat')).toBe(false)
    expect(noNumericField(null, 'stat')).toBe(false)
  })
  it('lists the sent queries, cut', () => {
    const out = sentQueriesOf([logs('x'.repeat(10)), { kind: 'skipped', refId: 'B' } as unknown as PanelRequest], 4)
    expect(out).toEqual([{ refId: 'A', expr: 'xxxx…' }])
  })
})
