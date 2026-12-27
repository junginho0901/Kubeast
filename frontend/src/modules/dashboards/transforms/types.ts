// The tables the panel transformations work on: the data of a panel as Grafana's data frames are (fields of equal
// length, a field a column), computed in the browser from the answer already read — a transformation asks nothing.

import type { Frame, FrameCluster } from '../queries'

export type FieldType = 'time' | 'number' | 'string' | 'boolean' | 'other'

/** Settings a step puts on a field (Config from query results): the panel reads them after its own overrides. */
export interface FieldSettings {
  min?: number
  max?: number
  unit?: string
  decimals?: number
  noValue?: string
  // Grafana's threshold shape; the panel turns the colour names into its tokens
  thresholds?: { mode: string; steps: { value: number | null; color?: string }[] }
}

const FRAME_SETTINGS = new WeakMap<Frame, FieldSettings>()

/** The settings a frame made from a field that had them carries; undefined for any other frame. */
export const settingsOfFrame = (f: Frame): FieldSettings | undefined => FRAME_SETTINGS.get(f)

export interface Field {
  // of a panel asked of several clusters: the cluster of the series the field is, or that a column holds clusters
  of?: FrameCluster
  clusterColumn?: true
  // settings put on the field by a step
  config?: FieldSettings
  name: string
  type: FieldType
  // a time field holds milliseconds since 1970, a number field numbers or null
  values: unknown[]
  labels?: Record<string, string>
  // the name a series' value field shows (its series name); an Organize rename sets it
  displayName?: string
  // the query a value field came from, for a field override that matches by query
  refId?: string
  // a column of places (spatial): its values are the geometry.ts classes, or null
  geo?: boolean
  // a latitude or longitude a step added: where a row is, never what a marker measures
  coordinate?: boolean
  // the step in seconds its query ran at (Frame.step), so a hole in it still shows after a step of the panel's
  step?: number
}

export interface Table {
  refId?: string
  name?: string
  fields: Field[]
  // a histogram table whose buckets are wider than the size set
  widened?: { asked: number; size: number }
}

/** The most rows a table keeps after a step; a larger one is cut and the panel says so. */
export const ROW_LIMIT = 100_000

export const fieldName = (f: Field): string => f.displayName ?? f.name
export const rowCount = (t: Table): number => t.fields.reduce((n, f) => Math.max(n, f.values.length), 0)
export const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

export function timeField(t: Table): Field | undefined {
  return t.fields.find((f) => f.type === 'time')
}

/** A table of the rows at these indexes, every field cut the same way. */
/** A name without the cluster's name a panel of several clusters puts after it: what a setting saved for one cluster names. */
export const bareName = (name: string, of: { name: string } | undefined): string =>
  of && name.endsWith(` · ${of.name}`) ? name.slice(0, -(of.name.length + 3)) : name

/** Whether a setting that names `name` means the field. */
export const namedBy = (f: Field, name: string): boolean => fieldName(f) === name || bareName(fieldName(f), f.of) === name

export function takeRows(t: Table, rows: number[]): Table {
  return {
    ...t,
    fields: t.fields.map((f) => {
      const values = rows.map((i) => f.values[i])
      const absent = ABSENT.get(f.values)
      if (absent) ABSENT.set(values, new Set(rows.flatMap((i, at) => (absent.has(i) ? [at] : []))))
      return { ...f, values }
    }),
  }
}

/**
 * The rows of a column a join wrote empty because its series has no sample at that time, by the column's values: they
 * are no points of the series, so a frame made from the table leaves them out (a hole still shows, by the step).
 */
export const ABSENT = new WeakMap<unknown[], Set<number>>()

/**
 * The rows of a column that are no points of its series, the one rule of a frame, a reducer and a footer: the marked
 * rows, and of a column without a step only those that hold a value, as its empty rows stay empty values.
 */
export function noPoints(f: Field): Set<number> {
  const marked = ABSENT.get(f.values) ?? new Set<number>()
  return f.step ? marked : new Set([...marked].filter((i) => f.values[i] !== null && f.values[i] !== undefined))
}

/** A column's values row by row, empty where the row is no point of its series: for a reader that keeps the rows. */
export function pointCells(f: Field): unknown[] {
  const skip = noPoints(f)
  return skip.size ? f.values.map((v, i) => (skip.has(i) ? null : v)) : f.values
}

/** The values a reducer reads of a column, of all its rows or of these: the rows that are points of its series. */
export function pointValues(f: Field, rows?: number[]): unknown[] {
  const skip = noPoints(f)
  if (!rows) return skip.size ? f.values.filter((_, i) => !skip.has(i)) : f.values
  return (skip.size ? rows.filter((i) => !skip.has(i)) : rows).map((i) => f.values[i])
}

