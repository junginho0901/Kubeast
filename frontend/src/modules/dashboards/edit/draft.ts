// The editor's forms over the dashboard document: a panel, a variable and the dashboard's own settings, each read
// into fields of text and written back into the document. What a form has no field for stays as it came (a panel's
// overrides, transformations, links and Grafana's original keys in ext; a variable's ext), so an edit changes only
// what the person changed. The checks are the service's (internal/model) where it has one, said next to the field.

import {
  API_VERSION, COLOR_TOKENS, GRID_COLUMNS, MIN_REFRESH_SECONDS, PANEL_NAME_PATTERN, SLUG_PATTERN, VARIABLE_NAME_PATTERN,
  type Annotation, type Dashboard, type Ext, type FieldConfig, type Link, type Panel, type Query, type TeamRef, type ThresholdStep, type Transform, type Variable, type VariableOption, type Visibility,
} from '../model'
import { isSelfRead } from '../panels/listKinds'
import { type EditAccess, lockedOf } from '../access'
import { ADHOC_EXCLUDE_KEY, adhocExcluded } from '../adhoc'
import { AUTO_HEIGHT_KEY } from '../autoHeight'
import { ROW_SELECT_KEY, expandLink, linkTarget, type LinkRow as LinkRowValues } from '../panels/dataLinks'
import { ANNOTATION_LAYERS, ANNOTATIONS_KEY, QUERIES_MAX } from '../annotations'
import { isDay, validZone } from '../dateVariable'
import { stringToJsRegex } from '../transforms/pattern'
import { parseSpan } from '../timeCompare'
import { parseTime } from '../timeRange'
import { isSkippedTime } from '../zoneTime'
import { CUSTOM_KEY, EXT_OPTION_KEYS, OPTION_DEFS, readAt, writeAt } from './panel/optionTable'
import { overrideProblems, overridesOf, overrideRows, type OverrideRow } from './overrides'

// A field's problem: where (the form's field) and what (a code the screens word).
export interface FieldProblem {
  field: string
  code: 'required' | 'taken' | 'name' | 'slug' | 'number' | 'whole' | 'range' | 'order' | 'json' | 'tooLong' | 'refresh' | 'gridWidth' | 'day' | 'zone' | 'regexp' | 'tooMany' | 'variable' | 'decimalsMax' | 'minMax' | 'url' | 'nowDelay' | 'span' | 'skipped'
}

export function copyOf<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T
}

// An optional field set to a value, or left out when the value is empty (the service omits it the same way).
const set = <T extends object, K extends keyof T>(o: T, key: K, value: T[K] | undefined) => {
  if (value === undefined || value === '' || (Array.isArray(value) && value.length === 0)) delete (o as Record<PropertyKey, unknown>)[key as PropertyKey]
  else o[key] = value as T[K]
}

const numberOf = (s: string): number | undefined | null => {
  const t = s.trim()
  if (t === '') return undefined
  const n = Number(t)
  return Number.isFinite(n) ? n : null
}

// ---- panels ----

/** A key no panel of the dashboard has, in the draft or as saved: panel-<n>. */
export function newPanelKey(panels: Record<string, Panel>, saved: Record<string, Panel> = {}): string {
  let n = Object.keys(panels).length + 1
  while (`panel-${n}` in panels || `panel-${n}` in saved) n++
  return `panel-${n}`
}

/** A new panel of a kind: one Prometheus query, or the text of a text panel. */
export function blankPanel(kind: string): Panel {
  if (kind === 'text') return { kind, title: '', options: { mode: 'markdown', content: '' } }
  if (isSelfRead(kind)) return { kind, title: '' }
  return { kind, title: '', queries: [{ refId: 'A', store: 'prometheus', expr: '' }] }
}

/** The next query letter of a panel: A, B, … Z, then A1, B1, … */
export function nextRefId(queries: Query[]): string {
  const taken = new Set(queries.map((q) => q.refId))
  for (let round = 0; ; round++) {
    for (let c = 0; c < 26; c++) {
      const id = String.fromCharCode(65 + c) + (round ? String(round) : '')
      if (!taken.has(id)) return id
    }
  }
}

export interface ThresholdRow {
  // the first row is the base colour, from minus infinity: its value is not asked
  value: string
  color: string
}

// One row of the value mappings table: a value, a range of values or no value, each written as a word and a colour.
export interface MappingRow {
  // regex: a pattern in `from`; nan and nullnan are Grafana's special values "NaN" and "null+nan"
  kind: 'value' | 'range' | 'null' | 'regex' | 'nan' | 'nullnan' | 'true' | 'false' | 'empty'
  // value: the value in `from`; range: `from` and `to`, either may be empty (open)
  from: string
  to: string
  text: string
  color: string
}

type Mapping = { type?: string; options?: Record<string, unknown> }

const resultOf = (r: unknown): { text: string; color: string } => {
  const o = (r ?? {}) as { text?: unknown; color?: unknown }
  return { text: typeof o.text === 'string' ? o.text : '', color: typeof o.color === 'string' ? o.color : '' }
}

/** The rows of a panel's mappings that the table edits: value, range and null mappings. Others (regex, special NaN) are kept as they are. */
export function mappingRows(mappings: unknown[] | undefined): MappingRow[] {
  const rows: MappingRow[] = []
  for (const raw of mappings ?? []) {
    const m = raw as Mapping
    const o = m.options ?? {}
    if (m.type === 'value') {
      for (const [key, hit] of Object.entries(o)) rows.push({ kind: 'value', from: key, to: '', ...resultOf((hit as { result?: unknown }).result ?? hit) })
    } else if (m.type === 'range') {
      // an imported range keeps its ends as the file wrote them, a number or a number in quotes
      const n = (v: unknown) => (typeof v === 'number' ? String(v) : typeof v === 'string' && Number.isFinite(Number(v)) && v.trim() !== '' ? v.trim() : '')
      rows.push({ kind: 'range', from: n(o.from), to: n(o.to), ...resultOf(o.result) })
    } else if (m.type === 'special' && SPECIAL_KIND[String(o.match)]) {
      rows.push({ kind: SPECIAL_KIND[String(o.match)], from: '', to: '', ...resultOf(o.result) })
    } else if (m.type === 'regex' && typeof o.pattern === 'string') {
      rows.push({ kind: 'regex', from: o.pattern, to: '', ...resultOf(o.result) })
    }
  }
  return rows
}

// the special values a row can say, by Grafana's `match`
const SPECIAL_KIND: Record<string, 'null' | 'nan' | 'nullnan' | 'true' | 'false' | 'empty'> = { null: 'null', nan: 'nan', 'null+nan': 'nullnan', true: 'true', false: 'false', empty: 'empty' }
const SPECIAL_MATCH = { null: 'null', nan: 'nan', nullnan: 'null+nan', true: 'true', false: 'false', empty: 'empty' } as const
const SPECIAL_KINDS = ['null', 'nan', 'nullnan', 'true', 'false', 'empty'] as const

