// The time series panel's settings and the uPlot options made of them (TimeseriesPanel draws with these).

import uPlot from 'uplot'

import { formatField, formattedText } from '../format'
import type { At } from '@/utils/valueFormat'
import { axisWord, mergedCustom, optionsOf, seriesText, type PanelProps, type SeriesField } from './common'
import type { Thresholds } from '../model'
import { drawThresholdBands, hiddenFrom, HOVER_PROXIMITY_PX, percentBands, seriesAtPointer, withinReach, type StackMode, type StackPlan, type ThresholdBand, type ThresholdsShown } from './seriesDraw'

// Under forced colours every series is the one system colour: a dash per series tells them apart.
export const DASHES = [[], [6, 3], [2, 3], [8, 3, 2, 3], [12, 4], [1, 2], [6, 2, 2, 2], [10, 2], [3, 5], [4, 2, 1, 2]]

// fieldConfig.defaults.custom of a Grafana time series panel, which the import keeps in the panel's ext.
export interface Custom {
  drawStyle?: 'line' | 'bars' | 'points'
  lineWidth?: number
  fillOpacity?: number
  showPoints?: 'auto' | 'always' | 'never'
  spanNulls?: boolean | number
  lineInterpolation?: 'linear' | 'smooth' | 'stepBefore' | 'stepAfter'
  stacking?: { mode?: string; group?: string }
  // where a series is left out: the drawing (and the y range), the legend's rows, the tooltip's rows (an override's custom.hideFrom)
  hideFrom?: { viz?: boolean; legend?: boolean; tooltip?: boolean }
  // the drawn values only: negative-Y draws them below zero, constant draws the series' last value as a line
  transform?: 'negative-Y' | 'constant'
  axisSoftMin?: number
  axisSoftMax?: number
  axisPlacement?: 'auto' | 'left' | 'right' | 'hidden'
  // log runs on base 10 or 2; symlog is log with a linear stretch of linearThreshold around zero
  scaleDistribution?: { type?: string; log?: number; linearThreshold?: number }
  // a fixed width of the y axis in CSS pixels, its grid lines, its border line, and its colour (text, or the series' own)
  axisWidth?: number
  axisGridShow?: boolean
  axisBorderShow?: boolean
  axisColorMode?: string
  // a bar's share of the space one sample has (0 to 1, 0.6 where none)
  barWidthFactor?: number
  thresholdsStyle?: { mode?: string }
  pointSize?: number
  lineStyle?: { fill?: 'solid' | 'dash' | 'dot'; dash?: number[] }
  // Grafana's "Disconnect values": a hole longer than this many milliseconds breaks the line
  insertNulls?: boolean | number
  // 'scheme' colours the line by the threshold steps it crosses
  gradientMode?: string
  axisLabel?: string
  // Grafana's bar alignment: -1 the bar ends at its time, 0 is centred on it, 1 starts at it
  barAlignment?: -1 | 0 | 1
  // the y axis runs as far below zero as above it
  axisCenteredZero?: boolean
  showValues?: boolean
  // every series' area is filled down to the series of this display name (an override's custom.fillBelowTo is the one series)
  fillBelowTo?: string
}

/** With showValues on, a bar's value is drawn only where the bar is at least this many CSS pixels wide (less is crowded). */
export const BAR_VALUE_MIN_PX = 28

/** The dash a line style draws with (solid is none); forced colours still give each series its own dash. */
export function lineDashOf(c: Custom): number[] | undefined {
  const f = c.lineStyle?.fill
  const own = Array.isArray(c.lineStyle?.dash) ? c.lineStyle.dash.filter((n) => Number.isFinite(n) && n >= 0) : []
  return f === 'dash' || f === 'dot' ? (own.length > 0 ? own : f === 'dash' ? [10, 10] : [0, 10]) : undefined
}

/**
 * The newest span of a series that is still being filled: the last step before now, when the data ends within a step of it.
 * Null where the data ended earlier (a finished range has no partial bucket) or has no step.
 */
export function partialSpan(times: ArrayLike<number>, nowSec: number): { fromSec: number; toSec: number } | null {
  if (times.length < 2) return null
  const last = times[times.length - 1]
  const step = last - times[times.length - 2]
  if (!(step > 0) || nowSec - last > step || nowSec < last) return null
  return { fromSec: last, toSec: last + step }
}

/** How the thresholds are shown on the graph: Grafana's seven styles, the dashed ones as their plain kind (the lines here are always dashed). */
export function thresholdsShownOf(c: Custom): ThresholdsShown {
  const m = c.thresholdsStyle?.mode ?? 'off'
  if (m === 'line' || m === 'dashed' || m === 'line+area' || m === 'dashed+area' || m === 'area') {
    return m === 'area' ? 'area' : m.endsWith('+area') ? 'line+area' : 'line'
  }
  return 'off'
}

/** The series whose thresholds a graph draws, and how: the first one its settings (the panel's, or an override's) ask them for. */
export function thresholdLead(fields: readonly SeriesField[], custom: Custom): { at: number; shown: ThresholdsShown } {
  for (let i = 0; i < fields.length; i++) {
    const shown = thresholdsShownOf(mergedCustom(custom, fields[i].over))
    if (shown !== 'off') return { at: i, shown }
  }
  return { at: 0, shown: fields.length === 0 ? thresholdsShownOf(custom) : 'off' }
}

/** The order the tooltip's options write; undefined where they write none. */
export function writtenSortOf(panel: PanelProps['panel']): 'asc' | 'desc' | undefined {
  const sort = (optionsOf(panel).tooltip as { sort?: unknown } | undefined)?.sort
  return sort === 'asc' || sort === 'desc' ? sort : undefined
}

export function customOf(panel: PanelProps['panel']): Custom {
  return ((panel.ext ?? {})['fieldConfig.defaults.custom'] ?? {}) as Custom
}

