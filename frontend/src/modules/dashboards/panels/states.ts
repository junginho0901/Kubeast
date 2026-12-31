// What the state timeline and the status history draw: each series as a row of states over the time range. A value's state
// is its mapping's text and colour, else its threshold step's, else the value as it is written in a colour of the series
// palette by the order the values first appear in — a state colour is only ever one a mapping or a threshold named.

import { displayValue, formatField, formattedText, mapValue, seriesToken, thresholdToken, tokenColor } from '../format'
import type { Frame } from '../queries'
import type { Panel } from '../model'
import { byThresholdsOf, drawOf, fieldFor, optionsOf, rangeOf, type SeriesField } from './common'
import { customOf } from './timeseries'

export interface StateSpan {
  // seconds since 1970
  fromSec: number
  toSec: number
  // what the span shows; '' and no token for a gap (no value)
  text: string
  token?: string
}

export interface StateRow {
  name: string
  field: SeriesField
  // the labels of the series the row is (what its menu reads)
  labels: Record<string, string>
  spans: StateSpan[]
  // how many times the state changed along the row, and when it last did (seconds since 1970)
  changes: number
  lastChangeSec: number | null
}

export type ShowValue = 'auto' | 'always' | 'never'

export interface StateLook {
  merge: boolean
  show: ShowValue
  align: 'left' | 'center' | 'right'
  // the share of a row a span fills, 0.1 to 1
  rowHeight: number
  // the share of a sample's width a status history cell fills, 0.1 to 1
  colWidth: number
  // percent of the state colour under the span's text
  fillOpacity: number
  lineWidth: number
  legend: boolean
  // rows to a page: Grafana's perPage (20), at most MAX_PAGE_ROWS
  perPage: number
  // perPage 0: one page of the first MAX_PAGE_ROWS rows, saying how many it left out
  unpaged: boolean
  // switch cells "width": a status history has as many cells as its width holds, not MAX_CELLS at most
  cellsByWidth: boolean
  // custom.axisWidth: the width of the names' column in pixels; 0 is a fifth of the panel
  nameWidth: number
  // the legend's place, table form and width in pixels (0 takes what its words need)
  legendRight: boolean
  legendTable: boolean
  legendWidth: number
  // the hover text: the pointed span alone, every row at its start, or none; `sort` orders the rows of "all"
  tip: 'single' | 'multi' | 'none'
  tipSort: 'asc' | 'desc' | undefined
}

const num = (v: unknown, fallback: number, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback)

/**
 * The most percent of a state colour that is laid under a span's words. Past it the words (`ink`) fall under 4.5:1 on a
 * state colour in some colour mode (token-pairs.json holds the pairs at this value in every mode).
 */
export const FILL_MAX = 40
/** The most rows one page of a state timeline or a status history draws, whatever perPage says (0 turns paging off). */
// past this much fill the words get a plate of the ground behind them
export const MAX_PAGE_ROWS = 200