// the row kind a stored mapping is edited as, or undefined when the table keeps it as it is
const rowKindOf = (raw: unknown): MappingRow['kind'] | undefined => {
  const m = raw as Mapping
  if (m.type === 'value' || m.type === 'range') return m.type
  if (m.type === 'special') return SPECIAL_KIND[String(m.options?.match)]
  if (m.type === 'regex' && typeof m.options?.pattern === 'string') return 'regex'
  return undefined
}
/** The mappings written from the rows, after the ones the table does not edit. */
export function mappingsOf(original: unknown[] | undefined, rows: MappingRow[]): unknown[] {
  const result = (r: MappingRow) => ({ ...(r.text ? { text: r.text } : {}), ...(r.color ? { color: r.color } : {}) })
  const values = rows.filter((r) => r.kind === 'value')
  const valueMapping = () => ({ type: 'value', options: Object.fromEntries(values.map((r, i) => [r.from.trim(), { ...result(r), index: i }])) })
  // one queue for each kind but value (which is one mapping holding every value row), in the order the rows stand
  const queue: Record<string, unknown[]> = {
    range: rows.filter((r) => r.kind === 'range').map((r) => ({ type: 'range', options: { from: numberOf(r.from) ?? null, to: numberOf(r.to) ?? null, result: result(r) } })),
    regex: rows.filter((r) => r.kind === 'regex').map((r) => ({ type: 'regex', options: { pattern: r.from, result: result(r) } })),
    null: [], nan: [], nullnan: [], true: [], false: [], empty: [],
  }
  for (const k of SPECIAL_KINDS) queue[k] = rows.filter((r) => r.kind === k).map((r) => ({ type: 'special', options: { match: SPECIAL_MATCH[k], result: result(r) } }))
  // the first match wins on a draw, so each written mapping takes the place of the one it came from; the rows that are new go last
  const out: unknown[] = []
  let valueDone = false
  for (const m of original ?? []) {
    const kind = rowKindOf(m)
    if (!kind) out.push(m)
    else if (kind === 'value') {
      if (!valueDone && values.length > 0) out.push(valueMapping())
      valueDone = true
    } else {
      const next = queue[kind].shift()
      if (next) out.push(next)
    }
  }
  if (!valueDone && values.length > 0) out.push(valueMapping())
  return [...out, ...queue.range, ...queue.regex, ...queue.null, ...queue.nan, ...queue.nullnan, ...queue.true, ...queue.false, ...queue.empty]
}

// One transformation of a panel as the form holds it: its options as JSON text (as `PanelForm.options` is), so text that is
// not JSON is a problem of the form and Apply is held back
export interface TransformRow {
  id: string
  options: string
  disabled: boolean
  ext?: Ext
}

const transformRow = (t: Transform): TransformRow => ({ id: t.id, options: JSON.stringify(t.options ?? {}, null, 2), disabled: !!t.disabled, ext: t.ext })

export interface PanelForm {
  title: string
  description: string
  kind: string
  queries: Query[]
  unit: string
  min: string
  max: string
  decimals: string
  noValue: string
  // Grafana's colour modes: thresholds, palette-classic, fixed (with a theme token); another stays as it came
  colorMode: string
  colorToken: string
  thresholds: boolean
  thresholdsMode: string
  steps: ThresholdRow[]
  mappings: MappingRow[]
  // an import wrote "format lines" into this panel (ext kubeast.filled): the line wrap switch turns it off with it
  formattingWritten?: boolean
  // a text panel's Markdown and mode; every other kind's options as JSON
  textMode: string
  textContent: string
  // a text panel in code mode: the language its words are coloured as (options.code.language); empty is plain text
  textLanguage: string
  options: string
  // a Grafana time series' and table's draw settings, which the panel keeps in ext (fieldConfig.defaults.custom)
  custom: Record<string, unknown>
  // the ext keys that Kubeast adds to a panel's options and the option table writes (EXT_OPTION_KEYS: the tooltip and annotation settings, the description as subtitle), by key
  extra: Record<string, unknown>
  // the panel drawn with no background and no border (Grafana's top-level `transparent`, kept in ext)
  transparent: boolean
  // the panel takes the rows its content needs once drawn, not the height saved (ext autoHeight, off by default)
  autoHeight: boolean
  // the panel left out of the dashboard's ad hoc filters for everyone (ext adhoc.exclude)
  adhocExclude: boolean
  // a click on a table row, a pie slice or a bar sets this variable to the value of this column, label or name (ext kubeast.rowSelect)
  rowColumn: string
  rowVariable: string
  // the panel's own time (query options): a relative time such as 1h or now-6h replaces the dashboard's start, a time shift such as 1d moves the range back (ext timeFrom, timeShift)
  timeFrom: string
  timeShift: string
  // the points a range read of this panel asks of a series, as typed (ext maxDataPoints, held to twice the width and 11,000 when read)
  maxDataPoints: string
  // the series-specific settings (overrides), one row each
  overrides: OverrideRow[]
  // the field's name shown in place of the series name (fieldConfig displayName; ${__field.labels.x} stays as written)
  displayName: string
  // the panel's data links (fieldConfig links): they show in the value menu of a row, a point or a tile
  links: LinkRow[]
  // the transformations, in order
  transforms: TransformRow[]
}

export interface LinkRow {
  title: string
  url: string
  newTab: boolean
  oneClick: boolean
}

const linkRows = (links: Link[] | undefined): LinkRow[] => (links ?? []).map((l) => ({ title: l.title ?? '', url: l.url, newTab: l.newTab === true, oneClick: l.oneClick === true }))

/** A link's address is one the value menu can show: an http(s) address or a path of this console, each with the row's ${__value…} names allowed. */
export const linkAddressOk = (url: string): boolean => {
  // the same test the value menu runs, on an address with a sample row's values written in
  const sample: LinkRowValues = { valueText: 'x', valueRaw: '1', valueNumeric: '1', fieldName: 'x', labels: new Proxy({}, { get: () => 'x' }) as Record<string, string>, seriesName: 'x', valueTime: '1', displayName: 'x', fields: new Proxy({}, { get: (_, k) => (k === 'find' ? () => ({ name: 'x', text: 'x' }) : { name: 'x', text: 'x' }) }) as unknown as LinkRowValues['fields'] }
  // the dashboard's own names are written at the click: a sample of their shape stands in
  const written = expandLink(url.trim(), sample).replace(/\$\{__url_time_range\}/g, 'from=1&to=2').replace(/\$\{__all_variables\}/g, 'var-x=1').replace(/\$\{__[^}]*\}/g, 'x')
  return linkTarget(written, 'cluster') !== null
}

/** The decimals a field can show: a whole number from 0 to 15. */
export const DECIMALS_MAX = 15

const rowSelectOf = (p: Panel): { column: string; variable: string } => {
  const raw = (p.ext?.[ROW_SELECT_KEY] ?? {}) as { column?: unknown; variable?: unknown }
  return { column: typeof raw.column === 'string' ? raw.column : '', variable: typeof raw.variable === 'string' ? raw.variable : '' }
}