const LINE_MIN = 1.5
const LINE_MAX = 10

/** A line's width in pixels: 0 draws no line, a thinner one than reads on the light ground is 1.5 (DESIGN.md), none written is 1.5. */
export const lineWidthOf = (width: number | undefined): number => (width === 0 ? 0 : Math.min(LINE_MAX, Math.max(LINE_MIN, width ?? LINE_MIN)))

/**
 * The width of a legend value column in characters: its longest value or its header, 7 at the fewest and 14 at most.
 * A value in a date unit may take 26, the length of "2026-12-28 22:58:30 +09:00": a date cut short reads as another.
 */
export function legendValueChars(head: number, values: ReadonlyArray<{ chars: number; date: boolean }>): number {
  return Math.max(7, Math.min(14, head), ...values.map((v) => Math.min(v.date ? 26 : 14, v.chars)))
}

/** The least width a plot keeps beside a right legend; a narrower panel has its legend below it. */
export const PLOT_MIN_PX = 240

/**
 * Whether a right legend stays on the right in a row `width` px wide (0 = not measured yet: it stays). The table's
 * least is its name column (`nameNeed` characters, 8 at the fewest, about 7px a character in 12px text) and its value columns (`valuesRem`); a list legend
 * takes 40% at most, so the plot's 60% must reach PLOT_MIN_PX; 8px is the gap.
 */
export function legendFitsRight(width: number, table: boolean, valuesRem: number, nameNeed = 8): boolean {
  if (width <= 0) return true
  const legendLeast = table ? nameNeed * 7 + valuesRem * 16 : PLOT_MIN_PX * (2 / 3)
  return width >= PLOT_MIN_PX + 8 + legendLeast
}

/** The legend column that reads the value at the cursor while it is on the plot: the Last one, else the first (-1 off the plot or with no column). */
export function legendCursorColumn(calcs: string[], onPlot: boolean): number {
  if (!onPlot || calcs.length === 0) return -1
  return Math.max(0, calcs.findIndex((c) => c === 'lastNotNull' || c === 'last'))
}

/** Series `i`'s value at the cursor's time index `at`, as the legend writes it ('-' where it has none). */
export function legendValueAt(series: (number | null | undefined)[][], fields: Pick<SeriesField, 'unit' | 'decimals' | 'mappings' | 'noValue' | 'zone' | 'nowMs'>[], at: number | null, i: number): string {
  return at === null ? fields[i]?.noValue || '-' : seriesText(series[i]?.[at] ?? null, fields[i])
}

/** The legend the panel's options ask for: hidden, a list or a table with calcs, below or to the right. */
export function legendOf(panel: PanelProps['panel']): { show: boolean; table: boolean; right: boolean; calcs: string[] } {
  const legend = (optionsOf(panel).legend ?? {}) as { showLegend?: boolean; displayMode?: string; placement?: string; calcs?: string[] }
  return {
    show: legend.showLegend !== false && legend.displayMode !== 'hidden',
    table: legend.displayMode === 'table',
    right: legend.placement === 'right',
    calcs: Array.isArray(legend.calcs) ? legend.calcs : [],
  }
}

/** The panel `ext` key of the tooltip settings Kubeast adds to Grafana's: showTotal, showPercent, sharedMode (all or filtered). */
export const TOOLTIP_EXT_KEY = 'kubeast.tooltip'

/** The tooltip the panel's options ask for: all series or one, none; ordered by value (Grafana's default is descending) or as drawn. */
export function tooltipOf(panel: PanelProps['panel']): { mode: 'multi' | 'single' | 'none'; sort: 'desc' | 'asc' | 'none'; hideZeros: boolean; maxWidth?: number; maxHeight?: number; hoverProximity: number; showTotal: boolean; showPercent: boolean; sharedMode: 'all' | 'filtered' } {
  const tip = (optionsOf(panel).tooltip ?? {}) as { mode?: string; sort?: string; hideZeros?: boolean; maxWidth?: unknown; maxHeight?: unknown; hoverProximity?: unknown }
  // Kubeast's own tooltip settings are not Grafana's: they live in the panel's `ext` (`kubeast.tooltip`), never in its tooltip options
  const own = ((panel.ext ?? {})[TOOLTIP_EXT_KEY] ?? {}) as { showTotal?: unknown; showPercent?: unknown; sharedMode?: unknown }
  const size = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined)
  return {
    mode: tip.mode === 'single' || tip.mode === 'none' ? tip.mode : 'multi',
    sort: tip.sort === 'asc' || tip.sort === 'none' ? tip.sort : 'desc',
    hideZeros: tip.hideZeros === true,
    // Grafana's Hover proximity (pixels the pointer may be from a sample); none asks the 30 the tooltip always had
    hoverProximity: size(tip.hoverProximity) ?? HOVER_PROXIMITY_PX,
    showTotal: own.showTotal === true,
    showPercent: own.showPercent === true,
    sharedMode: own.sharedMode === 'filtered' ? 'filtered' : 'all',
    ...(size(tip.maxWidth) ? { maxWidth: size(tip.maxWidth) } : {}),
    ...(size(tip.maxHeight) ? { maxHeight: size(tip.maxHeight) } : {}),
  }
}

/**
 * The time zones of the time axis: the panel's `options.timezone` list (Grafana's "Time zone" axis option, one or more; the
 * option's JSON key is not in Grafana's documentation, so it is the key its panel schema is understood to use) in which an empty
 * entry or `default` is the dashboard's zone. The first is the axis' own zone, the rest are further rows of labels, once each.
 * With no list the axis is the dashboard's alone. Names are as the dashboard reads them (utc, browser, an IANA name).
 */
