// What the time series panel does to its values before and after uPlot draws them, as plain functions: stacking, the
// holes a line may join, the rows a tooltip lists and the threshold bands drawn over the graph. None of them reads
// anything more from a store: they work on the values the panel already holds.

import type { Thresholds } from '../model'

export type StackMode = 'none' | 'normal' | 'percent'

export const stackModeOf = (mode: string | undefined): StackMode => (mode === 'normal' || mode === 'percent' ? mode : 'none')

/**
 * The series stacked one on the next (normal: running sums; percent: each as a share of the column's total, 0 to 100).
 * A missing value counts as 0 where another series has one at that time, and stays missing where every series is
 * missing, so a gap stays a gap. A series in `skip` (hidden in the legend) is left out and keeps its place as nothing.
 */
export function stackData(series: (number | null)[][], mode: StackMode, skip: ReadonlySet<number> = new Set(), plan?: StackPlan[]): (number | null)[][] {
  // each series has its own mode and stack group (an override's custom.stacking); the panel's mode, group A, where it has none
  const plans: StackPlan[] = series.map((_, k) => plan?.[k] ?? { mode, group: 'A' })
  if (plans.every((p) => p.mode === 'none')) return series
  const width = series[0]?.length ?? 0
  const totals = new Map<string, (number | null)[]>()
  // a group's running sums: the series above zero add up upward from 0, those below it (negative-Y) downward from 0, each apart
  const running = new Map<string, { up: (number | null)[]; down: (number | null)[] }>()
  plans.forEach((p, k) => {
    if (p.mode === 'none') return
    const sums = totals.get(p.group) ?? new Array<number | null>(width).fill(null)
    totals.set(p.group, sums)
    running.set(p.group, running.get(p.group) ?? { up: new Array<number | null>(width).fill(null), down: new Array<number | null>(width).fill(null) })
    series[k].forEach((v, i) => {
      if (!skip.has(k) && v !== null && v !== undefined && Number.isFinite(v)) sums[i] = (sums[i] ?? 0) + Math.abs(v)
    })
  })
  return series.map((row, k) => {
    const p = plans[k]
    // a series that is not stacked keeps its own values
    if (p.mode === 'none') return row
    const sums = totals.get(p.group) as (number | null)[]
    const run = running.get(p.group) as { up: (number | null)[]; down: (number | null)[] }
    return row.map((v, i) => {
      if (skip.has(k)) return null
      const total = sums[i]
      if (total === null) return null
      const own = v !== null && v !== undefined && Number.isFinite(v) ? v : 0
      // the side is the series' (a negative-Y one stacks below zero), not the value's sign, as the band under it is
      const side = p.negative ? run.down : run.up
      side[i] = (side[i] ?? 0) + own
      if (p.mode === 'normal') return side[i]
      return total === 0 ? 0 : ((side[i] as number) / total) * 100
    })
  })
}

/** How one series is stacked: its mode and the group it adds up with. */
export interface StackPlan {
  mode: StackMode
  group: string
  // a negative-Y series: it stacks below zero with the other such series, and a gap in it stays on that side
  negative?: boolean
}

/** Each series' stacking: its override's custom.stacking where it has one, else the panel's (group A where none is named). */
export function stackPlanOf(fields: { over?: { stacking?: { mode?: string; group?: string }; transform?: string } }[], panel: { mode?: string; group?: string } | undefined): StackPlan[] {
  return fields.map((f) => {
    const s = f.over?.stacking ?? panel
    return { mode: stackModeOf(s?.mode), group: s?.group || 'A', ...(f.over?.transform === 'negative-Y' ? { negative: true } : {}) }
  })
}

/** The indexes of the series an override's custom.hideFrom leaves out of one place: the drawing (viz), the legend or the tooltip. */
export function hiddenFrom(fields: { over?: { hideFrom?: { viz?: boolean; legend?: boolean; tooltip?: boolean } } }[], place: 'viz' | 'legend' | 'tooltip'): Set<number> {
  const out = new Set<number>()
  fields.forEach((f, i) => { if (f.over?.hideFrom?.[place] === true) out.add(i) })
  return out
}