export function panelForm(p: Panel): PanelForm {
  const f: FieldConfig = p.fieldDefaults ?? {}
  const o = (p.options ?? {}) as Record<string, unknown>
  const num = (n: number | null | undefined) => (n === undefined || n === null ? '' : String(n))
  // a panel without thresholds starts the form on Grafana's default pair: green, then red from 80
  const steps: ThresholdStep[] = f.thresholds?.steps ?? [{ color: 'state-ok' }, { value: 80, color: 'state-crit' }]
  return {
    formattingWritten: (Array.isArray(p.ext?.['kubeast.filled']) && (p.ext['kubeast.filled'] as { path?: unknown }[]).some((l) => l.path === '/options/prettifyLogMessage')) || undefined,
    title: p.title ?? '',
    description: p.description ?? '',
    kind: p.kind,
    queries: copyOf(p.queries ?? []),
    unit: f.unit ?? '',
    min: num(f.min),
    max: num(f.max),
    decimals: num(f.decimals),
    noValue: f.noValue ?? '',
    colorMode: f.color?.mode ?? '',
    colorToken: f.color?.token ?? '',
    thresholds: !!f.thresholds,
    thresholdsMode: f.thresholds?.mode ?? 'absolute',
    steps: steps.map((s, i) => ({ value: i === 0 ? '' : num(s.value), color: s.color })),
    mappings: mappingRows(f.mappings),
    textMode: typeof o.mode === 'string' ? o.mode : 'markdown',
    textContent: typeof o.content === 'string' ? o.content : '',
    textLanguage: typeof (o.code as { language?: unknown } | undefined)?.language === 'string' ? (o.code as { language: string }).language : '',
    options: p.options && Object.keys(p.options).length > 0 ? JSON.stringify(p.options, null, 2) : '',
    custom: copyOf((p.ext?.[CUSTOM_KEY] ?? {}) as Record<string, unknown>),
    extra: copyOf(Object.fromEntries(EXT_OPTION_KEYS.filter((k) => p.ext?.[k] !== undefined).map((k) => [k, p.ext?.[k]]))),
    transparent: p.ext?.transparent === true,
    autoHeight: p.ext?.[AUTO_HEIGHT_KEY] === true,
    adhocExclude: adhocExcluded(p),
    rowColumn: rowSelectOf(p).column,
    rowVariable: rowSelectOf(p).variable,
    timeFrom: typeof p.ext?.timeFrom === 'string' ? p.ext.timeFrom : '',
    timeShift: typeof p.ext?.timeShift === 'string' ? p.ext.timeShift : '',
    maxDataPoints: typeof p.ext?.maxDataPoints === 'number' ? String(p.ext.maxDataPoints) : '',
    overrides: overrideRows(p.overrides),
    displayName: f.displayName ?? '',
    links: linkRows(f.links),
    transforms: (p.transforms ?? []).map(transformRow),
  }
}

/** The transformations a form's rows stand for: a row whose text is still the saved options keeps the saved object (its keys in their order). */
function transformsOf(original: Transform[] | undefined, rows: TransformRow[]): Transform[] {
  return rows.map((r, i) => {
    const was = original?.[i]
    const out: Transform = { id: r.id }
    if (was && was.id === r.id && transformRow(was).options === r.options) {
      if (was.options !== undefined) out.options = was.options
    } else out.options = JSON.parse(r.options) as unknown
    if (r.disabled) out.disabled = true
    if (r.ext && Object.keys(r.ext).length > 0) out.ext = r.ext
    return out
  })
}

/**
 * A query moved to another store: the query as it is then (its source name and, off Prometheus, its exemplars are
 * cleared; its text stays), and what the move left behind for the person to look at.
 */
export function moveToStore(q: Query, store: string): { query: Query; kept: boolean; dropped: ('source' | 'exemplar')[] } {
  const same = store === (q.store || 'prometheus')
  const dropped: ('source' | 'exemplar')[] = []
  if (!same && q.source) dropped.push('source')
  if (!same && q.exemplar && store !== 'prometheus') dropped.push('exemplar')
  const query: Query = { ...q, store, source: undefined, ...(store === 'prometheus' ? {} : { exemplar: undefined }) }
  return { query, kept: !same && (q.expr ?? '').trim() !== '', dropped }
}

/** A panel's relative time as the panel reads it (panelTime): a span (1h, 2d), a time written from now (now-6h, now/d) or a span with a rounding (5d/d, which is now-5d/d). */
export function relativeTimeOk(text: string): boolean {
  const t = text.trim()
  return parseSpan(t) !== null || parseTime(t.startsWith('now') ? t : `now-${t}`, Date.now(), false, '') !== null
}

/** What is wrong in a list of mapping rows (a panel's, or an override's by its `prefix`). A row the saved list holds as it is, wherever it now stands (removing a row above it moves its place), is not judged. */
function mappingProblems(rows: MappingRow[], saved: MappingRow[] | undefined, prefix: string): FieldProblem[] {
  const out: FieldProblem[] = []
  const keyCount = new Map<string, number>()
  for (const m of rows) if (m.kind === 'value') keyCount.set(m.from.trim(), (keyCount.get(m.from.trim()) ?? 0) + 1)
  const savedRows = new Set((saved ?? []).map((r) => JSON.stringify(r)))
  rows.forEach((m, i) => {
    if (savedRows.has(JSON.stringify(m))) return
    if (m.kind === 'value') {
      // a value is a number or a word, as Grafana keeps it; it names one row, and two rows of one key would write one
      const key = m.from.trim()
      if (key === '') out.push({ field: `${prefix}.${i}.from`, code: 'required' })
      else if ((keyCount.get(key) ?? 0) > 1) out.push({ field: `${prefix}.${i}.from`, code: 'taken' })
    } else if (m.kind === 'regex') {
      if (m.from === '') out.push({ field: `${prefix}.${i}.from`, code: 'required' })
      else {
        // read as the mapping itself reads it: one it cannot read would match nothing
        if (stringToJsRegex(m.from) === null) out.push({ field: `${prefix}.${i}.from`, code: 'regexp' })
      }
    } else if (m.kind === 'range') {
      const from = numberOf(m.from)
      const to = numberOf(m.to)
      if (from === null) out.push({ field: `${prefix}.${i}.from`, code: 'number' })
      if (to === null) out.push({ field: `${prefix}.${i}.to`, code: 'number' })
      if (from === undefined && to === undefined) out.push({ field: `${prefix}.${i}.from`, code: 'required' })
      else if (typeof from === 'number' && typeof to === 'number' && from > to) out.push({ field: `${prefix}.${i}.to`, code: 'order' })
    }
  })
  return out
}

