// The heatmap's area selection: what a dragged area holds (a span of time, a span of row bounds), where it can go (a
// trace search of those durations, the logs of the span, the panel's metric over the span) and what the traces found
// there have in common. Everything here is worked out from what the panel already holds; the only read is the one
// the person asks for with the summary button (a trace search of SEARCH_LIMIT traces), made in HeatmapSelectBar.

import type { FoundTrace } from '../api'
import type { Frame } from '../queries'
import type { Panel } from '../model'
import type { ObsSources } from '@/utils/obsSources'
import { exploreHref } from '@/utils/signalLinks'
import type { HeatGrid } from './distribution'
import { traceNamespaceKey } from '@/utils/traceNames'

/** The traces one summary read asks for, and the spans of each trace the store returns with it. */
export const SEARCH_LIMIT = 20
export const SEARCH_SPANS = 1
/** A drag shorter than this many pixels, on both sides, is a click, not an area. */
export const MIN_DRAG_PX = 4
/** The names listed in each group of a summary. */
export const SUMMARY_TOP = 3

/** An area in the grid's own numbers: columns left to right, rows with the bottom one 0, both ends inclusive. */
export interface HeatSelection {
  c0: number
  c1: number
  r0: number
  r1: number
}

export interface DragPoint {
  // 0..1 across and down the drawing
  fx: number
  fy: number
  x: number
  y: number
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))

/** The area two points of a drag hold; null for a click (both sides shorter than MIN_DRAG_PX) or an empty grid. */
export function selectionOf(a: DragPoint, b: DragPoint, cols: number, rows: number, spans?: readonly number[]): HeatSelection | null {
  if (cols < 1 || rows < 1) return null
  if (Math.abs(a.x - b.x) < MIN_DRAG_PX && Math.abs(a.y - b.y) < MIN_DRAG_PX) return null
  const col = (f: number) => clamp(Math.floor(f * cols), 0, cols - 1)
  const row = (f: number) => rowAt(f, rows, spans)
  const c = [col(a.fx), col(b.fx)].sort((x, y) => x - y)
  const r = [row(a.fy), row(b.fy)].sort((x, y) => x - y)
  return { c0: c[0], c1: c[1], r0: r[0], r1: r[1] }
}

/**
 * What the end of a drag does, as the other time panels do: a drag, where the panel can zoom, makes its time the dashboard's
 * range; with Shift held (or where the panel cannot zoom) the area is chosen instead (the bar of destinations); no area (a
 * click) opens the cell under the pointer.
 */
export function dragEnd(
  area: HeatSelection | null,
  shiftKey: boolean,
  canZoom: boolean,
  times: readonly number[],
  fromMs: number,
  toMs: number,
): { kind: 'zoom'; range: { fromMs: number; toMs: number } } | { kind: 'select'; area: HeatSelection } | { kind: 'click' } {
  if (!area) return { kind: 'click' }
  if (!shiftKey && canZoom) {
    const range = windowOf(times, area, fromMs, toMs)
    if (range) return { kind: 'zoom', range }
  }
  return { kind: 'select', area }
}

/** The address key a panel's chosen area is kept under: hm. and the panel's name as the view draws it (a copy of a repeated panel has its own), whatever its letters. */
export const selectionKeyOf = (panelName: string): string => `hm.${panelName}`

/** Writes the area into the parameters (the view's setParam copy) under the key, or takes it out; the other parameters stay. */
export function setSelectionParam(p: URLSearchParams, key: string, text: string | null): void {
  if (text) p.set(key, text)
  else p.delete(key)
}

/** Takes every area out of the parameters (a zoom to a new time makes the columns they name gone). */
export function clearSelectionParams(p: URLSearchParams): void {
  for (const k of [...p.keys()]) if (k.startsWith('hm.')) p.delete(k)
}

/** A cell the keys stand on, in the grid's own numbers. */
export interface CellAt {
  c: number
  r: number
}

/** Where a key moves the cell: the arrows by one (up is a higher row), Home and End to the first and last column, never past the grid. Null for any other key. */
export function cellKey(key: string, at: CellAt, cols: number, rows: number): CellAt | null {
  const c = key === 'ArrowLeft' ? at.c - 1 : key === 'ArrowRight' ? at.c + 1 : key === 'Home' ? 0 : key === 'End' ? cols - 1 : at.c
  const r = key === 'ArrowUp' ? at.r + 1 : key === 'ArrowDown' ? at.r - 1 : at.r
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key)) return null
  return { c: clamp(c, 0, cols - 1), r: clamp(r, 0, rows - 1) }
}