/**
 * The values a series is drawn with under an override's custom.transform; the legend, tooltip and table keep the read ones.
 * negative-Y draws below zero (the sign turned), constant draws the series' first value as a level line over every time.
 */
export function transformValues(row: (number | null)[], transform: string | undefined): (number | null)[] {
  if (transform === 'negative-Y') return row.map((v) => (v === null || v === undefined ? v : -v))
  if (transform === 'constant') {
    const first = row.find((v) => v !== null && v !== undefined && Number.isFinite(v)) ?? null
    return first === null ? row : row.map(() => first)
  }
  return row
}

export interface Decimated {
  times: number[]
  series: (number | null)[][]
  // for each series and each point drawn, the index of the sample whose value the point shows, which the tooltip reads
  index: number[][]
}

/**
 * The drawing's own copy of the series where there are more than two samples for each pixel of `width`: the samples are cut
 * into one column a pixel, and a series keeps each column's lowest and highest value (in the order they came), so a spike
 * stays. Every point sits at the time of the column's first or last sample, at most a pixel from where its sample was, and `index`
 * names the sample whose value it shows. Null where a series has no value in a whole column. Every lone sample (no value on
 * either side of it, which a line draws as a dot) is kept as well, with an empty point on each side, however many a column holds.
 * Null (draw the data as it is) where the samples are no more than twice the pixels, or where the cut copy would hold as many points as the data.
 * The legend, tooltip and table read the original values, never this copy.
 */
export function decimate(times: number[], series: (number | null)[][], width: number): Decimated | null {
  const px = Math.floor(width)
  const n = times.length
  if (px <= 0 || n <= px * 2) return null
  const t0 = times[0]
  const span = times[n - 1] - t0
  if (!(span > 0)) return null
  // the first and last sample of each non-empty column (times run upward)
  const first: number[] = []
  const last: number[] = []
  let col = -1
  for (let i = 0; i < n; i++) {
    const c = Math.min(px - 1, Math.floor(((times[i] - t0) / span) * px))
    if (c !== col) {
      first.push(i)
      last.push(i)
      col = c
    } else {
      last[last.length - 1] = i
    }
  }
  // each series' points of each column: the lowest and highest value, and every lone sample with an empty point on each side of
  // it (a line draws it as a dot); the column has as many points as its longest series, the shorter ones repeating their last
  interface Point { v: number | null; i: number; lone: boolean }
  const columns: Point[][][] = series.map((row) => {
    const fin = (i: number) => i >= 0 && i < n && row[i] !== null && row[i] !== undefined && Number.isFinite(row[i] as number)
    // the series' own sample next to i: the undefined times between are not its
    const beside = (i: number, d: 1 | -1) => {
      let j = i + d
      while (j >= 0 && j < n && row[j] === undefined) j += d
      return j
    }
    return first.map((a, c) => {
      const b = last[c]
      let lo = Infinity
      let hi = -Infinity
      let iLo = -1
      let iHi = -1
      const lone: number[] = []
      // the first hole in the column (a null, not the undefined of a time the series has no sample at), which stays a break
      let hole = -1
      let sampled = false
      for (let i = a; i <= b; i++) {
        if (row[i] !== undefined) sampled = true
        if (row[i] === null && hole < 0) hole = i
        if (!fin(i)) continue
        const v = row[i] as number
        if (v < lo) { lo = v; iLo = i }
        if (v > hi) { hi = v; iHi = i }
        if (!fin(beside(i, -1)) && !fin(beside(i, 1))) lone.push(i)
      }
      // a column the series has no sample in stays no sample, so its line runs on
      if (iLo < 0) return [{ v: sampled ? null : (undefined as unknown as null), i: a, lone: false }]
      const kept = [...new Set([iLo, iHi, ...lone, ...(hole < 0 ? [] : [hole])])].sort((x, y) => x - y)
      const points: Point[] = []
      for (const i of kept) {
        const alone = lone.includes(i)
        if (alone && i > 0 && (points.length === 0 || points[points.length - 1].v !== null)) points.push({ v: null, i: i - 1, lone: false })
        points.push({ v: row[i] as number, i, lone: alone })
        if (alone && i + 1 < n) points.push({ v: null, i: i + 1, lone: false })
      }
      return points
    })
  })
  const outTimes: number[] = []
  const widths = first.map((a, c) => {
    const m = columns.reduce((most, col) => Math.max(most, col[c].length), 1)
    for (let k = 0; k < m; k++) outTimes.push(times[m === 1 ? a : a + Math.round((k * (last[c] - a)) / (m - 1))])
    return m
  })
  // lone samples can make the cut copy as long as the data or longer: then the data is drawn as it is
  if (outTimes.length >= n) return null
  const index: number[][] = []
  const out = columns.map((col) => {
    const values: (number | null)[] = []
    const from: number[] = []
    col.forEach((points, c) => {
      for (let k = 0; k < widths[c]; k++) {
        const end = points[points.length - 1]
        // past its own points a series repeats its last; a lone sample at the very end is followed by an empty point instead
        const p = k < points.length ? points[k] : end.lone ? { v: null, i: end.i - 1 < 0 ? end.i : end.i - 1, lone: false } : end
        values.push(p.v)
        from.push(p.i)
      }
    })
    index.push(from)
    return values
  })
  return { times: outTimes, series: out, index }
}