/** What is wrong in the form. A mapping row the person has not touched (the same as the saved panel's row) is not judged: an imported file may hold what the table cannot say, and it is written back as it was. */
export function panelFormProblems(f: PanelForm, saved?: PanelForm): FieldProblem[] {
  const out: FieldProblem[] = []
  const refs = new Set<string>()
  f.queries.forEach((q, i) => {
    if (!q.refId.trim()) out.push({ field: `queries.${i}.refId`, code: 'required' })
    else if (refs.has(q.refId)) out.push({ field: `queries.${i}.refId`, code: 'taken' })
    refs.add(q.refId)
    if (f.kind !== 'unsupported' && !q.hide && q.store && !(q.expr ?? '').trim()) out.push({ field: `queries.${i}.expr`, code: 'required' })
  })
  for (const key of ['min', 'max'] as const) if (numberOf(f[key]) === null) out.push({ field: key, code: 'number' })
  const decimals = numberOf(f.decimals)
  if (decimals === null || (decimals !== undefined && (!Number.isInteger(decimals) || decimals < 0))) out.push({ field: 'decimals', code: 'whole' })
  else if (decimals !== undefined && decimals > DECIMALS_MAX) out.push({ field: 'decimals', code: 'decimalsMax' })
  const lo = numberOf(f.min)
  const hi = numberOf(f.max)
  if (typeof lo === 'number' && typeof hi === 'number' && lo > hi) out.push({ field: 'max', code: 'minMax' })
  f.links.forEach((l, i) => {
    if (!l.url.trim()) out.push({ field: `links.${i}.url`, code: 'required' })
    else if (!linkAddressOk(l.url)) out.push({ field: `links.${i}.url`, code: 'url' })
  })
  if (f.thresholds) {
    let last: number | undefined
    f.steps.forEach((s, i) => {
      if (i === 0) return
      const v = numberOf(s.value)
      if (v === undefined || v === null) out.push({ field: `steps.${i}.value`, code: v === undefined ? 'required' : 'number' })
      else {
        if (last !== undefined && v < last) out.push({ field: `steps.${i}.value`, code: 'order' })
        last = v
      }
    })
  }
  out.push(...overrideProblems(f.overrides))
  // a time the panel cannot read would be drawn as the dashboard's own, so the person would see no sign of it
  // a value the panel already holds is not judged (an imported file may write what panelTime reads or leaves, such as 1w/w); one typed now must be read
  if (f.timeFrom.trim() && f.timeFrom.trim() !== saved?.timeFrom.trim() && !relativeTimeOk(f.timeFrom)) out.push({ field: 'timeFrom', code: 'span' })
  if (f.timeShift.trim() && f.timeShift.trim() !== saved?.timeShift.trim() && parseSpan(f.timeShift.trim()) === null) out.push({ field: 'timeShift', code: 'span' })
  out.push(...mappingProblems(f.mappings, saved?.mappings, 'mappings'))
  // only a table has the column for an override's mappings; a row is judged against the saved row it was made from (the same `base`), not the one at its number
  if (f.kind === 'table') f.overrides.forEach((o, i) => out.push(...mappingProblems(o.mappings, saved?.overrides.find((s) => s.base !== undefined && s.base === o.base)?.mappings, `overrides.${i}.mappings`)))
  if (f.kind !== 'text' && f.options.trim()) {
    try {
      const o = JSON.parse(f.options)
      if (!o || typeof o !== 'object' || Array.isArray(o)) out.push({ field: 'options', code: 'json' })
    } catch {
      out.push({ field: 'options', code: 'json' })
    }
  }
  f.transforms.forEach((t, i) => {
    try {
      const o = JSON.parse(t.options)
      if (!o || typeof o !== 'object' || Array.isArray(o)) out.push({ field: `transforms.${i}.options`, code: 'json' })
      else if (t.id === 'reduce' && (saved?.transforms[i]?.id !== t.id || saved.transforms[i]?.options !== t.options)) {
        // a pattern the engine cannot read is taken for no pattern there, so the step would reduce other fields than the person means; a row not touched is not judged
        const fields = (o as { fields?: { options?: unknown; pattern?: unknown } }).fields
        const pattern = fields?.options ?? fields?.pattern
        if (typeof pattern === 'string' && pattern !== '' && stringToJsRegex(pattern) === null) out.push({ field: `transforms.${i}.options`, code: 'regexp' })
      }
    } catch {
      out.push({ field: `transforms.${i}.options`, code: 'json' })
    }
  })
  return out
}

/** The panel with the form written in; what the form has no field for stays. The form's problems must be none. */
export function applyPanelForm(p: Panel, f: PanelForm): Panel {
  if (JSON.stringify(panelForm(p)) === JSON.stringify(f)) return p
  const out: Panel = copyOf(p)
  out.kind = f.kind
  set(out, 'title', f.title)
  set(out, 'description', f.description)
  set(out, 'queries', f.queries.map((q) => {
    const next: Query = { ...q, refId: q.refId.trim() }
    for (const key of ['store', 'expr', 'legend', 'minStep'] as const) set(next, key, next[key])
    if (!next.instant) delete next.instant
    if (next.readAs !== 'auto') delete next.readAs
    if (!next.hide) delete next.hide
    // exemplars are a Prometheus query's option (the service refuses them on another store); one turned on stands for
    // the exemplar: false an import kept in ext, which is then not held twice
    if (!next.exemplar || (next.store && next.store !== 'prometheus')) delete next.exemplar
    else if (next.ext && 'exemplar' in next.ext) {
      const { exemplar: _kept, ...ext } = next.ext
      if (Object.keys(ext).length > 0) next.ext = ext
      else delete next.ext
    }
    return next
  }))
  const fd: FieldConfig = { ...(out.fieldDefaults ?? {}) }
  set(fd, 'unit', f.unit.trim())
  set(fd, 'min', numberOf(f.min) ?? undefined)
  set(fd, 'max', numberOf(f.max) ?? undefined)
  set(fd, 'decimals', numberOf(f.decimals) ?? undefined)
  set(fd, 'noValue', f.noValue)
  set(fd, 'displayName', f.displayName)
  if (JSON.stringify(f.links) !== JSON.stringify(linkRows(p.fieldDefaults?.links))) {
    const written = f.links.map((l): Link => ({ ...(l.title.trim() ? { title: l.title.trim() } : {}), url: l.url.trim(), ...(l.newTab ? { newTab: true } : {}), ...(l.oneClick ? { oneClick: true } : {}) }))
    if (written.length > 0) fd.links = written
    else delete fd.links
  }
  if (!f.colorMode) delete fd.color
  else fd.color = f.colorMode === 'fixed' ? { mode: 'fixed', token: f.colorToken || COLOR_TOKENS[0] } : { mode: f.colorMode }
  if (JSON.stringify(f.mappings) !== JSON.stringify(mappingRows(p.fieldDefaults?.mappings))) {
    const written = mappingsOf(p.fieldDefaults?.mappings, f.mappings)
    if (written.length > 0) fd.mappings = written
    else delete fd.mappings
  }
  if (!f.thresholds) delete fd.thresholds
  else fd.thresholds = { mode: f.thresholdsMode, steps: f.steps.map((s, i) => (i === 0 ? { color: s.color } : { value: Number(s.value), color: s.color })) }
  if (Object.keys(fd).length > 0) out.fieldDefaults = fd
  else delete out.fieldDefaults
  if (f.kind === 'text') {
    const text: Record<string, unknown> = { ...(out.options ?? {}), mode: f.textMode, content: f.textContent }
    // the code settings besides the language stay as they came
    const code: Record<string, unknown> = { ...((text.code && typeof text.code === 'object' ? text.code : {}) as Record<string, unknown>) }
    // the code settings are touched only when the language changed, so a panel saved as it was opened keeps an empty `code` as it was
    if (f.textLanguage !== panelForm(p).textLanguage) {
      if (f.textLanguage) code.language = f.textLanguage
      else delete code.language
      if (Object.keys(code).length > 0) text.code = code
      else delete text.code
    }
    out.options = text
  } else if (f.options.trim()) out.options = JSON.parse(f.options) as Record<string, unknown>
  else delete out.options
  if (JSON.stringify(f.custom) !== JSON.stringify(p.ext?.[CUSTOM_KEY] ?? {})) {
    const ext = { ...(out.ext ?? {}) }
    if (Object.keys(f.custom).length > 0) ext[CUSTOM_KEY] = f.custom
    else delete ext[CUSTOM_KEY]
    if (Object.keys(ext).length > 0) out.ext = ext
    else delete out.ext
  }
  const overrides = overridesOf(p.overrides, f.overrides)
  if (overrides) out.overrides = overrides
  else delete out.overrides
  if (JSON.stringify(f.transforms) !== JSON.stringify((p.transforms ?? []).map(transformRow))) {
    if (f.transforms.length > 0) out.transforms = transformsOf(p.transforms, f.transforms)
    else delete out.transforms
  }
  for (const key of EXT_OPTION_KEYS) {
    if (JSON.stringify(f.extra[key]) === JSON.stringify(p.ext?.[key])) continue
    const ext = { ...(out.ext ?? {}) }
    if (f.extra[key] !== undefined) ext[key] = f.extra[key]
    else delete ext[key]
    if (Object.keys(ext).length > 0) out.ext = ext
    else delete out.ext
  }
  if (f.transparent !== (p.ext?.transparent === true)) {
    const ext = { ...(out.ext ?? {}) }
    if (f.transparent) ext.transparent = true
    else delete ext.transparent
    if (Object.keys(ext).length > 0) out.ext = ext
    else delete out.ext
  }
  if (f.autoHeight !== (p.ext?.[AUTO_HEIGHT_KEY] === true)) {
    const ext = { ...(out.ext ?? {}) }
    if (f.autoHeight) ext[AUTO_HEIGHT_KEY] = true
    else delete ext[AUTO_HEIGHT_KEY]
    if (Object.keys(ext).length > 0) out.ext = ext
    else delete out.ext
  }
  if (f.adhocExclude !== adhocExcluded(p)) {
    const ext = { ...(out.ext ?? {}) }
    if (f.adhocExclude) ext[ADHOC_EXCLUDE_KEY] = true
    else delete ext[ADHOC_EXCLUDE_KEY]
    if (Object.keys(ext).length > 0) out.ext = ext
    else delete out.ext
  }
  for (const key of ['timeFrom', 'timeShift'] as const) {
    if (f[key].trim() === (typeof p.ext?.[key] === 'string' ? (p.ext[key] as string) : '')) continue
    const ext = { ...(out.ext ?? {}) }
    if (f[key].trim()) ext[key] = f[key].trim()
    else delete ext[key]
    if (Object.keys(ext).length > 0) out.ext = ext
    else delete out.ext
  }
  const savedPoints = typeof p.ext?.maxDataPoints === 'number' ? String(p.ext.maxDataPoints) : ''
  if (f.maxDataPoints.trim() !== savedPoints) {
    const ext = { ...(out.ext ?? {}) }
    const n = Math.round(Number(f.maxDataPoints))
    if (f.maxDataPoints.trim() !== '' && Number.isFinite(n) && n >= 1) ext.maxDataPoints = n
    else delete ext.maxDataPoints
    if (Object.keys(ext).length > 0) out.ext = ext
    else delete out.ext
  }
  const was = rowSelectOf(p)
  if (f.rowColumn.trim() !== was.column || f.rowVariable !== was.variable) {
    const ext = { ...(out.ext ?? {}) }
    if (f.rowColumn.trim() && f.rowVariable) ext[ROW_SELECT_KEY] = { column: f.rowColumn.trim(), variable: f.rowVariable }
    else delete ext[ROW_SELECT_KEY]
    if (Object.keys(ext).length > 0) out.ext = ext
    else delete out.ext
  }
  keepTurnedOff(p, out)
  return out
}

