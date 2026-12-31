// What the heatmap, histogram, bar chart and pie chart panels draw, worked out from the series already read: no kind
// asks the store for more than the panel's own queries do. Option names are Grafana's (rowsFrame.layout, bucketCount,
// pieType, stacking, …), so a classic dashboard's panel draws as it was saved and exports back as it came. What a
// kind cannot draw is named in a note on the panel, never dropped without a word.

import { formatTime } from '../zoneTime'
import type { Panel } from '../model'
import { displayValue, seriesToken, tokenOfGrafanaColor } from '../format'
import { valueSet } from './valueOptions'
import { heatmapCounts, labelsOf, sizeMs } from '../transforms/heatmap'
import type { Frame } from '../queries'
import { withGaps } from '../gaps'
import { drawOf, fieldFor, optionsOf, rangeOf, reduced, valueColouring, valueToken, type PanelResult, type SeriesField } from './common'

// A heatmap draws at most this many columns and rows; more are folded (summed rows, averaged columns), so the picture
// stays a few thousand rectangles whatever the series count (the panel itself already holds at most SERIES_MAX).
export const HEAT_MAX_COLS = 80
export const HEAT_MAX_ROWS = 40
// The most bins a heatmap's calculate makes before the rows are folded, and the default.
export const HEAT_MAX_BINS = 100
export const HEAT_DEFAULT_BINS = 20
// The most bins a histogram draws.
export const HIST_MAX_BINS = 100
export const HIST_DEFAULT_BINS = 30
// The most categories a bar chart draws on its time axis (more are averaged together).
export const BAR_MAX_X = 60

const finite = (v: number | null | undefined): v is number => v !== null && v !== undefined && Number.isFinite(v)
const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0

/** The smallest and largest finite value, by a loop: Math.min(...values) throws RangeError past about 120 thousand values. */
export function extentOf(values: Iterable<number | null | undefined>): { min: number; max: number } | null {
  let min = Infinity
  let max = -Infinity
  for (const v of values) {
    if (!finite(v)) continue
    if (v < min) min = v
    if (v > max) max = v
  }
  return min <= max ? { min, max } : null
}

/** The upper bound a series' `le` label names (+Inf is Infinity); null for a series without one. */
export function leOf(frame: Pick<Frame, 'labels'>): number | null {
  const raw = frame.labels.le
  if (raw === undefined) return null
  if (raw === '+Inf' || raw === 'Inf') return Infinity
  const n = Number(raw)
  return Number.isFinite(n) ? n : null
}

export type RowsLayout = 'auto' | 'le' | 'ge' | 'unknown'

export interface HeatRow {
  label: string
  // the bucket's upper bound; null where the row is a series of its own
  upper: number | null
  // the labels of the series the row is; none where the row joins several series or counts raw values
  labels?: Record<string, string>
}

export interface HeatGrid {
  // each column's start, seconds since 1970
  times: number[]
  // bottom row first
  rows: HeatRow[]
  // cells[row][column]; null where nothing was read
  cells: (number | null)[][]
  max: number
  // the rows are Prometheus `le` buckets
  fromLe: boolean
  // ... and they were running totals, turned into counts per bucket
  turned: boolean
  // rows or columns were folded to fit the picture
  folded: boolean
  // what of the panel's options could not be drawn as asked (heatmap note keys)
  notes: string[]
  // each row's share of the height, bottom row first, adding up to 1; none where the rows stand equally tall (yAxis.scale ordinal)
  spans?: number[]
}

function rowsLayoutOf(panel: Panel): RowsLayout {
  const layout = (optionsOf(panel).rowsFrame as { layout?: unknown } | undefined)?.layout
  return layout === 'le' || layout === 'ge' || layout === 'unknown' ? layout : 'auto'
}

/** Whether the answer is made of `le` buckets the heatmap reads as rows: every series has the label, and the layout says so. */
export function isLeBuckets(panel: Panel, frames: readonly Pick<Frame, 'labels'>[]): boolean {
  if (optionsOf(panel).calculate === true || frames.length < 2) return false
  const layout = rowsLayoutOf(panel)
  return layout !== 'unknown' && frames.every((f) => leOf(f) !== null)
}

/** Whether the clusters of the answer count into different `le` bounds: their running totals cannot be added. */
export function leDiffers(frames: readonly Pick<Frame, 'labels' | 'of'>[]): boolean {
  const bounds = new Map<string, Set<number>>()
  for (const f of frames) {
    const upper = leOf(f)
    if (!f.of || upper === null) continue
    bounds.set(f.of.id, (bounds.get(f.of.id) ?? new Set<number>()).add(upper))
  }
  return new Set([...bounds.values()].map((s) => [...s].sort((a, b) => a - b).join())).size > 1
}

// The `le` series as one bucket a bound, ascending. Series that differ in other labels (a query with no sum by (le)) are
// added together at each time first: a bucket is read against the one below it, which must be of the same total.
function bucketsOf(frames: readonly Frame[], placed: (f: Frame) => (number | null)[]): { label: string; upper: number; labels?: Record<string, string>; row: (number | null)[] }[] {
  const by = new Map<number, { label: string; upper: number; labels?: Record<string, string>; row: (number | null)[] }>()
  for (const f of frames) {
    const upper = leOf(f) as number
    const row = placed(f)
    const held = by.get(upper)
    if (!held) by.set(upper, { label: f.labels.le, upper, labels: f.labels, row })
    else {
      held.row = held.row.map((v, c) => (v === null ? row[c] : row[c] === null ? v : v + (row[c] as number)))
      // a sum of several series is no one series
      held.labels = undefined
    }
  }
  return [...by.values()].sort((a, b) => a.upper - b.upper)
}

// Whether the buckets are running totals. A Prometheus histogram's `le` buckets always are (it ends in +Inf), though
// rate() and increase() leave a pair now and then the wrong way round: such a cell is cut to 0, the panel stays turned.
// Without +Inf (or for `ge`) the shape decides: at least 95% of the moments grow with the bound (`ge`: shrink).
export const RUNNING_TOTAL_SHARE = 0.95
function isRunningTotal(series: (number | null)[][], ge: boolean, hasInf: boolean): boolean {
  if (hasInf && !ge) return true
  const width = series[0]?.length ?? 0
  let moments = 0
  let ordered = 0
  for (let c = 0; c < width; c++) {
    let prev: number | null = null
    let inOrder = true
    let seen = 0
    for (const row of series) {
      const v = row[c]
      if (!finite(v)) continue
      seen++
      const slack = 1e-9 * Math.max(1, Math.abs(prev ?? 0))
      if (prev !== null && (ge ? v > prev + slack : v < prev - slack)) inOrder = false
      prev = v
    }
    if (seen < 2) continue
    moments++
    if (inOrder) ordered++
  }
  return moments === 0 || ordered / moments >= RUNNING_TOTAL_SHARE
}

function foldColumns(times: number[], rows: (number | null)[][]): { times: number[]; rows: (number | null)[][]; folded: boolean } {
  if (times.length <= HEAT_MAX_COLS) return { times, rows, folded: false }
  const size = Math.ceil(times.length / HEAT_MAX_COLS)
  const groups = Math.ceil(times.length / size)
  const outTimes: number[] = []
  for (let g = 0; g < groups; g++) outTimes.push(times[g * size])
  const out = rows.map((row) => {
    const next: (number | null)[] = []
    for (let g = 0; g < groups; g++) {
      const part = row.slice(g * size, (g + 1) * size).filter(finite)
      next.push(part.length ? part.reduce((a, b) => a + b, 0) / part.length : null)
    }
    return next
  })
  return { times: outTimes, rows: out, folded: true }
}

const sameButLe = (a?: Record<string, string>, b?: Record<string, string>) => !!a && !!b && Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((k) => k === 'le' || a[k] === b[k])

