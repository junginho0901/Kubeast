// What every panel kind reads the same way: its answer, each series' field settings after the overrides, the
// reducer of its options and the colour each series is drawn in.

import { bareName } from '../transforms/types'
import { labelsText } from './dataLinks'
import type { FieldConfig, Link, Panel, Thresholds } from '../model'
import type { Custom } from './timeseries'
import type { AnnotationMark } from '../annotations'
import type { AnalysisBand } from '../ai/analysis/bands'
import type { Frame } from '../queries'
import type { HeldText } from '../variables'
import type { PanelExemplars } from '../exemplars'
import { BY_NAME_MODE, consistentToken, formatField, formattedText, isPositionMode, mapValue, positionToken, reduce, seriesToken, thresholdToken, tokenOfGrafanaColor } from '../format'
import type { LogSearchLine } from '@/services/api/types'
import type { FoundTrace, TraceSearchRead } from '../api'
import type { TraceAnswer } from '../traces/traceModel'
import type { ReadCost } from '../readCost'
import type { OlderRead } from '../logview/older'
import type { SelfShown } from './listKinds'
import type { PanelViewer } from '../panelState'
import type { RowFilterEnv, VariableTarget } from './valueFilters'
import type { NavEnv } from './valueNav'
import { settingsOfFrame, type FieldSettings, type Table } from '../transforms/types'
import { stringToJsRegex, testRe } from '../transforms/pattern'

export interface PanelResult {
  frames: Frame[]
  // series past the most a panel draws
  moreSeries: number
  logs: LogSearchLine[]
  logsTruncated: boolean
  // the metric names the query pool said lie outside the person's namespaces, for its reads that held no series
  outOfScope?: string[]
  // how long each request took (ms), by the refId this panel sent it with
  took?: Record<string, number>
  // a TraceQL search's traces (a table panel draws them a row each)
  traces?: FoundTrace[]
  // the search those traces came from (the table's "Load more" asks it again with a higher limit)
  search?: TraceSearchRead
  // the matched spans its searches left out as outside the person's scope (only when any were)
  hiddenSpans?: number
  // which read of the panel this answer is (the reads' times); a table of traces tells a new read from a new draw by it
  readKey?: string
  // the one trace a traces panel names, its spans in the reader's scope
  trace?: TraceAnswer
  // what the metrics store said about the panel's reads (Prometheus' warnings, at most 5), for the header's mark
  warnings?: string[]
  // what it remarked about the queries (Prometheus' infos, at most 5), a mark of its own
  infos?: string[]
  // what each of the panel's reads cost, kept only when a read measured one (the heavy query mark)
  costs?: ReadCost[]
  // the tables the panel's transformations gave (a table panel draws them in place of a row a series)
  tables?: Table[]
  // with the tables: the names (as the columns are named, a rename counted) of the columns that were labels of the answer before the transformations
  labelColumns?: string[]
}

/** What the dashboard view gives a table for its rows' links and clicks (none in the editor's preview and Explore). */
export interface RowEnv {
  // the panel is asked of several clusters: a row of another than the panel's cluster opens nothing in the console
  severalClusters?: true
  // the dashboard's variables written into a link's text
  write: (text: string) => string
  // the same for a link's address: a free-text value is percent-encoded
  writeAddress?: (text: string) => string
  // a click on a row sets a variable to its values; none while the dashboard is edited
  choose?: (name: string, values: string[]) => void
  // a variable's values as they are now, and the names the dashboard has
  current?: (name: string) => string[]
  variableNames?: string[]
  // the filters a menu offers to turn on and off; set only where the panel's reads take them and the view is not edited or enlarged
  filter?: RowFilterEnv
  // the choice variables a label of a row can pick (Set, Unset)
  variableTargets?: VariableTarget[]
  // opens the floating chat with a draft in its input (sends nothing); set only where the AI is on
  ask?: (text: string) => void
  // where a value leads (Explore, a trace, Metrics); set only where the view may draw the console's addresses
  nav?: NavEnv
  // opens the floating chat with a draft about a value in its input: the panel's title, the labels as `k=v, …` and the time of the point, never a number; set only where the AI is on
  askAbout?: (labels: string, atMs?: number) => void
  // goes to a path of this console in the same tab; set only where the view is not edited, so a panel's one-click link is followed there and nowhere else
  navigate?: (path: string) => void
}