/** The options of a state timeline or a status history as Grafana writes them, each held to what a row can draw. */
export function lookOf(panel: Panel): StateLook {
  const o = optionsOf(panel)
  const custom = customOf(panel) as { fillOpacity?: number; lineWidth?: number }
  const show = o.showValue === 'always' || o.showValue === 'never' ? o.showValue : 'auto'
  const legend = (o.legend ?? {}) as { showLegend?: boolean; displayMode?: string; placement?: string; width?: unknown }
  const tooltip = (o.tooltip ?? {}) as { mode?: string; sort?: string }
  const px = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)
  const unpaged = o.perPage === 0
  const per = unpaged ? MAX_PAGE_ROWS : typeof o.perPage === 'number' && Number.isFinite(o.perPage) && o.perPage > 0 ? Math.floor(o.perPage) : 20
  return {
    merge: o.mergeValues !== false,
    show,
    align: o.alignValue === 'center' || o.alignValue === 'right' ? o.alignValue : 'left',
    rowHeight: num(o.rowHeight, 0.9, 0.1, 1),
    colWidth: num(o.colWidth, 0.9, 0.1, 1),
    fillOpacity: num(custom.fillOpacity, FILL_MAX, 10, 100),
    lineWidth: custom.lineWidth === 0 ? 0 : num(custom.lineWidth, 1, 1, 2),
    legend: legend.showLegend !== false && legend.displayMode !== 'hidden',
    perPage: Math.min(MAX_PAGE_ROWS, Math.max(1, per)),
    unpaged,
    cellsByWidth: drawOf(panel).cells === 'width',
    nameWidth: px((custom as { axisWidth?: unknown }).axisWidth),
    legendRight: legend.placement === 'right',
    legendTable: legend.displayMode === 'table',
    legendWidth: px(legend.width),
    tip: tooltip.mode === 'multi' || tooltip.mode === 'none' ? tooltip.mode : 'single',
    tipSort: tooltip.sort === 'asc' || tooltip.sort === 'desc' ? tooltip.sort : undefined,
  }
}

// The fill a state is drawn with: its token's colour thinned over the ground, ringed in the full token, so the words on it
// stay readable in every colour mode and the ring still tells the states apart (WCAG 1.4.11); under forced colours the
// ring and the words are what is left.
export const stateFill = (token: string | undefined, opacity: number) => `color-mix(in srgb, ${tokenColor(token)} ${Math.min(100, opacity)}%, transparent)`

// a span is written in words when it takes at least this much of the range (auto)
export const SHOW_WHEN = 0.06

/** The most spans a row holds: a longer row is folded into this many equal spans of time, each the worst state inside it. */
export const MAX_SPANS = 400
/** The most cells a status history row holds, and with the switch cells "width" the most its width can raise that to. */
export const MAX_CELLS = 120
export const MAX_WIDTH_CELLS = 1000
/** The narrowest a cell sized by the panel's width is, its gap included. */
export const CELL_PX = 4

// The colours a value no mapping or threshold names takes, in order: the series palette without the green, yellow and
// red steps (series-3, -4, -5), which read as the states ok, warning and critical.
export const STATE_PALETTE = ['series-1', 'series-2', 'series-6', 'series-7', 'series-8', 'series-9', 'series-10']

const SEVERITY: Record<string, number> = { 'state-crit': 4, 'state-warn': 3, 'state-info': 2, 'state-ok': 1 }
/** How bad a state is: critical, warning, info, ok, any other colour, and nothing for a gap. */
export const severity = (token: string | undefined): number => (token === undefined ? -1 : (SEVERITY[token] ?? 0))

/**
 * The gap between samples that holds a state on, in seconds: the smallest positive step between two samples of any series
 * of the panel (the step the queries ran at). With a single sample the range cut in 20 stands in. A sample holds its state
 * for this long, or until the next sample when that comes within one and a half of it; past that the row has no state.
 */
export function stepOf(frames: Frame[], fromSec: number, toSec: number): number {
  let step = Infinity
  for (const f of frames) step = Math.min(step, gapOf(f))
  return Number.isFinite(step) ? step : Math.max(1, toSec - fromSec) / 20
}

// the smallest positive gap between two samples of one series (Infinity when it has fewer than two)
function gapOf(f: Frame): number {
  let step = Infinity
  for (let i = 1; i < f.times.length; i++) {
    const d = f.times[i] - f.times[i - 1]
    if (d > 0 && d < step) step = d
  }
  return step
}

/**
 * The step of each series, as Grafana gives each frame the interval of its own time field: queries may run at different steps
 * (a query's minimum step), and a series held for another series' smaller step would be drawn in stripes. A series with fewer
 * than two samples takes the step of another of the same query (refId), else the panel's.
 */
