// What the trend, XY chart and candlestick panels draw. All three read the answer the queries already gave (one series
// each, or several that share a time axis); none asks the store anything more. A series is paired with another by the
// time of its samples, so the other axis of a trend or an XY chart is a second series of the same panel.

import type { Frame } from '../queries'
import { bareName } from '../transforms/types'
import { withGaps } from '../gaps'
import type { Panel } from '../model'
import { tokenOfGrafanaColor } from '../format'
import { displayNameOf, matches as fieldMatches, optionsOf } from './common'

/** The most points one series draws in a trend or an XY chart: a longer series is read at an even stride. */
export const MAX_POINTS = 1000
/** The most candles drawn: more samples are folded into this many equal spans. */
export const MAX_CANDLES = 120
/** The fewest samples one candle of a single series holds. */
export const CANDLE_SAMPLES = 4
/** The fewest candles worth drawing: a series shorter than this times CANDLE_SAMPLES is not offered as candles. */
export const MIN_CANDLES = 6

export interface XYSeries {
  name: string
  frame: Frame
  points: { x: number; y: number; gapBefore?: true; size?: number; tint?: number }[]
  // an XY chart's manual series: the name written for it, its own x series, and the series its point sizes and colours are read from
  label?: string
  xName?: string
  sizeFrame?: Frame
  colorFrame?: Frame
}

// what a matcher's options name: a field name, a list of names (the first), or the object Grafana's byNames and byRegexp write
const optionName = (m: unknown): string | undefined => {
  if (typeof m === 'string') return m || undefined
  if (Array.isArray(m)) return optionName(m[0])
  if (m && typeof m === 'object') {
    const o = m as { names?: unknown; value?: unknown; pattern?: unknown; name?: unknown }
    return optionName(o.names) ?? optionName(o.value) ?? optionName(o.name) ?? optionName(o.pattern)
  }
  return undefined
}

/** The field a Grafana name or dimension holds: the old plain text, `{matcher: {id, options}}` (Grafana 11.1 and later), or the matcher alone. */
export const nameOf = (o: unknown): string | undefined => {
  if (typeof o === 'string') return o || undefined
  const d = o as { matcher?: { options?: unknown }; options?: unknown } | undefined
  return optionName(d?.matcher?.options ?? d?.options)
}

/** The name of the series the x axis reads: a trend's xField, an XY chart's first manual series' x or dims.x. */
export function xFieldOf(panel: Panel): string | undefined {
  const o = optionsOf(panel)
  if (panel.kind === 'trend') return nameOf(o.xField)
  const first = Array.isArray(o.series) ? (o.series[0] as { x?: unknown } | undefined) : undefined
  return nameOf(first?.x) ?? nameOf((o.dims as { x?: unknown } | undefined)?.x)
}

// one entry of options.series: {x, y, size, color: {matcher: {id, options}}, name}
type Entry = { x?: unknown; y?: unknown; size?: unknown; color?: unknown; name?: unknown }

// the series a dimension names: by name only, in any shape nameOf reads (byType and the other matchers name no one series here)
const byName = (d: unknown): string | undefined => {
  const m = d as { matcher?: { id?: unknown }; id?: unknown } | undefined
  const id = m?.matcher?.id ?? m?.id
  return typeof id === 'string' && !id.startsWith('byName') ? undefined : nameOf(d)
}

const entryName = (v: unknown): string | undefined => {
  const n = typeof v === 'string' ? v : (v as { fixed?: unknown } | undefined)?.fixed
  return typeof n === 'string' && n ? n : undefined
}

// the entries of an XY chart whose mapping is manual; an automatic one reads none of their y, name, size and colour
function manualEntries(panel: Panel): Entry[] {
  if (panel.kind !== 'xychart') return []
  const o = optionsOf(panel)
  return o.mapping === 'manual' && Array.isArray(o.series) ? o.series.filter((e): e is Entry => !!e && typeof e === 'object') : []
}

const matches = (f: Frame, name: string) => f.name === name || f.refId === name || bareName(f.name, f.of) === name