export function zonesOf(panel: PanelProps['panel'], dashboard: string | undefined): { main: string | undefined; extra: string[] } {
  const raw = optionsOf(panel).timezone
  const list = Array.isArray(raw) ? raw.filter((z): z is string => typeof z === 'string') : []
  if (list.length === 0) return { main: dashboard, extra: [] }
  const named = list.map((z) => (z === '' || z === 'default' ? dashboard ?? 'browser' : z))
  return { main: named[0], extra: [...new Set(named.slice(1))].filter((z) => z !== named[0]) }
}

/** The tick labels of the time axis in `zone` (utc, browser or an IANA name): the day too where the ticks are more than two days apart in all. */
export function zoneTicks(zone: string, splits: number[]): string[] {
  const span = splits.length > 1 ? splits[splits.length - 1] - splits[0] : 0
  const text = uPlot.fmtDate(span > 2 * 86400 ? '{MM}-{DD} {HH}:{mm}' : '{HH}:{mm}')
  const iana = zone === 'utc' ? 'Etc/UTC' : zone === 'browser' ? undefined : zone
  return splits.map((s) => text(iana ? uPlot.tzDate(new Date(s * 1e3), iana) : new Date(s * 1e3)))
}

/** The path builder of the panel's draw style and line interpolation; undefined is uPlot's straight line. */
export function pathsOf(c: Custom): uPlot.Series.PathBuilder | undefined {
  if (c.drawStyle === 'bars') return uPlot.paths.bars?.({ size: [set(c.barWidthFactor) && c.barWidthFactor > 0 && c.barWidthFactor <= 1 ? c.barWidthFactor : 0.6, 100], align: c.barAlignment === -1 || c.barAlignment === 1 ? c.barAlignment : 0 })
  if (c.drawStyle === 'points') return () => null
  if (c.lineInterpolation === 'smooth') return uPlot.paths.spline?.()
  if (c.lineInterpolation === 'stepBefore') return uPlot.paths.stepped?.({ align: -1 })
  if (c.lineInterpolation === 'stepAfter') return uPlot.paths.stepped?.({ align: 1 })
  return undefined
}

/** A y-axis tick: the unit's text, and where no decimals are fixed the zeros after the point dropped (0.500 reads 0.5, 2.0 reads 2). */
export function tickText(v: number, unit?: string, decimals?: number | null, at?: At): string {
  const f = formatField(v, { ...at, unit, decimals: decimals ?? undefined })
  if (decimals != null || f.words) return formattedText(f)
  // only the mantissa: an exponent (1.5e-10) keeps its digits
  const [mantissa, ...exponent] = f.text.split(/(?=e)/i)
  const trimmed = mantissa.includes('.') ? mantissa.replace(/0+$/, '').replace(/\.$/, '') : mantissa
  return formattedText({ ...f, text: trimmed + exponent.join('') })
}

export interface PlotArgs {
  // where and when an axis writes a date, read at each drawing
  at?: () => At
  width: number
  height: number
  fields: SeriesField[]
  // each series' colour and fill as the canvas reads them (resolveColor)
  colors: string[]
  fills: (string | undefined)[]
  axis: string
  grid: string
  custom: Custom
  hidden: Set<number>
  forced: boolean
  fromSec: number
  toSec: number
  timezone?: string
  // further time zones the time axis is drawn in, one axis row each (zonesOf)
  extraZones?: string[]
  // how far (CSS pixels) the pointer may be from a sample for the tooltip to read it (tooltip.hoverProximity)
  hoverProximity?: number
  syncKey?: string
  // the data index under the pointer and the y value there (none where the cursor is not on the plot)
  onCursor?: (idx: number | null, y?: number | null, u?: uPlot) => void
  // stacked series are drawn one on the next: a band fills between each and the one below
  stack?: StackMode
  // each series' own stacking (stackPlanOf); the panel's `stack` for every series where none
  plan?: StackPlan[]
  // the newest, still-filling span is shaded, found at each draw from the data the plot holds then (a refresh goes in with setData)
  partial?: boolean
  nowSec?: () => number
  // resolves a token to the colour the canvas reads (a line coloured by its threshold steps)
  colourOf?: (token: string) => string
  // the panel's colour mode (fieldDefaults.color.mode); a series an override colours takes its own
  colouring?: string
  // a y tick a value mapping names exactly is written in its words (switch axisText)
  mappedAxis?: boolean
  // the thresholds as lines and regions over the graph
  // `auto`: percentage steps of a field with no min or max, whose bands come from the data drawn (the range callback and the draw hook ask `percentBands`), so `bands` is empty then
  thresholdLayer?: { shown: ThresholdsShown; solid?: boolean; member?: number; bands: ThresholdBand[]; colour: (token: string) => string; auto?: { thresholds: Thresholds; min: number | null; max: number | null } }
  // the pointer moved over the plot (the exemplars' hit test reads u.cursor), and the plot was drawn (their layer)
  onPointer?: (u: uPlot) => void
  onDraw?: (u: uPlot) => void
  // a span of the time axis was dragged (seconds since 1970); none turns the drag off
  onSelect?: (fromSec: number, toSec: number) => void
}

// A dragged span of at least 5 pixels is given to the view and the selection box is cleared; a smaller one is a click.
export function pickSpan(u: uPlot, pick: (fromSec: number, toSec: number) => void): void {
  const { left, width } = u.select
  if (width < 5) {
    if (width > 0) u.setSelect({ left: 0, top: 0, width: 0, height: 0 }, false)
    return
  }
  const from = u.posToVal(left, 'x')
  const to = u.posToVal(left + width, 'x')
  u.setSelect({ left: 0, top: 0, width: 0, height: 0 }, false)
  pick(from, to)
}

/** What a click on the plot is about, taken at the moment of the click (its action may run later): the sample and height under the pointer, the exemplar's trace, where the button went down. */
export interface ClickSnap {
  down: { x: number; y: number } | null
  idx: number | null
  top: number
  trace: string | undefined
}