function foldRows(rows: HeatRow[], cells: (number | null)[][], le: boolean): { rows: HeatRow[]; cells: (number | null)[][]; folded: boolean } {
  if (rows.length <= HEAT_MAX_ROWS) return { rows, cells, folded: false }
  const size = Math.ceil(rows.length / HEAT_MAX_ROWS)
  const groups = Math.ceil(rows.length / size)
  const outRows: HeatRow[] = []
  const outCells: (number | null)[][] = []
  for (let g = 0; g < groups; g++) {
    const slice = rows.slice(g * size, (g + 1) * size)
    const last = slice[slice.length - 1]
    // a bucket row keeps the bound it ends at; series of their own are named by the first and the last they join
    // a row that joins several series names none of them; buckets of one series (labels equal but for `le`) name it
    outRows.push(slice.length === 1 ? last : le ? { label: last.label, upper: last.upper, ...(last.labels && slice.every((r) => sameButLe(r.labels, last.labels)) ? { labels: last.labels } : {}) } :{ label: `${slice[0].label} - ${last.label}`, upper: null })
    const width = cells[0]?.length ?? 0
    const summed: (number | null)[] = []
    for (let c = 0; c < width; c++) {
      const part = cells.slice(g * size, (g + 1) * size).map((r) => r[c]).filter(finite)
      summed.push(part.length ? part.reduce((a, b) => a + b, 0) : null)
    }
    outCells.push(summed)
  }
  return { rows: outRows, cells: outCells, folded: true }
}

/** The values counted into cells by `calculation` (xBuckets, yBuckets: the same counting as the Create heatmap transformation), default a column a moment and 20 equal rows. */
function calculated(panel: Panel, frames: readonly Frame[], times: number[]): { rows: HeatRow[]; cells: (number | null)[][]; times: number[]; notes: string[]; joined: boolean } {
  const notes: string[] = []
  const options = (optionsOf(panel).calculation ?? {}) as Record<string, unknown>
  const points = frames.flatMap((f) => f.times.flatMap((t, i) => (finite(f.values[i]) ? [{ t: t * 1000, v: f.values[i] as number }] : [])))
  const x = (options.xBuckets ?? {}) as Record<string, unknown>
  // only a size with a value cuts the columns by time, leaving the empty times theirs
  const bySize = x.mode !== 'count' && sizeMs(x.value) !== null
  let made = heatmapCounts(points, bySize ? options : { ...options, xBuckets: undefined })
  if (made && bySize && made.starts.length > HEAT_MAX_COLS) {
    // more columns than are drawn: count into wider ones of time now (a fold afterwards averages the cells, and the
    // counts would no longer add up to the points)
    const span = (points.reduce((n, p) => Math.max(n, p.t), -Infinity) - points.reduce((n, p) => Math.min(n, p.t), Infinity)) / 1000
    made = heatmapCounts(points, { ...options, xBuckets: { mode: 'size', value: Math.ceil(span / (HEAT_MAX_COLS - 1)) } })
  } else if (made && !bySize) {
    // a column a moment (or every N moments) has none for a time no series has a value at: it is put back empty, so the
    // two sides stay apart; past the columns drawn, neighbours are added up, the empty times among them
    const own = new Map(made.starts.map((s, c) => [s, c]))
    const per = x.mode === 'count' && Number(x.value) > 0 ? Math.max(1, Math.round(Number(x.value))) : 1
    const size = Math.max(per, Math.ceil(times.length / HEAT_MAX_COLS))
    const starts = times.filter((_, i) => i % size === 0).map((s) => s * 1000)
    const counts = made.counts.map((row) => starts.map((_, g) => times.slice(g * size, (g + 1) * size).reduce((n, s) => n + (row[own.get(s * 1000) ?? -1] ?? 0), 0)))
    made = { ...made, starts, counts }
  }
  if (!made) return { rows: [], cells: [], times: [], notes, joined: false }
  if (made.skipped > 0) notes.push('logPositive')
  const names = labelsOf(made.uppers)
  return {
    rows: made.uppers.map((upper, b) => ({ label: names[b], upper })),
    cells: made.counts.map((row) => row.map((n) => (n > 0 ? n : null))),
    times: made.starts.map((s) => s / 1000),
    notes,
    joined: made.starts.length < times.length,
  }
}

/** The heatmap's grid: `le` series as buckets, other series as rows of their own, or (calculate) the values counted into bins. */
export function heatmapGrid(panel: Panel, given: readonly Frame[], capped = false): HeatGrid {
  const o = optionsOf(panel)
  // a time with no data in any series keeps its (empty) columns, so what is before it and after it are not side by side
  const frames = withGaps(given as Frame[])
  let times = [...new Set(frames.flatMap((f) => f.times))].sort((a, b) => a - b)
  const column = new Map(times.map((t, i) => [t, i]))
  const placed = (f: Frame): (number | null)[] => {
    const row: (number | null)[] = new Array(times.length).fill(null)
    f.times.forEach((t, i) => {
      const v = f.values[i]
      row[column.get(t) as number] = finite(v) ? v : null
    })
    return row
  }
  let rows: HeatRow[]
  let cells: (number | null)[][]
  let notes: string[] = []
  let joined = false
  let turned = false
  const fromLe = isLeBuckets(panel, frames)
  if (fromLe && leDiffers(frames)) return { times: [], rows: [], cells: [], max: 0, fromLe, turned: false, folded: false, notes: [capped ? 'leCapped' : 'leDiffer'] }
  if (o.calculate === true) {
    const made = calculated(panel, frames, times)
    rows = made.rows
    cells = made.cells
    times = made.times
    notes = made.notes
    joined = made.joined
  } else if (fromLe) {
    const buckets = bucketsOf(frames, placed)
    const series = buckets.map((b) => b.row)
    const ge = rowsLayoutOf(panel) === 'ge'
    turned = isRunningTotal(series, ge, buckets.some((b) => b.upper === Infinity))
    // a bucket missing at a moment leaves the cell blank: the next one would read the whole running total as its own count
    cells = turned
      ? series.map((row, i) => row.map((v, c) => {
        if (v === null) return null
        const at = ge ? i + 1 : i - 1
        if (at < 0 || at >= series.length) return v
        const other = series[at][c]
        return other === null ? null : Math.max(0, v - other)
      }))
      : series
    rows = buckets.map((b) => ({ label: b.label, upper: b.upper, labels: b.labels }))
  } else {
    cells = frames.map(placed)
    rows = frames.map((f) => ({ label: f.name, upper: null, labels: f.labels }))
  }
  const axis = heatAxisOf(panel)
  const clipped = clipRows(rows, cells, axis)
  const byRows = foldRows(clipped.rows, clipped.cells, o.calculate === true || fromLe)
  const byCols = foldColumns(times, byRows.cells)
  const reverse = (o.yAxis as { reverse?: unknown } | undefined)?.reverse === true
  const finalRows = reverse ? [...byRows.rows].reverse() : byRows.rows
  const finalCells = reverse ? [...byCols.rows].reverse() : byCols.rows
  const range = extentOf(finalCells.flat())
  const spans = rowSpansOf(byRows.rows, axis)
  return { times: byCols.times, rows: finalRows, cells: finalCells, max: range ? Math.max(0, range.max) : 0, fromLe, turned, folded: byRows.folded || byCols.folded || joined, notes, ...(spans ? { spans: reverse ? [...spans].reverse() : spans } : {}) }
}

export type TipMode = 'single' | 'multi' | 'none'

/** The tooltip mode of a distribution panel: tooltip.mode multi (all) lists every series or slice of the spot, none (hidden) writes nothing, anything else (or unset) the spot's own line as before. */
export function tipModeOf(panel: Panel): TipMode {
  const mode = ((optionsOf(panel).tooltip ?? {}) as { mode?: unknown }).mode
  return mode === 'multi' || mode === 'all' ? 'multi' : mode === 'none' || mode === 'hidden' ? 'none' : 'single'
}

/** The title text for a spot: null when hidden, the lines of everything at the spot when all (one line when it has no more), else its own. */
export function tipText(mode: TipMode, own: string, all: readonly string[]): string | null {
  if (mode === 'none') return null
  return mode === 'multi' && all.length > 1 ? all.join('\n') : own
}

/**
 * The lines of an "all" tooltip, made only for that mode and once for each key (a column, a bin, a category) however many
 * cells ask: in the default mode nothing is made, so a drawing is not made heavier by a tooltip nobody asked for.
 */
