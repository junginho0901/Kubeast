// The table panel's rows: one a series, a column for each label any series has (the metric name first), then its
// value — the last of the series, a column per query when the panel has several ("Value #A", as Grafana names them).

import type { Link, Panel } from '../model'
import type { Frame } from '../queries'
import { displayValue, mapValue, reduce, thresholdToken, tokenOfGrafanaColor } from '../format'
import { CUSTOM_KEY } from '../edit/panel/optionTable'
import { fieldFor, matches, optionsOf, rangeOf } from './common'
import { fieldName, isNumber, noPoints, pointValues, rowCount, type Field, type FieldSettings, type FieldType, type Table } from '../transforms/types'
import { formatTime } from '../zoneTime'
import { ROW_SELECT_KEY, selectConfigOf, type LabelChip, type LinkRow } from './dataLinks'
import type { ValueItems } from './valueItems'

const DEFAULT_PAGE_SIZE = 10

export type CellType = 'auto' | 'color-text' | 'color-background' | 'gauge'

export interface TableOptions {
  showHeader: boolean
  footer: { show: boolean; calc: string }
  cell: CellType
  filterable: boolean
  // rows to a page; 0 shows them all
  pageSize: number
}

/** The table's options as Grafana writes them (options and the draw settings in ext), each with the value the drawing takes when nothing is written. */
export function tableOptionsOf(panel: Panel): TableOptions {
  const o = optionsOf(panel)
  const footer = (o.footer ?? {}) as { show?: boolean; reducer?: unknown }
  const custom = ((panel.ext ?? {})[CUSTOM_KEY] ?? {}) as { cellOptions?: { type?: string }; filterable?: boolean }
  const reducer = Array.isArray(footer.reducer) && typeof footer.reducer[0] === 'string' ? footer.reducer[0] : 'sum'
  const type = custom.cellOptions?.type
  // Grafana's switch (footer.enablePagination) pages by a default size when no pageSize is written
  const paged = (footer as { enablePagination?: unknown }).enablePagination === true || o.enablePagination === true
  const size = typeof o.pageSize === 'number' && Number.isFinite(o.pageSize) && o.pageSize > 0 ? Math.floor(o.pageSize) : paged ? DEFAULT_PAGE_SIZE : 0
  return {
    showHeader: o.showHeader !== false,
    footer: { show: footer.show === true, calc: reducer },
    cell: type === 'color-text' || type === 'color-background' || type === 'gauge' ? type : 'auto',
    filterable: custom.filterable === true,
    pageSize: size,
  }
}

export type CellKind = CellType | 'json-view' | 'pill' | 'sparkline' | 'markdown' | 'data-links'

/** How a cell is drawn: its kind, a gauge's mode and value display, and whether a coloured background tints the whole row. */
export interface CellStyle {
  kind: CellKind
  mode: 'basic' | 'gradient' | 'lcd'
  valueDisplay: 'color' | 'text' | 'hidden'
  applyToRow: boolean
  // a sparkline cell without its value's text
  hideValue: boolean
  // the name of the column whose value in the row shows as the cell's tooltip
  tooltipField?: string
}

const CELL_KINDS: readonly string[] = ['auto', 'color-text', 'color-background', 'gauge', 'json-view', 'pill', 'sparkline', 'markdown', 'data-links']

/** A `custom.cellOptions` as Grafana writes it, with what is not written read as the plain cell. */
export function cellStyleOf(raw: unknown): CellStyle {
  const o = (raw ?? {}) as { type?: unknown; mode?: unknown; valueDisplayMode?: unknown; applyToRow?: unknown; hideValue?: unknown; tooltip?: { field?: unknown } }
  const tip = typeof o.tooltip?.field === 'string' && o.tooltip.field !== '' ? o.tooltip.field : undefined
  return {
    hideValue: o.hideValue === true,
    ...(tip ? { tooltipField: tip } : {}),
    kind: typeof o.type === 'string' && CELL_KINDS.includes(o.type) ? (o.type as CellKind) : 'auto',
    mode: o.mode === 'gradient' || o.mode === 'lcd' ? o.mode : 'basic',
    valueDisplay: o.valueDisplayMode === 'text' || o.valueDisplayMode === 'hidden' ? o.valueDisplayMode : 'color',
    applyToRow: o.applyToRow === true,
  }
}

/** The panel's footer: the calcs it shows (each a line), the columns it is limited to (none: every value column) and whether it counts the rows. */
export function footerSpecOf(panel: Panel): { calcs: string[]; fields: string[]; countRows: boolean } {
  const f = (optionsOf(panel).footer ?? {}) as { reducer?: unknown; fields?: unknown; countRows?: unknown }
  const calcs = Array.isArray(f.reducer) ? f.reducer.filter((x): x is string => typeof x === 'string' && x !== '') : []
  const fields = Array.isArray(f.fields) ? f.fields.filter((x): x is string => typeof x === 'string' && x !== '') : []
  return { calcs: calcs.length > 0 ? [...new Set(calcs)] : ['sum'], fields, countRows: f.countRows === true }
}

