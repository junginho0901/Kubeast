// What stat, gauge and bar gauge read the same way: Grafana's "Value options" (reduceOptions.values · limit · fields), the
// text a tile gives on hover for what its textMode leaves out, the range a scale is drawn over, and the layout words
// (orientation, sizing) they share.

import type { Frame } from '../queries'
import type { FieldConfig, Panel } from '../model'
import { reduce } from '../format'
import { stringToJsRegex, testRe } from '../transforms/pattern'
import { calcOf, optionsOf } from './common'

/** The most tiles or rows one panel draws from "All values", whatever the limit asks (a panel stays a few hundred boxes). */
export const VALUES_DRAWN_MAX = 200

/** Grafana's default Limit of All values. */
export const VALUES_LIMIT_DEFAULT = 25

/** One tile or row: a series with the value it shows (a series' own reduce, or one of its points when "All values" is on). */
export interface ValueEntry {
  frame: Frame
  value: number | null
}

export interface ValueSet {
  entries: ValueEntry[]
  // the series the fields expression kept (the range of a scale is read over all of them)
  frames: Frame[]
  // how many values All values left out (past the limit or the most a panel draws), 0 for a reduced series
  cut: number
}

const reduceOptionsOf = (panel: Panel): { values?: unknown; limit?: unknown; fields?: unknown } => {
  const r = optionsOf(panel).reduceOptions
  return r && typeof r === 'object' ? (r as { values?: unknown; limit?: unknown; fields?: unknown }) : {}
}

/**
 * The tiles of a stat, gauge or bar gauge from the answer's series. `fields` (a name, or /expression/flags) keeps the
 * series whose name matches. `values` draws every point of a series as its own tile, in order, at most `limit` of them
 * (25 unless the option says another number) and never more than the most a panel draws; `cut` counts the points left
 * out. Without `values` each series is reduced by the panel's calc. A text answer keeps its single tile.
 */
export function valueSet(panel: Panel, frames: Frame[], all?: boolean): ValueSet {
  const r = reduceOptionsOf(panel)
  const re = typeof r.fields === 'string' && r.fields !== '' ? stringToJsRegex(r.fields) : null
  const kept = re ? frames.filter((f) => testRe(re, f.name)) : frames
  // `all` stands for reduceOptions.values where a pie or bar chart's own switch decides it
  if (!(all ?? r.values === true)) return { entries: kept.map((frame) => ({ frame, value: reduce(frame.values, calcOf(panel)) })), frames: kept, cut: 0 }
  const asked = typeof r.limit === 'number' && Number.isFinite(r.limit) && r.limit >= 1 ? Math.floor(r.limit) : VALUES_LIMIT_DEFAULT
  const limit = Math.min(asked, VALUES_DRAWN_MAX)
  const entries: ValueEntry[] = []
  let total = 0
  for (const frame of kept) {
    if (frame.text !== undefined) {
      total += 1
      if (entries.length < limit) entries.push({ frame, value: null })
      continue
    }
    total += frame.values.length
    for (let i = 0; i < frame.values.length && entries.length < limit; i++) entries.push({ frame: { ...frame, times: [frame.times[i]], values: [frame.values[i]] }, value: frame.values[i] })
  }
  return { entries, frames: kept, cut: total - entries.length }
}

export const valueEntries = (panel: Panel, frames: Frame[]): ValueEntry[] => valueSet(panel, frames).entries

/** The smallest and largest value of a set of series (Infinity and -Infinity where none has a number). */
export interface DataSpan {
  lo: number
  hi: number
}

/** How many times a span has been read from the series (a panel reads it once, however many tiles it has). */
export const spanStats = { computed: 0 }

/** Reads every point of the series once; a panel does this once and gives the span to each tile's range. */
export function dataSpan(frames: Frame[]): DataSpan {
  spanStats.computed += 1
  // loops, not Math.min(...values): a spread of 150,000 values overflows the stack
  let lo = Infinity
  let hi = -Infinity
  for (const f of frames) {
    for (const v of f.values) {
      if (v === null || !Number.isFinite(v)) continue
      if (v < lo) lo = v
      if (v > hi) hi = v
    }
  }
  return { lo, hi }
}

/**
 * The range a gauge or bar is drawn over, as Grafana's docs say: the field's min and max when it sets them, else the
 * smallest and largest value of all the series (not of each one alone). A percent field without them is 0 to 100 and a
 * percentunit field 0 to 1. One value alone (or all equal) spans from 0 to it (a negative one from it to 0), so its scale is not a point.
 */
export function seriesRange(field: FieldConfig, span: DataSpan): { min: number; max: number } {
  let { lo, hi } = span
  const unitMin = field.unit === 'percent' || field.unit === 'percentunit' ? 0 : undefined
  const unitMax = field.unit === 'percent' ? 100 : field.unit === 'percentunit' ? 1 : undefined
  if (lo === Infinity) lo = 0
  if (hi === -Infinity) hi = 100
  // one value alone spans from 0 to it, either side of 0 (0 to 20, or -5 to 0)
  if (lo === hi) {
    hi = Math.max(0, hi)
    lo = Math.min(0, lo)
  }
  const min = field.min ?? unitMin ?? lo
  let max = field.max ?? unitMax ?? hi
  if (max <= min) max = min + 1
  return { min, max }
}