/**
 * A copy of a series where a hole shorter than `gapSec` (the time between the values on either side) is bridged by a
 * straight line, so the drawn line joins it and a longer hole stays a break. The first and last values are never
 * extended past, and the panel's own values (legend, tooltip, table) stay the ones it read.
 */
export function bridgeGaps(times: number[], values: (number | null)[], gapSec: number): (number | null)[] {
  const out = [...values]
  let last = -1
  for (let i = 0; i < values.length; i++) {
    if (values[i] === null || values[i] === undefined) continue
    if (last >= 0 && i - last > 1 && times[i] - times[last] <= gapSec) {
      const a = values[last] as number
      const b = values[i] as number
      for (let j = last + 1; j < i; j++) out[j] = a + ((b - a) * (times[j] - times[last])) / (times[i] - times[last])
    }
    last = i
  }
  return out
}

/** Where the pointer is down the plot (CSS pixels) and where series k's value v is drawn, in the series' own y scale. */
export interface PointerPixels {
  top: number
  pos: (k: number, v: number) => number
}

/**
 * The series under the pointer at data index `idx` and y value `y` (in the scale the plot is drawn in): of lines
 * that are not stacked the one whose value is nearest `y`; of stacked ones the one whose band holds `y` (from the
 * running sum of the series before it up to its own). A hidden series and a missing value are left out; null where
 * there is none or the pointer has no y (the keys' cursor).
 */
export function seriesAtPointer(idx: number, y: number | null, plotSeries: (number | null)[][], hidden: ReadonlySet<number>, mode: StackMode, px?: PointerPixels): number | null {
  if (px && mode === 'none' && Number.isFinite(px.top)) {
    // each series is read against its own y scale, so the nearest one is the nearest on the screen
    let best: number | null = null
    let gap = Infinity
    plotSeries.forEach((row, k) => {
      const v = row?.[idx]
      if (hidden.has(k) || v === null || v === undefined || !Number.isFinite(v)) return
      const d = Math.abs(px.pos(k, v) - px.top)
      if (d < gap) {
        gap = d
        best = k
      }
    })
    return best
  }
  if (y === null || !Number.isFinite(y)) return null
  const value = (k: number) => {
    const v = plotSeries[k]?.[idx]
    return v === null || v === undefined || !Number.isFinite(v) ? null : v
  }
  if (mode === 'none') {
    let best: number | null = null
    let gap = Infinity
    plotSeries.forEach((_, k) => {
      const v = value(k)
      if (hidden.has(k) || v === null) return
      if (Math.abs(v - y) < gap) {
        gap = Math.abs(v - y)
        best = k
      }
    })
    return best
  }
  let below = 0
  for (let k = 0; k < plotSeries.length; k++) {
    const v = value(k)
    if (hidden.has(k) || v === null) continue
    if (y >= below && y <= v) return k
    below = v
  }
  return null
}