/** What the overrides matching a column set for it (a later override wins); nothing set stays undefined. */
export interface ColumnConfig {
  // the header's text (an override's displayName)
  title?: string
  style?: CellStyle
  wrap?: boolean
  width?: number
  minWidth?: number
  align?: 'auto' | 'left' | 'center' | 'right'
  hidden?: boolean
  // custom.inspect: the cell has a button that shows its whole value
  inspect?: boolean
  links?: Link[]
  mappings?: unknown[]
  // custom.footer.reducers: the calculations the footer writes under this column
  reducers?: string[]
  // custom.styleField: the column whose value in a row, a JSON object of CSS words, styles this column's cell
  styleField?: string
}

/** The points of a sparkline as an SVG path in a width by height box (no point when fewer than two numbers; a gap leaves the line). */
export function sparklinePath(values: (number | null)[], width: number, height: number): string {
  const nums = values.filter((v): v is number => v !== null && Number.isFinite(v))
  if (nums.length < 2) return ''
  const lo = Math.min(...nums)
  const hi = Math.max(...nums)
  const span = hi - lo || 1
  const step = width / (values.length - 1)
  let d = ''
  let pen = false
  values.forEach((v, i) => {
    if (v === null || !Number.isFinite(v)) { pen = false; return }
    const x = Math.round(i * step * 100) / 100
    const y = Math.round((height - 1 - ((v - lo) / span) * (height - 2)) * 100) / 100
    d += `${pen ? 'L' : 'M'}${x} ${y}`
    pen = true
  })
  return d
}

/** A cell's whole value for the inspect view: a JSON text pretty-printed, any other text as it is. */
export function inspectText(value: string): string {
  const t = value.trim()
  if (t.startsWith('{') || t.startsWith('[')) {
    try {
      return JSON.stringify(JSON.parse(t), null, 2)
    } catch {
      return value
    }
  }
  return value
}

function overrideLinks(raw: unknown): Link[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((l) => {
    const o = l as { title?: unknown; url?: unknown; targetBlank?: unknown; oneClick?: unknown } | null
    return o && typeof o.url === 'string' && o.url !== '' ? [{ url: o.url, ...(typeof o.title === 'string' ? { title: o.title } : {}), ...(o.targetBlank === true ? { newTab: true } : {}), ...(o.oneClick === true ? { oneClick: true } : {}) }] : []
  })
}

const words = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x !== '') : [])

const posNumber = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined)

/**
 * The per-column settings from the panel's overrides. Which overrides match a column is common.ts's matcher (name, regexp, names,
 * value, ref id); a type matcher is read from the column's own kind.
 */
export function columnConfigOf(panel: Panel, column: TableColumn, rows: TableRow[]): ColumnConfig | undefined {
  const overrides = panel.overrides ?? []
  if (overrides.length === 0) return undefined
  const frame: Frame = { refId: column.source?.refId ?? '', name: column.label, labels: column.source?.labels ?? {}, times: [], values: column.numeric ? rows.map((r) => r.numbers[column.key] ?? null) : [] }
  const cfg: ColumnConfig = {}
  let any = false
  for (const o of overrides) {
    // a type matcher is read from the column's own kind: the series matcher takes every field for a number
    const hit = o.matcher.kind === 'byType' ? o.matcher.value === (column.fieldType ?? (column.numeric ? 'number' : 'string')) : matches(o.matcher, frame, frame.name)
    if (!hit) continue
    for (const [key, v] of Object.entries(o.set ?? {})) {
      if (key === 'displayName' && typeof v === 'string' && v !== '') { cfg.title = v; any = true }
      else if (key === 'custom.cellOptions') {
        cfg.style = cellStyleOf(v)
        const w = (v as { wrapText?: unknown } | null)?.wrapText
        if (typeof w === 'boolean') cfg.wrap = w
        any = true
      } else if (key === 'custom.width' && posNumber(v)) { cfg.width = posNumber(v); any = true }
      else if (key === 'custom.minWidth' && posNumber(v)) { cfg.minWidth = posNumber(v); any = true }
      else if (key === 'custom.align' && (v === 'left' || v === 'center' || v === 'right' || v === 'auto')) { cfg.align = v; any = true }
      else if (key === 'custom.hidden' && typeof v === 'boolean') { cfg.hidden = v; any = true }
      else if (key === 'custom.inspect' && typeof v === 'boolean') { cfg.inspect = v; any = true }
      else if (key === 'links') { cfg.links = overrideLinks(v); any = true }
      else if (key === 'mappings' && Array.isArray(v)) { cfg.mappings = v; any = true }
      else if (key === 'custom.footer.reducers' && Array.isArray(v)) { cfg.reducers = words(v); any = true }
      else if (key === 'custom.styleField' && typeof v === 'string' && v !== '') { cfg.styleField = v; any = true }
    }
  }
  return any ? cfg : undefined
}