export function stepsOf(frames: Frame[], fromSec: number, toSec: number): number[] {
  const own = frames.map(gapOf)
  const byQuery = new Map<string, number>()
  for (let i = 0; i < frames.length; i++) if (Number.isFinite(own[i])) byQuery.set(frames[i].refId, Math.min(own[i], byQuery.get(frames[i].refId) ?? Infinity))
  const panel = stepOf(frames, fromSec, toSec)
  return own.map((s, i) => (Number.isFinite(s) ? s : (byQuery.get(frames[i].refId) ?? panel)))
}

/** How many cells a status history row has, the same for every row: the range cut at the panel's step, at most MAX_CELLS. */
export function cellCount(frames: Frame[], fromMs: number, toMs: number, most = MAX_CELLS): number {
  const from = fromMs / 1000
  const span = Math.max(1, toMs / 1000 - from)
  return Math.max(1, Math.min(most, Math.round(span / stepOf(frames, from, from + span))))
}

const stepLabel = (field: SeriesField, thresholds: NonNullable<SeriesField['thresholds']>, value: number, min: number, max: number): string | undefined => {
  const steps = thresholds.steps
  if (steps.length < 2) return undefined
  const v = thresholds.mode === 'percentage' ? (max === min ? 0 : ((value - min) / (max - min)) * 100) : value
  let idx = 0
  for (let i = 1; i < steps.length; i++) {
    const at = steps[i].value
    if (at !== null && at !== undefined && v >= at) idx = i
  }
  const at = (i: number) => {
    const b = steps[i].value as number
    return thresholds.mode === 'percentage' ? `${b}%` : formattedText(formatField(b, field))
  }
  const next = steps.findIndex((s, i) => i > idx && s.value !== null && s.value !== undefined)
  if (idx === 0) return next < 0 ? undefined : `< ${at(next)}`
  return next < 0 ? `≥ ${at(idx)}` : `${at(idx)} - ${at(next)}`
}

/**
 * The state of a value: its words and its colour token (none for a gap). `seen` names each distinct text its palette colour.
 * With `merge` a value that no mapping names, on a field coloured by thresholds, is the threshold step it falls in (its words
 * are the step's range), as Grafana joins values of one step, so a numeric series is a few stretches and not one a sample.
 */
export function stateOf(panel: Panel, field: SeriesField, value: number | null, seen: Map<string, number>, lo: number, hi: number, merge = false): { text: string; token?: string } {
  if (value === null || !Number.isFinite(value)) {
    const none = displayValue(value, field, panel.fieldDefaults?.noValue)
    return { text: field.noValue || panel.fieldDefaults?.noValue ? none.text : '', token: none.token }
  }
  const shown = displayValue(value, field, panel.fieldDefaults?.noValue)
  const byThresholds = byThresholdsOf(panel)
  const named = shown.token ?? (byThresholds && (field.thresholds?.steps.length ?? 0) > 0 ? thresholdToken(value, field.thresholds, lo, hi) : undefined)
  if (named) {
    const step = merge && byThresholds && field.thresholds && mapValue(value, field.mappings) === undefined ? stepLabel(field, field.thresholds, value, lo, hi) : undefined
    return { text: step ?? shown.text, token: named }
  }
  if (field.color?.mode === 'fixed' && field.color.token) return { text: shown.text, token: field.color.token }
  if (!seen.has(shown.text)) seen.set(shown.text, seen.size)
  return { text: shown.text, token: STATE_PALETTE[(seen.get(shown.text) as number) % STATE_PALETTE.length] ?? seriesToken(0) }
}

