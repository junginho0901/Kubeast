// The transformations that join, group, reduce or make new fields (Grafana ids reduce, calculateField, joinByField,
// seriesToRows, merge, concatenate, labelsToFields, groupBy, extractFields, histogram, transpose, partitionByValues).

import type { Op } from './shape'
import { joinRows } from '../gaps'
import { calc, isReducer, keepsType, reducerName } from './reducers'
import { stringToJsRegex, testRe } from './pattern'
import { isNestedField } from './nested'
import { fieldName, isNumber, rowCount, takeRows, namedBy, timeField, madeFrom, onOwnRows, noPoints, pointCells, pointValues, ABSENT, ROW_LIMIT, type Field, type FieldSettings, type FieldType, type Table } from './types'

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const strings = (v: unknown): string[] => list(v).filter((x): x is string => typeof x === 'string')


function typeOf(values: unknown[]): FieldType {
  const real = values.filter((v) => v !== null && v !== undefined)
  if (real.length === 0) return 'string'
  if (real.every((v) => typeof v === 'number')) return 'number'
  if (real.every((v) => typeof v === 'boolean')) return 'boolean'
  return real.every((v) => typeof v === 'string') ? 'string' : 'other'
}

const fieldOf = (name: string, values: unknown[], type?: FieldType): Field => ({ name, type: type ?? typeOf(values), values })

// ---- reduce ----

export const reduce: Op = (tables, o) => {
  const reducers = strings(o.reducers).filter(isReducer)
  if (reducers.length === 0) return tables
  const pattern = str(rec(o.fields).options ?? rec(o.fields).pattern)
  const re = pattern ? stringToJsRegex(pattern) : null
  const takes = (f: Field) => (re ? testRe(re, fieldName(f)) : o.includeTimeField === true && o.mode === 'reduceFields' ? true : f.type !== 'time')
  if (o.mode === 'reduceFields') {
    return tables.map((t) => ({
      ...t,
      fields: t.fields.filter(takes).flatMap((f) => reducers.map((r) => ({
        ...f,
        displayName: reducers.length > 1 ? `${fieldName(f)} ${reducerName(r)}` : f.displayName,
        values: [calc(r, pointValues(f))],
        type: (r === 'allIsZero' || r === 'allIsNull' ? 'boolean' : ['first', 'last', 'firstNotNull', 'lastNotNull'].includes(r) ? f.type : 'number') as FieldType,
      }))),
    }))
  }
  const labelKeys = o.labelsToFields === true ? [...new Set(tables.flatMap((t) => t.fields.flatMap((f) => Object.keys(f.labels ?? {}))))] : []
  const names: string[] = []
  const labels: Record<string, unknown[]> = Object.fromEntries(labelKeys.map((k) => [k, []]))
  const out: Record<string, unknown[]> = Object.fromEntries(reducers.map((r) => [r, []]))
  for (const t of tables) {
    for (const f of t.fields.filter(takes)) {
      names.push(o.labelsToFields === true ? f.name : fieldName(f))
      for (const k of labelKeys) labels[k].push(f.labels?.[k] ?? null)
      const values = pointValues(f)
      for (const r of reducers) out[r].push(calc(r, values))
    }
  }
  if (names.length === 0) return []
  return [{ refId: 'reduce', fields: [fieldOf('Field', names, 'string'), ...labelKeys.map((k) => fieldOf(k, labels[k], 'string')), ...reducers.map((r) => fieldOf(reducerName(r), out[r], out[r].some(isNumber) ? 'number' : undefined))] }]
}

// ---- calculateField ----

function operand(spec: unknown, t: Table): { field?: Field; fixed?: number } {
  const s = rec(spec)
  const name = str(rec(s.matcher).options) || (typeof spec === 'string' ? spec : '')
  const field = t.fields.find((f) => fieldName(f) === name) ?? t.fields.find((f) => name !== '' && namedBy(f, name))
  if (field) return { field }
  const fixed = Number(s.fixed ?? spec)
  return { fixed: Number.isFinite(fixed) && name === '' ? fixed : undefined }
}

const BINARY: Record<string, (a: number, b: number) => number> = {
  '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b, '/': (a, b) => a / b, '%': (a, b) => a % b, '^': (a, b) => a ** b,
}
const UNARY: Record<string, (a: number) => number> = { abs: Math.abs, exp: Math.exp, ln: Math.log, floor: Math.floor, ceil: Math.ceil }