export interface ReadoutRow {
  i: number
  v: number
}

export interface TooltipAsk {
  mode: 'multi' | 'single' | 'none'
  sort: 'desc' | 'asc' | 'none'
  hideZeros: boolean
  // the value on the y axis under the pointer (the keys' cursor sits in the middle, which has none)
  y: number | null
}

/** The rows a tooltip lists out of the series that have a value at the cursor: all of them, or the one nearest the pointer; none for a hidden tooltip. */
export function tooltipRows(rows: ReadoutRow[], ask: TooltipAsk): ReadoutRow[] {
  if (ask.mode === 'none') return []
  let out = ask.hideZeros ? rows.filter((r) => r.v !== 0) : [...rows]
  if (ask.mode === 'single') {
    if (out.length === 0) return []
    const near = ask.y === null ? out.reduce((a, b) => (b.v > a.v ? b : a)) : out.reduce((a, b) => (Math.abs(b.v - (ask.y as number)) < Math.abs(a.v - (ask.y as number)) ? b : a))
    return [near]
  }
  if (ask.sort === 'desc') out = out.sort((a, b) => b.v - a.v)
  else if (ask.sort === 'asc') out = out.sort((a, b) => a.v - b.v)
  return out
}

/** How far (CSS pixels) the pointer may be from a sample, across, for the tooltip to read that sample. */
export const HOVER_PROXIMITY_PX = 30

/** Whether the pointer at `cursorPx` is close enough to the sample drawn at `pointPx`; a pointer that is not on the plot (negative) is the keys' and always is. */
export function withinReach(cursorPx: number, pointPx: number, max = HOVER_PROXIMITY_PX): boolean {
  return cursorPx < 0 || !Number.isFinite(pointPx) || Math.abs(pointPx - cursorPx) <= max
}

/**
 * The rows whose value is near the pointer's y, for a tooltip of many series. The window is 5.5 ticks across with five series
 * or fewer and 30 ticks shared by the series above that (at least 0.3 tick), centred on the pointer; a tick is a tenth of
 * the y span. No y, or a span with no size, leaves the rows as they are.
 */
export function nearbyRows<T extends { v: number }>(rows: T[], y: number | null, span: number): T[] {
  if (y === null || !Number.isFinite(y) || !(span > 0)) return rows
  const tick = span / 10
  const window = rows.length <= 5 ? 5.5 * tick : Math.max(0.3 * tick, (30 * tick) / rows.length)
  const near = rows.filter((r) => Math.abs(r.v - y) <= window / 2)
  return near.length > 0 ? near : rows
}

/**
 * The one pinned tooltip of the page (a module-level slot: pinning in one graph lets go of the one before, unless `keep`, a
 * held Ctrl or Cmd). `pin` takes the slot with a function that unpins its holder; `release` gives it back if it is still the holder's.
 */
const pinSlot: { holder: symbol | null; letGo: (() => void) | null } = { holder: null, letGo: null }
export function pinTooltip(holder: symbol, letGo: () => void, keep = false): void {
  if (pinSlot.holder !== null && pinSlot.holder !== holder && !keep) pinSlot.letGo?.()
  pinSlot.holder = holder
  pinSlot.letGo = letGo
}
export function releaseTooltip(holder: symbol): void {
  if (pinSlot.holder === holder) {
    pinSlot.holder = null
    pinSlot.letGo = null
  }
}

/** A stacked graph's tooltip given "as drawn" (sort none) lists the top of the stack first, the way the stack reads from above; any other order stands. */
export function stackedOrder<T>(rows: T[], stacked: boolean, sort: 'desc' | 'asc' | 'none'): T[] {
  return stacked && sort === 'none' ? [...rows].reverse() : rows
}