/** The label columns whose three-digit value is an HTTP status: drawn as a badge of its class (2xx, 3xx, 4xx, 5xx), colour and letters. */
export const STATUS_COLUMNS = new Set(['code', 'status_code', 'status', 'http_code', 'response_code'])

export function statusClass(value: string): { text: string; token: string } | null {
  if (!/^[1-5]\d\d$/.test(value)) return null
  const first = value[0]
  return { text: `${first}xx`, token: first === '5' ? 'state-crit' : first === '4' ? 'state-warn' : first === '1' || first === '3' ? 'state-info' : 'state-ok' }
}

export interface TableColumn {
  key: string
  label: string
  numeric: boolean
  // the type of the field the column shows (a transformed table's time, boolean and other fields are no number); none reads as number or string by `numeric`
  fieldType?: FieldType
  // a number column of a transformed table: the query and labels its unit, thresholds and overrides are matched by
  // `config`: what a Config from query results step put on the field, which a frame made here has no WeakMap entry for
  source?: { refId: string; name: string; labels: Record<string, string>; config?: FieldSettings }
  // what the panel's overrides set for this column (columnConfigOf)
  config?: ColumnConfig
}

export interface TableRow {
  key: string
  cells: Record<string, string>
  // the value columns as numbers, for sorting
  numbers: Record<string, number | null>
  // a value column's threshold colour (for a coloured background or a bar) and its place between the field's min and max, 0 to 1
  tokens: Record<string, string | undefined>
  shares: Record<string, number | null>
  // the labels of the series the row is, or a row of a transformed table by column name: what a link and a console chip name
  labels?: Record<string, string>
  // a value column's points as already read (a series' values, a trend cell's): what a sparkline cell draws, no read of its own
  series?: Record<string, (number | null)[]>
  // the columns whose value here is no point of their series: a footer leaves it out
  noPoint?: Set<string>
}

export interface TableFooter {
  // the calc the value columns are reduced by, and what each came to
  calc: string
  cells: Record<string, string>
}

/**
 * The panel as a table reads its fields: without the value mappings an override sets, which the table puts on its cells
 * itself (the series that match in tableOf, the values they name in withColumnConfig). Read through fieldFor they would
 * replace the panel's whole list in the cells, and give a whole column the words of one series.
 */
function withoutOverrideMappings(panel: Panel): Panel {
  if (!panel.overrides?.some((o) => o.set && 'mappings' in o.set)) return panel
  return { ...panel, overrides: panel.overrides.map((o) => ({ ...o, set: Object.fromEntries(Object.entries(o.set ?? {}).filter(([key]) => key !== 'mappings')) })) }
}

/** The footer's value of each value column: the panel's calc over the rows, in that column's unit. */
export function footerOf(panel: Panel, frames: Frame[], columns: TableColumn[], rows: TableRow[], calc: string): TableFooter {
  const cells: Record<string, string> = {}
  const wide = withoutOverrideMappings(panel)
  for (const c of columns) {
    if (!c.numeric) continue
    const refId = c.key.slice('value:'.length)
    const at = frames.findIndex((f) => f.refId === refId)
    // a column of a transformed table has no frame of its own: its source names the query it came from
    const field = c.source ? fieldFor(wide, { refId: c.source.refId, name: c.source.name, labels: c.source.labels, times: [], values: [] }, 0, c.source.config) : at >= 0 ? fieldFor(wide, frames[at], at) : null
    if (!field) continue
    const values = rows.flatMap((r) => (r.noPoint?.has(c.key) ? [] : [r.numbers[c.key] ?? null]))
    cells[c.key] = displayValue(reduce(values, calc), field, panel.fieldDefaults?.noValue).text
  }
  return { calc, cells }
}

const defaultsOf = (panel: Panel) => ((panel.ext ?? {})[CUSTOM_KEY] ?? {}) as { footer?: { reducers?: unknown }; styleField?: unknown }

/** The calculations of each column's footer (an override's `custom.footer.reducers`, else the panel's), in the order first written, and which of them each column takes. */
export function columnFooterOf(panel: Panel, columns: TableColumn[]): { calcs: string[]; of: Map<string, string[]> } {
  const own = words(defaultsOf(panel).footer?.reducers)
  const of = new Map(columns.map((c) => [c.key, c.config?.reducers ?? own]))
  return { calcs: [...new Set([...of.values()].flat())], of }
}

/** One footer line of the per-column calculations: the number columns that take it, and a count for a column of words. */
export function columnFooterLine(panel: Panel, frames: Frame[], columns: TableColumn[], rows: TableRow[], calc: string, of: Map<string, string[]>): TableFooter {
  const takes = columns.filter((c) => of.get(c.key)?.includes(calc))
  const out = footerOf(panel, frames, takes, rows, calc)
  if (calc === 'count') for (const c of takes) if (!c.numeric) out.cells[c.key] = String(rows.filter((r) => (r.cells[c.key] ?? '-') !== '-').length)
  return out
}

