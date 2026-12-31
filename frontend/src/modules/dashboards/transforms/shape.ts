// The transformations that keep, cut, order or rename what a table holds (Grafana ids organize, filterFieldsByName,
// filterByRefId, filterByValue, limit, sortBy, renameByRegex, convertFieldType, formatString, noop).

import { formatMoment } from '@/utils/momentFormat'
import { stringToJsRegex, testRe } from './pattern'
import { isConfigKey, settingsOf } from './configFromData'
import { fieldName, isNumber, rowCount, takeRows, madeFrom, pointCells, type Field, type FieldType, type Table, bareName, namedBy } from './types'

type Opts = Record<string, unknown>
export type Op = (tables: Table[], o: Opts) => Table[]

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

function regex(p: string): RegExp | null {
  try {
    return new RegExp(p)
  } catch {
    return null
  }
}

// a renamed series of one of several clusters still says which
const rename = (f: Field, name: string): Field => ({ ...f, displayName: f.of && f.type === 'number' && !name.includes(f.of.name) ? `${name} · ${f.of.name}` : name })

export const organize: Op = (tables, o) => {
  const exclude = rec(o.excludeByName)
  const index = rec(o.indexByName)
  const names = rec(o.renameByName)
  return tables.map((t) => {
    // the column of clusters stays: without it the clusters' rows would be merged into one
    const kept = t.fields.filter((f) => f.clusterColumn || (exclude[fieldName(f)] !== true && exclude[bareName(fieldName(f), f.of)] !== true))
    const of = (map: Record<string, unknown>, f: Field): unknown => map[fieldName(f)] ?? map[bareName(fieldName(f), f.of)]
    const order = (f: Field, i: number): number => (typeof of(index, f) === 'number' ? (of(index, f) as number) : 1e6 + i)
    const sorted = kept.map((f, i) => ({ f, k: order(f, i) })).sort((a, b) => a.k - b.k).map((x) => x.f)
    return { ...t, fields: sorted.map((f) => (str(of(names, f)) ? rename(f, str(of(names, f))) : f)) }
  })
}

export const filterFieldsByName: Op = (tables, o) => {
  const side = (v: unknown) => {
    const m = rec(v)
    const names = list(m.names).filter((x): x is string => typeof x === 'string')
    const pattern = str(m.pattern)
    return { names: new Set(names), re: pattern ? stringToJsRegex(pattern) : null, has: names.length > 0 || pattern !== '' }
  }
  const inc = side(o.include)
  const exc = side(o.exclude)
  const hit = (s: ReturnType<typeof side>, f: Field) => [fieldName(f), bareName(fieldName(f), f.of)].some((n) => s.names.has(n) || (s.re ? testRe(s.re, n) : false))
  return tables.map((t) => ({ ...t, fields: t.fields.filter((f) => f.clusterColumn || ((!inc.has || hit(inc, f)) && !(exc.has && hit(exc, f)))) }))
}

export const filterByRefId: Op = (tables, o) => {
  const pattern = str(rec(o.include).pattern ?? o.include)
  const re = pattern ? stringToJsRegex(pattern) : null
  return re ? tables.filter((t) => testRe(re, t.refId ?? '')) : tables
}

type Match = (v: unknown) => boolean

const MATCHERS = new Set(['isNull', 'isNotNull', 'equal', 'notEqual', 'greater', 'greaterOrEqual', 'lower', 'lowerOrEqual', 'between', 'range', 'substring', 'notSubstring', 'regex'])

/** Whether every condition of a filter by value is one this can carry out: another would empty the table. */
export const canFilterByValue = (o: Record<string, unknown>): boolean => list(o.filters).every((f) => MATCHERS.has(str(rec(rec(f).config).id)))