export function lazyLines(mode: TipMode, build: (key: number) => string[]): (key: number) => string[] {
  const made = new Map<number, string[]>()
  return (key) => {
    if (mode !== 'multi') return []
    let lines = made.get(key)
    if (!lines) {
      lines = build(key)
      made.set(key, lines)
    }
    return lines
  }
}

const TICK_CHAR_PX = 7
const TICK_LINE_PX = 14
export const TICK_AXIS_MAX_PX = 96

/** The height in px of the name axis of tilted names: the longest name's width times sin of the angle plus a line, at most 96. */
export function tickAxisPx(names: readonly string[], degrees: number): number {
  const longest = Math.max(0, ...names.map((n) => [...n].length)) * TICK_CHAR_PX
  return Math.min(TICK_AXIS_MAX_PX, Math.ceil(longest * Math.abs(Math.sin((degrees * Math.PI) / 180)) + TICK_LINE_PX))
}

/** A tilted name cut with "…" where it would reach past the axis' 96 px (after xTickLabelMaxLength). */
export function cutTilted(name: string, max: number | null, degrees: number): string {
  const cut = cutTick(name, max)
  const sin = Math.abs(Math.sin((degrees * Math.PI) / 180))
  if (sin === 0) return cut
  const room = Math.max(1, Math.floor((TICK_AXIS_MAX_PX - TICK_LINE_PX) / (TICK_CHAR_PX * sin)))
  const chars = [...cut]
  return chars.length > room ? `${chars.slice(0, Math.max(1, room - 1)).join('')}…` : cut
}

/** The names an upright bar chart skips between the ones it writes (xTickLabelSpacing); lying bars write them all. */
export const catStrideOf = (vertical: boolean, spacing: number, slotPx: number, degrees = 0): number => {
  if (!vertical) return 1
  // a tilted name needs its spacing along its own direction, so across the axis it takes that times sin of the angle
  const sin = Math.abs(Math.sin((degrees * Math.PI) / 180))
  return tickStride(degrees === 0 ? spacing : spacing * sin, slotPx)
}

/** A stride of moments, widened where xTickLabelSpacing asks for more room than the labels' own width does. */
export const strideWith = (base: number, spacing: number, slotPx: number): number => Math.max(base, tickStride(spacing, slotPx))

/** The heatmap tooltip's extras: the column's rows as bars (yHistogram) and the cell's place on the colour scale (showColorScale). */
export function heatTipOf(panel: Panel): { yHistogram: boolean; colorScale: boolean } {
  const tip = (optionsOf(panel).tooltip ?? {}) as { yHistogram?: unknown; showColorScale?: unknown }
  return { yHistogram: tip.yHistogram === true, colorScale: tip.showColorScale === true }
}

/** The bars of the tooltip's y histogram: each row's count in a column as a share of the column's largest (0 to 1), bottom row first. */
export function heatColumnBars(cells: readonly (readonly (number | null)[])[], column: number): number[] {
  const values = cells.map((row) => row[column] ?? 0)
  const top = Math.max(0, ...values)
  return values.map((v) => (top > 0 ? Math.max(0, v) / top : 0))
}

/** Where a count stands on the colour scale bar, 0 to 100 (percent along it); null where the scale has no span or the cell no count. */
export function heatScalePercent(v: number | null | undefined, lo: number, hi: number): number | null {
  if (v === null || v === undefined || !(v > 0) || !(hi > lo)) return null
  return Math.min(100, Math.max(0, ((v - lo) / (hi - lo)) * 100))
}

export interface HeatAxis {
  // rows below min or above max are left out; a row across one is cut at it
  min: number | null
  max: number | null
  // ordinal: rows stand equally tall (the default, and what a linear scale draws); log and symlog: a row is as tall as the span of values it holds
  scale: 'ordinal' | 'log' | 'symlog'
  base: number
  linearThreshold?: number
  // cells with a count at or below le, or at or above ge, are not drawn (Grafana's filterValues)
  hideLE: number | null
  hideGE: number | null
}

/**
 * The y axis options of a heatmap, at Grafana's JSON places: yAxis.min and max, filterValues.le and ge, and the scale from
 * calculation.yBuckets.scale when the panel calculates, else the field's custom.scaleDistribution ({ type, log }). A log or
 * symlog scale stands the rows by the span of their bounds; linear (Grafana's default, in every dashboard it exports)
 * keeps the rows equally tall as the panel drew them before.
 */
export function heatAxisOf(panel: Panel): HeatAxis {
  const o = optionsOf(panel)
  const y = (o.yAxis ?? {}) as Record<string, unknown>
  const f = (o.filterValues ?? {}) as Record<string, unknown>
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  const calculated = o.calculate === true
  const dist = (calculated ? ((o.calculation ?? {}) as { yBuckets?: { scale?: unknown } }).yBuckets?.scale : customOf(panel).scaleDistribution ?? undefined) as { type?: unknown; log?: unknown; linearThreshold?: unknown } | undefined
  return {
    min: num(y.min),
    max: num(y.max),
    scale: dist?.type === 'log' ? 'log' : dist?.type === 'symlog' ? 'symlog' : 'ordinal',
    base: dist?.log === 2 ? 2 : 10,
    ...(dist?.type === 'symlog' && positive(dist.linearThreshold) ? { linearThreshold: dist.linearThreshold } : {}),
    hideLE: num(f.le),
    hideGE: num(f.ge),
  }
}

/** Whether a cell of this count is left undrawn by filterValues. */
export const heatHidden = (v: number, axis: Pick<HeatAxis, 'hideLE' | 'hideGE'>): boolean => (axis.hideLE !== null && v <= axis.hideLE) || (axis.hideGE !== null && v >= axis.hideGE)

// the rows, bound by bound, that a min and a max leave: a bucket row spans (the bound below it, its own bound]
function clipRows(rows: HeatRow[], cells: (number | null)[][], axis: HeatAxis): { rows: HeatRow[]; cells: (number | null)[][] } {
  if (axis.min === null && axis.max === null) return { rows, cells }
  if (rows.length === 0 || rows.some((r) => r.upper === null || Number.isNaN(r.upper))) return { rows, cells }
  const keep = rows.map((r, i) => {
    const upper = r.upper as number
    const lower = i > 0 ? (rows[i - 1].upper as number) : -Infinity
    return (axis.min === null || upper > axis.min) && (axis.max === null || lower < axis.max)
  })
  // nothing left would draw nothing; the axis is ignored instead
  if (!keep.some(Boolean)) return { rows, cells }
  return { rows: rows.filter((_, i) => keep[i]), cells: cells.filter((_, i) => keep[i]) }
}

/** How tall each row stands (shares of the height, bottom first, adding up to 1), or null where the rows stand equally tall or the bounds cannot place them (a row with no bound, a log axis at or below 0). */
export function rowSpansOf(rows: readonly HeatRow[], axis: Pick<HeatAxis, 'min' | 'max' | 'scale' | 'base' | 'linearThreshold'>): number[] | null {
  if (axis.scale === 'ordinal' || rows.length < 1) return null
  const uppers = rows.map((r) => r.upper)
  if (uppers.some((u) => u === null || Number.isNaN(u as number))) return null
  const sym = axis.scale === 'symlog'
  const f = (v: number) => (sym ? Math.sign(v) * Math.log1p(Math.abs(v) / (axis.linearThreshold ?? 1)) : Math.log(v)) / Math.log(axis.base)
  const ok = (v: number) => sym || v > 0
  const cut = uppers.map((u) => Math.min(u as number, axis.max ?? Infinity))
  const finiteEdges = cut.filter((u) => Number.isFinite(u))
  if (finiteEdges.length === 0 || !finiteEdges.every(ok)) return null
  const at = finiteEdges.map(f)
  const mean = at.length > 1 ? (at[at.length - 1] - at[0]) / (at.length - 1) : 1
  if (!(mean > 0)) return null
  // a row with no upper bound (+Inf) stands as tall as the rows do on average
  const bounds = cut.map((u, i) => (Number.isFinite(u) ? f(u) : (i > 0 ? f(cut[i - 1]) : 0) + mean))
  const first = axis.min !== null && ok(axis.min) && f(axis.min) < bounds[0] ? f(axis.min) : bounds[0] - mean
  const heights = bounds.map((b, i) => b - (i > 0 ? bounds[i - 1] : first))
  if (heights.some((h) => !(h > 0) || !Number.isFinite(h))) return null
  const total = heights.reduce((a, b) => a + b, 0)
  return heights.map((h) => h / total)
}

