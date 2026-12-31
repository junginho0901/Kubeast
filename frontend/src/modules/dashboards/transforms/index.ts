// Runs a panel's transformations on the answer it already read: in the browser, in the order the panel lists them, each
// on the tables the one before gave. It asks nothing of any store (the panel's reads are the same with or without them).

import type { Query, Transform } from '../model'
import { runExpressions } from '../expressions'
import type { PanelResult } from '../panels/common'
import { calculateField, canCalculate, canJoin, concatenate, extractFields, groupBy, histogram, joinByField, labelsToFields, merge, partitionByValues, reduce, seriesToRows, transpose } from './combine'
import { knowsZone, writesFormat } from '@/utils/momentFormat'
import { canFilterByValue, convertFieldType, filterByRefId, filterByValue, filterFieldsByName, formatString, formatTime, groupingToMatrix, limit, noop, order, organize, renameByRegex, renameFields, rowsToFields, rowsToFieldsPlan, sortBy, type Op } from './shape'
import { joinByLabels } from './joinLabels'
import { prepareTimeSeries } from './prepare'
import { regression, timeSeriesTable } from './trend'
import { smoothableCount, smoothing, SMOOTH_CHOOSE_MAX } from './smoothing'
import { groupToNestedTable } from './nested'
import { canCount, createHeatmap } from './heatmap'
import { canRunConfig, configFromData, isConfigKey } from './configFromData'
import { stringToJsRegex, testRe } from './pattern'
import { PLACE_TRANSFORMS, runPlaceTransform } from './geo'
import type { NotRunWhy, Outside } from './locate'
import { answeredAt, loadPlaces, tableOf, type PlaceKind } from './places'
import { fieldName, framesToTableFormat, framesToTables, rowCount, tablesToFrames, takeRows, ROW_LIMIT, type Table, type Field } from './types'

const OPS: Record<string, Op> = {
  reduce, calculateField, organize, filterFieldsByName, filterByRefId, filterByValue, limit, sortBy, joinByField,
  seriesToColumns: joinByField, ensureColumns: joinByField, seriesToRows, merge, concatenate, labelsToFields, groupBy,
  convertFieldType, extractFields, histogram, renameByRegex, transpose,
  partitionByValues, formatString, noop, order, rename: renameFields, formatTime, groupingToMatrix, rowsToFields,
  joinByLabels, regression, timeSeriesTable, prepareTimeSeries, smoothing, groupToNestedTable,
  heatmap: createHeatmap, configFromData,
}

/** Whether the console runs a Grafana transformation id. */
const isRowKey = (k: string) => k === 'field.name' || k === 'field.value' || k === 'field.label' || k === '__ignore' || isConfigKey(k)
// a step whose options this cannot carry out as Grafana does is left unrun
const CAN_RUN: Record<string, (o: Record<string, unknown>, tables: Table[]) => boolean> = {
  formatTime: (o) => writesFormat(typeof o.outputFormat === 'string' && o.outputFormat ? o.outputFormat : 'YYYY-MM-DD HH:mm:ss') && knowsZone(typeof o.timezone === 'string' ? o.timezone : ''),
  // every column besides the name and the value says what it is (a setting, a label, or left out): one that says nothing would be lost
  rowsToFields: (o, tables) => (Array.isArray(o.mappings) ? o.mappings : []).every((m) => isRowKey(String((m as Record<string, unknown>)?.handlerKey ?? ''))) &&
    tables.every((t) => t.fields.length <= 2 || rowsToFieldsPlan(t, o).rest.every((r) => r.key !== undefined)),
  // without the config query among the tables there is nothing to read the settings from
  configFromData: canRunConfig,
  // a field it names that no table has would leave the series drawn as if they were its result
  calculateField: canCalculate,
  joinByField: canJoin, seriesToColumns: canJoin, ensureColumns: canJoin,
  filterByValue: canFilterByValue,
  // a table with no time field has nothing to put in an X bucket
  heatmap: (_o, tables) => canCount(tables),
  prepareTimeSeries: (o, tables) => (o.format === undefined || o.format === 'wide' || o.format === 'long') && tables.every((t) => t.fields.every((f) => f.type !== 'string')),
}

const isPlace = (id: string): boolean => (PLACE_TRANSFORMS as readonly string[]).includes(id)

export const runsTransform = (id: string): boolean => id in OPS || isPlace(id)

/** The ids the console runs, in the order they are listed in the docs. */
export const RUN_TRANSFORMS: string[] = [...Object.keys(OPS), ...PLACE_TRANSFORMS]

