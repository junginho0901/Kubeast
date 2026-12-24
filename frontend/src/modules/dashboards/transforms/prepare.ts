// Prepare time series: the same series in one of three layouts, written from the layouts' public descriptions.
//  wide  - one table, a row for each time and a column for each series;
//  multi - a table for each series, its time and its value, the series' labels kept on the value;
//  long  - one table, a row for each time and series: the time, the value (a column for each value name) and the series'
//          labels as text columns.

import { joinByField } from './combine'
import type { Op } from './shape'
import { fieldName, timeField, type Field, type Table } from './types'

interface Series {
  time: Field
  value: Field
  refId?: string
  name?: string
}

const seriesOf = (tables: Table[]): Series[] =>
  tables.flatMap((t) => {
    const time = timeField(t)
    return time ? t.fields.filter((f) => f.type === 'number').map((value) => ({ time, value, refId: t.refId, name: t.name })) : []
  })

const multi = (tables: Table[]): Table[] => seriesOf(tables).map((s) => ({ refId: s.refId, name: s.name, fields: [s.time, s.value] }))

function long(tables: Table[]): Table[] {
  const series = seriesOf(tables)
  if (series.length === 0) return []
  const valueNames = [...new Set(series.map((s) => fieldName(s.value)))].sort()
  const labelNames = [...new Set(series.flatMap((s) => Object.keys(s.value.labels ?? {})))].sort()
  const rows = series.flatMap((s) => s.time.values.map((t, i) => ({ s, t: Number(t), i })))
  rows.sort((a, b) => a.t - b.t)
  return [{
    refId: series[0].refId,
    fields: [
      { name: series[0].time.name, type: 'time', values: rows.map((r) => r.t) },
      ...valueNames.map((n) => ({ name: n, type: 'number' as const, values: rows.map((r) => (fieldName(r.s.value) === n ? r.s.value.values[r.i] ?? null : null)) })),
      ...labelNames.map((k) => ({ name: k, type: 'string' as const, values: rows.map((r) => r.s.value.labels?.[k] ?? '') })),
    ],
  }]
}

export const prepareTimeSeries: Op = (tables, o) => {
  switch (o.format) {
    case 'multi':
    case 'many':
      return multi(tables)
    case 'long':
      return long(tables)
    default:
      return joinByField(tables, {})
  }
}