/** The rows that carry a tick: five, or fewer, spread evenly; on a log axis the ones at a power of the base, then at 1, 2, 5 of each (base 10), and spread evenly where those are not enough. */
export function heatTickRows(rows: readonly HeatRow[], axis: Pick<HeatAxis, 'scale' | 'base'>, limit: number): number[] {
  const n = rows.length
  const even = (idx: number[]) => (idx.length <= limit ? idx : Array.from({ length: limit }, (_, k) => idx[Math.round((k * (idx.length - 1)) / (limit - 1))]))
  const all = Array.from({ length: n }, (_, i) => i)
  if (axis.scale !== 'log') return n <= limit ? all : even(all)
  const mantissa = (u: number) => {
    const e = Math.floor(Math.log(u) / Math.log(axis.base) + 1e-9)
    return Number((u / Math.pow(axis.base, e)).toPrecision(6))
  }
  const usable = rows.every((r) => r.upper !== null && Number.isFinite(r.upper) && r.upper > 0)
  if (usable) {
    const levels = axis.base === 10 ? [[1], [1, 2, 5]] : [[1]]
    for (const level of levels) {
      const hit = all.filter((i) => level.includes(mantissa(rows[i].upper as number)))
      if (hit.length >= 3) return even(hit)
    }
  }
  return n <= limit ? all : even(all)
}

export interface HeatColor {
  scale: 'linear' | 'exponential'
  exponent: number
  steps: number
  min: number | null
  max: number | null
  reverse: boolean
  // mode scheme: the theme colours of the scheme from low to high (one for a one-hue scheme); none draws one colour
  ramp?: string[]
  // mode opacity: the colour written in color.fill
  fill?: string
}

// the schemes of one hue, and those of several as three or four steps of the theme's colours (the ones format.ts gives
// its continuous colour modes), low to high by the scheme's name
const HEAT_RAMPS: Record<string, string[]> = {
  Blues: ['state-info'], Greens: ['state-ok'], Reds: ['state-crit'], Oranges: ['state-warn'], Purples: ['series-2'], Greys: ['neutral'],
  RdYlGn: ['state-crit', 'state-warn', 'state-ok'], RdYlBu: ['state-crit', 'state-warn', 'state-info'], Spectral: ['state-crit', 'state-warn', 'state-info'],
  RdBu: ['state-crit', 'neutral', 'state-info'], BuGn: ['state-info', 'state-ok', 'state-ok'], BuPu: ['state-info', 'series-2', 'series-2'],
  GnBu: ['state-ok', 'state-info', 'state-info'], OrRd: ['state-warn', 'state-crit', 'state-crit'], PuBu: ['series-2', 'state-info', 'state-info'],
  PuBuGn: ['series-2', 'state-info', 'state-ok'], PuRd: ['series-2', 'state-crit', 'state-crit'], RdPu: ['state-crit', 'series-2', 'series-2'],
  YlGn: ['state-warn', 'state-ok', 'state-ok'], YlGnBu: ['state-warn', 'state-ok', 'state-info'], YlOrBr: ['state-warn', 'state-warn', 'state-crit'],
  YlOrRd: ['state-warn', 'state-warn', 'state-crit'], Turbo: ['state-info', 'state-ok', 'state-warn', 'state-crit'],
  Viridis: ['series-2', 'state-info', 'state-ok', 'state-warn'], Magma: ['series-2', 'state-crit', 'state-warn'],
  Inferno: ['series-2', 'state-crit', 'state-warn'], Plasma: ['series-2', 'state-crit', 'state-warn'],
  Cividis: ['state-info', 'neutral', 'state-warn'], Warm: ['series-2', 'state-crit', 'state-warn'], Cool: ['series-2', 'state-info', 'state-ok'],
}
export const HEAT_SCHEMES: readonly string[] = Object.keys(HEAT_RAMPS)

/** A cell's theme colour and how strong it is drawn (0 to 1), for a strength of heatStrength. An unknown scheme is one colour, as before. */
export function heatPaint(color: HeatColor, base: string, strength: number): { token: string; strength: number } {
  const ramp = color.ramp
  if (!ramp) return { token: color.fill ?? base, strength }
  if (ramp.length === 1) return { token: ramp[0], strength }
  const i = Math.min(ramp.length - 1, Math.floor(strength * ramp.length))
  return { token: ramp[i], strength: 0.4 + 0.6 * Math.min(1, strength * ramp.length - i) }
}

/** Grafana's heatmap colour options; its default is the exponential scale at 0.5 over 64 steps, which keeps a small count of a long tail visible. */
export function heatColorOf(panel: Panel): HeatColor {
  const c = (optionsOf(panel).color ?? {}) as Record<string, unknown>
  const steps = typeof c.steps === 'number' && Number.isFinite(c.steps) ? Math.min(128, Math.max(2, Math.round(c.steps))) : 64
  return {
    scale: c.scale === 'linear' ? 'linear' : 'exponential',
    exponent: positive(c.exponent) ? c.exponent : 0.5,
    steps,
    min: typeof c.min === 'number' && Number.isFinite(c.min) ? c.min : null,
    max: typeof c.max === 'number' && Number.isFinite(c.max) ? c.max : null,
    reverse: c.reverse === true,
    ...(c.mode === 'scheme' && typeof c.scheme === 'string' && Object.prototype.hasOwnProperty.call(HEAT_RAMPS, c.scheme) ? { ramp: HEAT_RAMPS[c.scheme] } : {}),
    ...(c.mode === 'opacity' && typeof c.fill === 'string' && c.fill ? { fill: tokenOfGrafanaColor(c.fill) } : {}),
  }
}

/** How strong a cell is drawn, 0 to 1: its place between the scale's min (0) and max (the largest cell), curved by the scale, in `steps` steps. */
export function heatStrength(v: number, max: number, color: HeatColor): number {
  const lo = color.min ?? 0
  const hi = color.max ?? max
  const t = hi > lo ? Math.min(1, Math.max(0, (v - lo) / (hi - lo))) : 1
  const curved = color.scale === 'exponential' ? Math.pow(t, color.exponent) : t
  const stepped = Math.round(curved * (color.steps - 1)) / (color.steps - 1)
  return color.reverse ? 1 - stepped : stepped
}

export interface HistSeries {
  name: string
  token: string
  counts: number[]
}

export interface Histogram {
  // the lower edge of each bin, then the upper edge of the last
  edges: number[]
  series: HistSeries[]
  max: number
}

/**
 * The histogram without the series the legend hid (their indexes in `gone`); `kept[k]` is the legend's index of series k of
 * the histogram returned, and the tallest bin is of the series left. The same histogram when nothing is hidden.
 */
export function histWithout(hist: Histogram, gone: ReadonlySet<number>): { hist: Histogram; kept: number[] } {
  const kept = hist.series.map((_, k) => k).filter((k) => !gone.has(k))
  if (kept.length === hist.series.length) return { hist, kept }
  const series = kept.map((k) => hist.series[k])
  return { hist: { ...hist, series, max: Math.max(0, ...series.flatMap((s) => s.counts)) }, kept }
}