export interface PanelProps {
  panel: Panel
  // the stored dashboard's id, for a panel that reads what is kept with it (an annotations list's notes)
  dashboardId?: string
  rowEnv?: RowEnv
  // the dashboard's annotations a time series panel marks on its time axis (none when the dashboard asked for none)
  annotations?: AnnotationMark[]
  // the analysis bands a time series panel tints on its time axis (none until the person turns them on)
  analysisBands?: AnalysisBand[]
  title: string
  result: PanelResult
  fromMs: number
  toMs: number
  // the dashboard's time zone: '' or browser is the viewer's
  timezone?: string
  // panels of one dashboard move one cursor (cursorSync shared)
  syncKey?: string
  // the panel shows its values as a table (the text alternative of a drawing)
  tableView?: boolean
  // the dashboard's variables written into a text panel, each value held apart (interpolateText)
  writeText?: (text: string) => HeldText
  // the cluster the panel's queries read (a traces panel names it to its waterfall, a logs panel to its line links)
  cluster?: string
  // the exemplars of the queries whose toggle is on, which a time series panel draws as points (exemplars.ts)
  exemplars?: PanelExemplars | null
  // opens a trace in the trace view (?trace=); none where a point opens nothing
  openTrace?: (traceId: string) => void
  // a logs panel's line addresses: the address of one line by its time, and the time of the line the address opened on
  lineLink?: (ts: string) => string | null
  focusLine?: string
  // a logs panel's own stream selector source: the first log query as the panel reads it (variables written), none for a store the patterns screen does not read
  logExpr?: string
  // the log store logExpr is written for: victorialogs where the cluster's store is VictoriaLogs (its LogsQL filter), else Loki's
  logStore?: 'victorialogs'
  // a logs panel's way to read lines older than the oldest it holds, through the panel's own read (logview/older.ts); none where it has no one log read
  readOlder?: OlderRead
  // a span dragged on a drawing's time axis, in milliseconds since 1970: the view makes it the dashboard's range (one read)
  onZoom?: (fromMs: number, toMs: number) => void
  // the address state a heatmap keeps its chosen area in (key `hm.<panel name>`, see heatmapSelect.ts): the text now in the address, and the way to write or take it out; none where the panel is not on an address
  area?: { value: string | null; set: (text: string | null) => void }
  // the chosen values of the dashboard's variables as text (variablesKey), which the size gate's choice is held for
  variablesKey?: string
  // a self-reading kind (listKinds.ts) reads only while this is true (near the screen, tab shown) and tells the frame its state
  active?: boolean
  // false while the dashboard's refresh is off or paused: the panel reads once and again only when its options or range change
  live?: boolean
  // the moment the dashboard resolved its range from (PanelContext.nowMs); a list that tells a range ending then from one that ended before reads it, not the clock
  nowMs?: number
  onSelf?: (shown: SelfShown) => void
  // a time series panel's legend tells the frame how many of its series the viewer left shown (none while all are), counts only
  onVisible?: (visible: { shown: number; of: number } | undefined) => void
  // a body that holds a choice of the viewer's own (a sort, a filter, a page) says so while it does: the frame then keeps its drawing mounted when the panel is far away
  onDirty?: (dirty: boolean) => void
  // a table panel gives the table as it is shown now (search, sort) as CSV text through this slot; null while it holds none
  csvRef?: { current: (() => string | null) | null }
  // what the viewer changed in the panel's drawing, told to the floating chat (state only, no value); undefined when nothing is changed
  onViewer?: (v: PanelViewer | undefined) => void
}

export const optionsOf = (panel: Panel) => (panel.options ?? {}) as Record<string, unknown>

/** Kubeast's drawing switches of a panel (options["kubeast.draw"]): a panel without one draws as it did before the switch. */
export const drawOf = (panel: Panel) => (optionsOf(panel)['kubeast.draw'] ?? {}) as { thresholdLine?: unknown; axisText?: unknown; cells?: unknown; eachValue?: unknown; autoValues?: unknown; axes?: unknown; marks?: unknown }

/** A series' value in words where a mapping or the no-value text says them, else its number: what a legend and a tooltip write. */
export function seriesText(v: number | null, f: Pick<SeriesField, 'unit' | 'decimals' | 'mappings' | 'noValue' | 'zone' | 'nowMs'> | undefined): string {
  const mapped = mapValue(v, f?.mappings)?.text
  if (mapped !== undefined) return mapped
  if (v === null && f?.noValue) return f.noValue
  return formattedText(formatField(v, f))
}