function matcher(id: string, opts: Record<string, unknown>): Match {
  const num = (v: unknown) => (typeof v === 'number' ? v : Number(v))
  const value = opts.value
  switch (id) {
    case 'isNull': return (v) => v === null || v === undefined
    case 'isNotNull': return (v) => v !== null && v !== undefined
    case 'equal': return (v) => v === value || (v !== null && v !== undefined && String(v) === String(value))
    case 'notEqual': return (v) => !(v === value || (v !== null && v !== undefined && String(v) === String(value)))
    case 'greater': return (v) => isNumber(v) && v > num(value)
    case 'greaterOrEqual': return (v) => isNumber(v) && v >= num(value)
    case 'lower': return (v) => isNumber(v) && v < num(value)
    case 'lowerOrEqual': return (v) => isNumber(v) && v <= num(value)
    // Grafana's between leaves both ends out
    case 'between': return (v) => isNumber(v) && v > num(opts.from) && v < num(opts.to)
    case 'range': return (v) => isNumber(v) && v >= num(opts.from) && v <= num(opts.to)
    case 'substring': return (v) => String(v ?? '').includes(String(value ?? ''))
    case 'notSubstring': return (v) => !String(v ?? '').includes(String(value ?? ''))
    case 'regex': {
      const re = regex(String(value ?? ''))
      return (v) => (re ? re.test(String(v ?? '')) : false)
    }
    default: return () => false
  }
}

export const filterByValue: Op = (tables, o) => {
  const filters = list(o.filters).map(rec)
  if (filters.length === 0) return tables
  const include = o.type !== 'exclude'
  const all = o.match === 'all'
  return tables.map((t) => {
    const tests = filters.flatMap((f) => {
      const field = t.fields.find((x) => fieldName(x) === str(f.fieldName)) ?? t.fields.find((x) => namedBy(x, str(f.fieldName)))
      const cfg = rec(f.config)
      return field ? [{ field, m: matcher(str(cfg.id), rec(cfg.options)) }] : []
    })
    if (tests.length === 0) return t
    const keep: number[] = []
    for (let i = 0; i < rowCount(t); i++) {
      const hits = tests.map((x) => x.m(x.field.values[i]))
      const matched = all ? hits.every(Boolean) : hits.some(Boolean)
      if (matched === include) keep.push(i)
    }
    return takeRows(t, keep)
  })
}

export const limit: Op = (tables, o) => {
  const raw = typeof o.limitField === 'number' ? o.limitField : Number(o.limitField ?? 10)
  const n = Number.isFinite(raw) ? Math.trunc(raw) : 10
  return tables.map((t) => {
    const rows = rowCount(t)
    const idx = Array.from({ length: rows }, (_, i) => i)
    return takeRows(t, n >= 0 ? idx.slice(0, n) : idx.slice(Math.max(0, rows + n)))
  })
}

function compare(a: unknown, b: unknown): number {
  if (a === null || a === undefined) return b === null || b === undefined ? 0 : 1
  if (b === null || b === undefined) return -1
  if (typeof a === 'number' && typeof b === 'number') return a - b
  return String(a).localeCompare(String(b))
}

export const sortBy: Op = (tables, o) => {
  const keys = list(o.sort).map(rec)
  return tables.map((t) => {
    const cols = keys.flatMap((k) => {
      const field = t.fields.find((f) => fieldName(f) === str(k.field)) ?? t.fields.find((f) => namedBy(f, str(k.field)))
      return field ? [{ field, desc: k.desc === true }] : []
    })
    if (cols.length === 0) return t
    const idx = Array.from({ length: rowCount(t) }, (_, i) => i)
    idx.sort((a, b) => {
      for (const c of cols) {
        const d = compare(c.field.values[a], c.field.values[b])
        if (d !== 0) return c.desc ? -d : d
      }
      return a - b
    })
    return takeRows(t, idx)
  })
}

export const renameByRegex: Op = (tables, o) => {
  // as Grafana: the defaults are (.*) and $1, a text that does not begin with a slash matches the whole name, one flag set as the user wrote it
  const re = stringToJsRegex(typeof o.regex === 'string' ? o.regex : '(.*)')
  if (!re) return tables
  const pattern = typeof o.renamePattern === 'string' ? o.renamePattern : '$1'
  return tables.map((t) => ({ ...t, fields: t.fields.map((f) => (testRe(re, fieldName(f)) ? rename(f, fieldName(f).replace(re, pattern)) : f)) }))
}