/** The values of every series counted into bins (Grafana: bucketCount, bucketSize, bucketOffset, combine). */
export function histogramOf(panel: Panel, frames: readonly Frame[]): Histogram {
  const o = optionsOf(panel)
  const fields = frames.map((f, i) => fieldFor(panel, f, i))
  const groups: { name: string; token: string; values: number[] }[] = o.combine === true
    ? [{ name: fields[0]?.name ?? '', token: fields[0]?.token ?? 'series-1', values: frames.flatMap((f) => f.values.filter(finite)) }]
    : frames.map((f, i) => ({ name: fields[i].name, token: fields[i].token, values: f.values.filter(finite) }))
  let lo = Infinity
  let hi = -Infinity
  for (const g of groups) {
    const e = extentOf(g.values)
    if (!e) continue
    if (e.min < lo) lo = e.min
    if (e.max > hi) hi = e.max
  }
  if (lo > hi) return { edges: [], series: [], max: 0 }
  const offset = typeof o.bucketOffset === 'number' && Number.isFinite(o.bucketOffset) ? o.bucketOffset : 0
  let size: number
  let start: number
  let count: number
  if (positive(o.bucketSize)) {
    size = o.bucketSize
    start = Math.floor((lo - offset) / size) * size + offset
    count = Math.floor((hi - start) / size) + 1
    if (count > HIST_MAX_BINS) {
      size = size * Math.ceil(count / HIST_MAX_BINS)
      start = Math.floor((lo - offset) / size) * size + offset
      count = Math.floor((hi - start) / size) + 1
    }
  } else {
    count = positive(o.bucketCount) ? Math.min(HIST_MAX_BINS, Math.round(o.bucketCount)) : HIST_DEFAULT_BINS
    start = lo
    size = (hi - lo) / count || 1
  }
  const series: HistSeries[] = groups.map((g) => {
    const counts = new Array<number>(count).fill(0)
    for (const v of g.values) counts[Math.min(count - 1, Math.max(0, Math.floor((v - start) / size)))]++
    return { name: g.name, token: g.token, counts }
  })
  let max = 0
  for (const s of series) for (const n of s.counts) if (n > max) max = n
  // edges rounded to 12 digits, so 0.1 + 0.2 does not print as 0.30000000000000004
  return { edges: Array.from({ length: count + 1 }, (_, i) => Number((start + size * i).toPrecision(12))), series, max }
}

export interface HistLook {
  stacking: 'none' | 'normal' | 'percent'
  // custom.fillOpacity in percent; none keeps the bars as they were drawn
  fillOpacity: number | null
  // custom.lineWidth in px, the bars' outline; none or 0 draws none
  lineWidth: number | null
}

/**
 * The histogram's stacking and fill. Stacking is read from the field's custom.stacking.mode, where Grafana's field config
 * keeps it for the time-based panels (not confirmed for the histogram: no exported histogram in our corpus), else from
 * options.stacking as the bar chart has it; fill is custom.fillOpacity.
 */
export function histLookOf(panel: Panel): HistLook {
  const mode = ((customOf(panel).stacking ?? {}) as { mode?: unknown }).mode
  const s = mode ?? optionsOf(panel).stacking
  const f = numOr(customOf(panel).fillOpacity)
  const w = numOr(customOf(panel).lineWidth)
  return { stacking: s === 'normal' || s === 'percent' ? s : 'none', fillOpacity: f === null ? null : Math.min(100, Math.max(0, f)), lineWidth: w !== null && w > 0 ? Math.min(10, w) : null }
}

/** Where each series' bar runs in each bin, and the top of the axis: from zero (none), on the series before it (normal) or as a share of the bin's total (percent, the top 100). */
export function histStackOf(hist: Pick<Histogram, 'series' | 'max'>, stacking: HistLook['stacking']): { spans: { from: number; to: number }[][]; max: number } {
  if (stacking === 'none') return { spans: hist.series.map((s) => s.counts.map((n) => ({ from: 0, to: n }))), max: hist.max }
  const bins = hist.series[0]?.counts.length ?? 0
  const spans = hist.series.map(() => new Array<{ from: number; to: number }>(bins))
  let top = 0
  for (let b = 0; b < bins; b++) {
    const total = hist.series.reduce((a, s) => a + s.counts[b], 0)
    let up = 0
    hist.series.forEach((s, i) => {
      const n = stacking === 'percent' ? (total > 0 ? (s.counts[b] / total) * 100 : 0) : s.counts[b]
      spans[i][b] = { from: up, to: up + n }
      up += n
    })
    if (up > top) top = up
  }
  return { spans, max: stacking === 'percent' ? 100 : top }
}

export interface HeatLegend {
  show: boolean
  placement: 'bottom' | 'right'
  // the colour bar's length along the legend (bottom) or its thickness (right), px
  width: number | null
}

/** The heatmap legend: legend.show, legend.placement (bottom, right) and legend.width. */
export function heatLegendOf(panel: Panel): HeatLegend {
  const l = (optionsOf(panel).legend ?? {}) as { show?: unknown; placement?: unknown; width?: unknown }
  const w = numOr(l.width)
  return { show: l.show !== false, placement: l.placement === 'right' ? 'right' : 'bottom', width: w !== null && w > 0 ? Math.min(400, w) : null }
}

/** A chosen area as text for the address: its columns by their start time (seconds) and its rows by number, so a grid that moved on keeps the area on the same moments. */
export function selectionText(s: { c0: number; c1: number; r0: number; r1: number }, times: readonly number[]): string | null {
  if (s.c0 < 0 || s.c1 >= times.length) return null
  return `${times[s.c0]}_${times[s.c1]}_${s.r0}_${s.r1}`
}

/** The area an address text names in this grid, or null when it names none of it (a moment that left the range, a row that is not there). */
export function selectionFromText(text: string | null, times: readonly number[], rows: number): { c0: number; c1: number; r0: number; r1: number } | null {
  const m = /^(\d+)_(\d+)_(\d+)_(\d+)$/.exec(text ?? '')
  if (!m) return null
  const c0 = times.indexOf(Number(m[1]))
  const c1 = times.indexOf(Number(m[2]))
  const r0 = Number(m[3])
  const r1 = Number(m[4])
  return c0 >= 0 && c1 >= c0 && r1 >= r0 && r1 < rows ? { c0, c1, r0, r1 } : null
}

export interface BarItem {
  name: string
  value: number | null
  field: SeriesField
}

/** One bar a series: its reduced value, named by the series, or by the label the panel's xField names. */
export function barItemsOf(panel: Panel, frames: readonly Frame[]): BarItem[] {
  const xField = optionsOf(panel).xField
  return frames.map((frame, i) => {
    const field = fieldFor(panel, frame, i)
    const label = typeof xField === 'string' ? frame.labels[xField] : undefined
    return { name: label ?? field.name, value: reduced(panel, frame), field }
  })
}

export type Stacking = 'none' | 'normal' | 'percent'

export interface BarSeries {
  key: string
  name: string
  token: string
  // the labels of the one series it is (moments on x); none where it joins the series of a query
  labels?: Record<string, string>
}

export interface BarCell {
  value: number | null
  field: SeriesField
  // the labels of the series the cell is read from
  labels: Record<string, string>
  // the colour the colorByField series gives the bars of this x
  paint?: string
}

export interface BarModel {
  // the x categories (names, or moments), and the value series
  xs: string[]
  series: BarSeries[]
  // cells[x][series]; null where the series has no value at that x
  cells: (BarCell | null)[][]
  stacking: Stacking
  timeX: boolean
  // one value series: each bar keeps its own series' colour, as a bar a series
  colourByBar: boolean
  // options of the panel that are not drawn (bar chart note keys with the option's name)
  notes: { key: string; option: string }[]
  // values the eachValue switch left out (past the limit or the most a panel draws)
  cut?: number
}

const stackingOf = (panel: Panel): Stacking => {
  const s = optionsOf(panel).stacking
  return s === 'normal' || s === 'percent' ? s : 'none'
}

const isTimeField = (x: unknown) => typeof x === 'string' && /^_?time$/i.test(x)

// Grafana bar chart options this chart does not draw; each is named in a note when the panel sets it
function unsupportedBarOptions(o: Record<string, unknown>): { key: string; option: string }[] {
  const out: { key: string; option: string }[] = []
  if (typeof o.colorByField === 'string' && o.colorByField) out.push({ key: 'ignored', option: 'colorByField' })
  return out
}

/**
 * The bars of a bar chart as Grafana lays them out: an x (the label xField names, else the series' name; or time with
 * xField "time"), a value series a query, side by side or stacked (`stacking` normal or percent).
 */