/** The row at a place down the drawing (0 top to 1 bottom), the bottom row being 0; rows stand equally tall unless spans (shares of the height, bottom first) say otherwise. */
export function rowAt(fy: number, rows: number, spans?: readonly number[]): number {
  if (!spans || spans.length !== rows) return clamp(rows - 1 - Math.floor(fy * rows), 0, rows - 1)
  const up = clamp(1 - fy, 0, 1)
  let sum = 0
  for (let i = 0; i < rows; i++) {
    sum += spans[i]
    if (up < sum - 1e-9) return i
  }
  return rows - 1
}

/** Where a row's bottom edge stands, as a share of the height from the bottom. */
export const rowFloor = (r: number, rows: number, spans?: readonly number[]): number => (spans && spans.length === rows ? spans.slice(0, r).reduce((a, b) => a + b, 0) : r / rows)

/** Where a row's tick text stands down the drawing (0 top to 1 bottom): at the row's middle where the rows are equal bands, at its upper bound (its top edge) on a log axis, where the text names that bound. */
export const tickTop = (r: number, rows: number, spans?: readonly number[]): number => (spans && spans.length === rows ? 1 - rowFloor(r + 1, rows, spans) : (rows - 1 - r + 0.5) / rows)

/** The area as the share of the drawing it covers, for the frame drawn over it. */
export function selectionBox(s: HeatSelection, cols: number, rows: number, spans?: readonly number[]): { left: number; top: number; width: number; height: number } {
  const bottom = rowFloor(s.r0, rows, spans)
  const top = rowFloor(s.r1 + 1, rows, spans)
  return { left: (s.c0 / cols) * 100, top: (1 - top) * 100, width: ((s.c1 - s.c0 + 1) / cols) * 100, height: (top - bottom) * 100 }
}

/** The time the area covers, in milliseconds since 1970: from its first column's start to its last column's end. */
export function windowOf(times: readonly number[], s: HeatSelection, fromMs: number, toMs: number): { fromMs: number; toMs: number } | null {
  if (times.length === 0 || s.c0 < 0 || s.c1 >= times.length) return null
  const start = times[s.c0] * 1000
  let end: number
  if (s.c1 + 1 < times.length) end = times[s.c1 + 1] * 1000
  else if (times.length > 1) end = times[s.c1] * 1000 + (times[s.c1] - times[s.c1 - 1]) * 1000
  else end = toMs
  // the panel's range bounds what the drawing could hold
  const lo = Math.max(start, Math.min(fromMs, start))
  const hi = Math.min(end, Math.max(toMs, end))
  return hi > lo ? { fromMs: Math.round(lo), toMs: Math.round(hi) } : null
}

/** The column whose time a moment (seconds) falls in, null before the first or after the last column's end. */
export function columnOfSec(times: readonly number[], sec: number | null): number | null {
  if (sec === null || times.length === 0) return null
  const step = times.length > 1 ? times[times.length - 1] - times[times.length - 2] : 0
  if (sec < times[0] || sec >= times[times.length - 1] + Math.max(step, 1e-9)) return null
  let c = 0
  while (c + 1 < times.length && times[c + 1] <= sec) c++
  return c
}

/** The time (seconds) in the middle of a column: its start and half a step, the last step known standing for the last column. */
export function columnMiddleSec(times: readonly number[], c: number): number | null {
  if (c < 0 || c >= times.length) return null
  const next = c + 1 < times.length ? times[c + 1] - times[c] : times.length > 1 ? times[c] - times[c - 1] : 0
  return times[c] + next / 2
}

/** Where a column's middle stands across the drawing (0 to 1). */
export const columnCentre = (c: number, cols: number): number => (c + 0.5) / cols

/**
 * The place in the range the shared cursor keeps for a heatmap: the middle of the column the place falls in, null off the
 * columns. Inside one column it is the same number, so the heatmap is not drawn again for each pixel of another graph.
 */
export function snapToColumn(times: readonly number[], fromMs: number, toMs: number): (frac: number | null) => number | null {
  return (frac) => {
    if (frac === null) return null
    const c = columnOfSec(times, (fromMs + frac * (toMs - fromMs)) / 1000)
    const mid = c === null ? null : columnMiddleSec(times, c)
    return mid === null ? null : (mid * 1000 - fromMs) / (toMs - fromMs)
  }
}

// Grafana's time units as milliseconds; a row in any other unit has no duration to search for.
const MS_PER_UNIT: Record<string, number> = { ns: 1e-6, µs: 1e-3, us: 1e-3, ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }

/** The durations the rows of the area span, in milliseconds: `hi` is null when the top row has no upper bound (+Inf). */
export function durationBoundsMs(rows: HeatGrid['rows'], s: HeatSelection, unit: string | undefined): { loMs: number; hiMs: number | null } | null {
  const per = unit ? MS_PER_UNIT[unit] : undefined
  if (per === undefined) return null
  const picked = rows.slice(s.r0, s.r1 + 1)
  if (picked.length === 0 || picked.some((r) => r.upper === null || Number.isNaN(r.upper))) return null
  const uppers = picked.map((r) => r.upper as number)
  const top = Math.max(...uppers)
  const bottom = Math.min(...uppers)
  // a bucket's lower bound is the next bound below it
  const below = rows.map((r) => r.upper).filter((u): u is number => u !== null && Number.isFinite(u) && u < bottom)
  const lo = below.length > 0 ? Math.max(...below) : 0
  return { loMs: lo * per, hiMs: Number.isFinite(top) ? top * per : null }
}

const msText = (ms: number): string => {
  if (ms >= 1) return `${Math.round(ms)}ms`
  return `${Math.max(1, Math.round(ms * 1000))}us`
}

/** The TraceQL of spans in the duration span (a bound past the top row is left open); no span narrower than 1 us is asked for. */
export function durationQuery(b: { loMs: number; hiMs: number | null }): string {
  const parts: string[] = []
  if (b.loMs > 0) parts.push(`duration > ${msText(b.loMs)}`)
  if (b.hiMs !== null) parts.push(`duration <= ${msText(b.hiMs)}`)
  return parts.length > 0 ? `{ ${parts.join(' && ')} }` : '{ }'
}

/** The labels all the panel's series hold with one value (the namespace of a panel of one namespace). */
export function commonLabels(frames: readonly Frame[]): Record<string, string> {
  if (frames.length === 0) return {}
  const out: Record<string, string> = { ...frames[0].labels }
  for (const f of frames.slice(1)) {
    for (const k of Object.keys(out)) if (f.labels[k] !== out[k]) delete out[k]
  }
  delete out.__name__
  delete out.le
  return out
}