/** The words a value axis writes at a tick a "value" mapping names exactly (switch axisText); undefined for the number. */
export const axisWord = (v: number, mappings: unknown[] | undefined): string | undefined => mapValue(v, mappings?.filter((m) => (m as { type?: unknown }).type === 'value'))?.text

/** The kind of a panel from Grafana (it names the plugin version) that shows other data than Grafana's panel does. */
export function otherDataOf(panel: Panel): 'nodeGraph' | 'alertlist' | 'annolist' | undefined {
  const k = panel.kind
  return panel.ext?.pluginVersion && (k === 'nodeGraph' || k === 'alertlist' || k === 'annolist') ? k : undefined
}

/** The language a text panel in code mode colours its words as (options.code.language, lower case); plaintext colours none. */
export function codeLanguageOf(o: Record<string, unknown>): string {
  const code = o.code && typeof o.code === 'object' ? (o.code as Record<string, unknown>) : {}
  return typeof code.language === 'string' && code.language !== '' ? code.language.toLowerCase() : 'plaintext'
}

/** Whether the panel writes its description under the title, not behind an icon (the panel's ext.descriptionAsSubtitle). */
export const subtitleOn = (panel: Pick<Panel, 'ext'>): boolean => (panel.ext ?? {}).descriptionAsSubtitle === true

/** The calc of reduceOptions (stat, gauge, bargauge), lastNotNull when none. */
export function calcOf(panel: Panel): string {
  const calcs = (optionsOf(panel).reduceOptions as { calcs?: unknown } | undefined)?.calcs
  return Array.isArray(calcs) && typeof calcs[0] === 'string' ? calcs[0] : 'lastNotNull'
}

export interface SeriesField extends FieldConfig {
  // the token the series is drawn in
  token: string
  name: string
  // an override's custom.fillBelowTo: the name of the series this one's area is filled down to
  fillBelowTo?: string
  // of a panel asked of several clusters: the name of the series' cluster
  cluster?: string
  // the draw settings the overrides matching this series set (custom.lineWidth, custom.stacking, custom.hideFrom, …); none when no override sets one
  over?: Partial<Custom>
  // an override set a fixed colour on this series: it stays over a colour scheme that runs along the value (seriesBy)
  pinned?: true
  // the colour mode an override set for this series (thresholds, continuous-*, shades): its values take that and not the panel's
  colouring?: string
  // defaults.fieldMinMax: a range with no min or max written runs from this series' lowest value to its highest
  ownRange?: true
}

/** The panel's draw settings with the ones an override set for one series on top (a whole value replaces: a stacking object, a line style). */
export function mergedCustom(base: Custom, over: Partial<Custom> | undefined): Custom {
  return over ? { ...base, ...over } : base
}

/** The draw settings of one series: the panel's `fieldConfig.defaults.custom` merged with its overrides' `custom.*`. */
export function seriesCustom(panel: Panel, field: Pick<SeriesField, 'over'>): Custom {
  return mergedCustom(((panel.ext ?? {})['fieldConfig.defaults.custom'] ?? {}) as Custom, field.over)
}

const COMPARES: Record<string, (a: number, b: number) => boolean> = {
  gt: (a, b) => a > b, gte: (a, b) => a >= b, lt: (a, b) => a < b, lte: (a, b) => a <= b, eq: (a, b) => a === b, neq: (a, b) => a !== b,
}