/** The name of the column that styles this one (the override's, else the panel's `custom.styleField`). */
export const styleFieldOf = (panel: Panel, column: TableColumn): string | undefined => {
  const own = column.config?.styleField ?? defaultsOf(panel).styleField
  return typeof own === 'string' && own !== '' ? own : undefined
}

/** The parts of a row's style text that are drawn: color, background colour and font weight, each colour a theme token. Nothing else of the CSS is read. */
export function fieldStyleOf(text: string | undefined): { color?: string; background?: string; bold?: true } {
  let o: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(text ?? '')
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    o = parsed as Record<string, unknown>
  } catch {
    return {}
  }
  const token = (v: unknown) => (typeof v === 'string' && v.trim() !== '' ? tokenOfGrafanaColor(v) : undefined)
  const color = token(o.color)
  const background = token(o['background-color'] ?? o.backgroundColor)
  const weight = o['font-weight'] ?? o.fontWeight
  return { ...(color ? { color } : {}), ...(background ? { background } : {}), ...(weight === 'bold' || weight === 'bolder' || Number(weight) >= 600 ? { bold: true as const } : {}) }
}

/** The order `options.sortBy` writes, each named by the column's title as shown; a column the table does not have is passed over. */
export function savedSortsOf(panel: Panel, columns: TableColumn[]): SortKey[] {
  const by = optionsOf(panel).sortBy
  if (!Array.isArray(by)) return []
  return by.flatMap((s) => {
    const { displayName, desc } = (s ?? {}) as { displayName?: unknown; desc?: unknown }
    const c = columns.find((x) => (x.config?.title ?? x.label) === displayName)
    return c ? [{ key: c.key, desc: desc === true }] : []
  })
}

/** The viewer's order after a click on a header, over the saved one; null is the saved order (what the third press gives back). */
export function clickSort(own: SortKey[] | null, saved: SortKey[], key: string, numeric: boolean, multi: boolean): SortKey[] | null {
  const now = own ?? saved
  const next = nextSort(now, key, numeric, multi)
  if (next.length > 0) return next
  // a column the saved order sorts the other way round turns, or the press would change nothing
  return own === null ? [{ key, desc: !now.find((s) => s.key === key)?.desc }] : null
}

/** The rows that hold the text in any of their cells (a column filter's text, case ignored); no text keeps every row. */
export function filterRows(rows: TableRow[], text: Record<string, string>): TableRow[] {
  const active = Object.entries(text).filter(([, v]) => v.trim() !== '')
  if (active.length === 0) return rows
  return rows.filter((r) => active.every(([key, v]) => filterMatches(v.trim(), r.cells[key] ?? '', r.numbers[key])))
}

/** Whether the find box is drawn: from ten rows, and always while it holds words (a table that shrank keeps the box that narrows it). */
export const findBoxShown = (rows: number, text: string): boolean => rows >= 10 || text.trim() !== ''

/** The rows whose shown cells (the visible columns') together hold every word of the text, in any order and any case; no words keeps all rows. */
export function findRows(rows: TableRow[], columns: readonly TableColumn[], text: string): TableRow[] {
  const words = text.toLowerCase().split(/\s+/).filter((w) => w !== '')
  if (words.length === 0) return rows
  return rows.filter((r) => {
    const line = columns.map((c) => r.cells[c.key] ?? '').join('\n').toLowerCase()
    return words.every((w) => line.includes(w))
  })
}

/** The field a column shows its values in (the panel's defaults and the overrides of its query), none for a column of no query. */
export function columnFieldOf(panel: Panel, column: TableColumn, frames: readonly Frame[]): ReturnType<typeof fieldFor> | undefined {
  const src = column.source
  const refId = src?.refId ?? (column.key.startsWith('value:') ? column.key.slice(6) : undefined)
  if (refId === undefined) return undefined
  const frame = src ? { refId: src.refId, name: src.name, labels: src.labels, times: [], values: [] } : frames.find((f) => f.refId === refId)
  return frame ? fieldFor(withoutOverrideMappings(panel), frame, 0, src?.config) : undefined
}

const FILTER_OP = /^(!=|>=|<=|=|>|<)\s*(.*)$/
const FILTER_REGEX = /^\/(.+)\/(i?)$/

/**
 * One filter box's text against a cell: `=x` and `!=x` equal or not (a number column compares numbers, else the text with case ignored),
 * `>`, `>=`, `<`, `<=` compare numbers, `/expr/` is a regular expression, anything else is part of the text. A comparison with
 * something that is no number matches nothing, and so does an expression that does not parse.
 */
