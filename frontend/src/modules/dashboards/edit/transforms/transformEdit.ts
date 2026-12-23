// What the Transformations section does to a panel's transformation rows: pure functions, no screen. A row keeps its
// options as JSON text (draft.ts `TransformRow`), and a form changes only the keys it owns, so what an imported dashboard
// holds beyond them stays.

import type { Table } from '../../transforms/types'
import { fieldName } from '../../transforms/types'
import { runsTransform, type TransformRun } from '../../transforms'
import { visibleFields } from '../../transforms/nested'
import type { Transform } from '../../model'
import { openRepeats, regexTooCostly } from '../../structure'
import type { TransformRow } from '../draft'

/** The transformations with a form of their own; every other the console runs has the options as JSON. */
export const FORM_IDS = ['reduce', 'organize', 'merge', 'calculateField', 'filterByValue', 'sortBy'] as const

/** The more with a form of their own (not in the six, whose default options need no query to name). */
export const EXTRA_FORM_IDS = ['heatmap', 'configFromData', 'fieldLookup', 'spatial'] as const
export const hasForm = (id: string): boolean => (FORM_IDS as readonly string[]).includes(id) || (EXTRA_FORM_IDS as readonly string[]).includes(id)

// The names as the screen shows them (Grafana's, in ko too); any other id is shown as its id
const NAMES: Record<string, string> = {
  reduce: 'Reduce', organize: 'Organize fields', merge: 'Merge', calculateField: 'Add field from calculation', filterByValue: 'Filter data by values', sortBy: 'Sort by',
  heatmap: 'Create heatmap', configFromData: 'Config from query results', fieldLookup: 'Lookup fields from resource', spatial: 'Spatial operations',
}
export const nameOfTransform = (id: string): string => NAMES[id] ?? id

/** How many transformations an AI proposal may hold. */
export const AI_MAX_STEPS = 8

type Opts = Record<string, unknown>

export const COMMON_REDUCERS = ['last', 'lastNotNull', 'mean', 'max', 'min', 'sum', 'count']
export const FILTER_CONDITIONS = ['isNull', 'isNotNull', 'equal', 'notEqual', 'greater', 'greaterOrEqual', 'lower', 'lowerOrEqual', 'between', 'substring', 'notSubstring', 'regex']
export const MAX_CONDITIONS = 10
export const MAX_SORTS = 5

/** The fields in the order the step gives them: those with an index first by it, the rest after, as the engine sorts. */
export function organizedOrder(fields: string[], index: Record<string, unknown>): string[] {
  const key = (n: string, i: number) => (typeof index[n] === 'number' ? (index[n] as number) : 1e6 + i)
  return fields.map((n, i) => ({ n, k: key(n, i) })).sort((a, b) => a.k - b.k).map((x) => x.n)
}

// The longest pattern a proposal of the AI may hold in a step (structure.ts MAX_PATTERN)
export const MAX_PATTERN = 256

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

/** The regular expressions a step's options hold, where the engine reads one (the same places ai-service's `transform_patterns` reads). */
export function patternsOf(id: string, options: unknown): string[] {
  const o = rec(options)
  const found: unknown[] = []
  if (id === 'reduce') found.push(rec(o.fields).options ?? rec(o.fields).pattern)
  else if (id === 'filterFieldsByName') found.push(rec(o.include).pattern, rec(o.exclude).pattern)
  else if (id === 'filterByRefId') found.push(rec(o.include).pattern ?? o.include)
  else if (id === 'renameByRegex') found.push(o.regex)
  else if (id === 'filterByValue') {
    for (const f of Array.isArray(o.filters) ? o.filters : []) {
      const cfg = rec(rec(f).config)
      if (cfg.id === 'regex') found.push(rec(cfg.options).value)
    }
  }
  return found.filter((p): p is string => typeof p === 'string' && p !== '')
}

/** The most open-ended repeats (* and +) a pattern the AI proposes may hold: a transformation's cell has no length limit, and three of them take a minute on a long one (a*a*a*b). A pattern the person writes is held to regexTooCostly alone. */
export const AI_OPEN_REPEATS_MAX = 1

/** Whether a step holds a pattern the AI may not propose: too long, too costly to run on the page (a backtracking engine) or with more than one open repeat. */
export const patternTooCostly = (id: string, options: unknown): boolean => patternsOf(id, options).some((p) => p.length > MAX_PATTERN || regexTooCostly(p) || openRepeats(p) > AI_OPEN_REPEATS_MAX)

/** The options a new step starts with: ones the console runs as they are. */
export function defaultOptions(id: string, refIds: string[] = []): Opts {
  switch (id) {
    // the config query is the last of the panel's queries (a second one), else the one Grafana names "config"
    case 'configFromData': return refIds.length > 1 ? { configRefId: refIds[refIds.length - 1], mappings: [] } : { configRefId: 'config', mappings: [] }
    case 'fieldLookup': return { gazetteer: 'public/gazetteer/countries.json' }
    case 'spatial': return { action: 'prepare', source: { mode: 'auto' } }
    case 'reduce': return { mode: 'seriesToRows', reducers: ['lastNotNull'] }
    case 'calculateField': return { mode: 'reduceRow', reduce: { reducer: 'sum' } }
    case 'filterByValue': return { type: 'include', match: 'any', filters: [] }
    case 'sortBy': return { sort: [] }
    default: return {}
  }
}