export function barModelOf(panel: Panel, frames: readonly Frame[]): BarModel {
  return withBarTransform(barModelBase(panel, frames), barLookOf(panel).transform)
}

const customOf = (panel: Panel): Record<string, unknown> => ((panel.ext ?? {})['fieldConfig.defaults.custom'] ?? {}) as Record<string, unknown>
const numOr = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

export interface BarLook {
  // the longest a category's name is written before its end is cut to "…" (xTickLabelMaxLength)
  tickMax: number | null
  // the room, in px, each written name keeps (xTickLabelSpacing: 0 writes them all)
  tickSpacing: number
  // the angle in degrees the names of upright bars are written at (xTickLabelRotation, -90 to 90; 0 = flat)
  tickRotation: number
  // the whole group under the pointer is lit, not only its bar (fullHighlight; stacks have one bar a group)
  fullHighlight: boolean
  // the bar's outline in px and its fill in percent (custom.lineWidth, custom.fillOpacity); none = a solid bar
  lineWidth: number | null
  fillOpacity: number | null
  transform: 'none' | 'negative-Y' | 'constant'
  softMin: number | null
  softMax: number | null
  centeredZero: boolean
  // the corners as a share of the bar's thickness (barRadius, 0 to 0.5)
  radius: number
  // the value axis: its title and where that stands, its width in px, its grid lines and its scale
  axisLabel: string
  axisPlacement: 'left' | 'right' | 'hidden' | 'auto'
  axisWidth: number | null
  grid: boolean
  scale: AxisScale
}

export interface AxisScale {
  type: 'linear' | 'log' | 'symlog'
  base: number
  linearThreshold: number
}

export function logFloor(values: readonly number[], base: number): number {
  const positive = values.filter((v) => v > 0)
  const smallest = positive.length > 0 ? Math.min(...positive) : 1
  // the power of the base under the smallest value, so that its bar has a length
  return base ** (Math.ceil(Math.log(smallest) / Math.log(base) - 1e-9) - 1)
}

/** Where a value stands on an axis from min to max, 0 to 1 on a log or symlog scale (a linear one is not clamped here). A log scale starts at `floor` where min is not above 0. */
export function axisShare(scale: AxisScale, min: number, max: number, floor: number, v: number): number {
  if (scale.type === 'linear') return (v - min) / (max - min)
  const lo = scale.type === 'log' ? (min > 0 ? min : floor) : min
  const f = (x: number) => scale.type === 'log'
    ? Math.log(Math.max(x, lo)) / Math.log(scale.base)
    : (Math.sign(x) * Math.log1p(Math.abs(x) / scale.linearThreshold)) / Math.log(scale.base)
  const span = f(max) - f(lo)
  return span > 0 ? Math.min(1, Math.max(0, (f(v) - f(lo)) / span)) : 0
}

/** The bar chart's own looks: tick label length and spacing, full highlight, outline and fill, the value transform and the axis' soft ends and centred zero. */
export function barLookOf(panel: Panel): BarLook {
  const o = optionsOf(panel)
  const c = customOf(panel)
  const clampTo = (v: number | null, lo: number, hi: number) => (v === null ? null : Math.min(hi, Math.max(lo, v)))
  const max = numOr(o.xTickLabelMaxLength)
  return {
    tickMax: max !== null && max > 0 ? Math.round(max) : null,
    tickSpacing: Math.max(0, numOr(o.xTickLabelSpacing) ?? 0),
    tickRotation: Math.round(Math.min(90, Math.max(-90, numOr(o.xTickLabelRotation) ?? 0))),
    fullHighlight: o.fullHighlight === true,
    lineWidth: clampTo(numOr(c.lineWidth), 0, 10),
    fillOpacity: clampTo(numOr(c.fillOpacity), 0, 100),
    transform: c.transform === 'negative-Y' || c.transform === 'constant' ? c.transform : 'none',
    softMin: numOr(c.axisSoftMin),
    softMax: numOr(c.axisSoftMax),
    centeredZero: c.axisCenteredZero === true,
    radius: clampTo(numOr(o.barRadius), 0, 0.5) ?? 0,
    axisLabel: typeof c.axisLabel === 'string' ? c.axisLabel : '',
    axisPlacement: c.axisPlacement === 'left' || c.axisPlacement === 'right' || c.axisPlacement === 'hidden' ? c.axisPlacement : 'auto',
    axisWidth: clampTo(numOr(c.axisWidth), 1, 1000),
    grid: c.axisGridShow === true,
    scale: axisScaleOf(c.scaleDistribution),
  }
}

function axisScaleOf(raw: unknown): AxisScale {
  const d = (raw ?? {}) as { type?: unknown; log?: unknown; linearThreshold?: unknown }
  return {
    type: d.type === 'log' || d.type === 'symlog' ? d.type : 'linear',
    base: d.log === 2 ? 2 : 10,
    linearThreshold: positive(d.linearThreshold) ? d.linearThreshold : 1,
  }
}

/** A name written with its end cut to "…" when it is longer than max. */
export const cutTick = (text: string, max: number | null): string => (max !== null && text.length > max ? `${text.slice(0, Math.max(1, max - 1))}…` : text)

/** How many names a row of `count` slots `slotPx` wide skips between the ones it writes so each keeps `spacing` px (1 writes every one). */
export const tickStride = (spacing: number, slotPx: number): number => (spacing > 0 && slotPx > 0 ? Math.max(1, Math.ceil(spacing / slotPx)) : 1)

// Grafana's transform of a field: negative-Y turns the values below the axis, constant holds each series at its first value
function withBarTransform(model: BarModel, transform: BarLook['transform']): BarModel {
  if (transform === 'none') return model
  const first = model.series.map((_, s) => model.cells.map((row) => row[s]).find((c) => c !== null && finite(c.value))?.value ?? null)
  const cells = model.cells.map((row) => row.map((cell, s) => {
    if (cell === null || !finite(cell.value)) return cell
    return { ...cell, value: transform === 'negative-Y' ? -cell.value : first[s] }
  }))
  return { ...model, cells }
}

