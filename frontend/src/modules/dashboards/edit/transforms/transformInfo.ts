import { INFO_FIELDS, INFO_TABLES, type InfoTable, type TransformInfo } from '../../ai/assist'
import type { PanelResult } from '../../panels/common'
import { transformResult, type TransformRun } from '../../transforms'
import { visibleFields } from '../../transforms/nested'
import { REDUCER_IDS, reducerName } from '../../transforms/reducers'
import type { Table } from '../../transforms/types'
import type { Query } from '../../model'
import type { TransformRow } from '../draft'
import { inputOf, optionsOf, toTransforms } from './transformEdit'

// The names the engine writes itself (a step's output fields)
const ENGINE_NAMES = ['Field', 'Metric', 'Time', 'Value', 'Row', 'Count', 'xMin', 'xMax', 'Template', 'label', 'value', 'Trend', 'id', 'name', 'lng', 'lat', 'geo', 'abbrev', 'gps_code', 'iata_code', 'geohash', 'geohash 1', 'geohash 2', 'Point', 'Line', 'Geometry', 'heading', 'distance', 'area']
const VALUE_OF_QUERY = /^Value #[A-Za-z0-9_]+$/

// The texts the panel's own options hold (a rename, an alias, a pattern): written by the person, not made by the data
function authored(rows: TransformRow[]): Set<string> {
  const out = new Set<string>()
  const walk = (v: unknown, depth: number) => {
    if (depth > 6) return
    if (typeof v === 'string') out.add(v)
    else if (Array.isArray(v)) v.forEach((x) => walk(x, depth + 1))
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.add(k); walk(x, depth + 1) }
  }
  for (const r of rows) walk(optionsOf(r) ?? {}, 0)
  return out
}

// What a name may say to the AI: a field name the first step was given (a label name, Time, Value), a name the engine
// writes, a text of the options, or a reducer's name. Any other is made of the data (a series name holds label values, a
// merge or a transpose names a field by a cell) and goes as `field N`: label names are sent, label values never.
function allowedNames(run: TransformRun, rows: TransformRow[]): (name: string) => boolean {
  const ok = new Set<string>(ENGINE_NAMES)
  for (const t of run.input) for (const f of t.fields) { ok.add(f.name); for (const k of Object.keys(f.labels ?? {})) ok.add(k) }
  for (const id of REDUCER_IDS) ok.add(reducerName(id))
  for (const s of authored(rows)) ok.add(s)
  return (name) => ok.has(name) || VALUE_OF_QUERY.test(name)
}

function shapeOf(tables: Table[], allowed: (name: string) => boolean): InfoTable[] {
  return tables.slice(0, INFO_TABLES).map((t, i) => {
    let masked = 0
    const fields = visibleFields(t).slice(0, INFO_FIELDS).map((f, n) => {
      if (allowed(f.name)) return { name: f.name, type: f.type }
      masked++
      return { name: `field ${n + 1}`, type: f.type }
    })
    return { ref_id: t.refId || String(i + 1), fields, ...(masked > 0 ? { masked_names: masked } : {}) }
  })
}

/** The run of the panel's transformations on the answer it already read (no read is made); null with no answer or none to run. */
export function runOf(result: PanelResult | null, rows: TransformRow[], kind: string, queries: Query[]): TransformRun | null {
  return result ? transformResult(result, toTransforms(rows), kind, queries).run : null
}

/** What the AI's transformation tasks are told: the input tables' shape and, for a step, its counts and output fields. */
export function infoOf(run: TransformRun | null, at?: number, rows: TransformRow[] = []): TransformInfo {
  if (!run) return { input: [] }
  const allowed = allowedNames(run, rows)
  if (at === undefined) return { input: shapeOf(run.input, allowed) }
  const step = run.steps.find((s) => s.at === at)
  const out = step ? shapeOf(step.tables, allowed) : []
  return {
    input: shapeOf(inputOf(run, at), allowed),
    ...(step ? { step: { at, rows_in: step.rowsIn, rows_out: step.rowsOut, fields: out.flatMap((t) => t.fields).slice(0, INFO_FIELDS), ...(out.some((t) => t.masked_names) ? { masked_names: out.reduce((n, t) => n + (t.masked_names ?? 0), 0) } : {}) } } : {}),
  }
}