/**
 * How much of a scale a value fills, in percent. A scale that ends at 0 or below (every value of it is 0 or less) is
 * filled from its 0 end, so a lone -5 over -5 to 0 is a full bar as a lone 5 over 0 to 5 is; any other scale from its
 * start. `shownValue` is the value mirrored on a from-0 scale, for the text that says where a value stands.
 */
export function scaleFill(value: number | null, min: number, max: number): { percent: number; fromMax: boolean; shownValue: number | null } {
  const fromMax = max <= 0
  if (value === null || !Number.isFinite(value)) return { percent: 0, fromMax, shownValue: value }
  const share = fromMax ? (max - value) / (max - min) : (value - min) / (max - min)
  return { percent: Math.min(100, Math.max(0, share * 100)), fromMax, shownValue: fromMax ? min + max - value : value }
}

/**
 * What a tile says on hover, for the parts its text mode leaves out (the name when only the value shows, the value when
 * only the name shows, both when none): "name: value", or the one that is hidden. Empty where nothing is hidden.
 */
export function hiddenHover(name: string, value: string, showName: boolean, showValue: boolean): string {
  if (showName && showValue) return ''
  if (!showName && !showValue) return [name, value].filter(Boolean).join(': ')
  return showName ? value : name
}

/**
 * The title of a name that is drawn: the hover text of the tile where something is left out; where the value is the part
 * left out, the name with that value, so a name cut short by an ellipsis can be read whole on hover.
 */
export function nameTitle(name: string, hover: string, valueShown: boolean): string {
  if (valueShown) return hover || name
  return hover ? `${name}: ${hover}` : name
}

export type Orientation = 'auto' | 'horizontal' | 'vertical'
export const orientationOf = (v: unknown): Orientation => (v === 'horizontal' || v === 'vertical' ? v : 'auto')

/** The grid of a row of tiles: auto fits as many as the box allows, horizontal puts them in one row, vertical in one column. */
export function tilesGrid(orientation: Orientation, count: number, minPx: number): { gridTemplateColumns: string } {
  if (orientation === 'vertical') return { gridTemplateColumns: 'minmax(0, 1fr)' }
  if (orientation === 'horizontal') return { gridTemplateColumns: `repeat(${Math.max(1, count)}, minmax(0, 1fr))` }
  return { gridTemplateColumns: `repeat(auto-fit, minmax(min(${minPx}px, 100%), 1fr))` }
}

/** Grafana's size limits of a gauge or bar (sizing manual): a number of at least 1 and at most 2000 px, else the default. */
export function sizePx(raw: unknown, fallback: number): number {
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 1 ? Math.min(2000, raw) : fallback
}

type Opts = Record<string, unknown>

/** What a gauge reads of its options besides the value ones: its direction, whether it sizes by hand (only where the direction is not auto), the least sizes, the sparkline, the threshold labels and the neutral value. */
export function gaugeFlagsOf(o: Opts): { orient: Orientation; manual: boolean; minW: number; minH: number | undefined; sparkOn: boolean; thresholdLabels: boolean; neutral: number | null } {
  const orient = orientationOf(o.orientation)
  const manual = o.sizing === 'manual' && orient !== 'auto'
  return {
    orient,
    manual,
    // Vertical sets the gauges from left to right, each as wide as its least width; Horizontal stacks them, each as tall as its least height
    minW: manual ? sizePx(o.minVizWidth, 75) : 0,
    minH: manual && orient === 'horizontal' ? sizePx(o.minVizHeight, 75) : undefined,
    // Grafana 13 draws the series behind the gauge unless the option is off
    sparkOn: o.sparkline !== false,
    thresholdLabels: o.showThresholdLabels === true,
    neutral: typeof o.neutral === 'number' && Number.isFinite(o.neutral) ? o.neutral : null,
  }
}

/** What a bar gauge reads of its options besides the value ones: the unfilled part, the value hidden, and its sizes (by hand or the defaults). */
export function barGaugeFlagsOf(o: Opts): { unfilled: boolean; valueHidden: boolean; minH: number; maxH: number; minW: number } {
  const manual = o.sizing === 'manual'
  return {
    unfilled: o.showUnfilled !== false,
    valueHidden: o.valueMode === 'hidden',
    minH: manual ? sizePx(o.minVizHeight, 16) : 16,
    maxH: manual ? sizePx(o.maxVizHeight, 300) : 40,
    minW: manual ? sizePx(o.minVizWidth, 8) : 24,
  }
}

/** What a stat reads of its options besides the value ones: whether it shows the percent change and how its text is placed. */
export function statFlagsOf(o: Opts): { percentChange: boolean; justify: 'auto' | 'center' } {
  return { percentChange: o.showPercentChange === true, justify: o.justifyMode === 'center' ? 'center' : 'auto' }
}