function convert(value: unknown, to: FieldType): unknown {
  if (value === null || value === undefined) return null
  switch (to) {
    case 'number': {
      const n = typeof value === 'number' ? value : Number(value)
      return Number.isFinite(n) ? n : null
    }
    case 'string': return String(value)
    case 'boolean': return typeof value === 'string' ? !['', 'false', '0'].includes(value.toLowerCase()) : Boolean(value)
    case 'time': {
      if (typeof value === 'number') return value
      const ms = Date.parse(String(value))
      return Number.isNaN(ms) ? null : ms
    }
    default: return value
  }
}

export const convertFieldType: Op = (tables, o) => {
  const conversions = list(o.conversions).map(rec)
  return tables.map((t) => ({
    ...t,
    fields: t.fields.map((f) => {
      const c = conversions.find((x) => str(x.targetField) === fieldName(f))
      const to = c ? (str(c.destinationType) as FieldType) : undefined
      if (!to || !['number', 'string', 'boolean', 'time'].includes(to)) return f
      return madeFrom({ ...f, type: to, values: f.values.map((v) => convert(v, to)) }, [f])
    }),
  }))
}

export const formatString: Op = (tables, o) => {
  const name = str(o.stringField)
  const fmt = str(o.outputFormat)
  return tables.map((t) => ({
    ...t,
    fields: t.fields.map((f) => {
      if (fieldName(f) !== name) return f
      const values = f.values.map((v) => {
        const s = String(v ?? '')
        switch (fmt) {
          case 'Upper Case': return s.toUpperCase()
          case 'Lower Case': return s.toLowerCase()
          case 'Trim': return s.trim()
          default: return s
        }
      })
      return { ...f, type: 'string' as const, values }
    }),
  }))
}

export const noop: Op = (tables) => tables

/** order: the fields in the order of indexByName; the others after, as they were (rename drops it, organize does both). */
export const order: Op = (tables, o) => organize(tables, { indexByName: o.indexByName })

/** rename: the names renameByName gives. */
export const renameFields: Op = (tables, o) => organize(tables, { renameByName: o.renameByName })

/** formatTime: the time field named is written as text in the output format (moment's tokens), the others stay. */
export const formatTime: Op = (tables, o) => {
  const name = str(o.timeField)
  // no option is Grafana's own default; an empty one writes empty text (read off Grafana 13.4)
  const fmt = o.outputFormat === undefined ? 'YYYY-MM-DD HH:mm:ss' : str(o.outputFormat)
  const zone = str(o.timezone)
  if (!name) return tables
  return tables.map((t) => ({
    ...t,
    fields: t.fields.map((f) => {
      if (f.type !== 'time' || fieldName(f) !== name) return f
      return { ...f, type: 'string' as const, values: f.values.map((v) => (typeof v === 'number' ? (fmt === '' ? '' : formatMoment(v, fmt, zone)) : 'Invalid date')) }
    }),
  }))
}