/** The click on the plot: one that ended a drag of 5px or more (the zoom) opens nothing, else an exemplar's trace opens, else the point menu. */
export function plotClick(read: { down: () => { x: number; y: number } | null; trace: () => string | undefined; openTrace: () => ((id: string) => void) | undefined; point: (e: MouseEvent) => void }) {
  return (e: MouseEvent): void => {
    const d = read.down()
    if (d && Math.hypot(e.clientX - d.x, e.clientY - d.y) >= 5) return
    const id = read.trace()
    const open = read.openTrace()
    if (id && open) {
      open(id)
      return
    }
    read.point(e)
  }
}

/** A resolved colour at a fifth of its strength, mixed by the canvas itself. */
export function translucent(colour: string, percent = 20): string {
  return `color-mix(in srgb, ${colour} ${percent}%, transparent)`
}

/** The series `of` is filled down to (-1: none). Of several clusters, the one of its own cluster: the name is saved without it. */
export function belowIndex(fields: readonly SeriesField[], of: SeriesField): number {
  const at = of.cluster === undefined ? -1 : of.name.lastIndexOf(` · ${of.cluster}`)
  const tail = at < 0 ? '' : of.name.slice(at)
  const same = of.cluster === undefined ? -1 : fields.findIndex((g) => g.cluster === of.cluster && g.name === `${of.fillBelowTo}${tail}`)
  return same >= 0 ? same : fields.findIndex((g) => g.name === of.fillBelowTo)
}

/**
 * The bands an override's fillBelowTo asks for: the area of a series filled down to another one, named by its
 * display name. A name no series has, or the series itself, asks for nothing.
 */
export function fillBelowBands(fields: SeriesField[], fills: (string | undefined)[], colors: string[]): uPlot.Band[] {
  const out: uPlot.Band[] = []
  fields.forEach((f, i) => {
    if (!f.fillBelowTo) return
    const j = belowIndex(fields, f)
    if (j < 0 || j === i) return
    out.push({ series: [i + 1, j + 1], fill: fills[i] ?? translucent(colors[i]) })
  })
  return out
}

const set = (v: number | null | undefined): v is number => v !== null && v !== undefined

/** A range that reaches as far below zero as above: the larger of the two distances from zero each way (0 to 1 where both are 0). */
export function centeredRange(lo: number, hi: number): [number, number] {
  const m = Math.max(Math.abs(lo), Math.abs(hi))
  return m > 0 ? [-m, m] : [0, 1]
}

/**
 * A y range that has room: where lo is not below hi (a hard min of 0 over values that are all 0, or a hard min above a hard
 * max) the range is widened, because a collapsed or reversed one puts every point at NaN and nothing is drawn. The side that
 * was set hard stays; two hard sides that disagree are given up for the data's own range. A range with no number in it
 * (no data yet) is 0 to 1.
 */
export function roomyRange(lo: number, hi: number, hardLo: boolean, hardHi: boolean, dataLo: number, dataHi: number): [number, number] {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [0, 1]
  if (lo < hi) return [lo, hi]
  if (hardLo && hardHi && lo > hi && Number.isFinite(dataLo) && Number.isFinite(dataHi)) {
    if (dataLo < dataHi) return [dataLo, dataHi]
    lo = dataLo
    hi = dataHi
    hardLo = false
    hardHi = false
  }
  const room = (v: number) => (Math.abs(v) > 0 ? Math.abs(v) * 0.1 : 1)
  return hardHi && !hardLo ? [hi - room(hi), hi] : [lo, lo + room(lo)]
}

/**
 * The indexes of the samples a line cannot show: a value with a hole (or the edge) on both sides, which a line has no
 * segment to draw. With spanGaps the line joins the holes, so only a series of one sample is such. Null where there are none.
 */
export function isolatedIndexes(values: ArrayLike<number | null | undefined>, spanGaps = false): number[] | null {
  const has = (i: number) => i >= 0 && i < values.length && values[i] !== null && values[i] !== undefined && Number.isFinite(values[i] as number)
  const out: number[] = []
  if (spanGaps) {
    let count = 0
    let at = -1
    for (let i = 0; i < values.length; i++) if (has(i)) { count++; at = i }
    return count === 1 ? [at] : null
  }
  // the series' own sample next to i: an undefined time is another series' and is passed over
  const beside = (i: number, d: 1 | -1) => {
    let j = i + d
    while (j >= 0 && j < values.length && values[j] === undefined) j += d
    return j
  }
  for (let i = 0; i < values.length; i++) if (has(i) && !has(beside(i, -1)) && !has(beside(i, 1))) out.push(i)
  return out.length > 0 ? out : null
}

/**
 * Draws each bar's value above it (below a negative one) after the bars: always, or with auto where a bar is
 * BAR_VALUE_MIN_PX wide at least. Returns how many it drew.
 */
export function drawBarValues(
  u: Pick<uPlot, 'ctx' | 'bbox' | 'valToPos' | 'data' | 'series'>,
  opts: { mode: 'auto' | 'always'; align: -1 | 0 | 1; colour: string; text: (v: number, seriesIdx: number) => string },
  pxRatio: number,
): number {
  const times = u.data[0] as ArrayLike<number>
  if (times.length === 0) return 0
  const slot = u.bbox.width / pxRatio / times.length
  const barPx = slot * 0.6
  if (opts.mode === 'auto' && barPx < BAR_VALUE_MIN_PX) return 0
  const { ctx, bbox } = u
  ctx.save()
  ctx.beginPath()
  ctx.rect(bbox.left, bbox.top - 14 * pxRatio, bbox.width, bbox.height + 28 * pxRatio)
  ctx.clip()
  ctx.fillStyle = opts.colour
  ctx.font = `${11 * pxRatio}px sans-serif`
  ctx.textAlign = 'center'
  let drawn = 0
  const shift = (opts.align * barPx * pxRatio) / 2
  for (let s = 1; s < u.series.length; s++) {
    if (u.series[s].show === false) continue
    const ys = u.data[s] as ArrayLike<number | null | undefined>
    for (let i = 0; i < times.length; i++) {
      const v = ys[i]
      if (v === null || v === undefined || !Number.isFinite(v)) continue
      const x = u.valToPos(times[i], 'x', true) + shift
      const y = u.valToPos(v, 'y', true)
      ctx.textBaseline = v < 0 ? 'top' : 'bottom'
      ctx.fillText(opts.text(v, s - 1), x, v < 0 ? y + 2 * pxRatio : y - 2 * pxRatio)
      drawn++
    }
  }
  ctx.restore()
  return drawn
}