// What an import wrote (ext kubeast.filled) and the person turned back to the default is written as that default: left
// out, an export would hand Grafana its own default instead, and importing it again would write the value once more.
const CUSTOM_LINE = '/ext/fieldConfig.defaults.custom/'
function keepTurnedOff(was: Panel, out: Panel) {
  const lines = was.ext?.['kubeast.filled']
  if (!Array.isArray(lines)) return
  for (const line of lines as { path?: unknown; why?: unknown }[]) {
    if (line.why !== 'filled' || typeof line.path !== 'string') continue
    const home = line.path.startsWith('/options/') ? 'options' : line.path.startsWith(CUSTOM_LINE) ? 'custom' : null
    if (!home) continue
    const path = line.path.slice(home === 'options' ? '/options/'.length : CUSTOM_LINE.length).split('/')
    const def = OPTION_DEFS.find((d) => d.home === home && (d.kinds as string[]).includes(out.kind) && [...d.path, ...(d.fixedIn ? ['fixed'] : [])].join('/') === path.join('/'))
    const bag = (p: Panel) => (home === 'options' ? p.options : (p.ext?.['fieldConfig.defaults.custom'] as Record<string, unknown> | undefined))
    if (!def || def.fallback === '' || readAt(bag(was), path) === undefined || readAt(bag(out), path) !== undefined) continue
    if (home === 'options') out.options = writeAt(out.options, path, def.fallback)
    else out.ext = { ...out.ext, 'fieldConfig.defaults.custom': writeAt(bag(out), path, def.fallback) }
  }
}

// ---- a panel's place ----

export interface PlaceForm {
  section: number
  x: string
  y: string
  w: string
  h: string
}

export function placeProblems(f: PlaceForm): FieldProblem[] {
  const out: FieldProblem[] = []
  const n: Record<string, number | undefined | null> = {}
  for (const key of ['x', 'y', 'w', 'h'] as const) {
    const v = numberOf(f[key])
    n[key] = v
    if (v === undefined) out.push({ field: key, code: 'required' })
    else if (v === null || !Number.isInteger(v)) out.push({ field: key, code: 'whole' })
    else if (v < (key === 'w' || key === 'h' ? 1 : 0)) out.push({ field: key, code: 'range' })
  }
  if (out.length === 0 && (n.x as number) + (n.w as number) > GRID_COLUMNS) out.push({ field: 'w', code: 'gridWidth' })
  return out
}

// ---- variables ----

export interface VariableForm {
  name: string
  label: string
  kind: string
  hide: string
  store: string
  // the registered name of the store a query or group-by variable reads ('' = the default)
  source: string
  fn: string
  expr: string
  queryLabel: string
  regex: string
  sort: string
  refresh: string
  multi: boolean
  includeAll: boolean
  allValue: string
  // query and custom: the viewer may type a value the options do not list; the variable always keeps a value
  allowCustom: boolean
  required: boolean
  // custom and interval: the options as Grafana writes them, separated by commas ("a, b" or "text : value")
  options: string
  // interval: an auto option, the steps it aims for and its smallest interval
  auto: boolean
  autoCount: string
  autoMin: string
  // textbox: its first value; constant: its value; date: the day picked as YYYY-MM-DD (empty: today)
  value: string
  // date: how the day is written (YYYY MM DD ...) and the zone today is read in (empty: the browser's)
  dateFormat: string
  dateZone: string
}

/** The kinds the editor makes; switch and adhoc stay as imported. */
export const EDITED_VARIABLE_KINDS = ['query', 'custom', 'interval', 'textbox', 'constant', 'groupby', 'date', 'cluster'] as const