/** The points thinned to at most `max` by an even stride: a hole (`gapBefore`) on a point that is left out moves to the next point kept, so a thinned line still breaks where the data did. */
export function strideKeepingHoles(points: XYSeries['points'], max: number): XYSeries['points'] {
  if (points.length <= max) return points
  const k = Math.ceil(points.length / max)
  const out: XYSeries['points'] = []
  let hole = false
  points.forEach((p, i) => {
    if (p.gapBefore) hole = true
    if (i % k !== 0) return
    out.push(hole && !p.gapBefore && out.length > 0 ? { ...p, gapBefore: true } : p)
    hole = false
  })
  return out
}

/**
 * The x series and the y series: the x series is the one the panel names, else the first; with a single series x is the
 * time of its samples (seconds). Points pair by the time of a sample, a pair with a missing end is left out. A trend is
 * ordered by x.
 */
export interface XYPairs {
  xName: string
  series: XYSeries[]
  byTime: boolean
  /** The x series the panel names and the answer does not hold: another one (xName) runs along the bottom. */
  xMissing?: string
  /** A y series an XY chart names and the answer does not hold: every other series is drawn. */
  yMissing?: string
  /** The clusters left out for having no x series where others have one. */
  left?: string[]
}

export function xySeries(panel: Panel, frames: Frame[]): XYPairs {
  const clusters = [...new Set(frames.map((f) => f.of?.id))]
  if (clusters.length < 2) return pairedSeries(panel, frames)
  // of several clusters each pairs its own x and y; one with no x to pair is left out beside those that have
  // a y that one cluster holds is not missed in the others, so each is given every frame to look it up in
  const parts = clusters.map((id) => pairedSeries(panel, frames.filter((f) => f.of?.id === id), frames))
  // those that have the x series the panel names (or any x to pair, when it names none) are drawn alone
  // one that holds none of the named y series has nothing to draw, which leaves nothing out either
  const live = parts.filter((p) => !p.idle)
  const held = live.filter((p) => !p.byTime && !p.xMissing)
  const allByTime = live.every((p) => p.byTime)
  const kept = held.length > 0 ? held : live.filter((p) => p.byTime === allByTime)
  const byTime = kept.every((p) => p.byTime)
  const left = clusters.flatMap((id, i) => (parts[i].idle || kept.includes(parts[i]) ? [] : [frames.find((f) => f.of?.id === id)?.of?.name ?? String(id)]))
  const xMissing = kept.find((p) => p.xMissing)?.xMissing
  const yMissing = kept.find((p) => p.yMissing)?.yMissing
  return { xName: (kept.find((p) => p.series.length > 0) ?? kept[0])?.xName ?? '', series: kept.flatMap((p) => p.series), byTime, ...(xMissing ? { xMissing } : {}), ...(yMissing ? { yMissing } : {}), ...(left.length > 0 ? { left } : {}) }
}

// the values of a series by the time of its samples
function byTimeOf(f: Frame): Map<number, number> {
  const at = new Map<number, number>()
  f.times.forEach((t, i) => { const v = f.values[i]; if (v !== null && Number.isFinite(v)) at.set(t, v) })
  return at
}

// the points of y against x at the same times, each with the size and colour values of that time
function joined(x: Frame, y: Frame, size?: Frame, color?: Frame): XYSeries['points'] {
  const xAt = byTimeOf(x)
  const sizes = size ? byTimeOf(size) : undefined
  const tints = color ? byTimeOf(color) : undefined
  return y.times.flatMap((t, j): XYSeries['points'] => {
    const v = y.values[j]
    const at = xAt.get(t)
    if (v === null || !Number.isFinite(v) || at === undefined) return []
    const s = sizes?.get(t)
    const c = tints?.get(t)
    return [{ x: at, y: v, ...(s === undefined ? {} : { size: s }), ...(c === undefined ? {} : { tint: c }) }]
  })
}

// The series a name of an XY chart stands for: those called so, else, for Grafana's "Value #<letter>", those of that query.
function seriesNamed(frames: Frame[], name: string | undefined): Frame[] {
  if (!name) return []
  const hit = frames.filter((f) => matches(f, name))
  const letter = /^Value #(\w+)$/.exec(name)?.[1]
  return hit.length > 0 || !letter ? hit : frames.filter((f) => f.refId === letter)
}