/** The data index the tooltip reads: the one uPlot snapped to, unless the pointer is more than HOVER_PROXIMITY_PX from that sample. */
export function sampleUnderPointer(u: uPlot, reach = HOVER_PROXIMITY_PX): number | null {
  const idx = u.cursor.idx ?? null
  if (idx === null) return null
  // a stand-in plot that holds no data or scale reads as the sample uPlot gave
  const held = u as Partial<Pick<uPlot, 'data' | 'valToPos'>>
  const t = held.data?.[0]?.[idx]
  if (t === undefined || typeof held.valToPos !== 'function') return idx
  return withinReach(u.cursor.left ?? -1, u.valToPos(t, 'x'), reach) ? idx : null
}

/** The y scale series k (index in the data) is drawn against; undefined for a plot that holds no series (a stand-in). */
export function scaleOfSeries(u: Pick<uPlot, 'series'>, k: number): string | undefined {
  return (u.series as uPlot.Series[] | undefined)?.[k + 1]?.scale
}

/**
 * The series under the pointer, read from the values as they are drawn (an override's negative-Y or constant, stacking) and
 * against each series' own y scale: the nearest one on the screen. Null with the pointer off the plot or no sample.
 */
export function pointedSeriesOf(u: uPlot, idx: number | null, plotSeries: (number | null)[][], hidden: ReadonlySet<number>, mode: StackMode, at?: number): number | null {
  const top = at ?? u.cursor.top ?? -1
  if (idx === null || top < 0) return null
  const y = u.posToVal(top, 'y')
  const px = plotSeries.length > 0 && scaleOfSeries(u, 0) !== undefined && typeof u.valToPos === 'function'
    ? { top, pos: (k: number, v: number) => u.valToPos(v, scaleOfSeries(u, k) ?? 'y', false) }
    : undefined
  return seriesAtPointer(idx, y, plotSeries, hidden, mode, px)
}

/** One y axis: the series (by index) that are drawn against it, their unit, side and the draw settings of the first of them. */
export interface AxisGroup {
  members: number[]
  unit: string | undefined
  side: 'left' | 'right' | 'hidden'
  custom: Custom
}

/**
 * The y axes the series need: those with the same unit and the same side (an override's `unit` and `custom.axisPlacement`)
 * share one, so a series in bytes and one in percent are each read against a scale of their own. The first group is the
 * first series' (scale y); a panel whose series all agree has one axis, as before.
 */
export function axisGroupsOf(fields: SeriesField[], custom: Custom): AxisGroup[] {
  const groups: AxisGroup[] = []
  // no scale written is the linear one, and a log scale with no base is base 10
  const scaleKey = (d: Custom['scaleDistribution']) => (d?.type === 'log' ? `log${d.log === 2 ? 2 : 10}` : d?.type === 'symlog' ? `symlog${d.linearThreshold ?? 1}` : 'linear')
  // placement auto: the left axis goes to the first unit and the right axis to the units that follow (Grafana's rule)
  let autoUnit: string | undefined
  let autoSeen = false
  fields.forEach((f, i) => {
    const c = mergedCustom(custom, f.over)
    const auto = c.axisPlacement === undefined || c.axisPlacement === 'auto'
    if (auto && !autoSeen) {
      autoSeen = true
      autoUnit = f.unit
    }
    const side = c.axisPlacement === 'right' ? 'right' : c.axisPlacement === 'hidden' ? 'hidden' : auto && f.unit !== autoUnit ? 'right' : 'left'
    const at = groups.find((g) => g.unit === f.unit && g.side === side && scaleKey(g.custom.scaleDistribution) === scaleKey(c.scaleDistribution))
    if (at) {
      at.members.push(i)
      // a label or a soft end an override gives any series of the axis is the axis'
      if (at.custom.axisLabel === undefined && c.axisLabel !== undefined) at.custom = { ...at.custom, axisLabel: c.axisLabel }
      if (set(c.axisSoftMin) && !(set(at.custom.axisSoftMin) && at.custom.axisSoftMin <= c.axisSoftMin)) at.custom = { ...at.custom, axisSoftMin: c.axisSoftMin }
      if (set(c.axisSoftMax) && !(set(at.custom.axisSoftMax) && at.custom.axisSoftMax >= c.axisSoftMax)) at.custom = { ...at.custom, axisSoftMax: c.axisSoftMax }
    } else groups.push({ members: [i], unit: f.unit, side, custom: c })
  })
  return groups.length > 0 ? groups : [{ members: [], unit: undefined, side: custom.axisPlacement === 'right' ? 'right' : custom.axisPlacement === 'hidden' ? 'hidden' : 'left', custom }]
}

/** The smallest and largest finite value of the series a plot holds (data[0] is the time column); null where there is none. */
export function dataExtent(data: ArrayLike<ArrayLike<number | null | undefined>>): { min: number; max: number } | null {
  let min = Infinity
  let max = -Infinity
  for (let k = 1; k < data.length; k++) {
    const row = data[k]
    for (let i = 0; i < row.length; i++) {
      const v = row[i]
      if (typeof v !== 'number' || !Number.isFinite(v)) continue
      if (v < min) min = v
      if (v > max) max = v
    }
  }
  return min <= max ? { min, max } : null
}