export function filterMatches(text: string, cell: string, number: number | null | undefined): boolean {
  const re = FILTER_REGEX.exec(text)
  if (re) {
    try {
      return new RegExp(re[1], re[2] || 'i').test(cell)
    } catch {
      return false
    }
  }
  const op = FILTER_OP.exec(text)
  if (!op) return cell.toLowerCase().includes(text.toLowerCase())
  const [, o, rest] = op
  const want = Number(rest)
  const wantNumber = rest.trim() !== '' && Number.isFinite(want)
  const have = typeof number === 'number' ? number : null
  if (o === '=' || o === '!=') {
    const equal = have !== null && wantNumber ? have === want : cell.toLowerCase() === rest.toLowerCase()
    return o === '=' ? equal : !equal
  }
  if (have === null || !wantNumber) return false
  return o === '>' ? have > want : o === '>=' ? have >= want : o === '<' ? have < want : have <= want
}

/**
 * A series table names its value column "Value #A" (or "Value" with one query), and an override that picks the field by that
 * name (unit, decimals, thresholds, colour) means this series' value. The panel with such an override picking the series by
 * its own name instead, so fieldFor finds it; the others stay as they are.
 */
export function overridesByValueColumn(panel: Panel, frame: Frame, columnName: string): Panel {
  const list = panel.overrides ?? []
  const column: Frame = { ...frame, name: columnName }
  // the matchers that read a name (byName, byNames, byRegexp) are asked about the column's name, as columnConfigOf asks them
  const byColumn = (o: NonNullable<Panel['overrides']>[number]) => (o.matcher.kind === 'byName' || o.matcher.kind === 'byNames' || o.matcher.kind === 'byRegexp') && matches(o.matcher, column, columnName)
  if (!list.some(byColumn)) return panel
  return { ...panel, overrides: list.map((o) => (byColumn(o) ? { ...o, matcher: { kind: 'byName', value: frame.name } } : o)) }
}

/** The value mappings an override sets for the series, which take the place of the panel's whole list (Grafana's rule); undefined where none does. */
function overrideMappings(panel: Panel, frame: Frame, name: string): unknown[] | undefined {
  let out: unknown[] | undefined
  for (const o of panel.overrides ?? []) {
    const m = o.set?.mappings
    if (Array.isArray(m) && matches(o.matcher, frame, name)) out = m
  }
  return out
}

export function tableOf(panel: Panel, frames: Frame[]): { columns: TableColumn[]; rows: TableRow[] } {
  const labelKeys = [...new Set(frames.flatMap((f) => Object.keys(f.labels)))].sort((a, b) => (a === '__name__' ? -1 : b === '__name__' ? 1 : a < b ? -1 : a > b ? 1 : 0))
  const refIds = [...new Set(frames.map((f) => f.refId))]
  const valueKey = (refId: string) => (refIds.length > 1 ? `Value #${refId}` : 'Value')
  const columns: TableColumn[] = [
    ...labelKeys.map((k) => ({ key: `label:${k}`, label: k, numeric: false })),
    ...refIds.map((r) => ({ key: `value:${r}`, label: valueKey(r), numeric: true })),
  ]
  // the values of each value column, which a bar and the percentage thresholds are measured over when no min or max is set
  // (only the smallest and the largest of them matter to the range, so each frame reads two numbers and not the column's whole list)
  const columnValues = new Map(refIds.map((r) => {
    let lo = Infinity
    let hi = -Infinity
    for (const f of frames) {
      if (f.refId !== r) continue
      const v = reduce(f.values, 'lastNotNull')
      if (v === null || !Number.isFinite(v)) continue
      if (v < lo) lo = v
      if (v > hi) hi = v
    }
    return [r, lo <= hi ? [lo, hi] : []] as [string, number[]]
  }))
  const rows = frames.map((frame, i) => {
    const own = overridesByValueColumn(panel, frame, valueKey(frame.refId))
    const base = fieldFor(withoutOverrideMappings(own), frame, i)
    const ov = overrideMappings(own, frame, base.name)
    const field = ov ? { ...base, mappings: ov } : base
    const value = reduce(frame.values, 'lastNotNull')
    const cells: Record<string, string> = {}
    for (const k of labelKeys) cells[`label:${k}`] = mappedCell(frame.labels[k] ?? null, panel, frame.labels[k] ?? '-')
    // a string expression's text stands where its value would, and sorts as no number
    for (const r of refIds) cells[`value:${r}`] = r === frame.refId ? (frame.text !== undefined ? mapValue(frame.text, field.mappings)?.text ?? frame.text : undefined) ?? displayValue(value, field, panel.fieldDefaults?.noValue).text : '-'
    const numbers: Record<string, number | null> = {}
    for (const r of refIds) numbers[`value:${r}`] = r === frame.refId ? value : null
    const tokens: Record<string, string | undefined> = {}
    const shares: Record<string, number | null> = {}
    const { min: lo, max: hi } = rangeOf(field, columnValues.get(frame.refId) ?? [])
    for (const r of refIds) {
      const key = `value:${r}`
      tokens[key] = r === frame.refId ? displayValue(value, field).token ?? thresholdToken(value, field.thresholds, lo, hi) : undefined
      shares[key] = r === frame.refId && value !== null && hi > lo ? Math.min(1, Math.max(0, (value - lo) / (hi - lo))) : null
    }
    return { key: `${frame.refId}-${i}`, cells, numbers, tokens, shares, labels: frame.labels, series: { [`value:${frame.refId}`]: frame.values } }
  })
  return { columns, rows }
}