export interface TransformStep {
  id: string
  // where the step is in the panel's list (a switched-off step keeps its place)
  at: number
  rowsIn: number
  rowsOut: number
  // the tables the step gave, for the panel's before and after view
  tables: Table[]
  // smoothing chose its window for `chosen` of `total` series; the rest took the median of those windows
  capped?: { chosen: number; total: number }
  // the histogram widened the bucket size set
  widened?: { asked: number; size: number }
  // codes a place table lacks, and option keys the step does not use
  outside?: Outside
  unused?: string[]
}

export interface TransformRun {
  // the tables the first step was given
  input: Table[]
  tables: Table[]
  // ids run, and ids of the panel the console does not run
  ran: string[]
  notRun: string[]
  steps: TransformStep[]
  // a table was cut at ROW_LIMIT rows
  truncated: boolean
  // place steps that were not carried out, with why
  why?: { at: number; id: string; reason: NotRunWhy; detail: string }[]
  // place tables still being read: nothing was run, and the answer is worked out again when they are here
  waiting?: PlaceKind[]
}

const rowsOf = (tables: Table[]): number => tables.reduce((n, t) => n + rowCount(t), 0)

// The queries a step applies to, read as Grafana reads them (a plain text matches a whole refId, /…/ is a regular
// expression): null for all of them, 'bad' for a pattern that is not a valid one (the step is not run)
function refIdsOf(t: Transform): RegExp | null | 'bad' {
  const f = (t.ext ?? {}).filter as { id?: string; options?: unknown } | undefined
  const raw = f?.id === 'byRefId' ? (f.options as { include?: string } | string | undefined) : undefined
  const pattern = typeof raw === 'string' ? raw : raw?.include
  if (!pattern) return null
  return stringToJsRegex(pattern) ?? 'bad'
}

// the steps that read across the series of a table set: on series of several clusters they run on each cluster's alone
const PER_CLUSTER = new Set(['calculateField', 'configFromData'])

function perCluster(op: Op, tables: Table[], options: Record<string, unknown>): Table[] {
  // by field: a join on time puts the columns of several clusters in one table
  const clusters = new Map(tables.flatMap((t) => t.fields.flatMap((f) => (f.of ? [[f.of.id, f.of] as const] : []))))
  if (clusters.size < 2) return op(tables, options)
  const made = [...clusters.values()].flatMap((of) => {
    const own = tables.flatMap((t) => (t.fields.some((f) => f.of?.id === of.id) ? [{ ...t, fields: t.fields.filter((f) => !f.of || f.of.id === of.id) }] : []))
    return op(own, options).map((t) => ({ ...t, fields: t.fields.map((f) => (f.type === 'number' && !f.of ? ofCluster(f, of) : f)) }))
  })
  return [...made, ...tables.filter((t) => !t.fields.some((f) => f.of))]
}

// a column a step made says which cluster it was worked out of
const ofCluster = (f: Field, of: NonNullable<Field['of']>): Field =>
  ({ ...f, of: { id: of.id, name: of.name }, ...(fieldName(f).endsWith(` · ${of.name}`) ? {} : { displayName: `${fieldName(f)} · ${of.name}` }) })

// a step that writes the labels as columns keeps the column of clusters known
const markClusters = (tables: Table[], several: boolean): Table[] =>
  !several ? tables : tables.map((t) => ({ ...t, fields: t.fields.map((f) => (f.name === 'cluster' && f.type === 'string' && !f.clusterColumn ? { ...f, clusterColumn: true as const } : f)) }))

