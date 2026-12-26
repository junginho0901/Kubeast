// groupToNestedTable: the rows of a table grouped by the values of its group-by fields; a row for each group holds the group's
// values and the calculations of its aggregate fields, and keeps the rows of the group as a small table of its own (the
// panel draws it under the row when the row is opened). Written from the transformation's public description.

import { calc, keepsType } from './reducers'
import type { Op } from './shape'
import { fieldName, pointValues, rowCount, takeRows, type Field, type Table } from './types'

/**
 * The field that carries each group's rows: one nested table a row. It is a field like any other, so a later step that
 * sorts, cuts or reorders rows (sortBy, limit, organize) moves the nested table with its row. It is marked by a property
 * of the field object (copied wherever a step copies the field, whatever its name becomes), not by its name; every list of
 * fields, every name a form writes and every column leaves it out (`isNestedField`).
 */
export type NestedField = Field & { nested: true }

export const isNestedField = (f: Field): f is NestedField => (f as { nested?: unknown }).nested === true

/** The fields that are for a person to see and name: all but the nested carrier. */
export const visibleFields = (t: Table): Field[] => t.fields.filter((f) => !isNestedField(f))

const isNested = isNestedField

/** The table that row `index` of a table made by groupToNestedTable holds; undefined for any other table or row. */
export function nestedOf(t: Table | undefined, index: number): Table | undefined {
  const v = t?.fields.find(isNested)?.values[index]
  return v && typeof v === 'object' && Array.isArray((v as Table).fields) ? (v as Table) : undefined
}

/** A value of a nested table as text: a number to three places, nothing as "-". */
export const nestedCellText = (v: unknown): string => (v === null || v === undefined ? '-' : typeof v === 'number' ? (Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000)) : typeof v === 'object' ? JSON.stringify(v) : String(v))

/** The order the rows of a nested table are drawn in when sorted by one of its fields (an empty value last); no field keeps the order they have. */
export function nestedRowOrder(t: Table, field: number | null, desc: boolean): number[] {
  const n = t.fields[0]?.values.length ?? 0
  const order = Array.from({ length: n }, (_, i) => i)
  const f = field === null ? undefined : t.fields[field]
  if (!f) return order
  const missing = (v: unknown) => v === null || v === undefined || (typeof v === 'number' && Number.isNaN(v))
  return order.sort((a, b) => {
    const x = f.values[a]
    const y = f.values[b]
    if (missing(x) || missing(y)) return missing(x) && missing(y) ? a - b : missing(x) ? 1 : -1
    const d = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))
    return d === 0 ? a - b : desc ? -d : d
  })
}

const rec =(v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

/** The nested table of a table panel's row key (`<table>-<row>`, as the table view makes them) in the tables it draws. */
export function nestedOfKey(tables: Table[] | undefined, key: string): Table | undefined {
  const [ti, i] = key.split('-').map(Number)
  return nestedOf(tables?.[ti], i)
}

export const groupToNestedTable: Op = (tables, o) => {
  const spec = rec(o.fields)
  return tables.map((t) => {
    const asked = t.fields.filter((f) => rec(spec[fieldName(f)]).operation === 'groupby')
    if (asked.length === 0) return t
    const groups = [...asked, ...t.fields.filter((f) => f.clusterColumn && !asked.includes(f) && rec(spec[fieldName(f)]).operation !== 'aggregate')]
    const members = new Map<string, number[]>()
    for (let i = 0; i < rowCount(t); i++) {
      const k = JSON.stringify(groups.map((g) => g.values[i] ?? null))
      const own = members.get(k)
      if (own) own.push(i)
      else members.set(k, [i])
    }
    const keys = [...members.values()]
    const fields: Field[] = groups.map((g) => ({ ...g, values: keys.map((rows) => g.values[rows[0]]) }))
    for (const f of t.fields) {
      if (rec(spec[fieldName(f)]).operation !== 'aggregate') continue
      for (const a of strings(rec(spec[fieldName(f)]).aggregations)) {
        fields.push({ name: `${fieldName(f)} (${a})`, type: a === 'allIsZero' || a === 'allIsNull' ? 'boolean' : keepsType(a) ? f.type : 'number', values: keys.map((rows) => calc(a, pointValues(f, rows))) })
      }
    }
    // inside a group the group-by fields are the same on every row, so the nested table leaves them out
    const inner = t.fields.filter((f) => !groups.includes(f))
    const carrier: NestedField = { name: 'nested rows', type: 'other', nested: true, values: keys.map((rows) => takeRows({ ...t, fields: inner }, rows)) }
    fields.push(carrier)
    return { ...t, fields }
  })
}