/** A text, true or false cell with the panel's value mappings (regex, value, special: null, true, false, empty) applied; the cell's own text when none matches. */
export function mappedCell(v: unknown, panel: Panel | undefined, own: string): string {
  const mappings = panel?.fieldDefaults?.mappings
  if (!mappings || mappings.length === 0) return own
  const value = typeof v === 'string' || typeof v === 'boolean' ? v : v === null || v === undefined ? null : undefined
  if (value === undefined) return own
  const hit = mapValue(value, mappings)
  return hit?.text !== undefined ? hit.text : own
}

const cellText = (v: unknown, type: string): string => {
  if (v === null || v === undefined) return '-'
  if (type === 'time' && typeof v === 'number') return formatTime(v)
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000)
  // a trend cell (time series to table) holds its series and the value reduced from it: the table shows that value
  if (typeof v === 'object' && 'value' in (v as object)) return cellText((v as { value: unknown }).value, 'number')
  return String(v)
}

/** The rows of tables a transformation gave: a column for each field name, a row for each row of each table. */
export function tableOfTables(tables: Table[], panel?: Panel): { columns: TableColumn[]; rows: TableRow[] } {
  const plain = panel && withoutOverrideMappings(panel)
  // a number column shows its values in the unit the panel's defaults and the overrides matching it give
  const shown = (f: Field, v: unknown): string => {
    // a number field's missing value (null, NaN) goes through the panel's mappings as a number's does, so one table does not say "No data" in a text column and "-" in a number one
    const missing = f.type === 'number' && (v === null || v === undefined || (typeof v === 'number' && Number.isNaN(v)))
    if (!panel || !plain || f.type !== 'number' || (!missing && (typeof v !== 'number' || !Number.isFinite(v)))) return mappedCell(v, f.type === 'number' ? undefined : panel, cellText(v, f.type))
    const frame: Frame = { refId: f.refId ?? '', name: fieldName(f), labels: f.labels ?? {}, times: [], values: [] }
    return displayValue(v === undefined ? null : (v as number | null), fieldFor(plain, frame, 0, f.config), panel.fieldDefaults?.noValue).text
  }
  const names = [...new Set(tables.flatMap((t) => t.fields.map(fieldName)))]
  const numeric = new Set(tables.flatMap((t) => t.fields.filter((f) => f.type === 'number').map(fieldName)))
  const sourceOf = (n: string): TableColumn['source'] => {
    for (const t of tables) {
      const f = t.fields.find((x) => fieldName(x) === n && x.type === 'number')
      if (f) return { refId: f.refId ?? t.refId ?? '', name: fieldName(f), labels: f.labels ?? {}, ...(f.config ? { config: f.config } : {}) }
    }
    return undefined
  }
  const typeOf = (n: string): FieldType | undefined => tables.flatMap((t) => t.fields).find((f) => fieldName(f) === n)?.type
  const columns: TableColumn[] = names.map((n) => ({ key: `field:${n}`, label: n, numeric: numeric.has(n), fieldType: numeric.has(n) ? 'number' : typeOf(n), ...(panel && numeric.has(n) ? { source: sourceOf(n) } : {}) }))
  // each number column's values over all rows: the range the thresholds and a bar are measured over when no min or max is set
  const allValues = new Map<string, number[]>(names.map((n) => [n, tables.flatMap((t) => t.fields.filter((x) => fieldName(x) === n).flatMap((x) => pointValues(x).filter(isNumber)))]))
  // each number column's field and its range, worked out once: they hold for every row of the column (a range over all its values for each row is the rows squared)
  const ranges = new Map<string, { field: ReturnType<typeof fieldFor>; lo: number; hi: number }>()
  if (panel) {
    for (const c of columns) {
      if (!c.numeric || !c.source) continue
      const field = fieldFor(panel, { refId: c.source.refId, name: c.source.name, labels: c.source.labels, times: [], values: [] }, 0, c.source.config)
      const { min, max } = rangeOf(field, allValues.get(c.label) ?? [])
      ranges.set(c.key, { field, lo: min, hi: max })
    }
  }
  const rows: TableRow[] = []
  tables.forEach((t, ti) => {
    const skipped = new Map(t.fields.map((f) => [fieldName(f), noPoints(f)]))
    for (let i = 0; i < rowCount(t); i++) {
      const cells: Record<string, string> = {}
      const numbers: Record<string, number | null> = {}
      const series: Record<string, (number | null)[]> = {}
      for (const n of names) {
        const f = t.fields.find((x) => fieldName(x) === n)
        cells[`field:${n}`] = f ? shown(f, f.values[i]) : '-'
        const v = f?.values[i]
        numbers[`field:${n}`] = typeof v === 'number' && Number.isFinite(v) ? v : null
        // a trend cell (time series to table) carries its points
        const pts = v && typeof v === 'object' ? (v as { values?: unknown }).values : undefined
        if (Array.isArray(pts)) series[`field:${n}`] = pts.map((x) => (typeof x === 'number' && Number.isFinite(x) ? x : null))
      }
      // the colour of a number cell comes from the panel's thresholds for the query that column came from
      const tokens: Record<string, string | undefined> = {}
      const shares: Record<string, number | null> = {}
      if (panel) {
        for (const c of columns) {
          const v = numbers[c.key]
          const range = ranges.get(c.key)
          if (!range || v === null || v === undefined) continue
          const { field, lo, hi } = range
          tokens[c.key] = thresholdToken(v, field.thresholds, lo, hi)
          shares[c.key] = hi > lo ? Math.min(1, Math.max(0, (v - lo) / (hi - lo))) : null
        }
      }
      const labels: Record<string, string> = {}
      for (const n of names) {
        const v = t.fields.find((x) => fieldName(x) === n)?.values[i]
        if (typeof v === 'string') labels[n] = v
      }
      const noPoint = new Set(names.filter((n) => skipped.get(n)?.has(i)).map((n) => `field:${n}`))
      rows.push({ key: `${ti}-${i}`, cells, numbers, tokens, shares, labels, ...(Object.keys(series).length > 0 ? { series } : {}), ...(noPoint.size > 0 ? { noPoint } : {}) })
    }
  })
  return { columns, rows }
}