/** A label name a Group by variable may offer: what a query can write after by( ). */
export const GROUP_LABEL = /^[a-zA-Z_][a-zA-Z0-9_]{0,127}$/
// the most label names one press of "use these" puts into a Group by variable
export const GROUP_NAMES_MAX = 50
/** The label names read that a Group by variable may offer: names a query can write after by( ), not __name__, at most GROUP_NAMES_MAX. */
export const groupNamesOf = (items: string[]): string[] => items.filter((n) => GROUP_LABEL.test(n) && n !== '__name__').slice(0, GROUP_NAMES_MAX)
/** The Kubernetes groups a variable can offer the values of: the label kube-state-metrics and the kubelet write for each, picked in one press. */
export const KUBERNETES_GROUPS = ['namespace', 'pod', 'node', 'container', 'service', 'deployment'] as const
const GROUP_METRIC: Record<(typeof KUBERNETES_GROUPS)[number], { metric: string; parents: string[] }> = {
  namespace: { metric: 'kube_namespace_status_phase', parents: [] },
  pod: { metric: 'kube_pod_info', parents: ['namespace'] },
  node: { metric: 'kube_node_info', parents: [] },
  container: { metric: 'kube_pod_container_info', parents: ['namespace', 'pod'] },
  service: { metric: 'kube_service_info', parents: ['namespace'] },
  deployment: { metric: 'kube_deployment_spec_replicas', parents: ['namespace'] },
}

/**
 * What picking a Kubernetes group fills in: the label, the metric that has it and a matcher for each variable of the
 * group above it (a pod variable follows a namespace variable: kube_pod_info{namespace=~"$namespace"}) that the dashboard has.
 */
export function kubernetesGroupPick(group: (typeof KUBERNETES_GROUPS)[number], otherNames: string[]): { queryLabel: string; expr: string } {
  const { metric, parents } = GROUP_METRIC[group]
  const matchers = parents.filter((p) => otherNames.includes(p)).map((p) => `${p}=~"$${p}"`)
  return { queryLabel: group, expr: matchers.length > 0 ? `${metric}{${matchers.join(', ')}}` : metric }
}
export const VARIABLE_FUNCTIONS = ['label_values', 'label_names', 'metrics', 'query_result'] as const

/** Grafana's custom options: commas between them (a comma escaped as \,), "text : value" for a text of its own. */
export function readOptions(text: string): VariableOption[] {
  const out: VariableOption[] = []
  for (const m of text.matchAll(/(?:\\,|[^,])+/g)) {
    const part = m[0].replace(/\\,/g, ',').trim()
    if (!part) continue
    const pair = /^(.*?)\s:\s(.*)$/.exec(part)
    out.push(pair ? { text: pair[1].trim(), value: pair[2].trim() } : { text: part, value: part })
  }
  return out
}

export function writeOptions(options: VariableOption[]): string {
  const esc = (s: string) => s.replace(/,/g, '\\,')
  return options.map((o) => (o.text === o.value ? esc(o.value) : `${esc(o.text)} : ${esc(o.value)}`)).join(', ')
}

function currentValue(v: Variable): string {
  const ext = (v.ext ?? {}) as Record<string, unknown>
  if (typeof ext.query === 'string') return ext.query
  const c = v.current as { value?: unknown } | undefined
  const value = Array.isArray(c?.value) ? c?.value[0] : c?.value
  return value === undefined || value === null ? '' : String(value)
}

export function variableForm(v?: Variable): VariableForm {
  const ext = (v?.ext ?? {}) as Record<string, unknown>
  return {
    name: v?.name ?? '',
    label: v?.label ?? '',
    kind: v?.kind ?? 'query',
    hide: String(v?.hide ?? 0),
    store: v?.store ?? 'prometheus',
    source: v?.source ?? '',
    fn: v?.query?.fn ?? 'label_values',
    expr: v?.query?.expr ?? '',
    queryLabel: v?.query?.label ?? '',
    regex: v?.regex ?? '',
    sort: String(v?.sort ?? 0),
    refresh: v?.refresh ?? 'load',
    multi: !!v?.multi,
    includeAll: !!v?.includeAll,
    allValue: v?.allValue ?? '',
    allowCustom: ext.allowCustom === true,
    required: ext.required === true,
    options: v?.kind === 'interval' ? (v.options ?? []).filter((o) => o.value !== 'auto').map((o) => o.value).join(', ') : writeOptions(v?.options ?? []),
    auto: ext.auto === true,
    autoCount: typeof ext.auto_count === 'number' ? String(ext.auto_count) : '30',
    autoMin: typeof ext.auto_min === 'string' ? ext.auto_min : '10s',
    value: v ? currentValue(v) : '',
    dateFormat: typeof ext.format === 'string' ? ext.format : '',
    dateZone: typeof ext.timezone === 'string' ? ext.timezone : '',
  }
}

/** A variable name made of a label name: the label itself when it is one, with a dot or dash turned into an underscore. */
export function nameOfLabel(label: string): string {
  const s = label.replace(/[^A-Za-z0-9_]+/g, '_').replace(/^(\d)/, '_$1').slice(0, 64)
  return VARIABLE_NAME_PATTERN.test(s) ? s : ''
}

/**
 * What picking a label changes in the variable form: the label, the name made of it until the person has typed a name
 * of their own, and, for a new variable's first pick, the choices a dashboard's picker usually wants (several values, and All).
 */
export function labelPick(f: VariableForm, label: string, state: { isNew: boolean; nameTyped: boolean }): Partial<VariableForm> {
  const name = nameOfLabel(label)
  return { queryLabel: label, ...(state.nameTyped || !name ? {} : { name }), ...(state.isNew && !f.queryLabel ? { multi: true, includeAll: true } : {}) }
}

export function variableProblems(f: VariableForm, otherNames: string[]): FieldProblem[] {
  const out: FieldProblem[] = []
  if (!f.name) out.push({ field: 'name', code: 'required' })
  else if (!VARIABLE_NAME_PATTERN.test(f.name)) out.push({ field: 'name', code: 'name' })
  else if (otherNames.includes(f.name)) out.push({ field: 'name', code: 'taken' })
  if (f.kind === 'query' && f.fn === 'label_values' && !f.queryLabel.trim()) out.push({ field: 'queryLabel', code: 'required' })
  if (f.kind === 'query' && f.fn === 'query_result' && !f.expr.trim()) out.push({ field: 'expr', code: 'required' })
  if ((f.kind === 'custom' || f.kind === 'interval' || f.kind === 'groupby') && readOptions(f.options).length === 0 && !(f.kind === 'interval' && f.auto)) out.push({ field: 'options', code: 'required' })
  if (f.kind === 'groupby' && readOptions(f.options).some((o) => !GROUP_LABEL.test(o.value))) out.push({ field: 'options', code: 'name' })
  if (f.kind === 'interval' && f.auto) {
    const n = numberOf(f.autoCount)
    if (n === undefined || n === null || !Number.isInteger(n) || n < 1) out.push({ field: 'autoCount', code: 'whole' })
  }
  if (f.kind === 'date') {
    if (f.value && !isDay(f.value)) out.push({ field: 'value', code: 'day' })
    if (!validZone(f.dateZone.trim())) out.push({ field: 'dateZone', code: 'zone' })
  }
  return out
}