// A query the panel keeps with a dashboard variable still in it is not the query it read.
const hasVariable = (expr: string): boolean => /\$|\[\[/.test(expr)

export type PresetId = 'traces' | 'logs' | 'metrics'

export interface Preset {
  id: PresetId
  href: string
}

export interface PresetInput {
  panel: Panel
  cluster: string
  sources: ObsSources
  grid: HeatGrid
  frames: readonly Frame[]
  unit: string | undefined
  selection: HeatSelection
  fromMs: number
  toMs: number
}

/** The traces query of the area: the trace store is Tempo, on and readable, and the rows' unit is a time. Else null. */
export function tracePlan(i: PresetInput): { q: string; fromMs: number; toMs: number } | null {
  const t = i.sources.traces
  if (t.state !== 'on' || !t.readable || !t.stores.includes('tempo')) return null
  const w = windowOf(i.grid.times, i.selection, i.fromMs, i.toMs)
  const b = durationBoundsMs(i.grid.rows, i.selection, i.unit)
  if (!w || !b) return null
  return { q: durationQuery(b), ...w }
}

export interface SummaryScope {
  service?: string
  namespace?: string
}

const SERVICE_LABELS = ['service_name', 'service.name', 'service']
const SAFE_SERVICE = /^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?$/
const SAFE_NAMESPACE = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/

/** The service and the namespace the panel's series all hold (the labels they share); nothing for a label that is missing or not a plain name. */
export function summaryScopeOf(frames: readonly Frame[]): SummaryScope {
  const common = commonLabels(frames)
  const out: SummaryScope = {}
  const svc = SERVICE_LABELS.map((k) => common[k]).find((v) => !!v)
  if (svc && SAFE_SERVICE.test(svc)) out.service = svc
  if (common.namespace && SAFE_NAMESPACE.test(common.namespace)) out.namespace = common.namespace
  return out
}

/** The TraceQL filter of a scope, to add to the duration filter of a trace search. */
export function scopeFilter(sc: SummaryScope, traceNamespace?: string): string[] {
  const out: string[] = []
  if (sc.service) out.push(`resource.service.name = "${sc.service}"`)
  if (sc.namespace) out.push(`${traceNamespaceKey(traceNamespace)} = "${sc.namespace}"`)
  return out
}

/**
 * The trace search of the summary button: the duration filter of the area, narrowed to the service and the namespace the
 * panel's series hold. A panel whose series name neither is not narrowed (`scope` is empty): the summary then speaks of
 * the whole cluster, and the bar says so.
 */
export function summaryPlan(i: PresetInput): { q: string; fromMs: number; toMs: number; scope: SummaryScope } | null {
  const plan = tracePlan(i)
  if (!plan) return null
  const scope = summaryScopeOf(i.frames)
  const extra = scopeFilter(scope, i.sources.traces.namespaceAttribute)
  if (extra.length === 0) return { ...plan, scope }
  const inner = plan.q === '{ }' ? '' : plan.q.slice(2, -2).trim()
  return { ...plan, q: `{ ${[...extra, ...(inner ? [inner] : [])].join(' && ')} }`, scope }
}

/** Where the area can go. A destination whose source is off or unknown, or that the panel cannot write, is not in the list. */
export function presetsOf(i: PresetInput): Preset[] {
  const w = windowOf(i.grid.times, i.selection, i.fromMs, i.toMs)
  if (!w || !i.cluster) return []
  const out: Preset[] = []
  const plan = tracePlan(i)
  if (plan) out.push({ id: 'traces', href: exploreHref({ store: 'tempo', expr: plan.q, kind: 'traces', from: plan.fromMs, to: plan.toMs, cluster: i.cluster }) })
  // the logs: the store's namespace label (logNames.ts) of the series' common namespace; none told, no entry
  const logs = i.sources.logs
  const ns = commonLabels(i.frames).namespace
  if (logs.state === 'on' && logs.readable && logs.stores.includes('loki') && logs.names.namespace && ns && /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(ns)) {
    out.push({ id: 'logs', href: exploreHref({ store: 'loki', expr: `{${logs.names.namespace}="${ns}"}`, kind: 'logs', from: w.fromMs, to: w.toMs, cluster: i.cluster }) })
  }
  // the metric over the span: the panel's first query of Prometheus as written
  const q = (i.panel.queries ?? []).find((x) => !x.hide && (x.store ?? 'prometheus') === 'prometheus' && !x.instant && (x.expr ?? '').trim() !== '')
  if (q && i.sources.metrics.state === 'on' && !hasVariable(q.expr ?? '')) {
    out.push({ id: 'metrics', href: exploreHref({ store: 'prometheus', expr: (q.expr ?? '').trim(), kind: 'timeseries', from: w.fromMs, to: w.toMs, cluster: i.cluster, ...(q.source ? { source: q.source } : {}) }) })
  }
  return out
}

export interface TraceSummary {
  traces: number
  // the search returned as many as it was asked for: there may be more
  atLimit: boolean
  spans: number
  // the matched spans' durations in ms
  minMs: number
  p50Ms: number
  maxMs: number
  // the span names and the services most matched, with the count of spans
  names: { name: string; count: number }[]
  services: { name: string; count: number }[]
  // the trace holding the longest matched span
  slowestTraceId: string | null
}

const SERVICE_KEYS = ['service.name', 'resource.service.name']

const top = (counts: Map<string, number>): { name: string; count: number }[] =>
  [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, SUMMARY_TOP).map(([name, count]) => ({ name, count }))

/** What the traces a search found have in common, by counting; null when it found no span. No model takes part. */
export function summarizeTraces(found: readonly FoundTrace[], limit = SEARCH_LIMIT): TraceSummary | null {
  const durations: number[] = []
  const names = new Map<string, number>()
  const services = new Map<string, number>()
  let slowest: { id: string; ms: number } | null = null
  for (const t of found) {
    for (const s of t.spans) {
      const ms = Number.isFinite(s.durationMs) ? s.durationMs : 0
      durations.push(ms)
      if (s.name) names.set(s.name, (names.get(s.name) ?? 0) + 1)
      const svc = SERVICE_KEYS.map((k) => s.attributes?.[k]).find((v) => !!v)
      if (svc) services.set(svc, (services.get(svc) ?? 0) + 1)
      if (!slowest || ms > slowest.ms) slowest = { id: t.traceId, ms }
    }
  }
  if (durations.length === 0) return null
  durations.sort((a, b) => a - b)
  return {
    traces: found.length,
    atLimit: found.length >= limit,
    spans: durations.length,
    minMs: durations[0],
    p50Ms: durations[Math.floor((durations.length - 1) / 2)],
    maxMs: durations[durations.length - 1],
    names: top(names),
    services: top(services),
    slowestTraceId: slowest ? slowest.id : null,
  }
}
