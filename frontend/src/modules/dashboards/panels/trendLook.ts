// How a trend panel draws: the time series' draw options it reads, as plain functions over the points the panel already
// holds. What the time series panel has as a function (stacking, transform, the y range rules, thresholds) is used from
// there; the drawing itself is this panel's own (SVG, where the time series is uPlot). The legend is not read here.

import type { Custom } from './timeseries'
import { BAR_VALUE_MIN_PX, centeredRange, lineDashOf, roomyRange, lineWidthOf } from './timeseries'
import { stackData, transformValues, type StackPlan } from './seriesDraw'
import { spread, type XYSeries } from './xy'

export type Shape = 'linear' | 'smooth' | 'stepBefore' | 'stepAfter'
type Pt = { x: number; y: number; gapBefore?: true }

export interface TrendLook {
  width: number
  pointsOnly: boolean
  bars: boolean
  dots: boolean
  // the area under the line, 0 to 1 (0 draws none)
  fill: number
  shape: Shape
  dash: string | undefined
  dotted: boolean
  pointSize: number
  // a bar's share of the room one sample has, and where the bar stands on its x (-1 ends there, 0 centred, 1 starts there)
  barWidth: number
  barAlign: -1 | 0 | 1
  spanNulls: boolean | number
  // the value written above each bar
  showValues: boolean
}

export function trendLookOf(c: Custom): TrendLook {
  const dash = lineDashOf(c)
  const op = typeof c.fillOpacity === 'number' && Number.isFinite(c.fillOpacity) ? Math.min(100, Math.max(0, c.fillOpacity)) / 100 : 0
  const bf = c.barWidthFactor
  return {
    width: lineWidthOf(c.lineWidth),
    pointsOnly: c.drawStyle === 'points',
    bars: c.drawStyle === 'bars',
    dots: c.showPoints === 'always',
    fill: op,
    shape: c.lineInterpolation ?? 'linear',
    dash: dash ? dash.join(' ') : undefined,
    dotted: c.lineStyle?.fill === 'dot',
    // as the time series: the size is the document's, a number above zero
    pointSize: typeof c.pointSize === 'number' && Number.isFinite(c.pointSize) && c.pointSize > 0 ? c.pointSize : 5,
    barWidth: typeof bf === 'number' && bf > 0 ? Math.min(1, bf) : 0.6,
    barAlign: c.barAlignment === -1 || c.barAlignment === 1 ? c.barAlignment : 0,
    spanNulls: c.spanNulls === true || (typeof c.spanNulls === 'number' && c.spanNulls > 0) ? c.spanNulls : false,
    showValues: c.showValues === true,
  }
}

const f = (n: number) => n.toFixed(2)

/** A line through placed points in the shape the series asks: straight, stepped before or after, or smooth (cubic with horizontal handles, so it never passes the points' own heights). */
export function shapedPath(pts: { x: number; y: number }[], shape: Shape): string {
  if (pts.length === 0) return ''
  let d = `M${f(pts[0].x)} ${f(pts[0].y)}`
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]
    const b = pts[i]
    if (shape === 'stepBefore') d += `L${f(a.x)} ${f(b.y)}L${f(b.x)} ${f(b.y)}`
    else if (shape === 'stepAfter') d += `L${f(b.x)} ${f(a.y)}L${f(b.x)} ${f(b.y)}`
    else if (shape === 'smooth') {
      const m = (a.x + b.x) / 2
      d += `C${f(m)} ${f(a.y)} ${f(m)} ${f(b.y)} ${f(b.x)} ${f(b.y)}`
    } else d += `L${f(b.x)} ${f(b.y)}`
  }
  return d
}

/** The area under a shaped line down to the plot's floor (y 100 in plot units), or '' with no points. */
export function areaPath(pts: { x: number; y: number }[], shape: Shape): string {
  if (pts.length === 0) return ''
  return `${shapedPath(pts, shape)}L${f(pts[pts.length - 1].x)} 100L${f(pts[0].x)} 100Z`
}