/** Folds a long row into MAX_SPANS equal spans of time, each the worst state that lies in it (a gap where none does). */
function foldSpans(spans: StateSpan[], fromSec: number, toSec: number, merge: boolean): StateSpan[] {
  const w = Math.max(1e-9, toSec - fromSec) / MAX_SPANS
  const worst: (StateSpan | undefined)[] = new Array(MAX_SPANS)
  for (const s of spans) {
    if (!s.token) continue
    const k0 = Math.min(MAX_SPANS - 1, Math.max(0, Math.floor((s.fromSec - fromSec) / w)))
    const k1 = Math.min(MAX_SPANS - 1, Math.max(k0, Math.ceil((s.toSec - fromSec) / w) - 1))
    for (let k = k0; k <= k1; k++) {
      const cur = worst[k]
      if (!cur || severity(s.token) >= severity(cur.token)) worst[k] = s
    }
  }
  const out: StateSpan[] = []
  for (let k = 0; k < MAX_SPANS; k++) {
    const s = worst[k]
    if (!s) continue
    const a = fromSec + k * w
    const b = fromSec + (k + 1) * w
    const before = out[out.length - 1]
    if (merge && before && before.toSec >= a - 1e-9 && before.text === s.text && before.token === s.token) before.toSec = b
    else out.push({ fromSec: a, toSec: b, text: s.text, token: s.token })
  }
  return out
}

/** The longest stretch (seconds) a state is held across a gap of no value: Grafana's spanNulls, true for any, a number of milliseconds, else none. */
export const connectLimit = (spanNulls: unknown): number => (spanNulls === true ? Infinity : typeof spanNulls === 'number' && spanNulls > 0 ? spanNulls / 1000 : 0)

/**
 * One row of states per series: a sample holds its state for the panel's step (or until the next sample when that comes
 * within one and a half of it), so a stretch with no samples and the time after a series ended are gaps. A row of more
 * than MAX_SPANS spans is folded in time; its change count and last change are those of the spans before the folding.
 */
export function stateRows(panel: Panel, frames: Frame[], fromMs: number, toMs: number, merge: boolean): { rows: StateRow[]; legend: { text: string; token?: string }[] } {
  const fromSec = fromMs / 1000
  const toSec = toMs / 1000
  const steps = stepsOf(frames, fromSec, toSec)
  const seen = new Map<string, number>()
  const legend = new Map<string, { text: string; token?: string }>()
  const connect = connectLimit((customOf(panel) as { spanNulls?: boolean | number }).spanNulls)
  const insert = (customOf(panel) as { insertNulls?: boolean | number }).insertNulls
  // Disconnect values: no state is held over a hole longer than this many seconds
  const apart = typeof insert === 'number' && insert > 0 ? insert / 1000 : Infinity
  const rows = frames.map((frame, i): StateRow => {
    const step = steps[i]
    const field = fieldFor(panel, frame, i)
    const { min, max } = rangeOf(field, frame.values)
    const spans: StateSpan[] = []
    let changes = 0
    let lastChangeSec: number | null = null
    let held: { text: string; token?: string } | undefined
    // the times of the samples with a value before and after each sample: a run of nulls is held across by the length of the whole gap
    const good = frame.values.map((v) => v !== null && Number.isFinite(v))
    const prevGood: (number | undefined)[] = []
    const nextGood: (number | undefined)[] = new Array(frame.times.length)
    let lastGood: number | undefined
    for (let j = 0; j < frame.times.length; j++) {
      prevGood[j] = lastGood
      if (good[j]) lastGood = frame.times[j]
    }
    lastGood = undefined
    for (let j = frame.times.length - 1; j >= 0; j--) {
      nextGood[j] = lastGood
      if (good[j]) lastGood = frame.times[j]
    }
    for (let j = 0; j < frame.times.length; j++) {
      const t = frame.times[j]
      const next = j + 1 < frame.times.length ? frame.times[j + 1] : undefined
      // Connect null values: a stretch with no sample (no longer than the limit) holds the state before it, instead of being a gap
      const end = next !== undefined && next - t <= apart && (next - t <= step * 1.5 || next - t <= connect) ? next : t + Math.min(step, apart)
      const a = Math.max(t, fromSec)
      const b = Math.min(end, toSec)
      if (b <= a) continue
      const v = frame.values[j]
      const isNull = v === null || !Number.isFinite(v)
      // a null sample holds the state before it when nulls are connected (and it is no longer than the limit): the row has no gap there
      const s = isNull && held && prevGood[j] !== undefined && nextGood[j] !== undefined && nextGood[j]! - prevGood[j]! <= connect ? held : stateOf(panel, field, v, seen, min, max, merge)
      const before = spans[spans.length - 1]
      if (before && merge && before.toSec === a && before.text === s.text && before.token === s.token) {
        before.toSec = b
        continue
      }
      // a change is from one state to another; a stretch with no value is not a state
      if (s.token) {
        if (held && (held.text !== s.text || held.token !== s.token)) {
          changes++
          lastChangeSec = a
        }
        held = s
        legend.set(`${s.text}|${s.token}`, { text: s.text, token: s.token })
      }
      spans.push({ fromSec: a, toSec: b, ...s })
    }
    return { name: field.name, field, labels: frame.labels, spans: spans.length > MAX_SPANS ? foldSpans(spans, fromSec, toSec, merge) : spans, changes, lastChangeSec }
  })
  return { rows, legend: [...legend.values()].slice(0, 12) }
}