/** The lowest and highest finite step of the thresholds drawn, which a soft range is widened to; null where there is none. */
export function thresholdBounds(bands: ThresholdBand[]): { lo: number; hi: number } | null {
  const values = bands.flatMap((b) => [b.from, b.to]).filter((v): v is number => v !== null && Number.isFinite(v))
  return values.length > 0 ? { lo: Math.min(...values), hi: Math.max(...values) } : null
}

// kept for each data the plot holds (setData gives a new array), so the series of one draw do not each count every point
const extents = new WeakMap<object, ReturnType<typeof dataExtent>>()
function extentOf(data: uPlot.AlignedData): ReturnType<typeof dataExtent> {
  let found = extents.get(data)
  if (found === undefined) extents.set(data, (found = dataExtent(data)))
  return found
}

/** A stroke or fill that changes colour where the series crosses a threshold step: hard stops down the plot. */
function schemeOf(scale: string, f: SeriesField, colour: (token: string) => string, plain: string) {
  return (u: uPlot): string | CanvasGradient => {
    const { top, height } = u.bbox
    if (!(height > 0)) return plain
    const fromData = f.thresholds?.mode === 'percentage' && (f.min === undefined || f.max === undefined)
    const bands = percentBands(f.thresholds, f.min ?? null, f.max ?? null, fromData ? extentOf(u.data) : null)
    const at = (v: number | null, open: number) => (v === null ? open : Math.min(1, Math.max(0, (u.valToPos(v, scale, true) - top) / height)))
    if (bands.length === 0 || !bands.every((b) => [b.from, b.to].every((v) => v === null || Number.isFinite(u.valToPos(v, scale, true))))) return plain
    const g = u.ctx.createLinearGradient(0, top, 0, top + height)
    // the highest step is at the top of the plot
    for (const b of [...bands].reverse()) {
      g.addColorStop(at(b.to, 0), colour(b.token))
      g.addColorStop(at(b.from, 1), colour(b.token))
    }
    return g
  }
}