/**
 * The sum of the rows a tooltip lists and each row's share of it in percent, for rows that can be added: one unit, no
 * negative value, a sum above zero. Null where they cannot (a share of a mixed or signed total says nothing).
 */
export function readoutTotal(rows: { v: number; unit?: string }[]): { total: number; shares: number[] } | null {
  if (rows.length < 2) return null
  if (rows.some((r) => !Number.isFinite(r.v) || r.v < 0 || r.unit !== rows[0].unit)) return null
  const total = rows.reduce((a, r) => a + r.v, 0)
  return total > 0 ? { total, shares: rows.map((r) => (r.v / total) * 100) } : null
}

/** What a graph tells the graphs that share its cursor: the labels and unit of the series under its pointer. */
export interface CursorMeta {
  labels: Record<string, string>
  unit: string | undefined
}
const cursorMetas = new Map<string, CursorMeta>()
const cursorListeners = new Map<string, Set<() => void>>()
const sameMeta = (a: CursorMeta | undefined, b: CursorMeta | null): boolean =>
  !a || !b ? !a && !b : a.unit === b.unit && JSON.stringify(Object.entries(a.labels).sort()) === JSON.stringify(Object.entries(b.labels).sort())
export function publishCursor(key: string, meta: CursorMeta | null): void {
  const changed = !sameMeta(cursorMetas.get(key), meta)
  if (meta) cursorMetas.set(key, meta)
  else cursorMetas.delete(key)
  // a graph reading the shared cursor lists the rows of the sender's series, so it draws again when the sender moves to another series
  if (changed) cursorListeners.get(key)?.forEach((fn) => fn())
}
/** Calls `fn` whenever the series a graph of this cursor group points at changes; returns the way to stop. */
export function onCursorMeta(key: string, fn: () => void): () => void {
  const set = cursorListeners.get(key) ?? new Set<() => void>()
  set.add(fn)
  cursorListeners.set(key, set)
  return () => {
    set.delete(fn)
    if (set.size === 0) cursorListeners.delete(key)
  }
}
export function cursorMetaOf(key: string): CursorMeta | undefined {
  return cursorMetas.get(key)
}

/**
 * The rows a graph reading a shared cursor lists when its tooltip is set to Filtered: those of the sender's unit whose labels
 * agree with the sender's on every label name both carry (all of them where the sender is unknown or shares none).
 */
export function sharedRows<T extends { i: number }>(rows: T[], series: { labels: Record<string, string>; unit: string | undefined }[], from: CursorMeta | undefined): T[] {
  if (!from) return rows
  return rows.filter((r) => {
    const s = series[r.i]
    if (!s || s.unit !== from.unit) return false
    return Object.entries(from.labels).every(([k, v]) => s.labels[k] === undefined || s.labels[k] === v)
  })
}

/** The most rows a tooltip lists (one of them may be the "+N more" line). */
export const TOOLTIP_MAX_ROWS = 10

/**
 * The rows a tooltip draws when there are more than TOOLTIP_MAX_ROWS: the first nine in their order and a count of the rest
 * (the caller writes "+N more"). The series under the pointer (`keep`, a series index) is always among them, in its own place.
 */
export function capReadout<T extends { i: number }>(rows: T[], keep: number | null, max = TOOLTIP_MAX_ROWS): { rows: T[]; more: number } {
  if (rows.length <= max) return { rows, more: 0 }
  const room = max - 1
  const at = keep === null ? -1 : rows.findIndex((r) => r.i === keep)
  const picked = new Set<number>()
  for (let k = 0; k < rows.length && picked.size < room; k++) {
    if (picked.size === room - 1 && at >= 0 && !picked.has(at) && k !== at) {
      picked.add(at)
      break
    }
    picked.add(k)
  }
  return { rows: rows.filter((_, k) => picked.has(k)), more: rows.length - picked.size }
}

export type ThresholdsShown = 'off' | 'line' | 'area' | 'line+area'