// Entries that name their y series: each draws those against its own x (else the first series), a single one under its name.
// An entry draws every other series, as the chart did before y was read, where it has no y, its y names no series, or names
// only the first series while it has no x of its own; these fill in last, with what no entry has drawn (of an entry with no
// y: against the same x). Where that leaves such an entry nothing, the series not on the chart yet are drawn plain.
// `all` holds the frames of every cluster: a y found only in another cluster draws nothing here (`idle` when that is all).
function namedPairs(entries: Entry[], frames: Frame[], all: Frame[]): XYPairs & { idle?: boolean } {
  const dim = (d: unknown) => seriesNamed(frames, byName(d))[0]
  const series: XYSeries[] = []
  const along = new Map<XYSeries, Frame>()
  let xMissing: string | undefined
  let yMissing: string | undefined
  let elsewhere = false
  const rest: (() => void)[] = []
  for (const e of entries) {
    const y = byName(e.y)
    const hit = seriesNamed(frames, y)
    const lost = !!y && hit.length === 0
    if (lost && seriesNamed(all, y).length > 0) { elsewhere = true; continue }
    const want = byName(e.x)
    const x = dim(e.x) ?? frames[0]
    if (want && !dim(e.x)) xMissing ??= want
    const sizeFrame = dim(e.size)
    const colorFrame = dim(e.color)
    const others = frames.filter((f) => f !== x && f !== sizeFrame && f !== colorFrame)
    if (lost) yMissing ??= y
    const free = hit.filter((f) => others.includes(f))
    const add = (ys: Frame[], label: string | undefined, size?: Frame, color?: Frame) => {
      for (const f of ys) {
        const s: XYSeries = { name: f.name, frame: f, points: strideKeepingHoles(joined(x, f, size, color), MAX_POINTS), xName: x.name, ...(label ? { label } : {}), ...(size ? { sizeFrame: size } : {}), ...(color ? { colorFrame: color } : {}) }
        series.push(s)
        along.set(s, x)
      }
    }
    // a series against itself is a diagonal: drawn so only where the panel writes that x
    const unread = lost || (!dim(e.x) && free.length === 0 && hit.includes(x))
    // a y that names only the x, size or colour series is drawn as named
    const written = free.length > 0 ? free : hit
    if (y && !unread) add(written, written.length === 1 ? entryName(e.name) : undefined, sizeFrame, colorFrame)
    else rest.push(() => {
      const left = others.filter((f) => !series.some((s) => s.frame === f && (unread || along.get(s) === x)))
      if (left.length > 0) return add(left, !unread && others.length === 1 ? entryName(e.name) : undefined, sizeFrame, colorFrame)
      const plain = frames.filter((f) => f !== x && !series.some((s) => [s.frame, along.get(s), s.sizeFrame, s.colorFrame].includes(f)))
      add(plain, !unread && others.length === 0 && plain.length === 1 ? entryName(e.name) : undefined)
    })
  }
  for (const fill of rest) fill()
  return { xName: series[0]?.xName ?? '', series, byTime: false, ...(xMissing ? { xMissing } : {}), ...(yMissing ? { yMissing } : {}), ...(elsewhere && series.length === 0 ? { idle: true } : {}) }
}