/** uPlot's options for the panel's series. */
export function plotOptions(args: PlotArgs): uPlot.Options {
  const { custom, fields } = args
  const first = fields[0]
  const tz = args.timezone && args.timezone !== 'browser' ? (args.timezone === 'utc' ? 'Etc/UTC' : args.timezone) : undefined
  const stack = args.stack ?? 'none'
  // the y axes: series with the same unit and side share one (an override's unit or custom.axisPlacement starts another); the first is scale y
  const layerBounds = args.thresholdLayer && args.thresholdLayer.shown !== 'off' ? thresholdBounds(args.thresholdLayer.bands) : null
  const axisGroups = axisGroupsOf(fields, custom)
  const scaleName = (g: number) => (g === 0 ? 'y' : `y${g + 1}`)
  const layerGroup = Math.max(0, axisGroups.findIndex((g) => g.members.includes(args.thresholdLayer?.member ?? 0)))
  const scaleOf = (g: AxisGroup, n: number): uPlot.Scale => {
    const c = g.custom
    const dist = c.scaleDistribution
    if (dist?.type === 'log') return { distr: 3, log: dist.log === 2 ? 2 : 10 }
    if (dist?.type === 'symlog') return { distr: 4, asinh: set(dist.linearThreshold) && dist.linearThreshold > 0 ? dist.linearThreshold : 1 }
    const lead = fields[g.members[0]]
    // a stack of shares is 0 to 100 whatever the series' own range; else the field's min and max, widened by the soft ones
    const hardMin = stack === 'percent' ? 0 : lead?.min
    const hardMax = stack === 'percent' ? 100 : lead?.max
    // the first axis also reaches the thresholds, so a drawn line is never off the graph
    let softMin = set(c.axisSoftMin) ? c.axisSoftMin : undefined
    let softMax = set(c.axisSoftMax) ? c.axisSoftMax : undefined
    if (n === layerGroup && layerBounds) {
      softMin = softMin === undefined ? layerBounds.lo : Math.min(softMin, layerBounds.lo)
      softMax = softMax === undefined ? layerBounds.hi : Math.max(softMax, layerBounds.hi)
    }
    const centered = c.axisCenteredZero === true
    // percentage steps with no field min or max are read against the data of the axis, which only the range callback is given
    const auto = n === layerGroup && args.thresholdLayer && args.thresholdLayer.shown !== 'off' ? args.thresholdLayer.auto : undefined
    if (!(centered || set(hardMin) || set(hardMax) || softMin !== undefined || softMax !== undefined || auto)) return {}
    return {
      range: (_u: uPlot, min: number, max: number): uPlot.Range.MinMax => {
        let sMin = softMin
        let sMax = softMax
        const reach = auto ? thresholdBounds(percentBands(auto.thresholds, auto.min, auto.max, { min, max })) : null
        if (reach) {
          sMin = sMin === undefined ? reach.lo : Math.min(sMin, reach.lo)
          sMax = sMax === undefined ? reach.hi : Math.max(sMax, reach.hi)
        }
        const lo = set(hardMin) ? hardMin : sMin !== undefined ? Math.min(min, sMin) : min
        const hi = set(hardMax) ? hardMax : sMax !== undefined ? Math.max(max, sMax) : max
        return centered ? centeredRange(lo, hi) : roomyRange(lo, hi, set(hardMin), set(hardMax), min, max)
      },
    }
  }
  const yScales: Record<string, uPlot.Scale> = {}
  axisGroups.forEach((g, n) => { yScales[scaleName(n)] = scaleOf(g, n) })
  const groupOf = (i: number) => axisGroups.findIndex((g) => g.members.includes(i))
  const hooksDraw: ((u: uPlot) => void)[] = []
  const layer = args.thresholdLayer
  if (layer && layer.shown !== 'off' && (layer.bands.length > 0 || layer.auto)) {
    hooksDraw.push((u) => drawThresholdBands(u, layer.auto ? percentBands(layer.auto.thresholds, layer.auto.min, layer.auto.max, dataExtent(u.data)) : layer.bands, layer.shown, (v) => u.valToPos(v, scaleName(layerGroup), true), layer.colour, uPlot.pxRatio, layer.solid))
  }
  if (args.partial) {
    hooksDraw.push((u) => {
      const partial = partialSpan(u.data[0] as ArrayLike<number>, (args.nowSec ?? (() => Date.now() / 1000))())
      if (!partial) return
      const x0 = u.valToPos(partial.fromSec, 'x', true)
      const x1 = Math.min(u.valToPos(partial.toSec, 'x', true), u.bbox.left + u.bbox.width)
      if (!(x1 > x0)) return
      const ctx = u.ctx
      ctx.save()
      ctx.fillStyle = args.axis
      ctx.globalAlpha = 0.12
      ctx.fillRect(x0, u.bbox.top, x1 - x0, u.bbox.height)
      ctx.restore()
    })
  }
  // off unless asked; not on stacked bars, whose data here is the running total and not the bar's own value
  if (custom.drawStyle === 'bars' && custom.showValues === true && stack === 'none' && !args.forced) {
    const mode = 'auto' as const
    const align = custom.barAlignment === -1 || custom.barAlignment === 1 ? custom.barAlignment : 0
    hooksDraw.push((u) => drawBarValues(u, { mode, align, colour: args.axis, text: (v, i) => tickText(v, fields[i]?.unit, fields[i]?.decimals) }, uPlot.pxRatio))
  }
  if (args.onDraw) hooksDraw.push((u) => args.onDraw?.(u))
  // each series stacks by its own mode and group (an override's custom.stacking); the series just under it in its group is the one its band fills down to
  const plan: StackPlan[] = args.plan ?? fields.map(() => ({ mode: stack, group: 'A' }))
  const under = (i: number): number => {
    if (plan[i]?.mode === 'none') return -1
    for (let j = i - 1; j >= 0; j--) if (plan[j]?.mode !== 'none' && plan[j]?.group === plan[i]?.group && !!plan[j]?.negative === !!plan[i]?.negative) return j
    return -1
  }
  const vizOff = hiddenFrom(fields, 'viz')
  const stackBands: uPlot.Band[] = args.forced ? [] : fields.flatMap((_, i) => (under(i) >= 0 && args.fills[i] ? [{ series: [i + 1, under(i) + 1] as [number, number], fill: args.fills[i] }] : []))
  const below = args.forced ? [] : fillBelowBands(fields, args.fills, args.colors)
  const bands: uPlot.Band[] = [...stackBands, ...below]
  const belowOf = new Set(below.map((b) => b.series[0] - 1))
  return {
    width: args.width,
    height: args.height,
    ...(tz ? { tzDate: (ts: number) => uPlot.tzDate(new Date(ts * 1e3), tz) } : {}),
    scales: { x: { time: true, min: args.fromSec, max: args.toSec }, ...yScales },
    ...(bands.length > 0 ? { bands } : {}),
    series: [
      {},
      ...fields.map((f, i) => {
        // the panel's draw settings with this series' overrides on top
        const c = mergedCustom(custom, f.over)
        const pointsOn = c.drawStyle === 'points' || c.showPoints === 'always'
        const scale = scaleName(Math.max(0, groupOf(i)))
        // the bands of the thresholds are drawn only where the series is coloured by them
        const colouring = f.colouring ?? (f.pinned ? undefined : args.colouring)
        const scheme = c.gradientMode === 'scheme' && colouring === 'thresholds' && !args.forced && args.colourOf && (f.thresholds?.steps.length ?? 0) > 1 ? args.colourOf : undefined
        const fill = args.forced || under(i) >= 0 || belowOf.has(i) ? undefined : args.fills[i]
        return {
          label: f.name,
          stroke: scheme ? schemeOf(scale, f, scheme, args.colors[i]) : args.colors[i],
          width: lineWidthOf(c.lineWidth),
          fill: fill && scheme ? schemeOf(scale, f, (token) => translucent(scheme(token), Math.min(100, c.fillOpacity ?? 0)), fill) : fill,
          dash: args.forced ? DASHES[i % DASHES.length] : lineDashOf(c),
          spanGaps: c.spanNulls === true,
          // hidden in the legend, or left out of the drawing by the series' own hideFrom (which also keeps it out of the y range)
          show: !args.hidden.has(i) && !vizOff.has(i),
          // a line has no segment for a sample with holes on both sides: those alone get a point, unless points are shown anyway
          points: {
            show: pointsOn,
            ...(!pointsOn && c.drawStyle !== 'bars' ? { filter: (u: uPlot, si: number) => isolatedIndexes(u.data[si] as ArrayLike<number | null | undefined>, c.spanNulls === true) } : {}),
            ...(set(c.pointSize) ? { size: c.pointSize } : {}),
          },
          paths: pathsOf(c),
          scale,
        }
      }),
    ],
    axes: [
      // space: the least width of a tick, so two time labels do not run into each other (uPlot's own is 50px)
      { space: 70, stroke: args.axis, grid: { stroke: args.grid, width: 1 }, ticks: { stroke: args.grid, width: 1 } },
      // one more row of time labels for each further zone the panel asks for, on the same x scale
      ...(args.extraZones ?? []).map((zone): uPlot.Axis => ({
        scale: 'x',
        side: 2,
        stroke: args.axis,
        grid: { show: false },
        ticks: { show: false },
        label: zone === 'utc' ? 'UTC' : zone,
        labelSize: 16,
        labelFont: '11px sans-serif',
        size: 20,
        values: (_u: uPlot, splits: number[]) => zoneTicks(zone, splits),
      })),
      ...axisGroups.map((g, n): uPlot.Axis => {
        const lead = fields[g.members[0]] ?? first
        const c = g.custom
        // axisColorMode series: the axis takes the colour of the first series on it
        const stroke = c.axisColorMode === 'series' && !args.forced && args.colors[g.members[0]] ? args.colors[g.members[0]] : args.axis
        return {
          scale: scaleName(n),
          stroke,
          // one set of grid lines (the first axis'), so a second axis does not draw its own over it
          grid: { show: n === 0 && c.axisGridShow !== false, stroke: args.grid, width: 1 },
          ticks: { stroke: args.grid, width: 1 },
          ...(c.axisBorderShow === true ? { border: { show: true, stroke: args.axis, width: 1 } } : {}),
          // wide enough for the widest number drawn (about 8px a character, over the measured 7.55, and a margin), never under 40; uPlot adds labelSize itself; a width the document sets is kept
          size: set(c.axisWidth) && c.axisWidth > 0 ? c.axisWidth : (_u: uPlot, values: string[] | null) => Math.max(40, 8 * Math.max(0, ...(values ?? []).map((v) => v.length)) + 20),
          ...(c.axisLabel ? { label: c.axisLabel, labelSize: 20, labelFont: '12px sans-serif' } : {}),
          side: g.side === 'right' ? 1 : 3,
          show: g.side !== 'hidden',
          values: (_u: uPlot, splits: number[]) => splits.map((v) => (args.mappedAxis && stack !== 'percent' ? axisWord(v, lead?.mappings) : undefined) ?? tickText(v, stack === 'percent' ? 'percent' : lead?.unit, stack === 'percent' ? 0 : lead?.decimals, args.at?.() ?? lead)),
        }
      }),
    ],
    legend: { show: false },
    // a legend entry under the pointer or the keys' focus dims the other series (setSeries with focus); nothing is dimmed otherwise
    focus: { alpha: 0.3 },
    // dragging along the time axis picks a span (onSelect), which the view makes the range; uPlot itself zooms nothing
    // (setScale false): the new range comes back as fromSec and toSec. drag.click is a no-op: uPlot's own stops the click after any
    // pointer movement, and the panel's click handler already tells a click from a drag (under 5px a click, from 5px a zoom)
    cursor: { drag: { x: !!args.onSelect, y: false, setScale: false, click: () => {} },...(args.syncKey ? { sync: { key: args.syncKey } } : {}) },
    ...(args.onCursor || args.onPointer || hooksDraw.length > 0 || args.onSelect
      ? {
          hooks: {
            ...(args.onSelect ? { setSelect: [(u: uPlot) => pickSpan(u, args.onSelect as (fromSec: number, toSec: number) => void)] } : {}),
            ...(args.onCursor || args.onPointer ? { setCursor: [(u: uPlot) => { args.onCursor?.(sampleUnderPointer(u, args.hoverProximity),(u.cursor.top ?? -1) >= 0 ? u.posToVal(u.cursor.top as number, 'y') : null, u); args.onPointer?.(u) }] } : {}),
            ...(hooksDraw.length > 0 ? { draw: hooksDraw } : {}),
          },
        }
      : {}),
  }
}