// `from`, the columns a mode read, is asked of every mode: the made column takes their marks from it (madeFrom)
function calcValues(t: Table, o: Record<string, unknown>): { name: string; values: unknown[]; type?: FieldType; from: Field[] } | null {
  const rows = rowCount(t)
  const numeric = t.fields.filter((f) => f.type === 'number')
  switch (o.mode ?? 'reduceRow') {
    case 'reduceRow': {
      const r = rec(o.reduce)
      const reducer = str(r.reducer) || 'sum'
      const include = strings(r.include)
      const src = include.length ? numeric.filter((f) => include.some((n) => namedBy(f, n))) : numeric
      return { name: reducerName(reducer), from: src, values: Array.from({ length: rows }, (_, i) => calc(reducer, src.map((f) => f.values[i]))) }
    }
    case 'binary': {
      const b = rec(o.binary)
      const left = operand(b.left, t)
      const right = operand(b.right, t)
      const op = BINARY[str(b.operator)]
      if (!op || (!left.field && left.fixed === undefined) || (!right.field && right.fixed === undefined)) return null
      const at = (x: { field?: Field; fixed?: number }, i: number) => (x.field ? x.field.values[i] : x.fixed)
      return {
        from: [left.field, right.field].filter((f): f is Field => f !== undefined),
        name: `${left.field ? fieldName(left.field) : left.fixed} ${str(b.operator)} ${right.field ? fieldName(right.field) : right.fixed}`,
        values: Array.from({ length: rows }, (_, i) => {
          const a = at(left, i)
          const c = at(right, i)
          return isNumber(a) && isNumber(c) ? op(a, c) : null
        }),
      }
    }
    case 'unary': {
      const u = rec(o.unary)
      const field = t.fields.find((f) => namedBy(f, str(u.fieldName)))
      const op = UNARY[str(u.operator) || 'abs']
      return field && op ? { name: `${str(u.operator)}(${fieldName(field)})`, from: [field], values: field.values.map((v) => (isNumber(v) ? op(v) : null)) } : null
    }
    case 'index': return { name: 'Row', from: [], values: Array.from({ length: rows }, (_, i) => (rec(o.index).asPercentile === true ? (rows > 1 ? i / (rows - 1) : 0) : i)) }
    case 'cumulativeFunctions': {
      const c = rec(o.cumulative)
      const field = t.fields.find((f) => namedBy(f, str(c.field)))
      if (!field) return null
      let sum = 0
      let n = 0
      const mean = str(c.reducer) === 'mean'
      return {
        name: `cumulative ${str(c.reducer)}(${fieldName(field)})`,
        from: [field],
        values: onOwnRows(field, (values) => values.map((v) => {
          if (isNumber(v)) { sum += v; n++ }
          return n === 0 ? null : mean ? sum / n : sum
        })),
      }
    }
    case 'windowFunctions': {
      const w = rec(o.window)
      const field = t.fields.find((f) => namedBy(f, str(w.field)))
      if (!field) return null
      const centered = str(w.windowAlignment) === 'centered'
      const reducer = str(w.reducer) || 'mean'
      return {
        name: `${str(w.windowAlignment) || 'trailing'} moving ${reducer}(${fieldName(field)})`,
        from: [field],
        values: onOwnRows(field, (values) => {
          const size = Math.max(1, Math.trunc(Number(w.windowSize ?? 0.1) < 1 ? Math.max(1, Number(w.windowSize ?? 0.1) * values.length) : Number(w.windowSize)))
          return values.map((_, i) => {
            const from = centered ? i - Math.floor(size / 2) : i - size + 1
            const to = centered ? from + size : i + 1
            return calc(reducer, values.slice(Math.max(0, from), Math.min(values.length, to)))
          })
        }),
      }
    }
    case 'template': {
      const tpl = str(rec(o.template).value)
      return { name: 'Template', type: 'string', from: [], values: Array.from({ length: rows }, (_, i) => tpl.replace(/\$\{([^}]+)\}/g, (_m, n: string) => String(t.fields.find((f) => fieldName(f) === n)?.values[i] ?? ''))) }
    }
    default: return null
  }
}

