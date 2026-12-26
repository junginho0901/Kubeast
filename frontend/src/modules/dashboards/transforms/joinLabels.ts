// Join by labels: series that carry labels become the rows of a table. One label (the value label) names the columns, the
// other labels (all of them, or the ones asked for) are the key of a row. Specified by the product's public description
// ("flatten labeled results into a table joined by labels"); the layout below is this project's own.

import type { Op } from './shape'
import type { Field, Table } from './types'

const text = (v: unknown): string => (typeof v === 'string' ? v : '')

const problem = (message: string): Table[] => [{ refId: 'joined', fields: [{ name: 'Error', type: 'string', values: [message] }] }]

interface Group {
  key: string[]
  // value-label value -> the values of every series in the group that has it, in order
  columns: Map<string, unknown[]>
}

export const joinByLabels: Op = (tables, o) => {
  const valueLabel = text(o.value)
  if (!valueLabel) return problem('No value label configured')

  const series = tables.flatMap((t) => t.fields).filter((f) => f.type !== 'time' && f.labels)
  const allLabels = [...new Set(series.flatMap((f) => Object.keys(f.labels ?? {})))]
  if (allLabels.length === 0) return problem('No labels in result')
  if (!allLabels.includes(valueLabel)) return problem('Value label not found')

  const wanted = Array.isArray(o.join) ? o.join.filter((k): k is string => typeof k === 'string') : []
  const keyLabels = (wanted.length > 0 ? wanted : allLabels).filter((k) => k !== valueLabel)
  // series of several clusters never share a row
  if (valueLabel !== 'cluster' && !keyLabels.includes('cluster') && series.some((f) => f.of)) keyLabels.push('cluster')

  const groups = new Map<string, Group>()
  const columnOrder: string[] = []
  const columnType = new Map<string, Field['type']>()
  for (const f of series) {
    const key = keyLabels.map((k) => f.labels?.[k] ?? '')
    const id = key.join(',')
    const group = groups.get(id) ?? { key, columns: new Map() }
    groups.set(id, group)
    const column = f.labels?.[valueLabel] ?? ''
    group.columns.set(column, [...(group.columns.get(column) ?? []), ...f.values])
    if (!columnType.has(column)) {
      columnType.set(column, f.type)
      columnOrder.push(column)
    }
  }

  // a group has a row for each value of its longest column; a shorter column is empty below its end
  const rows = [...groups.values()].flatMap((g) => {
    const height = Math.max(...[...g.columns.values()].map((v) => v.length))
    return Array.from({ length: height }, (_, i) => ({ g, i }))
  })
  const fields: Field[] = [
    ...keyLabels.map((k, c) => ({ name: k, type: 'string' as const, values: rows.map((r) => r.g.key[c]) })),
    ...columnOrder.map((name) => ({ name, type: columnType.get(name) ?? 'number', values: rows.map((r) => r.g.columns.get(name)?.[r.i] ?? null) })),
  ]
  return [{ refId: 'joined', fields }]
}