/** What a table panel draws: the tables its transformations gave, else a row a series. */
export function tableViewOf(panel: Panel, result: { frames: Frame[]; tables?: Table[] }): { columns: TableColumn[]; rows: TableRow[] } {
  // a series table has mapped its value columns already (tableOf, by the last override that matches the series), so only a transformed table's number columns are mapped here
  return withColumnConfig(panel, result.tables ? tableOfTables(result.tables, panel) : tableOf(panel, result.frames), !!result.tables)
}

/** The view with each column's override settings on it, and a text column's cells given the text and colour of the value mappings (the column's own, else the panel's); `numberMappings` also maps the number columns by their override's mappings. */
export function withColumnConfig(panel: Panel, view: { columns: TableColumn[]; rows: TableRow[] }, numberMappings = true): { columns: TableColumn[]; rows: TableRow[] } {
  const columns = view.columns.map((c) => {
    const config = columnConfigOf(panel, c, view.rows)
    return config ? { ...c, config } : c
  })
  // a number column is mapped only by its own override's mappings (the panel's are applied where its value is shown)
  const textual = columns.filter((c) => !c.numeric || (numberMappings && (c.config?.mappings?.length ?? 0) > 0))
  if (textual.length === 0) return { columns, rows: view.rows }
  const rows = view.rows.map((r) => {
    let cells = r.cells
    let tokens = r.tokens
    for (const c of textual) {
      const mappings = c.config?.mappings ?? panel.fieldDefaults?.mappings
      if (!mappings || mappings.length === 0) continue
      if (c.numeric) {
        const n = r.numbers[c.key]
        if (n === null || n === undefined) continue
        const hit = mapValue(n, mappings)
        if (!hit) continue
        if (hit.text !== undefined) cells = { ...cells, [c.key]: hit.text }
        if (hit.token) tokens = { ...tokens, [c.key]: hit.token }
        continue
      }
      const raw = r.labels?.[c.label] ?? (r.cells[c.key] === '-' ? null : r.cells[c.key])
      const value = typeof raw === 'string' || raw === null ? raw : undefined
      if (value === undefined) continue
      const hit = mapValue(value, mappings)
      if (!hit) continue
      if (hit.text !== undefined && c.config?.mappings) cells = { ...cells, [c.key]: hit.text }
      if (hit.token) tokens = { ...tokens, [c.key]: hit.token }
    }
    return cells === r.cells && tokens === r.tokens ? r : { ...r, cells, tokens }
  })
  return { columns, rows }
}

export interface SortKey {
  key: string
  desc: boolean
}

/**
 * The sort after a click on a header: one click sorts (a number column largest first, a text column from the start), a second
 * turns it, a third puts the column back to the order the rows came in. With `multi` (Ctrl, Shift or Meta held) the column is
 * added to the sorts, or goes through the same three steps within them.
 */