// Time series (a time column and numbers) are put side by side on their times first, as Grafana does unless the step
// says timeSeries: false: a calculation across them then reads the values of one moment
function besideOnTime(tables: Table[], o: Record<string, unknown>): Table[] {
  const series = tables.length > 1 && o.timeSeries !== false && tables.every((t) => timeField(t) !== undefined && t.fields.every((f) => f.type === 'time' || f.type === 'number'))
  return series ? joinByField(tables, { mode: 'outer' }) : tables
}

// A series of a longer step has no sample at most of the joined times: it takes the value on the line between its own
// (held for less than a step past its last), as a stacked drawing does (gaps.ts), so a sum across series does not drop
// by one series between them. A real hole stays empty. The join or merge that wrote a column marked those rows (ABSENT),
// so this holds for a second calculation and one after a join too.
function betweenSamples(t: Table): Table {
  const time = timeField(t)
  if (!time) return t
  const at = time.values.map((v) => Number(v) / 1000)
  // the rows may be sorted by a value or backwards
  const order = at.map((_, i) => i).sort((a, b) => at[a] - at[b])
  const times = order.map((i) => at[i])
  const fields = t.fields.map((f) => {
    const absent = ABSENT.get(f.values)
    if (!absent?.size) return f
    const own = order.filter((i) => !absent.has(i))
    const frame = { refId: '', name: '', labels: {}, times: own.map((i) => at[i]), values: own.map((i) => f.values[i] as number | null), step: f.step }
    const [filled] = joinRows(times, [order.map((i) => f.values[i] as number | null)], [frame], [true])
    const values = [...f.values]
    // a marked row of a column made across others holds its own value, which stays
    order.forEach((i, u) => { if (!absent.has(i) || !isNumber(values[i])) values[i] = filled[u] })
    return { ...f, values }
  })
  return { ...t, fields }
}

/** Whether a table has the fields the calculation names: one without them is left as it is. */
export const canCalculate = (o: Record<string, unknown>, tables: Table[]): boolean => {
  const seen = besideOnTime(tables, o)
  return !seen.length || seen.some((t) => calcValues(t, o) !== null)
}

export const calculateField: Op = (tables, o) => {
  const seen = besideOnTime(tables, o)
  const mode = o.mode ?? 'reduceRow'
  // only a calculation across the series of one row reads the values between samples: the columns the series keep, and
  // every other calculation, are as they were read
  const across = mode === 'reduceRow' || mode === 'binary'
  return seen.map((t) => {
    let made = calcValues(t, o)
    if (!made) return t
    // the columns as they are: their marks say which rows of the made column are no points
    const read = made.from
    // one column alone needs nothing read between its samples: its made column has the rows it has
    if (across && read.length > 1) made = calcValues(betweenSamples(t), o)!
    const name = str(o.alias) || made.name
    const field = madeFrom({ name, displayName: str(o.alias) || undefined, type: made.type ?? 'number', values: made.values }, read)
    return { ...t, fields: o.replaceFields === true ? [...t.fields.filter((f) => f.type === 'time'), field] : [...t.fields, field] }
  })
}

// ---- join, merge and stack ----

function keyOf(v: unknown): string {
  return typeof v === 'number' ? `n${v}` : `s${String(v)}`
}

/** Whether every table has the field a join is by: one without it has nothing to be joined on. */
export const canJoin = (o: Record<string, unknown>, tables: Table[]): boolean =>
  tables.length < 2 || !str(o.byField) || tables.every((t) => t.fields.some((f) => fieldName(f) === str(o.byField)))