/** The variable with the form written in, its kind's fields only; what the form has no field for stays. */
export function applyVariableForm(v: Variable | undefined, f: VariableForm): Variable {
  if (v && JSON.stringify(variableForm(v)) === JSON.stringify(f)) return v
  const out: Variable = v ? copyOf(v) : { name: f.name, kind: f.kind }
  out.name = f.name
  set(out, 'label', f.label)
  const hide = Number(f.hide)
  if (hide) out.hide = hide
  else delete out.hide
  // a kind the editor does not make (switch, adhoc) keeps everything but its name, label and hide
  if (!(EDITED_VARIABLE_KINDS as readonly string[]).includes(f.kind)) return out
  out.kind = f.kind
  // the value another kind saved is no cluster, and the server would refuse a shared save that keeps it
  if (f.kind === 'cluster' && v?.kind !== 'cluster') delete out.current
  const ext = { ...((out.ext ?? {}) as Record<string, unknown>) }
  const choices = f.kind === 'query' || f.kind === 'custom'
  for (const key of ['store', 'source', 'query', 'regex', 'sort', 'refresh', 'options', 'multi', 'includeAll', 'allValue'] as const) delete out[key]
  if (f.kind === 'query' || f.kind === 'groupby') set(out, 'source', f.source)
  if (f.kind === 'query') {
    out.store = f.store || 'prometheus'
    out.query = { fn: f.fn }
    set(out.query, 'expr', f.expr)
    set(out.query, 'label', f.queryLabel.trim())
    set(out, 'regex', f.regex)
    if (Number(f.sort)) out.sort = Number(f.sort)
    out.refresh = (f.refresh as Variable['refresh']) || 'load'
  }
  if (f.kind === 'custom') out.options = readOptions(f.options)
  if (f.kind === 'groupby') {
    // the label names a person may group by; the picker takes several and the query reads them as a comma list (by($name))
    out.options = readOptions(f.options).map((o) => ({ text: o.value, value: o.value }))
    out.multi = true
  }
  if (f.kind === 'interval') {
    out.options = readOptions(f.options).map((o) => ({ text: o.value, value: o.value }))
    if (f.auto) Object.assign(ext, { auto: true, auto_count: Number(f.autoCount), auto_min: f.autoMin.trim() || '10s' })
    else for (const key of ['auto', 'auto_count', 'auto_min']) delete ext[key]
  }
  if (f.kind === 'cluster' && f.multi) out.multi = true
  for (const key of ['allowCustom', 'required']) delete ext[key]
  if (choices) {
    if (f.allowCustom) ext.allowCustom = true
    if (f.required) ext.required = true
    if (f.multi) out.multi = true
    if (f.includeAll) {
      out.includeAll = true
      set(out, 'allValue', f.allValue)
    }
  }
  if (f.kind === 'textbox' || f.kind === 'constant') {
    ext.query = f.value
    out.current = { text: f.value, value: f.value }
  }
  if (f.kind === 'date') {
    set(ext as Record<string, unknown>, 'format', f.dateFormat.trim())
    set(ext as Record<string, unknown>, 'timezone', f.dateZone.trim())
    delete ext.query
    if (f.value) out.current = { text: f.value, value: f.value }
    else delete out.current
  } else if (v?.kind === 'date') for (const key of ['format', 'timezone']) delete ext[key]
  if (Object.keys(ext).length > 0) out.ext = ext
  else delete out.ext
  return out
}

/** The variables with one moved up (-1) or down (+1); the order is the order they are worked out in. */
export function moveVariable(vars: Variable[], index: number, by: -1 | 1): Variable[] {
  const to = index + by
  if (to < 0 || to >= vars.length) return vars
  const out = [...vars]
  const [v] = out.splice(index, 1)
  out.splice(to, 0, v)
  return out
}

// ---- the dashboard's own settings ----

export interface SettingsForm {
  title: string
  name: string
  description: string
  tags: string
  folder: string
  cluster: string
  visibility: Visibility
  // "owner" = view only for others; not part of the document
  editAccess: EditAccess
  // the teams of visibility team (kept when the choice moves away and back)
  teams: TeamRef[]
  timeFrom: string
  timeTo: string
  refresh: string
  timezone: string
  // saturday, sunday, monday; '' is the default (sunday)
  weekStart: string
  // the month a fiscal year starts, as the select's value: '0' January … '11' December
  fiscalYear: string
  nowDelay: string
  hideTimePicker: boolean
  cursorSync: string
  // the dashboard is locked against changes (ext.editable false)
  locked: boolean
  // the annotations (ext kubeast.annotations): rollouts, events none|warning|all, a namespace, and PromQL one to a line
  annRollouts: boolean
  annEvents: 'none' | 'warning' | 'all'
  annNamespace: string
  annQueries: string
  // the layers that start switched off (hidden: layer names), in the order the layers are offered
  annHidden: string[]
  // the annotations kept from Grafana (spec.annotations); absent when the dashboard holds none and none was added
  grafana?: Annotation[]
}

export function settingsForm(d: Dashboard, visibility: Visibility, teams: TeamRef[] = [], editAccess: EditAccess = 'inherit'): SettingsForm {
  return {
    title: d.metadata.title,
    name: d.metadata.name,
    description: d.metadata.description ?? '',
    tags: (d.metadata.tags ?? []).join(', '),
    folder: d.metadata.folder ?? '',
    cluster: d.metadata.scope.cluster || '*',
    visibility,
    editAccess,
    teams,
    timeFrom: d.spec.time.from,
    timeTo: d.spec.time.to,
    refresh: d.spec.refresh ?? '',
    timezone: d.spec.timezone ?? '',
    weekStart: d.spec.weekStart ?? '',
    fiscalYear: String(d.spec.fiscalYearStartMonth ?? 0),
    nowDelay: d.spec.nowDelay ?? '',
    hideTimePicker: d.spec.hideTimePicker ?? false,
    cursorSync: d.spec.cursorSync ?? '',
    locked: lockedOf(d),
    ...annotationForm(d),
    ...(d.spec.annotations?.length ? { grafana: d.spec.annotations } : {}),
  }
}

function annotationForm(d: Dashboard): Pick<SettingsForm, 'annRollouts' | 'annEvents' | 'annNamespace' | 'annQueries' | 'annHidden'> {
  const raw = (d.spec.ext?.[ANNOTATIONS_KEY] ?? {}) as { rollouts?: unknown; events?: unknown; namespace?: unknown; queries?: unknown; hidden?: unknown }
  return {
    annHidden: ANNOTATION_LAYERS.filter((k) => Array.isArray(raw.hidden) && raw.hidden.includes(k)),
    annRollouts: raw.rollouts === true,
    annEvents: raw.events === 'all' || raw.events === 'warning' ? raw.events : 'none',
    annNamespace: typeof raw.namespace === 'string' ? raw.namespace : '',
    annQueries: Array.isArray(raw.queries) ? raw.queries.filter((q): q is string => typeof q === 'string').join('\n') : '',
  }
}

const queryLines = (text: string): string[] => text.split('\n').map((l) => l.trim()).filter(Boolean)

const chars = (s: string) => [...s].length
const UNIT_SECONDS: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 }