const textOf = (o: Opts): string => JSON.stringify(o, null, 2)

export const newRow = (id: string, refIds: string[] = []): TransformRow => ({ id, options: textOf(defaultOptions(id, refIds)), disabled: false })

export const addStep = (rows: TransformRow[], id: string, refIds: string[] = []): TransformRow[] => [...rows, newRow(id, refIds)]

export function moveStep(rows: TransformRow[], at: number, by: -1 | 1): TransformRow[] {
  const to = at + by
  if (at < 0 || at >= rows.length || to < 0 || to >= rows.length) return rows
  const next = [...rows]
  ;[next[at], next[to]] = [next[to], next[at]]
  return next
}

export const removeStep = (rows: TransformRow[], at: number): TransformRow[] => rows.filter((_, i) => i !== at)

export const setDisabled = (rows: TransformRow[], at: number, disabled: boolean): TransformRow[] => rows.map((r, i) => (i === at ? { ...r, disabled } : r))

export const setOptionsText = (rows: TransformRow[], at: number, options: string): TransformRow[] => rows.map((r, i) => (i === at ? { ...r, options } : r))

/** The options of a row as an object; null when the text is not a JSON object. */
export function optionsOf(row: TransformRow): Opts | null {
  try {
    const o: unknown = JSON.parse(row.options)
    return o && typeof o === 'object' && !Array.isArray(o) ? (o as Opts) : null
  } catch {
    return null
  }
}

/** The row with `patch` written over its options (an undefined value takes the key out); the keys the patch does not name stay. A row whose text is not an object is left as it is. */
export function patchOptions(row: TransformRow, patch: Opts): TransformRow {
  const o = optionsOf(row)
  if (!o) return row
  const next: Opts = { ...o }
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) delete next[k]
    else next[k] = v
  }
  return { ...row, options: textOf(next) }
}

/** The query letter a step applies to (Grafana's byRefId filter), '' for all; a pattern written as /…/ is returned as written. */
export function appliesTo(row: TransformRow): string {
  const f = (row.ext ?? {}).filter as { id?: string; options?: unknown } | undefined
  if (f?.id !== 'byRefId') return ''
  const raw = f.options as { include?: unknown } | string | undefined
  const v = typeof raw === 'string' ? raw : raw?.include
  return typeof v === 'string' ? v : ''
}

/** The row applying to one query letter, or to all with ''; the other keys of ext stay. */
export function withAppliesTo(row: TransformRow, refId: string): TransformRow {
  const { filter: _was, ...rest } = row.ext ?? {}
  const ext = refId ? { ...rest, filter: { id: 'byRefId', options: refId } } : rest
  const next: TransformRow = { ...row }
  if (Object.keys(ext).length > 0) next.ext = ext
  else delete next.ext
  return next
}

/** The list in a line, in order: "reduce → sortBy" (a switched-off step in brackets). */
export const summaryOf = (rows: TransformRow[]): string => rows.map((r) => (r.disabled ? `(${r.id})` : r.id)).join(' → ')

/** The tables a step was given and the tables it gave, from a run of the list; null when the step did not run. */
export function stepIO(run: TransformRun | null, at: number): { before: Table[]; after: Table[]; rowsIn: number; rowsOut: number } | null {
  if (!run) return null
  const step = run.steps.find((s) => s.at === at)
  if (!step) return null
  const earlier = run.steps.filter((s) => s.at < at)
  return { before: earlier.length > 0 ? earlier[earlier.length - 1].tables : run.input, after: step.tables, rowsIn: step.rowsIn, rowsOut: step.rowsOut }
}

/** Why a step did not run: switched off, an id the console does not run, or options it cannot carry out as Grafana does. */
export function notRunReason(row: TransformRow): 'off' | 'unsupported' | 'cannot' {
  if (row.disabled) return 'off'
  return runsTransform(row.id) ? 'cannot' : 'unsupported'
}

/** The tables a step is given: the tables of the step run before it, or the first step's input; none when nothing was run. */
export function inputOf(run: TransformRun | null, at: number): Table[] {
  if (!run) return []
  const earlier = run.steps.filter((s) => s.at < at)
  return earlier.length > 0 ? earlier[earlier.length - 1].tables : run.input
}

/** The rows as the engine reads transformations (text that is not an object reads as no options). */
export const toTransforms = (rows: TransformRow[]): Transform[] => rows.map((r) => ({ id: r.id, options: optionsOf(r) ?? {}, ...(r.disabled ? { disabled: true } : {}), ...(r.ext ? { ext: r.ext } : {}) }))

/** The field names of some tables, each once, in the order they come. */
export const fieldNames = (tables: Table[]): string[] => [...new Set(tables.flatMap((t) => visibleFields(t).map(fieldName)))]