function pairedSeries(panel: Panel, frames: Frame[], all: Frame[] = frames): XYPairs & { idle?: boolean } {
  if (frames.length === 0) return { xName: '', series: [], byTime: false }
  const entries = manualEntries(panel)
  if (frames.length > 1 && entries.some((e) => byName(e.y))) return namedPairs(entries, frames, all)
  const named = xFieldOf(panel)
  // an XY chart also reads "Value #<letter>"; a trend's name is read as before
  const hits = panel.kind === 'xychart' ? seriesNamed(frames, named) : undefined
  const isNamed = (f: Frame) => !!named && (hits ? hits.includes(f) : matches(f, named))
  const xi = frames.length > 1 ? Math.max(0, frames.findIndex((f) => (named ? isNamed(f) : true))) : -1
  const xf = xi >= 0 ? frames[xi] : undefined
  const xAt = new Map<number, number>()
  if (xf) xf.times.forEach((t, i) => { const v = xf.values[i]; if (v !== null && Number.isFinite(v)) xAt.set(t, v) })
  // along time a step with no data is written in first (gaps.ts), so a store that only leaves it out breaks the line too
  const gapped = xf ? frames : withGaps(frames as Frame[])
  // the editor's own shape (one entry: every other series against x) may name a size and a colour series and a name
  const first = entries[0]
  const find = (d: unknown) => seriesNamed(frames, byName(d))[0]
  const sized = xf ? find(first?.size) : undefined
  const tinted = xf ? find(first?.color) : undefined
  // where size and colour are all there is beside x, their series are drawn plain rather than none
  const bare = frames.every((f, i) => i === xi || f === sized || f === tinted)
  const sizeFrame = bare ? undefined : sized
  const colorFrame = bare ? undefined : tinted
  const label = entryName(first?.name)
  const series = frames.flatMap((f, i): XYSeries[] => {
    if (i === xi || f === sizeFrame || f === colorFrame) return []
    const sizes = sizeFrame ? byTimeOf(sizeFrame) : undefined
    const tints = colorFrame ? byTimeOf(colorFrame) : undefined
    // along time a sample with no value is a hole in the line (`gapBefore` on the next point), which a trend's custom.spanNulls may join
    let hole = false
    let points = gapped[i].times.flatMap((t, j): XYSeries['points'] => {
      const y = gapped[i].values[j]
      if (y === null || !Number.isFinite(y)) { hole = true; return [] }
      const x = xf ? xAt.get(t) : t
      if (x === undefined) return []
      const gap = hole && !xf
      hole = false
      const size = sizes?.get(t)
      const tint = tints?.get(t)
      const extra = { ...(size === undefined ? {} : { size }), ...(tint === undefined ? {} : { tint }) }
      return [gap ? { x, y, gapBefore: true, ...extra } : { x, y, ...extra }]
    })
    if (panel.kind === 'trend') points = points.sort((a, b) => a.x - b.x)
    return [{ name: f.name, frame: f, points: strideKeepingHoles(points, MAX_POINTS), ...(sizeFrame ? { sizeFrame } : {}), ...(colorFrame ? { colorFrame } : {}) }]
  })
  if (label && series.length === 1) series[0].label = label
  // with a single series x is its time: the named one is missing unless it is that series
  const xMissing = named && !isNamed(xf ?? frames[0]) ? named : undefined
  return { xName: xf?.name ?? '', series, byTime: !xf, ...(xMissing ? { xMissing } : {}) }
}

/** The point size (pixels across) and the way marks are drawn, read from fieldConfig.defaults.custom as Grafana writes it. */
export function xyLook(panel: Panel): { size: number; points: boolean; lines: boolean } {
  const c = ((panel.ext ?? {})['fieldConfig.defaults.custom'] ?? {}) as { show?: string; pointSize?: { fixed?: number } | number }
  const raw = typeof c.pointSize === 'number' ? c.pointSize : c.pointSize?.fixed
  return {
    size: Math.min(16, Math.max(3, typeof raw === 'number' && Number.isFinite(raw) ? raw : 6)),
    points: c.show !== 'lines',
    lines: c.show === 'lines' || c.show === 'points+lines',
  }
}