/** `saved`: the range as the dashboard holds it, which is not judged while it stands as it is. */
export function settingsProblems(f: SettingsForm, saved?: { from: string; to: string }): FieldProblem[] {
  const out: FieldProblem[] = []
  if (!f.title.trim()) out.push({ field: 'title', code: 'required' })
  else if (chars(f.title) > 100) out.push({ field: 'title', code: 'tooLong' })
  if (!SLUG_PATTERN.test(f.name)) out.push({ field: 'name', code: f.name ? 'slug' : 'required' })
  if (chars(f.folder) > 100) out.push({ field: 'folder', code: 'tooLong' })
  if (f.visibility === 'team' && f.teams.length === 0) out.push({ field: 'teams', code: 'required' })
  if (!f.timeFrom.trim()) out.push({ field: 'timeFrom', code: 'required' })
  if (!f.timeTo.trim()) out.push({ field: 'timeTo', code: 'required' })
  if (f.timeFrom !== saved?.from && isSkippedTime(f.timeFrom, f.timezone)) out.push({ field: 'timeFrom', code: 'skipped' })
  if (f.timeTo !== saved?.to && isSkippedTime(f.timeTo, f.timezone)) out.push({ field: 'timeTo', code: 'skipped' })
  if (f.annNamespace.trim() && !/^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/.test(f.annNamespace.trim())) out.push({ field: 'annNamespace', code: 'slug' })
  const lines = queryLines(f.annQueries)
  if (lines.length > QUERIES_MAX) out.push({ field: 'annQueries', code: 'tooMany' })
  else if (lines.some((l) => l.includes('$'))) out.push({ field: 'annQueries', code: 'variable' })
  else if (lines.some((l) => [...l].length > 500)) out.push({ field: 'annQueries', code: 'tooLong' })
  // the service's rule: auto (the view takes the interval from the range) or a duration of at least 10 s
  if (f.refresh && f.refresh !== 'auto') {
    const m = /^(\d+)(s|m|h|d)$/.exec(f.refresh)
    if (!m || Number(m[1]) * UNIT_SECONDS[m[2]] < MIN_REFRESH_SECONDS) out.push({ field: 'refresh', code: 'refresh' })
  }
  // the service's rule: a duration of at most 1 h
  if (f.nowDelay.trim()) {
    const m = /^(\d+)(s|m|h|d)$/.exec(f.nowDelay.trim())
    if (!m || Number(m[1]) * UNIT_SECONDS[m[2]] > 3600) out.push({ field: 'nowDelay', code: 'nowDelay' })
  }
  if (f.grafana?.some((a) => !a.name.trim())) out.push({ field: 'grafana', code: 'required' })
  return out
}

export function applySettings(d: Dashboard, f: SettingsForm): Dashboard {
  const out = copyOf(d)
  const m = out.metadata
  m.title = f.title.trim()
  m.name = f.name
  set(m, 'description', f.description)
  set(m, 'tags', f.tags.split(',').map((t) => t.trim()).filter(Boolean))
  set(m, 'folder', f.folder.trim())
  m.scope = { ...m.scope, cluster: f.cluster || '*' }
  out.spec.time = { from: f.timeFrom.trim(), to: f.timeTo.trim() }
  set(out.spec, 'refresh', f.refresh)
  set(out.spec, 'timezone', f.timezone.trim())
  set(out.spec, 'weekStart', f.weekStart as Dashboard['spec']['weekStart'])
  const fiscal = Number(f.fiscalYear)
  if (fiscal > 0 && fiscal <= 11) out.spec.fiscalYearStartMonth = fiscal
  else delete out.spec.fiscalYearStartMonth
  set(out.spec, 'nowDelay', f.nowDelay.trim())
  if (f.hideTimePicker) out.spec.hideTimePicker = true
  else delete out.spec.hideTimePicker
  set(out.spec, 'cursorSync', f.cursorSync as Dashboard['spec']['cursorSync'])
  if (f.grafana && f.grafana.length > 0) out.spec.annotations = f.grafana
  else if (f.grafana) delete out.spec.annotations
  const queries = queryLines(f.annQueries)
  const ext = { ...(out.spec.ext ?? {}) }
  // the keys the form does not hold (the layers' `enable` and `hide`, and any other) stay as they were
  const was = ext[ANNOTATIONS_KEY]
  const { rollouts: _r, events: _e, namespace: _n, queries: _q, hidden: _h, ...kept } = was && typeof was === 'object' && !Array.isArray(was) ? (was as Record<string, unknown>) : ({} as Record<string, unknown>)
  // a name in the list the form does not know (a layer a later version adds) stays in it
  const unknownHidden = Array.isArray(_h) ? _h.filter((k) => !ANNOTATION_LAYERS.includes(k as never)) : []
  const hidden = [...ANNOTATION_LAYERS.filter((k) => f.annHidden.includes(k)), ...unknownHidden]
  const annotations = {
    ...(hidden.length > 0 ? { hidden } : {}),
    ...(f.annRollouts ? { rollouts: true } : {}),
    ...(f.annEvents !== 'none' ? { events: f.annEvents } : {}),
    ...(f.annNamespace.trim() && (f.annRollouts || f.annEvents !== 'none' || queries.length > 0) ? { namespace: f.annNamespace.trim() } : {}),
    ...(queries.length > 0 ? { queries } : {}),
    ...kept,
  }
  if (Object.keys(annotations).length > 0) ext[ANNOTATIONS_KEY] = annotations
  else delete ext[ANNOTATIONS_KEY]
  if (f.locked !== lockedOf(d)) ext.editable = !f.locked
  if (Object.keys(ext).length > 0) out.spec.ext = ext
  else delete out.spec.ext
  return out
}

/** A dashboard's name made from its title: lower-case letters, digits and dashes (accents dropped), at most 63. */
export function slugOf(title: string): string {
  const s = title.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63).replace(/-+$/, '')
  return s || 'dashboard'
}

/** A new dashboard: no panels yet, the last six hours, the cluster given or the one its viewer picks. */
export function blankDashboard(cluster = '*'): Dashboard {
  return {
    apiVersion: API_VERSION,
    kind: 'Dashboard',
    metadata: { name: '', title: '', scope: { cluster } },
    spec: { time: { from: 'now-6h', to: 'now' }, panels: {}, layout: { items: [] } },
  }
}

/** A panel key the model takes: letters, digits, dot, dash or underscore. */
export function isPanelKey(key: string): boolean {
  return PANEL_NAME_PATTERN.test(key)
}

/** The document with the variables a tab wrote and, after a rename, the parts that read them. */
export function renamedDoc(d: Dashboard, variables: Variable[], parts?: Partial<Pick<Dashboard['spec'], 'panels' | 'layout' | 'links' | 'annotations'>>): Dashboard {
  const spec: Dashboard['spec'] = { ...d.spec, variables, ...(parts ?? {}) }
  if (parts && !parts.links) delete spec.links
  if (parts && !parts.annotations) delete spec.annotations
  if (variables.length === 0) delete spec.variables
  return { ...d, spec }
}

/** The settings form after a rename: it holds the annotations too, and the next setting would write the old name back. */
export const renamedForm = (form: SettingsForm, annotations: Dashboard['spec']['annotations']): SettingsForm =>
  annotations && form.grafana ? { ...form, grafana: annotations } : form