/** The exemplar layer as the canvas draws it: the points, their fill and ring, and the one the pointer or keys are on. */
export interface ExemplarLayer {
  points: { t: number; v: number }[]
  fill: string
  ring: string
  active: number | null
  activeRing: string
}

// A point's half width in CSS pixels, and the active one's.
export const EXEMPLAR_SIZE = 4
export const EXEMPLAR_ACTIVE_SIZE = 6

/**
 * Draws the exemplars on the plot's canvas after everything else (uPlot's draw hook): one path of diamonds filled and
 * ringed once, inside the plotting area, a value past the y axis drawn at its edge; then the active point larger with
 * its own ring. No element per point: the pointer finds a point by its position (hitExemplar). Says how many it drew.
 */
export function drawExemplars(u: Pick<uPlot, 'ctx' | 'bbox' | 'valToPos' | 'scales'>, layer: ExemplarLayer, pxRatio: number): number {
  if (layer.points.length === 0) return 0
  const { ctx, bbox } = u
  const yMin = u.scales.y?.min ?? -Infinity
  const yMax = u.scales.y?.max ?? Infinity
  const at = (p: { t: number; v: number }) => [u.valToPos(p.t, 'x', true), u.valToPos(Math.min(yMax, Math.max(yMin, p.v)), 'y', true)]
  const diamond = (x: number, y: number, r: number) => {
    ctx.moveTo(x, y - r)
    ctx.lineTo(x + r, y)
    ctx.lineTo(x, y + r)
    ctx.lineTo(x - r, y)
    ctx.closePath()
  }
  ctx.save()
  ctx.beginPath()
  ctx.rect(bbox.left, bbox.top, bbox.width, bbox.height)
  ctx.clip()
  ctx.beginPath()
  let drawn = 0
  for (const p of layer.points) {
    const [x, y] = at(p)
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < bbox.left || x > bbox.left + bbox.width) continue
    diamond(x, y, EXEMPLAR_SIZE * pxRatio)
    drawn++
  }
  ctx.fillStyle = layer.fill
  ctx.strokeStyle = layer.ring
  ctx.lineWidth = pxRatio
  ctx.fill()
  ctx.stroke()
  const active = layer.active === null ? undefined : layer.points[layer.active]
  if (active) {
    const [x, y] = at(active)
    ctx.beginPath()
    diamond(x, y, EXEMPLAR_ACTIVE_SIZE * pxRatio)
    ctx.fill()
    ctx.strokeStyle = layer.activeRing
    ctx.lineWidth = 2 * pxRatio
    ctx.stroke()
  }
  ctx.restore()
  return drawn
}