export const joinByField: Op = (tables, o) => {
  if (tables.length < 2) return tables
  const by = str(o.byField)
  const mode = str(o.mode) || 'outer'
  const keyField = (t: Table) => (by ? t.fields.find((f) => fieldName(f) === by) : timeField(t) ?? t.fields[0])
  const keyed = tables.map((t) => ({ t, k: keyField(t) }))
  if (keyed.some((x) => !x.k)) return tables
  // tables with a column of clusters join a cluster's rows with its own alone
  const columns = keyed.map(({ t, k }) => t.fields.find((f) => f.clusterColumn && f !== k))
  const apart = columns.some((c) => c !== undefined)
  const keyAt = (ti: number, i: number): string => `${keyOf(keyed[ti].k!.values[i])}${apart ? `\u0001${String(columns[ti]?.values[i] ?? '')}` : ''}`
  const maps = keyed.map(({ t }, ti) => {
    const m = new Map<string, number[]>()
    for (let i = 0; i < rowCount(t); i++) {
      const key = keyAt(ti, i)
      const own = m.get(key)
      if (own) own.push(i)
      else m.set(key, [i])
    }
    return m
  })
  const first = keyed[0].k!
  const keyValue = new Map<string, unknown>()
  const keyCluster = new Map<string, unknown>()
  keyed.forEach(({ k }, ti) => k!.values.forEach((v, i) => { keyValue.set(keyAt(ti, i), v); keyCluster.set(keyAt(ti, i), columns[ti]?.values[i]) }))
  let keys = [...keyValue.keys()]
  if (mode === 'inner') keys = keys.filter((k) => maps.every((m) => m.has(k)))
  if (mode !== 'outerTabular') keys.sort((a, b) => compareKeys(keyValue.get(a), keyValue.get(b)))
  const rows: { key: string; idx: (number | undefined)[] }[] = []
  for (const key of keys) {
    // Grafana's outer join gives a key one row (the last row of each table that has it); the inner and the tabular join
    // pair every row of one with every row of the others, which is counted before it is made and cut at the row limit
    const hits = maps.map((m) => m.get(key) ?? [undefined])
    if (mode === 'outer' || !mode) {
      rows.push({ key, idx: hits.map((h) => h[h.length - 1]) })
    } else {
      const room = ROW_LIMIT + 1 - rows.length
      const total = hits.reduce((n, h) => n * h.length, 1)
      const count = Math.min(total, room)
      for (let n = 0; n < count; n++) {
        let rest = n
        const idx: (number | undefined)[] = []
        for (let h = hits.length - 1; h >= 0; h--) {
          idx[h] = hits[h][rest % hits[h].length]
          rest = Math.floor(rest / hits[h].length)
        }
        rows.push({ key, idx })
      }
    }
    if (rows.length > ROW_LIMIT) break
  }
  const fields: Field[] = [{ ...first, values: rows.map((r) => keyValue.get(r.key)) }]
  keyed.forEach(({ t, k }, ti) => {
    for (const f of t.fields) {
      if (f === k || (apart && f.clusterColumn)) continue
      const values = rows.map((r) => (r.idx[ti] === undefined ? null : f.values[r.idx[ti]!]))
      // only on a time axis: a row of a join by a label is no moment a series could have a value between
      const before = ABSENT.get(f.values)
      if (first.type === 'time') ABSENT.set(values, new Set(rows.flatMap((r, i) => (r.idx[ti] === undefined || before?.has(r.idx[ti]!) ? [i] : []))))
      fields.push({ ...f, values })
    }
  })
  const column = columns.find((c) => c !== undefined)
  if (column) fields.splice(1, 0, { ...column, values: rows.map((r) => keyCluster.get(r.key) ?? null) })
  return [{ refId: 'joined', fields: numberRepeatedNames(fields) }]
}

/**
 * A table whose fields share a name shows each of them with its place among them ("Time 1", "Time 2"), as the joined
 * tables of a dashboard are read by name afterwards (a rename of `workload_type 1`). A name held once stays.
 */
export function numberRepeatedNames(fields: Field[]): Field[] {
  const count = new Map<string, number>()
  for (const f of fields) count.set(fieldName(f), (count.get(fieldName(f)) ?? 0) + 1)
  const seen = new Map<string, number>()
  return fields.map((f) => {
    const base = fieldName(f)
    // a name the data source gave a series stays as it is (two series may share a legend); only the plain names are numbered
    if ((count.get(base) ?? 0) < 2 || (f.displayName !== undefined && f.displayName !== f.name)) return f
    const n = (seen.get(base) ?? 0) + 1
    seen.set(base, n)
    return { ...f, displayName: `${base} ${n}` }
  })
}

function compareKeys(a: unknown, b: unknown): number {
  return typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b))
}