/** Whether an override's matcher picks the series `name` of `frame` (the one rule every panel and table reads overrides by). */
export function matches(matcher: { kind: string; value?: unknown }, frame: Frame, name: string): boolean {
  const v = matcher.value
  // a setting names a series as one cluster shows it too
  const names = frame.of ? [name, frame.name, bareName(name, frame.of), bareName(frame.name, frame.of)] : [name, frame.name]
  switch (matcher.kind) {
    case 'byName': return typeof v === 'string' && names.includes(v)
    case 'byNames': {
      // what Grafana saves when a legend click isolates series: include the listed names, or exclude them
      const o = v as { mode?: string; names?: unknown } | undefined
      const listed = Array.isArray(o?.names) && o.names.some((n) => names.includes(n as string))
      return o?.mode === 'exclude' ? !listed : listed
    }
    case 'byValue': {
      // a series whose reduced value passes the comparison
      const o = v as { reducer?: string; op?: string; value?: unknown } | undefined
      const compare = COMPARES[o?.op ?? '']
      const reduced = o?.reducer ? reduce(frame.values, o.reducer) : null
      return !!compare && typeof o?.value === 'number' && reduced !== null && compare(reduced, o.value)
    }
    case 'byRegexp': {
      // as Grafana reads it: a text with no leading slash matches the whole name, /…/flags is an expression
      const re = typeof v === 'string' && v ? stringToJsRegex(v) : null
      return re ? testRe(re, name) || (!!frame.of && testRe(re, bareName(name, frame.of))) : false
    }
    case 'byRefId': return v === frame.refId
    case 'byType': return v === 'number'
    default: return false
  }
}

function grafanaThresholds(raw: unknown): Thresholds | undefined {
  const t = raw as { mode?: string; steps?: { value?: number | null; color?: string }[] } | undefined
  if (!t || !Array.isArray(t.steps)) return undefined
  return { mode: t.mode === 'percentage' ? 'percentage' : 'absolute', steps: t.steps.map((s) => ({ value: s.value ?? null, color: tokenOfGrafanaColor(s.color) })) }
}

/** The links of an override's `links` property (Grafana's {title, url, targetBlank, oneClick}) as the panel's own links read. */
function linksOf(raw: unknown[]): Link[] {
  return raw.flatMap((l) => {
    const o = l as { title?: unknown; url?: unknown; targetBlank?: unknown; oneClick?: unknown } | null
    return o && typeof o.url === 'string' && o.url !== ''
      ? [{ url: o.url, ...(typeof o.title === 'string' ? { title: o.title } : {}), ...(o.targetBlank === true ? { newTab: true } : {}), ...(o.oneClick === true ? { oneClick: true } : {}) }]
      : []
  })
}

/** A display name with Grafana's ${__field.labels.x} and ${__series.name} written in. */
export function displayNameOf(template: string | undefined, frame: Frame): string {
  const name = !template ? frame.name : template
    .replace(/\$\{__field\.labels(?:\.(\w+)|\["([^"]+)"\])?\}/g, (_, a?: string, b?: string) => {
      const key = a ?? b
      if (key === undefined) return labelsText(frame.labels)
      return key === '__values' ? labelsText(frame.labels, true) : frame.labels[key] ?? ''
    })
    .replace(/\$\{__series\.name\}|\$\{__field\.name\}/g, frame.name)
  return withCluster(name, template, frame)
}

const WRITES_CLUSTER = /__field\.labels(?:\.cluster\b|\["cluster"\])/
const WRITES_NAME = /\$\{__(?:series|field)\.name\}/

// a series of one of several clusters says which after whatever name the panel gives it, unless the name already writes it
function withCluster(name: string, template: string | undefined, frame: Frame): string {
  const of = frame.of
  if (!of || (template && WRITES_CLUSTER.test(template)) || (of.byLegend && (!template || WRITES_NAME.test(template)))) return name
  // a comparison's name has the cluster before how long ago it is
  return name.endsWith(` · ${of.name}`) || (frame.tail && name.endsWith(` · ${of.name}${frame.tail}`)) ? name : `${name} · ${of.name}`
}

/**
 * The override properties and the panel draw settings (`fieldConfig.defaults.custom`) the time series panel and the field
 * reader act on. overrideKeysDrawn.test.ts holds the keys the corpus sets to these and to a list of those not drawn, which
 * may only shrink: a key made to draw leaves that list and joins this one.
 */