/** The area between two lines over the same x (a series filled down to another): along the first, back along the second. */
export function bandPath(top: { x: number; y: number }[], bottom: { x: number; y: number }[]): string {
  if (top.length === 0 || bottom.length === 0) return ''
  const back = [...bottom].reverse()
  return `${shapedPath(top, 'linear')}${back.map((p) => `L${f(p.x)} ${f(p.y)}`).join('')}Z`
}

/**
 * The runs a line is drawn in: along time a sample with no value (`gapBefore`) cuts the line, unless the series spans nulls
 * (true, or a number of milliseconds: a hole no longer than that is joined). Along another series' values there is no hole.
 */
export function runsOf<T extends Pt>(points: T[], spanNulls: boolean | number, byTime: boolean, insertNulls?: boolean | number): T[][] {
  const runs: T[][] = []
  points.forEach((p, i) => {
    const prev = points[i - 1]
    const joined = !byTime || spanNulls === true || (typeof spanNulls === 'number' && prev !== undefined && (p.x - prev.x) * 1000 <= spanNulls)
    // Disconnect values: a hole longer than the limit breaks the line too
    const apart = byTime && typeof insertNulls === 'number' && insertNulls > 0 && prev !== undefined && (p.x - prev.x) * 1000 > insertNulls && spanNulls !== true
    if (i === 0 || apart || (p.gapBefore && !joined)) runs.push([p])
    else runs[runs.length - 1].push(p)
  })
  return runs
}

// ---- y axis ----

/** A value's place on the y axis before it is laid out evenly: itself, its logarithm (log) or its inverse hyperbolic sine (symlog). */
export function scaleMapper(dist: Custom['scaleDistribution']): (v: number) => number {
  if (dist?.type === 'log') {
    const base = dist.log === 2 ? Math.log(2) : Math.log(10)
    return (v) => (v > 0 ? Math.log(v) / base : -Infinity)
  }
  if (dist?.type === 'symlog') {
    const t = typeof dist.linearThreshold === 'number' && dist.linearThreshold > 0 ? dist.linearThreshold : 1
    return (v) => Math.asinh(v / t)
  }
  return (v) => v
}

const isSet = (v: number | null | undefined): v is number => v !== null && v !== undefined && Number.isFinite(v)

/**
 * The y range, by the time series' rules (timeseries.ts): the field's hard min and max win; the soft ones only widen the data's
 * range; centred zero reaches as far below zero as above; a collapsed range is widened. A log axis takes the positive values
 * only, and nothing else (the time series reads no min, max or soft bound there).
 */
export function yRangeOf(a: { values: readonly number[]; hardMin?: number | null; hardMax?: number | null; softMin?: number; softMax?: number; centered?: boolean; log?: boolean }): { min: number; max: number } {
  const data = spread(a.log ? a.values.filter((v) => v > 0) : a.values)
  const { hardMin, hardMax } = a
  // a log axis takes the data's own range, as the time series' does (its min, max and soft bounds are not read there)
  if (a.log) {
    const l = Number.isFinite(data.min) && data.min > 0 ? data.min : 1
    const h = Number.isFinite(data.max) && data.max > l ? data.max : l * 10
    return { min: l, max: h }
  }
  const lo = isSet(hardMin) ? hardMin : isSet(a.softMin) ? Math.min(data.min, a.softMin) : data.min
  const hi = isSet(hardMax) ? hardMax : isSet(a.softMax) ? Math.max(data.max, a.softMax) : data.max
  const [min, max] = a.centered ? centeredRange(lo, hi) : roomyRange(lo, hi, isSet(hardMin), isSet(hardMax), data.min, data.max)
  return { min, max }
}

// ---- what is drawn: transform, then stacking ----

type Column = { x: number; y: number }[]

/**
 * The y of each point as it is drawn: a series' transform first (negative-Y, constant), then stacking over the x the series
 * share (series with no value at an x count as 0 there, as in the time series), both by the time series' own functions.
 * A series in `skip` is left out of the stack.
 */