export const seriesToRows: Op = (tables) => {
  const rows: { time: unknown; metric: string; value: unknown }[] = []
  for (const t of tables) {
    const time = timeField(t)
    const value = t.fields.find((f) => f.type === 'number')
    if (!time || !value) continue
    const skip = noPoints(value)
    for (let i = 0; i < time.values.length; i++) if (!skip.has(i)) rows.push({ time: time.values[i], metric: fieldName(value), value: value.values[i] })
  }
  rows.sort((a, b) => Number(b.time) - Number(a.time))
  const cut = rows.slice(0, ROW_LIMIT)
  return [{ refId: 'rows', fields: [fieldOf('Time', cut.map((r) => r.time), 'time'), fieldOf('Metric', cut.map((r) => r.metric), 'string'), fieldOf('Value', cut.map((r) => r.value), 'number')] }]
}

export const merge: Op = (tables) => {
  const names = [...new Set(tables.flatMap((t) => t.fields.map(fieldName)))]
  const types = new Map<string, FieldType>()
  for (const t of tables) for (const f of t.fields) if (!types.has(fieldName(f))) types.set(fieldName(f), f.type)
  const rows: Record<string, unknown>[] = []
  const byKey = new Map<string, Record<string, unknown>>()
  // the names a row has no sample of, as the table it came from had marked them
  const unsampled = new Map<Record<string, unknown>, Set<string>>()
  for (const t of tables) {
    const keys = t.fields.filter((f) => f.type !== 'number')
    for (let i = 0; i < rowCount(t); i++) {
      const row: Record<string, unknown> = {}
      const marked = new Set<string>()
      for (const f of t.fields) {
        if (ABSENT.get(f.values)?.has(i)) {
          marked.add(fieldName(f))
          if (!isNumber(f.values[i])) continue
        }
        row[fieldName(f)] = f.values[i]
      }
      // by name: a table with its columns in another order holds the same rows
      const key = keys.length ? keys.map((f) => `${fieldName(f)}=${keyOf(f.values[i])}`).sort().join('|') : ''
      const hit = key ? byKey.get(key) : undefined
      if (hit && t.fields.filter((f) => f.type === 'number').every((f) => hit[fieldName(f)] === undefined || hit[fieldName(f)] === null)) {
        const own = unsampled.get(hit)!
        for (const n of marked) if (!(n in hit)) own.add(n)
        for (const n of Object.keys(row)) if (!marked.has(n)) own.delete(n)
        Object.assign(hit, row)
      } else {
        unsampled.set(row, marked)
        rows.push(row)
        if (key) byKey.set(key, row)
      }
    }
  }
  const cut = rows.slice(0, ROW_LIMIT)
  // the settings a Config from query results step put on a field stay on the merged field of its name
  const settings = new Map<string, FieldSettings>()
  for (const t of tables) for (const f of t.fields) if (f.config && !settings.has(fieldName(f))) settings.set(fieldName(f), f.config)
  // the field that carries each group's nested table stays marked as that carrier
  const carriers = new Set<string>()
  for (const t of tables) for (const f of t.fields) if (isNestedField(f)) carriers.add(fieldName(f))
  // and a column a step before read a place from stays one that is no measure
  const coords = new Set(tables.flatMap((t) => t.fields.filter((f) => f.coordinate).map(fieldName)))
  // only times and numbers: the rows are moments. A table with a label column has a row a series, and no series of it
  // has a value between two rows
  const onTime = [...types.values()].includes('time') && [...types.values()].every((t) => t === 'time' || t === 'number')
  const fields = names.map((n): Field => {
    const type = types.get(n) ?? 'string'
    const values = cut.map((r) => r[n] ?? null)
    // a series keeps its step, and the rows that came from other tables are no points of it
    const own = tables.flatMap((t) => t.fields.filter((f) => fieldName(f) === n))
    const step = type === 'number' && own.every((f) => f.step !== undefined) ? Math.max(...own.map((f) => f.step as number)) : undefined
    if (type === 'number') ABSENT.set(values, new Set(cut.flatMap((r, i) => (unsampled.get(r)!.has(n) || (onTime && r[n] === undefined) ? [i] : []))))
    return { name: n, type, values, ...(step ? { step } : {}), ...(settings.has(n) ? { config: settings.get(n) } : {}), ...(carriers.has(n) ? { nested: true as const } : {}), ...(coords.has(n) ? { coordinate: true } : {}) }
  })
  return [{ refId: 'merged', fields }]
}