export const DRAWN_OVERRIDE_KEYS: readonly string[] = [
  'unit', 'decimals', 'displayName', 'min', 'max', 'noValue', 'thresholds', 'color', 'links',
  'custom.fillBelowTo', 'custom.lineWidth', 'custom.fillOpacity', 'custom.lineStyle', 'custom.showPoints', 'custom.pointSize', 'custom.drawStyle',
  'custom.lineInterpolation', 'custom.spanNulls', 'custom.stacking', 'custom.hideFrom', 'custom.transform', 'custom.axisPlacement', 'custom.axisSoftMin',
  'mappings', 'custom.thresholdsStyle', 'custom.axisLabel', 'custom.axisSoftMax', 'custom.scaleDistribution', 'custom.barAlignment', 'custom.insertNulls',
]
export const DRAWN_CUSTOM_KEYS: readonly string[] = [
  'drawStyle', 'lineWidth', 'fillOpacity', 'showPoints', 'spanNulls', 'lineInterpolation', 'stacking', 'axisSoftMin', 'axisSoftMax', 'axisPlacement',
  'scaleDistribution', 'thresholdsStyle', 'pointSize', 'lineStyle', 'axisLabel', 'barAlignment', 'axisCenteredZero', 'showValues', 'fillBelowTo',
  'axisWidth', 'axisGridShow', 'axisBorderShow', 'axisColorMode', 'barWidthFactor', 'insertNulls', 'gradientMode',
]

/** A series' field: the panel's defaults with the overrides that match it, and its colour. */
export function fieldFor(panel: Panel, frame: Frame, index: number, settings?: FieldSettings): SeriesField {
  const field: FieldConfig = { ...(panel.fieldDefaults ?? {}) }
  let fixed = field.color?.mode === 'fixed' && field.color.token ? field.color.token : undefined
  // the panel's own fillBelowTo (the draw setting, for every series); an override's wins
  const own = ((panel.ext ?? {})['fieldConfig.defaults.custom'] as { fillBelowTo?: unknown } | undefined)?.fillBelowTo
  let below: string | undefined = typeof own === 'string' && own !== '' ? own : undefined
  const name0 = displayNameOf(field.displayName, frame)
  const over: Record<string, unknown> = {}
  let pinned = false
  let colouring: string | undefined
  for (const o of panel.overrides ?? []) {
    if (!matches(o.matcher, frame, name0)) continue
    for (const [key, value] of Object.entries(o.set ?? {})) {
      if (key.startsWith('custom.') && key !== 'custom.fillBelowTo') over[key.slice(7)] = value
      else if (key === 'links' && Array.isArray(value)) field.links = linksOf(value)
      else if (key === 'unit' && typeof value === 'string') field.unit = value
      else if (key === 'decimals' && typeof value === 'number') field.decimals = value
      else if (key === 'displayName' && typeof value === 'string') field.displayName = value
      else if (key === 'min' && typeof value === 'number') field.min = value
      else if (key === 'max' && typeof value === 'number') field.max = value
      else if (key === 'noValue' && typeof value === 'string') field.noValue = value
      else if (key === 'custom.fillBelowTo' && typeof value === 'string') below = value
      else if (key === 'mappings' && Array.isArray(value)) field.mappings = value
      else if (key === 'thresholds') field.thresholds = grafanaThresholds(value) ?? field.thresholds
      else if (key === 'color') {
        const c = value as { mode?: string; fixedColor?: string } | undefined
        if (c?.mode === 'fixed' && c.fixedColor) {
          fixed = tokenOfGrafanaColor(c.fixedColor)
          colouring = undefined
          pinned = true
        } else if (c?.mode === 'thresholds' || isPositionMode(c?.mode)) {
          colouring = c?.mode
          fixed = undefined
          pinned = true
        }
      }
    }
  }
  // what a Config from query results step put on the series wins over the panel's own settings
  const given = settings ?? settingsOfFrame(frame)
  if (given) {
    if (given.min !== undefined) field.min = given.min
    if (given.max !== undefined) field.max = given.max
    if (given.unit !== undefined) field.unit = given.unit
    if (given.decimals !== undefined) field.decimals = given.decimals
    if (given.noValue !== undefined) field.noValue = given.noValue
    const steps = grafanaThresholds(given.thresholds)
    if (steps) {
      // the panel's own base step stays; the steps above it are the config's
      const base = field.thresholds?.steps.find((s) => s.value === null) ?? steps.steps.find((s) => s.value === null)
      field.thresholds = { mode: steps.mode, steps: [...(base ? [base] : []), ...steps.steps.filter((s) => s.value !== null)] }
    }
  }
  const byName = panel.fieldDefaults?.color?.mode === BY_NAME_MODE
  const ownRange = (panel.ext ?? {})['fieldConfig.defaults.fieldMinMax'] === true
  const out: SeriesField = { ...field, ...(ownRange ? { ownRange: true as const } : {}), ...(pinned ? { pinned: true as const } : {}), ...(below ? { fillBelowTo: below } : {}), ...(Object.keys(over).length > 0 ? { over: over as Partial<Custom> } : {}), name: displayNameOf(field.displayName, frame), ...(frame.of ? { cluster: frame.of.name } : {}), token: fixed ?? (byName ? consistentToken(frame.name) : seriesToken(index)) }
  if (!colouring) return out
  // a series an override colours by its value: the line takes the colour of its last one
  const { min, max } = rangeOf(out, frame.values)
  return { ...out, colouring, token: valueToken(out, reduce(frame.values, 'lastNotNull'), min, max, colouring) }
}