function barModelBase(panel: Panel, frames: readonly Frame[]): BarModel {
  const o = optionsOf(panel)
  const stacking = stackingOf(panel)
  const notes = unsupportedBarOptions(o)
  const fields = frames.map((f, i) => fieldFor(panel, f, i))
  if (isTimeField(o.xField)) {
    const all = [...new Set(frames.flatMap((f) => f.times))].sort((a, b) => a - b)
    const size = Math.max(1, Math.ceil(all.length / BAR_MAX_X))
    const groups = Math.ceil(all.length / size)
    const at = new Map<number, number>()
    all.forEach((t, i) => at.set(t, Math.floor(i / size)))
    if (size > 1) notes.push({ key: 'joined', option: String(size) })
    const xs = Array.from({ length: groups }, (_, g) => formatTime(all[g * size] * 1000))
    const series = frames.map((f, i) => ({ key: `${f.refId}-${i}`, name: fields[i].name, token: fields[i].token, labels: f.labels }))
    // one pass over the points, each added to its group: the cost is the number of points, not groups times points
    const sums = frames.map(() => new Float64Array(groups))
    const counts = frames.map(() => new Uint32Array(groups))
    frames.forEach((f, i) => {
      f.times.forEach((t, k) => {
        const v = f.values[k]
        const g = at.get(t)
        if (g === undefined || !finite(v)) return
        sums[i][g] += v
        counts[i][g]++
      })
    })
    const cells = xs.map((_, g) => frames.map((f, i): BarCell | null => (counts[i][g] > 0 ? { value: sums[i][g] / counts[i][g], field: fields[i], labels: f.labels } : null)))
    return { xs, series, cells, stacking, timeX: true, colourByBar: false, notes }
  }
  if (drawOf(panel).eachValue === true) {
    // one bar a value, as All values draws tiles: at most the limit (25 unless written) and what a panel draws
    const set = valueSet(panel, [...frames], true)
    const each = set.entries.map(({ frame }, i) => fieldFor(panel, frame, i))
    const names = eachNames(set.entries.map(({ frame }, i) => ({ name: (typeof o.xField === 'string' ? frame.labels[o.xField] : undefined) ?? each[i].name, time: frame.times[0] })))
    const series = each.length > 0 ? [{ key: 'each', name: panel.title || each[0].name, token: seriesToken(0) }] : []
    return { xs: names, series, cells: set.entries.map(({ frame, value }, i) => [{ value, field: each[i], labels: frame.labels }]), stacking, timeX: false, colourByBar: true, notes, cut: set.cut }
  }
  const xField = typeof o.xField === 'string' ? o.xField : undefined
  const refIds: string[] = []
  frames.forEach((f) => { if (!refIds.includes(f.refId)) refIds.push(f.refId) })
  const series = refIds.map((ref, s) => {
    const i = frames.findIndex((f) => f.refId === ref)
    // the series' own colour in the order of the queries, unless a fixed colour was set on the field
    return { key: ref, name: refIds.length > 1 ? ref : fields[i].name, token: fields[i].token === seriesToken(i) ? seriesToken(s) : fields[i].token }
  })
  // a name met twice in one query is a category of its own, so bars of one query never merge
  const xs: string[] = []
  const slot = new Map<string, number>()
  const seen = new Map<string, number>()
  const cells: (BarCell | null)[][] = []
  frames.forEach((f, i) => {
    const name = (xField !== undefined ? f.labels[xField] : undefined) ?? fields[i].name
    const nth = (seen.get(`${f.refId}\u0000${name}`) ?? 0) + 1
    seen.set(`${f.refId}\u0000${name}`, nth)
    const key = `${name}\u0000${nth}`
    let x = slot.get(key)
    if (x === undefined) {
      x = xs.length
      slot.set(key, x)
      xs.push(name)
      cells.push(series.map(() => null))
    }
    cells[x][refIds.indexOf(f.refId)] = { value: reduced(panel, f), field: fields[i], labels: f.labels }
  })
  // colorByField: the series of that name or query letter colours the bars of its x with its own colour
  const by = typeof o.colorByField === 'string' ? o.colorByField : ''
  const colouring = by ? frames.flatMap((f, i) => (fields[i].name === by || f.refId === by ? [{ f, field: fields[i] }] : [])) : []
  const panelColouring = valueColouring(panel, false)
  let painted = false
  for (const { f, field } of colouring) {
    // a series with the xField label colours that x only; one without it (and alone) colours every bar
    const label = xField !== undefined ? f.labels[xField] : undefined
    const value = reduced(panel, f)
    const { min, max } = rangeOf(field, f.values)
    const paint = displayValue(value, field, panel.fieldDefaults?.noValue).token ?? valueToken(field, value, min, max, panelColouring)
    xs.forEach((n, x) => {
      if (label !== undefined ? n !== label : n !== field.name && colouring.length !== 1) return
      cells[x].forEach((c) => { if (c) { c.paint = paint; painted = true } })
    })
  }
  if (painted) notes.splice(notes.findIndex((n) => n.option === 'colorByField'), 1)
  return { xs, series, cells, stacking, timeX: false, colourByBar: series.length === 1, notes }
}

export interface BarSpan {
  // the series, its cell, and where the bar runs on the value axis
  s: number
  cell: BarCell
  from: number
  to: number
}

/**
 * The bar model without the series the legend hid (their indexes in `gone`): the stack and the value axis are worked out
 * from the series left, and `kept[k]` is the legend's index of series k of the model returned. The model itself (same
 * object) when nothing is hidden.
 */
export function barWithout(model: BarModel, gone: ReadonlySet<number>): { model: BarModel; kept: number[] } {
  const kept = model.series.map((_, k) => k).filter((k) => !gone.has(k))
  if (kept.length === model.series.length) return { model, kept }
  return { model: { ...model, series: kept.map((k) => model.series[k]), cells: model.cells.map((row) => kept.map((k) => row[k])) }, kept }
}

/** Where each bar runs: from zero to its value, or on top of the others (normal), or as a share of the x's total (percent). */
export function barSpansOf(model: BarModel): BarSpan[][] {
  return model.cells.map((row) => {
    const real = row.map((cell, s) => ({ cell, s })).filter((r): r is { cell: BarCell; s: number } => r.cell !== null && finite(r.cell.value))
    if (model.stacking === 'none') return real.map(({ cell, s }) => ({ s, cell, from: 0, to: cell.value as number }))
    const total = real.reduce((a, r) => a + Math.abs(r.cell.value as number), 0)
    let up = 0
    let down = 0
    return real.map(({ cell, s }) => {
      const v = cell.value as number
      if (model.stacking === 'percent') {
        const share = total > 0 ? (Math.abs(v) / total) * 100 : 0
        const span = { s, cell, from: up, to: up + share }
        up += share
        return span
      }
      if (v >= 0) {
        const span = { s, cell, from: up, to: up + v }
        up += v
        return span
      }
      const span = { s, cell, from: down, to: down + v }
      down += v
      return span
    })
  })
}

/** The value axis of the bars: the field's min and max, else what the bars cover (0 to 100 for a percent stack, a percent unit's own 100 or 1). */
export function barRangeOf(model: BarModel, spans: BarSpan[][], look?: Pick<BarLook, 'softMin' | 'softMax' | 'centeredZero'>): { min: number; max: number } {
  const base = spans.flat()[0]?.cell.field ?? model.cells.flat().find((c) => c !== null)?.field
  const extent = extentOf(spans.flat().flatMap((b) => [b.from, b.to]))
  const dataMin = Math.min(0, extent?.min ?? 0)
  const dataMax = Math.max(0, extent?.max ?? 0)
  const unitMax = base?.unit === 'percent' ? 100 : base?.unit === 'percentunit' ? 1 : undefined
  let max = base?.max ?? (model.stacking === 'percent' ? 100 : unitMax !== undefined && model.stacking === 'none' ? unitMax : dataMax)
  let min = base?.min ?? dataMin
  // a soft end only reaches further out than the bars do; the field's own min and max stand
  if (look?.softMax != null && base?.max === undefined) max = Math.max(max, look.softMax)
  if (look?.softMin != null && base?.min === undefined) min = Math.min(min, look.softMin)
  if (look?.centeredZero) {
    const reach = Math.max(Math.abs(min), Math.abs(max))
    min = -reach
    max = reach
  }
  if (max <= min) max = min + 1
  return { min, max }
}

export type Orientation = 'horizontal' | 'vertical'

/**
 * The orientation of the bars: asked for, else (auto) by the panel's own shape as Grafana does (taller than wide lies
 * the bars down); where the size is not known yet, upright for up to eight bars and lying for more, whose names need room.
 */
export function orientationOf(panel: Panel, count: number, size?: { width: number; height: number }): Orientation {
  const o = optionsOf(panel).orientation
  if (o === 'horizontal' || o === 'vertical') return o
  if (size && size.width > 0 && size.height > 0) return size.width < size.height ? 'horizontal' : 'vertical'
  return count <= 8 ? 'vertical' : 'horizontal'
}

export interface Slice {
  // the place of the series the slice is in the answer's frames
  index: number
  name: string
  // the labels of the series the slice is (what a click that sets a variable reads)
  labels: Record<string, string>
  value: number
  percent: number
  token: string
  field: SeriesField
  from: number
  to: number
}