export function nextSort(sorts: SortKey[], key: string, numeric: boolean, multi: boolean): SortKey[] {
  const at = sorts.findIndex((s) => s.key === key)
  const first = { key, desc: numeric }
  if (at < 0) return multi ? [...sorts, first] : [first]
  if (!multi && sorts.length > 1) return [first]
  if (sorts[at].desc === numeric) return sorts.map((s, i) => (i === at ? { key, desc: !numeric } : s))
  return sorts.filter((_, i) => i !== at)
}

/** The rows ordered by each sort in turn (the first decides, the next breaks its ties); no sorts keeps the order given. */
export function sortRowsBy(rows: TableRow[], columns: TableColumn[], sorts: SortKey[]): TableRow[] {
  const keyed = sorts.flatMap((s) => { const c = columns.find((x) => x.key === s.key); return c ? [{ c, desc: s.desc }] : [] })
  if (keyed.length === 0) return rows
  return [...rows].sort((a, b) => {
    for (const { c, desc } of keyed) {
      if (c.numeric) {
        const x = a.numbers[c.key]
        const y = b.numbers[c.key]
        const xn = x === null || x === undefined
        const yn = y === null || y === undefined
        if (xn || yn) { if (xn && yn) continue; return xn ? 1 : -1 }
        if (x !== y) return desc ? y - x : x - y
      } else {
        const d = (a.cells[c.key] ?? '').localeCompare(b.cells[c.key] ?? '')
        if (d !== 0) return desc ? -d : d
      }
    }
    return 0
  })
}

/** The distinct cell texts of a column, for the filter box's list of values to pick from. */
export function columnValues(rows: TableRow[], key: string, limit = 50): string[] {
  const seen = new Set<string>()
  for (const r of rows) {
    const v = r.cells[key]
    if (v !== undefined && v !== '' && v !== '-') seen.add(v)
    if (seen.size >= limit) break
  }
  return [...seen].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
}

/** Where a click on a row sets a dashboard variable: the panel's `kubeast.rowSelect` (the column's name and the variable's), kept when the column is in the table and the dashboard has the variable. */
export { ROW_SELECT_KEY }
export function rowSelectOf(panel: Panel, columns: TableColumn[], variables: string[] | undefined): { key: string; variable: string } | null {
  const want = selectConfigOf(panel, variables)
  const column = want && columns.find((c) => !c.numeric && c.label === want.column)
  return want && column ? { key: column.key, variable: want.variable } : null
}

/** What a data link of the row may name: its first value column (text, raw, number), its labels and every cell of the row by place and column name. */
export function linkRowOf(row: TableRow, columns: TableColumn[]): LinkRow {
  const value = columns.find((c) => c.numeric)
  const labels = row.labels ?? {}
  const n = value ? row.numbers[value.key] : null
  return {
    valueText: value ? row.cells[value.key] ?? '' : '',
    valueRaw: n === null || n === undefined ? '' : String(n),
    valueNumeric: n === null || n === undefined || !Number.isFinite(n) ? '' : String(n),
    fieldName: value?.label ?? '',
    labels,
    seriesName: labels.__name__ ?? Object.values(labels)[0] ?? '',
    displayName: value?.label ?? '',
    fields: columns.map((c) => ({ name: c.label, text: row.cells[c.key] ?? '' })),
  }
}

/** The chip a cell of a column is the text of: a label column named `pod`, `namespace`, `node` or `service` whose cell is the name the row's chip of that label holds. */
export function cellChipOf(column: TableColumn, row: TableRow, chips: LabelChip[]): LabelChip | null {
  if (column.numeric) return null
  const chip = chips.find((c) => c.label === column.label)
  return chip && row.cells[column.key] === chip.name ? chip : null
}

/** A row's items split into what its cells are (by column key) and what is left for the row's ⋯ menu; the column that sets a variable keeps its own click, so its chip stays in the menu. */
export function splitRowItems(columns: TableColumn[], row: TableRow, items: ValueItems, selectKey?: string): { cells: Record<string, LabelChip>; rest: ValueItems } {
  const cells: Record<string, LabelChip> = {}
  for (const c of columns) {
    if (c.key === selectKey) continue
    const chip = cellChipOf(c, row, items.chips)
    if (chip) cells[c.key] = chip
  }
  const used = new Set(Object.values(cells))
  return { cells, rest: { ...items, chips: items.chips.filter((c) => !used.has(c)) } }
}

/** The rows ordered by a column, a value column by its number (no value last), a label column by its text. */
export function sortRows(rows: TableRow[], column: TableColumn | undefined, desc: boolean): TableRow[] {
  if (!column) return rows
  const sorted = [...rows].sort((a, b) => {
    if (column.numeric) {
      const x = a.numbers[column.key]
      const y = b.numbers[column.key]
      if (x === null || x === undefined) return 1
      if (y === null || y === undefined) return -1
      return desc ? y - x : x - y
    }
    const x = a.cells[column.key] ?? ''
    const y = b.cells[column.key] ?? ''
    return desc ? y.localeCompare(x) : x.localeCompare(y)
  })
  return sorted
}