/** The colour of a value: its threshold step's when the panel colours by thresholds or has steps, else the series'. */
export function valueToken(field: SeriesField, value: number | null, min: number, max: number, panelColouring: string | false): string {
  const colouring = field.colouring ?? panelColouring
  if (colouring === 'thresholds') return thresholdToken(value, field.thresholds, min, max) ?? field.token
  if (typeof colouring === 'string' && isPositionMode(colouring)) return positionToken(colouring, positionOf(value, min, max)) ?? field.token
  return field.token
}

/** Where a value falls between min and max, 0 to 1 (null for no value). */
export function positionOf(value: number | null | undefined, min: number, max: number): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null
  return max === min ? 0 : Math.min(1, Math.max(0, (value - min) / (max - min)))
}

/**
 * How a panel colours a value: 'thresholds' (the default where it sets no colour mode, as stat, gauge and bar gauge read it,
 * or false for `unset: false` as bar chart reads it), the name of a mode that runs along the value (continuous-*, shades), or
 * false for the series' own colour. The one place that reads the panel's colour mode for its values.
 */
export function valueColouring(panel: Panel, unset: 'thresholds' | false = 'thresholds'): string | false {
  const mode = panel.fieldDefaults?.color?.mode
  if (!mode) return unset
  if (mode === 'thresholds') return 'thresholds'
  return isPositionMode(mode) ? mode : false
}

/** Whether a panel's values take the colour of their threshold step. */
export const byThresholdsOf = (panel: Panel, unset: 'thresholds' | false = 'thresholds'): boolean => valueColouring(panel, unset) === 'thresholds'

/**
 * A time series' colour under a scheme that runs along the value with `seriesBy` (last by default, min or max): the colour of
 * where that value falls in the range of all the panel's series (`pool`, their values; the field's own min and max where it sets
 * them). Undefined under any other colour mode.
 */
export function seriesByToken(panel: Panel, frame: Frame, field: SeriesField, pool?: (number | null)[]): string | undefined {
  const mode = panel.fieldDefaults?.color?.mode
  if (!isPositionMode(mode) || mode === 'shades') return undefined
  const raw = ((panel.ext ?? {})['fieldConfig.defaults.color'] as { seriesBy?: string } | undefined)?.seriesBy
  const v = reduce(frame.values, raw === 'min' ? 'min' : raw === 'max' ? 'max' : 'lastNotNull')
  const { min, max } = rangeOf(field, pool ?? frame.values)
  return positionToken(mode, positionOf(v, min, max))
}

/** A series reduced to one value by the panel's calc. */
export function reduced(panel: Panel, frame: Frame): number | null {
  return reduce(frame.values, calcOf(panel))
}

/** The range a gauge or bar is drawn over: the field's min and max, else 0 to 100 for percent, 0 to 1 for percentunit, else the values'. */
export function rangeOf(field: FieldConfig & { ownRange?: true }, values: (number | null)[]): { min: number; max: number } {
  // loops, not Math.min(...values): a spread of 150,000 values overflows the stack
  let lo = field.ownRange ? Infinity : 0
  let hi = -Infinity
  for (const v of values) {
    if (v === null || !Number.isFinite(v)) continue
    if (v < lo) lo = v
    if (v > hi) hi = v
  }
  const percent = field.ownRange && hi > -Infinity ? undefined : field.unit === 'percent' ? 100 : field.unit === 'percentunit' ? 1 : undefined
  const fallbackMax = percent ?? (hi > -Infinity ? hi : 100)
  const min = field.min ?? (lo === Infinity ? 0 : lo)
  let max = field.max ?? fallbackMax
  if (max <= min) max = min + 1
  return { min, max }
}