export function drawnYs(series: { points: Column }[], transforms: (string | undefined)[], plan: StackPlan[], skip: ReadonlySet<number>): number[][] {
  const own = series.map((s, i) => transformValues(s.points.map((p) => p.y), transforms[i]))
  if (plan.every((p) => p.mode === 'none') || series.length < 2) return own.map((row) => row.map((v) => v as number))
  const xs = [...new Set(series.flatMap((s) => s.points.map((p) => p.x)))].sort((a, b) => a - b)
  const at = new Map(xs.map((x, k) => [x, k]))
  const rows = series.map((s, i) => {
    const row = new Array<number | null>(xs.length).fill(null)
    s.points.forEach((p, k) => { row[at.get(p.x) as number] = own[i][k] })
    return row
  })
  const stacked = stackData(rows, plan[0]?.mode ?? 'none', skip, plan)
  return series.map((s, i) => s.points.map((p, k) => stacked[i][at.get(p.x) as number] ?? (own[i][k] as number)))
}

export interface DrawnPoint extends Pt {
  // where the point's band starts (the series under it in a stack); none for a series that stands on the floor
  base?: number
}
export interface DrawnSeries {
  name: string
  frame: XYSeries['frame']
  points: DrawnPoint[]
}

/**
 * Where each stacked point's band starts: the drawn value of the series just under it in its group and side at the same x
 * (the time series' `under`, which its band fills down to); null for a series on the floor, hidden ones left out.
 */
export function stackBases(series: { points: Column }[], tops: number[][], plan: StackPlan[], skip: ReadonlySet<number>): (number | null)[][] {
  return series.map((s, i) => {
    if (!plan[i] || plan[i].mode === 'none') return s.points.map(() => null)
    let under = -1
    for (let j = i - 1; j >= 0 && under < 0; j--) {
      if (plan[j]?.mode !== 'none' && plan[j]?.group === plan[i].group && !!plan[j]?.negative === !!plan[i].negative && !skip.has(j)) under = j
    }
    if (under < 0) return s.points.map(() => null)
    const at = new Map(series[under].points.map((p, k) => [p.x, tops[under][k]]))
    return s.points.map((p) => at.get(p.x) ?? null)
  })
}

/** The series with each point's y replaced by the one drawn, and its band's start where it stands on another series. */
export function drawnSeries(series: XYSeries[], ys: number[][], bases?: (number | null)[][]): DrawnSeries[] {
  return series.map((s, i) => ({ name: s.name, frame: s.frame, points: s.points.map((p, k) => ({ ...p, y: ys[i][k], ...(bases?.[i][k] != null ? { base: bases[i][k] as number } : {}) })) }))
}

/** On a log axis a value at or below zero has no place: the line is cut there (the next point after it carries the hole). */
export function cutNonPositive<T extends Pt>(points: T[]): T[] {
  const out: T[] = []
  let hole = false
  for (const p of points) {
    if (p.y <= 0) { hole = true; continue }
    out.push(hole && out.length > 0 ? { ...p, gapBefore: true as const } : p)
    hole = false
  }
  return out
}

/** Where a bar stands: its left edge and width in plot units, from the smallest step between the series' x and the bar's share of it. */
export function barBox(x: number, step: number, look: Pick<TrendLook, 'barWidth' | 'barAlign'>): { left: number; width: number } {
  const width = Math.max(0.4, step * look.barWidth)
  return { left: look.barAlign === -1 ? x - width : look.barAlign === 1 ? x : x - width / 2, width }
}

/** The value above a bar: where it stands and how wide the bar is, in plot units (0 to 100). */
export interface BarValue {
  key: string
  centre: number
  top: number
  width: number
  text: string
  // a negative bar's value is written under the bar, as the time series writes it
  below?: boolean
}

/**
 * The values to write, as the time series writes them: only above a bar at least BAR_VALUE_MIN_PX wide (a narrower one is
 * crowded). Where the plot's pixel width is not known yet every value is kept.
 */
export function visibleBarValues(items: BarValue[], plotPx: number | null): BarValue[] {
  return plotPx === null ? items : items.filter((it) => (it.width / 100) * plotPx >= BAR_VALUE_MIN_PX)
}

/** The smallest gap between neighbouring x (plot units) of a series, 100 for a series of one point. */
export function smallestStep(xs: number[]): number {
  let step = Infinity
  for (let i = 1; i < xs.length; i++) {
    const d = Math.abs(xs[i] - xs[i - 1])
    if (d > 0 && d < step) step = d
  }
  return Number.isFinite(step) ? step : 100
}