/** How one series of an XY chart is drawn: the options of Grafana's XY chart under fieldConfig.defaults.custom, with the series' own overrides (`custom.<name>`) on top. */
export interface XYSeriesLook {
  points: boolean
  lines: boolean
  /** Pixels across. */
  size: number
  shape: 'circle' | 'square'
  /** Pixels of outline around a point; 0 draws none. */
  strokeWidth: number
  /** The share of the colour a point is filled with, 0 to 1. */
  fillOpacity: number
  lineWidth: number
  /** The dash of the line, none for a solid one. */
  dash?: number[]
  /** Hide in area: the series is not drawn / not read under the pointer (its legend entry is the legend's own). */
  hideViz: boolean
  hideTooltip: boolean
  hideLegend: boolean
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

export function xyLookFor(panel: Panel, frame: Frame): XYSeriesLook {
  const custom: Record<string, unknown> = { ...(((panel.ext ?? {})['fieldConfig.defaults.custom'] ?? {}) as Record<string, unknown>) }
  const name = displayNameOf(panel.fieldDefaults?.displayName, frame)
  for (const o of panel.overrides ?? []) {
    if (!fieldMatches(o.matcher, frame, name)) continue
    for (const [key, value] of Object.entries(o.set ?? {})) if (key.startsWith('custom.')) custom[key.slice('custom.'.length)] = value
  }
  const ps = custom.pointSize as { fixed?: number } | number | undefined
  const size = typeof ps === 'number' ? ps : ps?.fixed
  const style = custom.lineStyle as { fill?: string; dash?: unknown } | undefined
  const given = Array.isArray(style?.dash) ? (style.dash as unknown[]).filter((d): d is number => finite(d) && d >= 0) : []
  const dash = style?.fill === 'dash' ? (given.length > 0 ? given : [10, 10]) : style?.fill === 'dot' ? (given.length > 0 ? given : [1, 6]) : undefined
  const hide = (custom.hideFrom ?? {}) as { viz?: unknown; tooltip?: unknown; legend?: unknown }
  const fill = custom.fillOpacity
  return {
    points: custom.show !== 'lines',
    lines: custom.show === 'lines' || custom.show === 'points+lines',
    size: Math.min(16, Math.max(3, finite(size) ? size : 6)),
    shape: custom.pointShape === 'square' ? 'square' : 'circle',
    strokeWidth: finite(custom.pointStrokeWidth) ? Math.min(6, Math.max(0, custom.pointStrokeWidth)) : 0,
    fillOpacity: finite(fill) ? Math.min(1, Math.max(0, fill / 100)) : 1,
    lineWidth: finite(custom.lineWidth) ? Math.min(8, Math.max(0.5, custom.lineWidth)) : 1.5,
    ...(dash ? { dash } : {}),
    hideViz: hide.viz === true,
    hideTooltip: hide.tooltip === true,
    hideLegend: hide.legend === true,
  }
}

export interface Extent {
  min: number
  max: number
}

/** The smallest and largest of a list of any length (a loop: spreading 150,000 values into Math.min overflows the stack). */
export function spread(values: readonly number[]): { min: number; max: number } {
  let min = Infinity
  let max = -Infinity
  for (const v of values) {
    if (v < min) min = v
    if (v > max) max = v
  }
  return { min, max }
}

export function extentOf(values: readonly number[], lo?: number | null, hi?: number | null): Extent {
  const s = values.length ? spread(values) : { min: 0, max: 1 }
  let { min, max } = s
  if (typeof lo === 'number') min = lo
  if (typeof hi === 'number') max = hi
  if (max <= min) max = min + 1
  return { min, max }
}

// ---- candlestick ----

export interface Candle {
  t: number
  open: number
  high: number
  low: number
  close: number
  volume?: number
}

export type CandleRole = 'open' | 'high' | 'low' | 'close' | 'volume'
const ROLES: CandleRole[] = ['open', 'high', 'low', 'close', 'volume']

// the names Grafana looks for a role under when the panel names none (candlestick/fields.ts)
const ROLE_NAMES: Record<CandleRole, string[]> = {
  open: ['open', 'o'],
  high: ['high', 'h', 'max'],
  low: ['low', 'l', 'min'],
  close: ['close', 'c'],
  volume: ['volume', 'v'],
}

/** The series a role names: options.fields.<role> (Grafana's field map), else a series called by one of Grafana's default names. */
export function roleFrames(panel: Panel, frames: Frame[]): Partial<Record<CandleRole, Frame>> {
  const o = optionsOf(panel)
  const map = (o.fields ?? {}) as Record<string, unknown>
  const out: Partial<Record<CandleRole, Frame>> = {}
  for (const r of ROLES) {
    const named = typeof map[r] === 'string' && map[r] ? [map[r] as string] : ROLE_NAMES[r]
    for (const want of named) {
      const hit = frames.find((f) => matches(f, want)) ?? frames.find((f) => f.name.toLowerCase() === want.toLowerCase() || f.refId.toLowerCase() === want.toLowerCase())
      if (hit) {
        out[r] = hit
        break
      }
    }
  }
  return out
}

/** The most extra lines a candlestick draws (includeAllFields); the panel says how many it left out. */
export const MAX_EXTRA_LINES = 10

/** The series of the answer that no candle is made of: not a role's, or, where the first series is cut into candles, not the first. */
export function extraFrames(panel: Panel, frames: Frame[], fromRoles: boolean): Frame[] {
  const used = fromRoles ? Object.values(roleFrames(panel, frames)) : frames.slice(0, 1)
  return frames.filter((f) => !used.includes(f))
}

/** Folds the candles into at most `max` equal groups: the first open, the last close, the highest high, the lowest low. */
export function foldCandles(candles: Candle[], max: number): Candle[] {
  if (candles.length <= max) return candles
  const size = Math.ceil(candles.length / max)
  const out: Candle[] = []
  for (let i = 0; i < candles.length; i += size) {
    const g = candles.slice(i, i + size)
    const vol = g.some((c) => c.volume !== undefined) ? g.reduce((s, c) => s + (c.volume ?? 0), 0) : undefined
    out.push({ t: g[0].t, open: g[0].open, close: g[g.length - 1].close, high: spread(g.map((c) => c.high)).max, low: spread(g.map((c) => c.low)).min, ...(vol === undefined ? {} : { volume: vol }) })
  }
  return out
}

/**
 * The candles of the answer: with series for open, high, low and close one candle per shared sample time; with any other
 * answer the first series cut into equal spans of the range, each span's first value the open, its last the close, its
 * largest the high and its smallest the low.
 */
export function candlesOf(panel: Panel, frames: Frame[], fromMs: number, toMs: number): { candles: Candle[]; fromRoles: boolean; folded?: boolean } {
  const roles = roleFrames(panel, frames)
  if (roles.open && roles.high && roles.low && roles.close) {
    const at = (f: Frame | undefined) => new Map((f?.times ?? []).map((t, i) => [t, f?.values[i] ?? null] as const))
    const [o, h, l, c, v] = [at(roles.open), at(roles.high), at(roles.low), at(roles.close), at(roles.volume)]
    const times = [...o.keys()].sort((a, b) => a - b)
    const candles = times.flatMap((t): Candle[] => {
      const open = o.get(t), high = h.get(t), low = l.get(t), close = c.get(t)
      if (open == null || high == null || low == null || close == null) return []
      const volume = v.get(t)
      return [{ t, open, high, low, close, ...(volume == null ? {} : { volume }) }]
    })
    const kept = foldCandles(candles, MAX_CANDLES)
    // a folded candle starts at the first sample it holds and covers the samples of its fold, which is the distance to the next
    return { candles: kept, fromRoles: true, ...(kept.length < candles.length ? { folded: true } : {}) }
  }
  const f = frames[0]
  if (!f) return { candles: [], fromRoles: false }
  const fromSec = fromMs / 1000
  const span = Math.max(1, toMs / 1000 - fromSec)
  // at least CANDLE_SAMPLES samples to a candle, so a short series is not a row of flat ones
  const n = Math.max(1, Math.min(MAX_CANDLES, Math.floor(f.values.length / CANDLE_SAMPLES)))
  const groups: number[][] = Array.from({ length: n }, () => [])
  f.times.forEach((t, i) => {
    const v = f.values[i]
    if (v === null || !Number.isFinite(v) || t < fromSec || t > fromSec + span) return
    groups[Math.min(n - 1, Math.floor(((t - fromSec) / span) * n))].push(v)
  })
  const candles = groups.flatMap((g, i): Candle[] => {
    if (!g.length) return []
    const s = spread(g)
    return [{ t: fromSec + (span * i) / n, open: g[0], close: g[g.length - 1], high: s.max, low: s.min }]
  })
  return { candles, fromRoles: false }
}

/** Whether a series' values never fall, nulls left out: what a trend wants of the series that runs along its bottom. */
export function xAscending(frame: Frame | undefined): boolean {
  let last = -Infinity
  for (const v of frame?.values ?? []) {
    if (v === null || !Number.isFinite(v)) continue
    if (v < last) return false
    last = v
  }
  return true
}

/** The seconds one candle covers when the first series is cut into equal spans (`candlesOf`'s second way); null for candles of a sample time each. */
export function cutSpanSec(fromRoles: boolean, frame: Frame | undefined, fromMs: number, toMs: number): number | null {
  if (fromRoles || !frame) return null
  const span = Math.max(1, toMs / 1000 - fromMs / 1000)
  return span / Math.max(1, Math.min(MAX_CANDLES, Math.floor(frame.values.length / CANDLE_SAMPLES)))
}

/**
 * Where each candle stands along the time axis, in the plot's 0 to 100 units: its centre and the width it takes, so the
 * drag that zooms and the cursor shared with the graphs read the same axis the candles are drawn on. A candle of a sample
 * time is centred on it and takes the shortest gap between neighbours (a lone one a twentieth of the range); a cut span
 * starts at its time and takes its own length, and so does a candle folded from several samples.
 */
export function candleSlots(candles: readonly Candle[], cutSec: number | null, fromMs: number, toMs: number, folded = false): { cx: number; w: number }[] {
  const rangeSec = Math.max(1, (toMs - fromMs) / 1000)
  let gap = Infinity
  for (let i = 1; i < candles.length; i++) gap = Math.min(gap, candles[i].t - candles[i - 1].t)
  const widthSec = cutSec ?? (gap > 0 && Number.isFinite(gap) ? gap : rangeSec / 20)
  const w = Math.min(100, (widthSec / rangeSec) * 100)
  return candles.map((c) => ({ cx: ((c.t - fromMs / 1000) / rangeSec) * 100 + (cutSec === null && !folded ? 0 : w / 2), w }))
}

export interface CandleLook {
  mode: 'candles' | 'volume' | 'candles+volume'
  style: 'candles' | 'ohlcbars'
  strategy: 'open-close' | 'close-close'
  // the theme tokens of Grafana's options.colors (up, down, flat); a direction with none is drawn in the series' colour
  colors: Partial<Record<'up' | 'down' | 'flat', string>>
  // includeAllFields: the series that are no role of a candle are drawn as lines
  includeAll: boolean
}

export function candleLook(panel: Panel): CandleLook {
  const o = optionsOf(panel)
  const c = (o.colors ?? {}) as Record<string, unknown>
  const colors: CandleLook['colors'] = {}
  for (const k of ['up', 'down', 'flat'] as const) if (typeof c[k] === 'string' && c[k]) colors[k] = tokenOfGrafanaColor(c[k] as string)
  return {
    colors,
    includeAll: o.includeAllFields === true,
    mode: o.mode === 'volume' || o.mode === 'candles' ? o.mode : 'candles+volume',
    style: o.candleStyle === 'ohlcbars' ? 'ohlcbars' : 'candles',
    strategy: o.colorStrategy === 'close-close' ? 'close-close' : 'open-close',
  }
}

/** Which way a candle went against what the strategy compares it with (its open, or the last close): up, down or flat. */
export function directionOf(c: Candle, before: Candle | undefined, strategy: CandleLook['strategy']): 'up' | 'down' | 'flat' {
  const ref = strategy === 'close-close' && before ? before.close : c.open
  return c.close > ref ? 'up' : c.close < ref ? 'down' : 'flat'
}

/** Whether a candle closed higher (up) than it opened, or than the one before it closed. */
export function isUp(c: Candle, before: Candle | undefined, strategy: CandleLook['strategy']): boolean {
  return strategy === 'close-close' && before ? c.close >= before.close : c.close >= c.open
}

// the least and most pixels across a point whose size follows a series takes, where custom.pointSize writes no min and max
const SIZE_MIN = 3
const SIZE_MAX = 16

/** How many pixels across each value of a size series is: from custom.pointSize's min (3) to its max (16), along the values of the series drawn. */
export function sizeScale(panel: Panel, values: readonly number[]): (v: number) => number {
  const written = (((panel.ext ?? {})['fieldConfig.defaults.custom'] ?? {}) as { pointSize?: { min?: unknown; max?: unknown } }).pointSize
  const lo = finite(written?.min) ? Math.min(40, Math.max(1, written.min)) : SIZE_MIN
  const hi = finite(written?.max) ? Math.min(40, Math.max(lo, written.max)) : Math.max(lo, SIZE_MAX)
  const { min, max } = spread(values)
  return (v) => (max > min ? Math.round(lo + ((v - min) / (max - min)) * (hi - lo)) : Math.round((lo + hi) / 2))
}