export function runTransforms(input: Table[], transforms: Transform[], readAt = 0): TransformRun {
  const run: TransformRun = { input, tables: input, ran: [], notRun: [], steps: [], truncated: false }
  const several = input.some((t) => t.fields.some((f) => f.of || f.clusterColumn))
  for (const [at, t] of transforms.entries()) {
    if (t.disabled) continue
    const op = OPS[t.id]
    if (!op && !isPlace(t.id)) {
      run.notRun.push(t.id)
      continue
    }
    if (CAN_RUN[t.id] && !CAN_RUN[t.id]((t.options ?? {}) as Record<string, unknown>, run.tables)) {
      run.notRun.push(t.id)
      continue
    }
    const only = refIdsOf(t)
    if (only === 'bad') {
      run.notRun.push(t.id)
      continue
    }
    const picked = only ? run.tables.filter((x) => testRe(only, x.refId ?? '')) : run.tables
    const rest = only ? run.tables.filter((x) => !testRe(only, x.refId ?? '')) : []
    const rowsIn = rowsOf(picked)
    let out: Table[]
    let extra: Pick<TransformStep, 'outside' | 'unused'> = {}
    if (op) out = PER_CLUSTER.has(t.id) ? perCluster(op, picked, (t.options ?? {}) as Record<string, unknown>) : op(picked, (t.options ?? {}) as Record<string, unknown>)
    else {
      const got = runPlaceTransform(t.id, picked, (t.options ?? {}) as Record<string, unknown>, (kind) => tableOf(kind, readAt))
      // no step's result is drawn before the last one's: the whole list waits for the table
      if ('need' in got) return { input, tables: input, ran: [], notRun: [], steps: [], truncated: false, waiting: [got.need] }
      if ('why' in got) {
        run.notRun.push(t.id)
        run.why = [...(run.why ?? []), { at, id: t.id, reason: got.why, detail: got.detail }]
        continue
      }
      out = got.tables
      extra = { ...(got.outside ? { outside: got.outside } : {}), ...(got.unused.length > 0 ? { unused: got.unused } : {}) }
    }
    out = out.map((x) => {
      if (rowCount(x) <= ROW_LIMIT) return x
      run.truncated = true
      return takeRows(x, Array.from({ length: ROW_LIMIT }, (_, i) => i))
    })
    run.tables = markClusters([...out, ...rest], several)
    run.ran.push(t.id)
    const total = t.id === 'smoothing' && !((t.options ?? {}) as Record<string, unknown>).windowSize ? smoothableCount(picked) : 0
    const widened = out.find((x) => x.widened)?.widened
    run.steps.push({ id: t.id, at, rowsIn, rowsOut: rowsOf(out), tables: run.tables, ...(widened ? { widened } : {}), ...(total > SMOOTH_CHOOSE_MAX ? { capped: { chosen: SMOOTH_CHOOSE_MAX, total } } : {}), ...extra })
  }
  return run
}

/**
 * A panel's answer after its transformations: the tables they gave (a table panel draws them) and the frames the other
 * kinds draw from them. A panel with none to run, or an answer too long to run them on, is left as it was.
 */
export function transformResult(result: PanelResult, transforms: Transform[] | undefined, kind?: string, queries?: Query[]): { result: PanelResult; run: TransformRun | null; exprFailed: string[] } {
  // the panel's expressions first: they are queries, the transformations work on what the queries and they gave
  const { frames, failed: exprFailed } = runExpressions(queries, result.frames)
  if (frames !== result.frames) result = { ...result, frames }
  const active = (transforms ?? []).filter((t) => !t.disabled)
  if (active.length === 0) return { result, run: null, exprFailed }
  // a query whose Format is Table (a table or geomap panel's) gives a row a series with the labels as columns; the Format of a
  // query is Time series unless it says table, and its series are read as series (Grafana's Prometheus query editor docs)
  const tableFormat = new Set(kind === 'table' || kind === 'geomap' ? (queries ?? []).filter((q) => (q.ext ?? {}).format === 'table').map((q) => q.refId) : [])
  const tables = [...framesToTableFormat(result.frames.filter((f) => tableFormat.has(f.refId))), ...framesToTables(result.frames.filter((f) => !tableFormat.has(f.refId)))]
  if (rowsOf(tables) > ROW_LIMIT * 5) return { result, run: { input: tables, tables, ran: [], notRun: active.map((t) => t.id), steps: [], truncated: true }, exprFailed }
  // a place table that failed is asked for again with an answer read after that
  const run = runTransforms(tables, transforms ?? [], answeredAt(result.readKey))
  if (run.waiting) void loadPlaces(run.waiting)
  if (run.ran.length === 0) return { result, run, exprFailed }
  // the columns that were labels before the transformations (a field keeps its own name when a rename sets only its shown one)
  const labelNames = new Set(result.frames.flatMap((f) => Object.keys(f.labels)))
  const labelColumns = [...new Set(run.tables.flatMap((t) => t.fields.filter((f) => f.type === 'string' && labelNames.has(f.name)).map(fieldName)))]
  return { result: { ...result, frames: tablesToFrames(run.tables), tables: run.tables, labelColumns }, run, exprFailed }
}

/** What a panel's body draws: the transformed answer for the answer just read, the kept answer as it was for a stale one. */
export function resultToDraw(kept: PanelResult, current: PanelResult | null, transformed: { result: PanelResult } | null): PanelResult {
  return transformed && kept === current ? transformed.result : kept
}
