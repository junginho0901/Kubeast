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
  points: { x: number; y: number; gapBefore?: true }[]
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
  /** The clusters left out for having no x series where others have one. */
  left?: string[]
}

export function xySeries(panel: Panel, frames: Frame[]): XYPairs {
  const clusters = [...new Set(frames.map((f) => f.of?.id))]
  if (clusters.length < 2) return pairedSeries(panel, frames)
  // of several clusters each pairs its own x and y; one with no x to pair is left out beside those that have
  const parts = clusters.map((id) => pairedSeries(panel, frames.filter((f) => f.of?.id === id)))
  // those that have the x series the panel names (or any x to pair, when it names none) are drawn alone
  const held = parts.filter((p) => !p.byTime && !p.xMissing)
  const allByTime = parts.every((p) => p.byTime)
  const kept = held.length > 0 ? held : parts.filter((p) => p.byTime === allByTime)
  const byTime = kept.every((p) => p.byTime)
  const left = clusters.flatMap((id, i) => (kept.includes(parts[i]) ? [] : [frames.find((f) => f.of?.id === id)?.of?.name ?? String(id)]))
  const xMissing = kept.find((p) => p.xMissing)?.xMissing
  return { xName: kept[0]?.xName ?? '', series: kept.flatMap((p) => p.series), byTime, ...(xMissing ? { xMissing } : {}), ...(left.length > 0 ? { left } : {}) }
}

function pairedSeries(panel: Panel, frames: Frame[]): XYPairs {
  if (frames.length === 0) return { xName: '', series: [], byTime: false }
  const named = xFieldOf(panel)
  const xi = frames.length > 1 ? Math.max(0, frames.findIndex((f) => (named ? matches(f, named) : true))) : -1
  const xf = xi >= 0 ? frames[xi] : undefined
  const xAt = new Map<number, number>()
  if (xf) xf.times.forEach((t, i) => { const v = xf.values[i]; if (v !== null && Number.isFinite(v)) xAt.set(t, v) })
  // along time a step with no data is written in first (gaps.ts), so a store that only leaves it out breaks the line too
  const gapped = xf ? frames : withGaps(frames as Frame[])
  const series = frames.flatMap((f, i): XYSeries[] => {
    if (i === xi) return []
    // along time a sample with no value is a hole in the line (`gapBefore` on the next point), which a trend's custom.spanNulls may join
    let hole = false
    let points = gapped[i].times.flatMap((t, j): XYSeries['points'] => {
      const y = gapped[i].values[j]
      if (y === null || !Number.isFinite(y)) { hole = true; return [] }
      const x = xf ? xAt.get(t) : t
      if (x === undefined) return []
      const gap = hole && !xf
      hole = false
      return [gap ? { x, y, gapBefore: true } : { x, y }]
    })
    if (panel.kind === 'trend') points = points.sort((a, b) => a.x - b.x)
    return [{ name: f.name, frame: f, points: strideKeepingHoles(points, MAX_POINTS) }]
  })
  // with a single series x is its time: the named one is missing unless it is that series
  const xMissing = named && !(xf ? matches(xf, named) : matches(frames[0], named)) ? named : undefined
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
}

export function candleLook(panel: Panel): CandleLook {
  const o = optionsOf(panel)
  const c = (o.colors ?? {}) as Record<string, unknown>
  const colors: CandleLook['colors'] = {}
  for (const k of ['up', 'down', 'flat'] as const) if (typeof c[k] === 'string' && c[k]) colors[k] = tokenOfGrafanaColor(c[k] as string)
  return {
    colors,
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