/** groupingToMatrix: a row for each value of the row field, a column for each value of the column field, the value field in the cells. */
export const groupingToMatrix: Op = (tables, o) => tables.map((t) => {
  const find = (n: string) => t.fields.find((f) => fieldName(f) === n)
  const col = find(str(o.columnField) || 'Time')
  const row = find(str(o.rowField) || 'Time')
  const val = find(str(o.valueField) || 'Value')
  if (!col || !row || !val) return t
  const cols = [...new Set(col.values.map(String))]
  // the clusters' rows stay apart
  const by = t.fields.find((f) => f.clusterColumn && f !== row && f !== col && f !== val)
  const rowOf = (i: number): string => (by ? `${String(by.values[i])}\u0001${String(row.values[i])}` : String(row.values[i]))
  const clusters = new Map<string, unknown>()
  const rowKeys: string[] = []
  const rowValues = new Map<string, unknown>()
  row.values.forEach((v, i) => {
    const k = rowOf(i)
    if (by) clusters.set(k, by.values[i])
    if (!rowValues.has(k)) { rowValues.set(k, v); rowKeys.push(k) }
  })
  const cell = new Map<string, unknown>()
  const cells = pointCells(val)
  for (let i = 0; i < rowCount(t); i++) cell.set(`${rowOf(i)}\u0000${String(col.values[i])}`, cells[i])
  const fills: Record<string, unknown> = { zero: 0, null: null, true: true, false: false }
  const empty = str(o.emptyValue) in fills ? fills[str(o.emptyValue)] : ''
  return {
    ...t,
    fields: [
      { name: `${fieldName(row)}\\${fieldName(col)}`, type: row.type, values: rowKeys.map((k) => rowValues.get(k)) },
      ...(by ? [{ ...by, values: rowKeys.map((k) => clusters.get(k)) }] : []),
      ...cols.map((c) => ({ name: c, type: val.type, values: rowKeys.map((r) => (cell.has(`${r}\u0000${c}`) ? cell.get(`${r}\u0000${c}`) : empty)) })),
    ],
  }
})

/** The column each part of rowsToFields reads: the names, the values, and of a wide table what every other column sets (a setting of the row's field, a label of it, or nothing). */
export function rowsToFieldsPlan(t: Table, o: Record<string, unknown>): { name?: Table['fields'][number]; value?: Table['fields'][number]; rest: { field: Table['fields'][number]; key?: string; color: string }[] } {
  const maps = list(o.mappings).map(rec)
  const mapped = (f: Table['fields'][number]) => maps.find((m) => str(m.fieldName) === fieldName(f))
  const name = t.fields.find((f) => str(mapped(f)?.handlerKey) === 'field.name') ?? t.fields.find((f) => f.type === 'string')
  const value = t.fields.find((f) => str(mapped(f)?.handlerKey) === 'field.value') ?? t.fields.find((f) => f.type === 'number')
  const rest = t.fields.filter((f) => f !== name && f !== value && !f.clusterColumn).map((field) => {
    const m = mapped(field)
    // a column no mapping names is a setting when it is called like one
    const own = fieldName(field).toLowerCase()
    const key = m ? str(m.handlerKey) : isConfigKey(own) && own !== 'threshold1' ? own : undefined
    const color = str(rec(rec(m?.handlerArguments).threshold).color)
    return { field, key, color: color || 'red' }
  })
  return { name, value, rest }
}

/** rowsToFields: the rows of a name field and a value field become fields, one row each; a wide table's other columns are the field's settings and labels. */
export const rowsToFields: Op = (tables, o) => tables.map((t) => {
  const plan = rowsToFieldsPlan(t, o)
  const { name: nameField, value: valueField } = plan
  if (!nameField || !valueField) return t
  const cells = pointCells(valueField)
  const by = t.fields.find((f) => f.clusterColumn && f !== nameField)
  const settings = plan.rest.flatMap((r) => (r.key && isConfigKey(r.key) ? [{ field: fieldName(r.field), key: r.key, reducer: 'lastNotNull', color: r.color }] : []))
  return { ...t, fields: nameField.values.map((n, i) => {
    const row: Table = { fields: plan.rest.map((r) => ({ ...r.field, values: [r.field.values[i]] })) }
    const config = settings.length > 0 ? settingsOf([row], settings) : {}
    const labels = Object.fromEntries(plan.rest.flatMap((r) => (r.key === 'field.label' ? [[fieldName(r.field), String(r.field.values[i] ?? '')]] : [])))
    return {
      name: by ? `${String(n)} · ${String(by.values[i])}` : String(n), type: valueField.type, values: [cells[i]],
      ...(Object.keys(config).length > 0 ? { config } : {}), ...(Object.keys(labels).length > 0 ? { labels } : {}),
    }
  }) }
})