export interface StateCell {
  text: string
  token?: string
}

/**
 * A status history row: the range cut into `n` equal cells (cellCount, the same for every row), each the worst state read
 * inside it (a cell no sample reached is a gap). One bad sample among many in a cell still shows.
 */
export function stateCells(panel: Panel, frame: Frame, index: number, fromMs: number, toMs: number, seen: Map<string, number>, n: number): { field: SeriesField; labels: Record<string, string>; cells: StateCell[] } {
  const field = fieldFor(panel, frame, index)
  const { min, max } = rangeOf(field, frame.values)
  const fromSec = fromMs / 1000
  const span = Math.max(1, toMs / 1000 - fromSec)
  const cells: StateCell[] = Array.from({ length: n }, () => ({ text: '' }))
  const filled = new Array<boolean>(n).fill(false)
  for (let j = 0; j < frame.times.length; j++) {
    const t = frame.times[j]
    if (t < fromSec || t > fromSec + span) continue
    const k = Math.min(n - 1, Math.floor(((t - fromSec) / span) * n))
    const s = stateOf(panel, field, frame.values[j], seen, min, max)
    if (!filled[k] || severity(s.token) >= severity(cells[k].token)) {
      cells[k] = s
      filled[k] = true
    }
  }
  return { field, labels: frame.labels, cells }
}

/** What the layer tells about the state rows: how many rows changed state, and how many times in all. Counts, never a value. */
export function changesTold(rows: StateRow[]): { rows: number; changes: number; last_change_at?: string } {
  let last: number | null = null
  let changes = 0
  let changed = 0
  for (const r of rows) {
    changes += r.changes
    if (r.changes > 0) changed++
    if (r.lastChangeSec !== null && (last === null || r.lastChangeSec > last)) last = r.lastChangeSec
  }
  return { rows: changed, changes, ...(last === null ? {} : { last_change_at: new Date(last * 1000).toISOString() }) }
}

/** The lines of an "all rows" hover text: each row's name and what it shows at that moment, ordered by the words where asked. */
export function allAt(rows: readonly { name: string; text: string }[], sort: 'asc' | 'desc' | undefined): string {
  const shown = rows.filter((r) => r.text !== '')
  if (sort) shown.sort((a, b) => (sort === 'asc' ? 1 : -1) * a.text.localeCompare(b.text, undefined, { numeric: true }))
  return shown.map((r) => `${r.name}: ${r.text}`).join('\n')
}

/** Writes an element's hover text when the pointer comes to it, so a text that reads every row is not built at each render (a shared cursor renders the panel as it moves). */
export const titleOnEnter = (text: () => string) => (e: { currentTarget: { title: string } }) => { e.currentTarget.title = text() }