/** One slice a series with a positive value, in the order the series came (or by value with `sort`); angles in turns (0 to 1) from the top. */
export function slicesOf(panel: Panel, frames: readonly Frame[]): Slice[] {
  const each = drawOf(panel).eachValue === true
  const set = valueSet(panel, [...frames], each)
  const named = each ? eachNames(set.entries.map(({ frame }, i) => ({ name: fieldFor(panel, frame, i).name, time: frame.times[0] }))) : null
  const items = set.entries.map(({ frame, value }, i) => {
    // a slice a value takes its colour by its own place, a slice a series by the series'
    const index = named ? i : frames.indexOf(frame)
    const field = fieldFor(panel, frame, index)
    return { field: named ? { ...field, name: named[i] } : field, value, labels: frame.labels, index }
  })
  const real = items.filter((s): s is { field: SeriesField; value: number; labels: Record<string, string>; index: number } => finite(s.value) && s.value > 0)
  const o = optionsOf(panel)
  const sort = o.sort
  if (sort === 'asc') real.sort((a, b) => a.value - b.value)
  else if (sort === 'desc') real.sort((a, b) => b.value - a.value)
  // reduceOptions.limit keeps the first slices (after the sorting); the shares are of the ones kept
  // (Grafana reads the limit only for "All values", reduceOptions.values true)
  const reduce = (o.reduceOptions ?? {}) as { limit?: unknown; values?: unknown }
  const limit = reduce.values === true && !each ? numOr(reduce.limit) : null
  if (limit !== null && limit >= 1 && real.length > limit) real.length = Math.floor(limit)
  const total = real.reduce((a, s) => a + s.value, 0)
  let at = 0
  return real.map((s) => {
    const share = total > 0 ? s.value / total : 0
    const slice: Slice = { index: s.index, name: s.field.name, labels: s.labels, value: s.value, percent: share * 100, token: s.field.token, field: s.field, from: at, to: at + share }
    at += share
    return slice
  })
}

/**
 * The slices without the ones the legend hid (their indexes in `gone`): each share is of the slices left and the angles
 * close up again. `kept[k]` is the legend's index of slice k of the list returned; the same list when nothing is hidden.
 */
export function slicesWithout(slices: Slice[], gone: ReadonlySet<number>): { slices: Slice[]; kept: number[] } {
  const kept = slices.map((_, k) => k).filter((k) => !gone.has(k))
  if (kept.length === slices.length) return { slices, kept }
  const total = kept.reduce((a, k) => a + slices[k].value, 0)
  let at = 0
  const out = kept.map((k) => {
    const share = total > 0 ? slices[k].value / total : 0
    const s: Slice = { ...slices[k], percent: share * 100, from: at, to: at + share }
    at += share
    return s
  })
  return { slices: out, kept }
}

/** How many values the eachValue switch of a pie leaves out (0 without it). */
export const pieCutOf = (panel: Panel, frames: readonly Frame[]): number => (drawOf(panel).eachValue === true ? valueSet(panel, [...frames], true).cut : 0)

// values of one series share its name: each then says its moment too
function eachNames(items: readonly { name: string; time: number | undefined }[]): string[] {
  const seen = new Map<string, number>()
  for (const { name } of items) seen.set(name, (seen.get(name) ?? 0) + 1)
  return items.map(({ name, time }) => ((seen.get(name) ?? 0) > 1 && time !== undefined ? `${name} · ${formatTime(time * 1000)}` : name))
}

/** The order of an "all" tooltip's lines: tooltip.sort (asc, desc; else as they come) and tooltip.hideZeros. */
export function tipRows<T>(panel: Panel, rows: readonly T[], valueOf: (row: T) => number | null): T[] {
  const tooltip = (optionsOf(panel).tooltip ?? {}) as { sort?: unknown; hideZeros?: unknown }
  const kept = tooltip.hideZeros === true ? rows.filter((r) => valueOf(r) !== 0) : [...rows]
  const way = tooltip.sort === 'asc' ? 1 : tooltip.sort === 'desc' ? -1 : 0
  return way === 0 ? kept : kept.sort((a, b) => way * ((valueOf(a) ?? 0) - (valueOf(b) ?? 0)))
}

/** Whether a donut writes the sum of its slices in the middle (showTotal; a plain pie has no middle). */
export const pieTotalOf = (panel: Panel): boolean => optionsOf(panel).showTotal === true && optionsOf(panel).pieType === 'donut'

// Grafana writes a slice's text only where it spans at least 0.3 radians
export const PIE_LABEL_MIN_TURN = 0.3 / (2 * Math.PI)

// The text on a slice is PIE_LABEL_FONT units of a 100-unit picture; below PIE_LABEL_MIN_PX on screen (Grafana's floor is 12) it moves under the pie
export const PIE_LABEL_FONT = 4.2
export const PIE_LABEL_MIN_PX = 10
/** Whether text on the slices stays at least PIE_LABEL_MIN_PX tall in a picture `px` wide (0 where the size is not known yet). */
export const pieLabelsFit = (px: number) => px <= 0 || (PIE_LABEL_FONT * px) / 100 >= PIE_LABEL_MIN_PX

// The text on a slice stops growing with the picture at this many screen pixels (the panel body's text size)
export const PIE_LABEL_MAX_PX = 12
/** The font size, in units of the 100-unit picture, of the text on slices in a picture `px` wide: PIE_LABEL_FONT, but never more than PIE_LABEL_MAX_PX on screen. */
export const pieLabelFont = (px: number) => (px <= 0 ? PIE_LABEL_FONT : Math.min(PIE_LABEL_FONT, (PIE_LABEL_MAX_PX * 100) / px))

export interface PieLabelBox { x: number; y: number; w: number; h: number }
/** The indexes of the boxes (centre x, y, width, height) that overlap none of the boxes kept before them; the others move to the legend or under the pie. */
export function pieLabelsKept(boxes: PieLabelBox[]): number[] {
  const kept: number[] = []
  boxes.forEach((b, i) => {
    const clash = kept.some((k) => Math.abs(boxes[k].x - b.x) < (boxes[k].w + b.w) / 2 && Math.abs(boxes[k].y - b.y) < (boxes[k].h + b.h) / 2)
    if (!clash) kept.push(i)
  })
  return kept
}

/** Which slices carry their text and which are written under the pie: the narrow ones when no legend names them, all of them where the text would be too small. */
export function pieLabelPlan(slices: Slice[], written: boolean, fits: boolean, showLegend: boolean, legendCovers = false): { onSlice: Slice[]; below: Slice[] } {
  if (!written) return { onSlice: [], below: [] }
  const wide = slices.filter((s) => s.to - s.from >= PIE_LABEL_MIN_TURN)
  // a legend that already writes every part the labels would (name, and the value and share when asked) says it once
  if (!fits) return { onSlice: [], below: legendCovers ? [] : slices }
  return { onSlice: wide, below: showLegend ? [] : slices.filter((s) => s.to - s.from < PIE_LABEL_MIN_TURN) }
}

/**
 * What a pie writes on its slices: Grafana's displayLabels (name, value, percent); with the legend hidden and none
 * chosen, the name and share, so a slice is never left unnamed.
 */
export function pieLabelsOf(panel: Panel): { name: boolean; value: boolean; percent: boolean } {
  const o = optionsOf(panel)
  const labels = Array.isArray(o.displayLabels) ? (o.displayLabels as unknown[]) : []
  const hidden = (o.legend as { showLegend?: unknown } | undefined)?.showLegend === false
  if (labels.length === 0 && hidden) return { name: true, value: false, percent: true }
  return { name: labels.includes('name'), value: labels.includes('value'), percent: labels.includes('percent') }
}

/** What the pie's legend writes beside each name: legend.values (value, percent). */
export function pieLegendValuesOf(panel: Panel): { value: boolean; percent: boolean } {
  const legend = (optionsOf(panel).legend as { values?: unknown } | undefined)?.values
  const values = Array.isArray(legend) ? (legend as unknown[]) : []
  return { value: values.includes('value'), percent: values.includes('percent') }
}

/** What the floating chat is told of these four kinds: how many parts are drawn (bars, slices, bucket rows, bins), counts only. */
export function partsOf(kind: string, panel: Panel, result: PanelResult): { parts: number; buckets_from_le?: true } | null {
  if (result.frames.length === 0) return null
  switch (kind) {
    case 'heatmap': {
      const grid = heatmapGrid(panel, result.frames)
      return { parts: grid.rows.length, ...(grid.fromLe ? { buckets_from_le: true as const } : {}) }
    }
    case 'histogram': return { parts: Math.max(0, histogramOf(panel, result.frames).edges.length - 1) }
    case 'barchart': return { parts: barModelOf(panel, result.frames).xs.length }
    case 'piechart': return { parts: slicesOf(panel, result.frames).length }
    default: return null
  }
}