export const concatenate: Op = (tables, o) => {
  if (tables.length === 0) return tables
  const rows = Math.max(...tables.map(rowCount))
  const fields = tables.flatMap((t) => t.fields.map((f) => {
    const values = [...f.values, ...Array(rows - f.values.length).fill(null)]
    // the rows keep their places, so the marks of a join stay with them
    const absent = ABSENT.get(f.values)
    if (absent) ABSENT.set(values, absent)
    return { ...f, values, labels: o.frameNameMode === 'label' && t.name ? { ...f.labels, frame: t.name } : f.labels }
  }))
  return [{ refId: 'concat', fields }]
}

export const labelsToFields: Op = (tables, o) => {
  const keep = strings(o.keepLabels)
  if (o.mode === 'rows') {
    return tables.flatMap((t) => t.fields.filter((f) => f.labels && Object.keys(f.labels).length).map((f) => {
      const entries = Object.entries(f.labels!).filter(([k]) => keep.length === 0 || keep.includes(k) || (k === 'cluster' && f.of !== undefined))
      return { refId: t.refId, name: t.name, fields: [fieldOf('label', entries.map(([k]) => k), 'string'), fieldOf('value', entries.map(([, v]) => v), 'string')] }
    }))
  }
  return tables.map((t) => {
    const rows = rowCount(t)
    const fields: Field[] = []
    for (const f of t.fields) {
      if (f.type !== 'number') { fields.push(f); continue }
      // the label whose value names the field is no column besides
      const entries = Object.entries(f.labels ?? {}).filter(([k]) => k !== str(o.valueLabel) && (keep.length === 0 || keep.includes(k) || (k === 'cluster' && f.of !== undefined)))
      for (const [k, v] of entries) fields.push(fieldOf(k, Array(rows).fill(v), 'string'))
      fields.push({ ...f, labels: undefined, displayName: str(o.valueLabel) ? f.labels?.[str(o.valueLabel)] : undefined })
    }
    return { ...t, fields }
  })
}

export const groupBy: Op = (tables, o) => {
  const spec = rec(o.fields)
  return tables.map((t) => {
    const asked = t.fields.filter((f) => rec(spec[fieldName(f)]).operation === 'groupby')
    if (asked.length === 0) return t
    const groups = [...asked, ...t.fields.filter((f) => f.clusterColumn && !asked.includes(f) && rec(spec[fieldName(f)]).operation !== 'aggregate')]
    const members = new Map<string, number[]>()
    for (let i = 0; i < rowCount(t); i++) {
      const k = groups.map((g) => keyOf(g.values[i])).join('|')
      const own = members.get(k)
      if (own) own.push(i)
      else members.set(k, [i])
    }
    const keys = [...members.values()]
    const fields: Field[] = groups.map((g) => ({ ...g, values: keys.map((rows) => g.values[rows[0]]) }))
    for (const f of t.fields) {
      const s = rec(spec[fieldName(f)])
      if (s.operation !== 'aggregate') continue
      for (const a of strings(s.aggregations)) {
        const values = keys.map((rows) => calc(a, pointValues(f, rows)))
        // one of a coordinate column's places, or a middle of them, still says where the row is
        const place = f.coordinate && ['first', 'firstNotNull', 'last', 'lastNotNull', 'min', 'max', 'mean', 'median'].includes(a)
        fields.push({ name: `${fieldName(f)} (${a})`, type: a === 'allIsZero' || a === 'allIsNull' ? 'boolean' : keepsType(a) ? f.type : 'number', values, ...(place ? { coordinate: true } : {}) })
      }
    }
    return { ...t, fields }
  })
}

export const extractFields: Op = (tables, o) => {
  const source = str(o.source)
  const format = str(o.format) || 'auto'
  return tables.map((t) => {
    const src = t.fields.find((f) => fieldName(f) === source)
    if (!src) return t
    const parsed = src.values.map((v) => parse(String(v ?? ''), format))
    const keys = [...new Set(parsed.flatMap((p) => Object.keys(p)))]
    const added = keys.map((k) => fieldOf(k, parsed.map((p) => p[k] ?? null)))
    const rest = o.replace === true ? t.fields.filter((f) => f !== src) : t.fields
    return { ...t, fields: [...rest, ...added] }
  })
}