/**
 * A column made from others on the same rows. Every such column goes through here, so it keeps what the drawing and a
 * later sum read: which rows are no points of a series (ABSENT) and how far apart its points are (step, the longest of
 * the columns read, only where each has one). One made across several columns is no point of a series only where none
 * of the columns read is one; it keeps the value worked out there. An empty row of those is left out too where the
 * columns run at one step, which shows the hole by itself; at different steps it stays a row, so a hole stays a hole.
 */
export function madeFrom(field: Field, from: Field[]): Field {
  if (from.length === 0) return field
  const marks = from.map((f) => ABSENT.get(f.values))
  const oneStep = from.every((f) => f.step !== undefined && f.step === from[0].step)
  const absent = from.length === 1
    ? marks[0]
    : new Set([...(marks[0] ?? [])].filter((i) => (oneStep || isNumber(field.values[i])) && marks.every((m) => m?.has(i))))
  if (absent?.size) ABSENT.set(field.values, absent)
  const steps = from.map((f) => f.step)
  return steps.every((s) => s !== undefined) ? { ...field, step: Math.max(...(steps as number[])) } : field
}

/** A calculation down one column (a running total, a moving average) over the series' own rows; the others stay empty. */
export function onOwnRows(field: Field, make: (values: unknown[]) => unknown[]): unknown[] {
  const absent = ABSENT.get(field.values)
  if (!absent?.size) return make(field.values)
  const own = field.values.map((_, i) => i).filter((i) => !absent.has(i))
  const made = make(own.map((i) => field.values[i]))
  const out: unknown[] = Array(field.values.length).fill(null)
  own.forEach((i, at) => { out[i] = made[at] })
  return out
}

/** A frame as a table: its time, then its value (named by the series, its labels kept). */
export function framesToTables(frames: Frame[]): Table[] {
  return frames.map((f) => ({
    refId: f.refId,
    name: f.name,
    fields: [
      { name: 'Time', type: 'time' as const, values: f.times.map((s) => s * 1000) },
      { name: 'Value', type: 'number' as const, values: f.values, labels: f.labels, displayName: f.name, ...(f.of ? { of: f.of } : {}), ...(f.step ? { step: f.step } : {}) },
    ],
  }))
}

/**
 * The frames as a table panel's queries give them in Grafana's table format: a table for each query with a row for each
 * series — the label columns, the last time and the last value ("Value", or "Value #A" when the panel has several queries).
 */
export function framesToTableFormat(frames: Frame[]): Table[] {
  const refIds = [...new Set(frames.map((f) => f.refId))]
  return refIds.map((refId) => {
    const own = frames.filter((f) => f.refId === refId)
    const keys = [...new Set(own.flatMap((f) => Object.keys(f.labels)))].sort((a, b) => (a === '__name__' ? -1 : b === '__name__' ? 1 : a < b ? -1 : a > b ? 1 : 0))
    const lastValue = (v: (number | null)[]): number | null => {
      for (let i = v.length - 1; i >= 0; i--) if (isNumber(v[i])) return v[i]
      return null
    }
    return {
      refId,
      name: own[0]?.name,
      fields: [
        { name: 'Time', type: 'time' as const, values: own.map((f) => (f.times.length ? f.times[f.times.length - 1] * 1000 : null)) },
        ...keys.map((k) => ({ name: k, type: 'string' as const, values: own.map((f) => f.labels[k] ?? ''), ...(k === 'cluster' && own.some((f) => f.of) ? { clusterColumn: true as const } : {}) })),
        { name: refIds.length > 1 ? `Value #${refId}` : 'Value', type: 'number' as const, values: own.map((f) => lastValue(f.values)), refId },
      ],
    }
  })
}

/**
 * Tables as frames, for the panels that draw series: a table with a time field gives a frame for each of its number
 * fields over that time; one without gives each number field a frame over its row index (a stat or a gauge reads the
 * values, a bar gauge one bar a row).
 */
export function tablesToFrames(tables: Table[]): Frame[] {
  const out: Frame[] = []
  for (const t of tables) {
    const time = timeField(t)
    const n = rowCount(t)
    for (const f of t.fields) {
      if (f.type !== 'number') continue
      // without a time column the rows stay, so the frames keep in line with each other: only the values go
      const absent = time ? noPoints(f) : new Set<number>()
      const values = (time ? f.values : pointCells(f)).flatMap((v, i) => (absent.has(i) ? [] : [isNumber(v) ? v : null]))
      const times = time ? time.values.flatMap((v, i) => (absent.has(i) ? [] : [Number(v) / 1000])) : values.map((_, i) => i)
      const labels = f.labels ?? {}
      const frame: Frame = { refId: t.refId ?? '', name: fieldName(f), labels, ...(f.of ? { of: f.of } : {}), times: times.slice(0, n), values, ...(time ? {} : { timeless: true as const }), ...(time && f.step ? { step: f.step } : {}) }
      if (f.config) FRAME_SETTINGS.set(frame, f.config)
      out.push(frame)
    }
  }
  return out
}