export interface ThresholdBand {
  from: number | null
  to: number | null
  token: string
}

/**
 * The bands of thresholds whose percentage steps are read against the field's min and max, and where it sets none against
 * `data`, the min and max of all the series drawn (Grafana's standard options: "By default, the calculated Min and Max are
 * based on the minimum and maximum of all series and fields"). The time series and the trend panel both draw their bands from this.
 */
export function percentBands(t: Thresholds | undefined, fieldMin: number | null, fieldMax: number | null, data: { min: number; max: number } | null): ThresholdBand[] {
  const finite = (v: number | undefined) => (v !== undefined && Number.isFinite(v) ? v : null)
  return thresholdBands(t, fieldMin ?? finite(data?.min), fieldMax ?? finite(data?.max))
}

/** The bands the thresholds cut the y range into, from the lowest step (open below) to the last (open above); percentage steps are read against min and max. */
export function thresholdBands(t: Thresholds | undefined, min: number | null, max: number | null): ThresholdBand[] {
  const steps = t?.steps ?? []
  if (steps.length === 0) return []
  const at = (v: number | null | undefined): number | null => {
    if (v === null || v === undefined) return null
    if (t?.mode === 'percentage') return min !== null && max !== null ? min + ((max - min) * v) / 100 : null
    return v
  }
  const bands: ThresholdBand[] = []
  steps.forEach((s, k) => {
    const from = k === 0 ? null : at(s.value)
    const next = steps[k + 1]
    const to = next ? at(next.value) : null
    if (k > 0 && from === null) return
    bands.push({ from, to, token: s.color })
  })
  return bands
}

export interface BandCanvas {
  ctx: Pick<CanvasRenderingContext2D, 'save' | 'restore' | 'beginPath' | 'rect' | 'clip' | 'moveTo' | 'lineTo' | 'stroke' | 'fillRect' | 'setLineDash'> & { fillStyle: unknown; strokeStyle: unknown; lineWidth: number; globalAlpha: number }
  bbox: { left: number; top: number; width: number; height: number }
}

/**
 * Draws thresholds on the plotting area: a line at each step's value, a faint region between steps, or both. `yPos`
 * says where a y value falls in canvas pixels; `colour` resolves a token to the colour the canvas reads. Returns how many
 * lines and regions it drew.
 */
export function drawThresholdBands(u: BandCanvas, bands: ThresholdBand[], shown: ThresholdsShown, yPos: (v: number) => number, colour: (token: string) => string, pxRatio: number, solid = false): number {
  if (shown === 'off' || bands.length === 0) return 0
  const { ctx, bbox } = u
  const top = bbox.top
  const bottom = bbox.top + bbox.height
  let drawn = 0
  ctx.save()
  ctx.beginPath()
  ctx.rect(bbox.left, bbox.top, bbox.width, bbox.height)
  ctx.clip()
  for (const b of bands) {
    const y1 = b.to === null ? top : Math.min(bottom, Math.max(top, yPos(b.to)))
    const y2 = b.from === null ? bottom : Math.min(bottom, Math.max(top, yPos(b.from)))
    if (shown === 'area' || shown === 'line+area') {
      if (y2 > y1) {
        ctx.fillStyle = colour(b.token)
        ctx.globalAlpha = 0.12
        ctx.fillRect(bbox.left, y1, bbox.width, y2 - y1)
        ctx.globalAlpha = 1
        drawn++
      }
    }
    if ((shown === 'line' || shown === 'line+area') && b.from !== null) {
      const y = yPos(b.from)
      if (y >= top && y <= bottom) {
        ctx.beginPath()
        ctx.strokeStyle = colour(b.token)
        ctx.lineWidth = 1.5 * pxRatio
        ctx.setLineDash(solid ? [] : [6 * pxRatio, 4 * pxRatio])
        ctx.moveTo(bbox.left, y)
        ctx.lineTo(bbox.left + bbox.width, y)
        ctx.stroke()
        drawn++
      }
    }
  }
  ctx.restore()
  return drawn
}