function parse(text: string, format: string): Record<string, unknown> {
  const s = text.trim()
  if (format !== 'kvp' && s.startsWith('{')) {
    try {
      const j: unknown = JSON.parse(s)
      if (j && typeof j === 'object' && !Array.isArray(j)) {
        return Object.fromEntries(Object.entries(j).map(([k, v]) => [k, v !== null && typeof v === 'object' ? JSON.stringify(v) : v]))
      }
    } catch {
      return {}
    }
  }
  if (format === 'json') return {}
  const out: Record<string, unknown> = {}
  for (const m of s.matchAll(/([\w.-]+)=("[^"]*"|\S+)/g)) out[m[1]] = m[2].replace(/^"|"$/g, '')
  return out
}

const BUCKETS = 1000

export const histogram: Op = (tables, o) => {
  const fields = tables.flatMap((t) => t.fields.filter((f) => f.type === 'number'))
  const all = fields.flatMap((f) => pointValues(f).filter(isNumber))
  if (all.length === 0) return []
  const lo = all.reduce((a, b) => Math.min(a, b))
  const hi = all.reduce((a, b) => Math.max(a, b))
  if (!Number.isFinite(hi - lo)) return []
  let size = Number(o.bucketSize)
  if (!(size > 0)) {
    const raw = (hi - lo) / 30 || 1
    const mag = 10 ** Math.floor(Math.log10(raw))
    size = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw
  }
  const offset = Number(o.bucketOffset) || 0
  const asked = size
  const start = () => Math.floor((lo - offset) / size) * size + offset
  let first = start()
  const fits = () => Math.floor((hi - first) / size) + 1 <= BUCKETS
  const needed = Math.floor((hi - first) / size) + 1
  if (!(needed <= BUCKETS)) {
    // past the most buckets drawn they are widened by a whole factor, so that every value is still counted in its own. No
    // loop: a factor past 2^53 cannot be counted up, and the second one holds any range.
    // (a count past what a number holds has no whole factor)
    size = Number.isFinite(needed) ? asked * Math.ceil(needed / BUCKETS) : (hi - lo) / (BUCKETS - 1)
    first = start()
    if (!fits()) {
      size = asked * Math.ceil(needed / (BUCKETS - 1))
      first = start()
    }
  }
  const count = Math.min(BUCKETS, Math.floor((hi - first) / size) + 1)
  const mins = Array.from({ length: count }, (_, i) => first + i * size)
  const bucket = (v: number) => Math.min(count - 1, Math.max(0, Math.floor((v - first) / size)))
  const counts = (fs: Field[]) => {
    const c = Array(count).fill(0) as number[]
    for (const f of fs) for (const v of pointValues(f)) if (isNumber(v)) c[bucket(v)]++
    return c
  }
  const series = o.combine === true ? [{ name: 'Count', c: counts(fields) }] : fields.map((f) => ({ name: fieldName(f), c: counts([f]) }))
  return [{ refId: 'histogram', ...(size !== asked && Number(o.bucketSize) > 0 ? { widened: { asked, size } } : {}), fields: [fieldOf('xMin', mins, 'number'), fieldOf('xMax', mins.map((m) => m + size), 'number'), ...series.map((s) => fieldOf(s.name, s.c, 'number'))] }]
}

export const transpose: Op = (tables, o) => tables.map((t) => {
  const rows = rowCount(t)
  const head = str(o.firstFieldName) || 'Field'
  const rest = t.fields.slice(1)
  const corner = fieldOf(head, rest.map(fieldName), 'string')
  const cells = rest.map(pointCells)
  const cols = Array.from({ length: rows }, (_, i) => fieldOf(String(t.fields[0]?.values[i] ?? i), cells.map((v) => v[i] ?? null)))
  return { ...t, fields: [corner, ...cols] }
})

export const partitionByValues: Op = (tables, o) => tables.flatMap((t) => {
  const keys = strings(o.fields).map((n) => t.fields.find((f) => fieldName(f) === n)).filter((f): f is Field => !!f)
  if (keys.length === 0) return [t]
  const groups = new Map<string, number[]>()
  for (let i = 0; i < rowCount(t); i++) {
    const k = keys.map((f) => String(f.values[i])).join(' ')
    const own = groups.get(k)
    if (own) own.push(i)
    else groups.set(k, [i])
  }
  return [...groups].map(([name, rows]) => ({ ...takeRows(t, rows), name }))
})
