// What a panel's blank fields mean, worked out from the panel's own query text alone: the unit its metric's name and
// operations suggest, a title made of the metric's name, and the range its values fall in. The editor shows each as a
// dimmed "Auto: …" in the empty field, and the view draws a panel with a blank unit with the same unit, so the field
// says what the picture does. Nothing here asks the store.

import type { Frame } from '../../queries'
import type { Panel, Query } from '../../model'
import { analyze } from '../builder/promql'
import { exactInterval, screenInterval, statStepFloor } from '../../interval'
import { panelScrape, type ScrapeIntervals } from '../../storeScrape'
import { panelPoints } from '../../queryOptions'
import { suggestUnit, unitInfo, type UnitSuggestion } from '../unit/units'

// the kinds whose values are numbers in a unit
const NUMERIC = new Set(['timeseries', 'stat', 'gauge', 'bargauge', 'table', 'heatmap', 'histogram', 'barchart', 'piechart', 'trend', 'xychart', 'candlestick'])

const isPrometheus = (q: Query) => !q.store || q.store === 'prometheus'

/** The queries of a panel that draw: not hidden, with text. */
function drawing(panel: Panel): Query[] {
  return (panel.queries ?? []).filter((q) => !q.hide && (q.expr ?? '').trim() !== '')
}

/** The metric and operations of the panel's one drawing Prometheus query; none when it has two, or another store's, or text the builder cannot read. */
export function metricOfPanel(panel: Panel): { metric: string; operations: { id: string; params: string[] }[] } | null {
  const qs = drawing(panel)
  if (qs.length !== 1 || !isPrometheus(qs[0])) return null
  const a = analyze(qs[0].expr ?? '')
  if (!a.ok || !a.state.metric) return null
  return { metric: a.state.metric, operations: a.state.operations.map((o) => ({ id: o.id, params: o.params })) }
}

// a metric that holds a moment, not a length of time, though its name ends in seconds
const MOMENT = /(_time|_timestamp)(_seconds)?$/

/** Whether the operations keep the metric's unit: adding or taking away a number does; dividing, multiplying (but ×100 of a ratio, which the suggestion reads itself) or a second query does not. */
function keepsScale(operations: { id: string; params: string[] }[]): boolean {
  return operations.every((o) => o.id !== 'query' && (o.id !== 'scalar' || ['+', '-', '*'].includes(o.params[0] ?? '') && (o.params[0] !== '*' || o.params[1] === '100')))
}

/** The unit a blank unit stands for: the one the query's metric and operations suggest, or none. None too for a query that changes the scale (a division, a number times, two queries) or holds a moment. */
export function autoUnit(panel: Panel): UnitSuggestion | null {
  if (panel.fieldDefaults?.unit) return null
  if (!NUMERIC.has(panel.kind)) return null
  const m = metricOfPanel(panel)
  if (!m || MOMENT.test(m.metric) || !keepsScale(m.operations)) return null
  const s = suggestUnit({ metric: m.metric, operations: m.operations })
  // a number times 100 of anything but a ratio is of a scale not known
  if (s && m.operations.some((o) => o.id === 'scalar' && o.params[0] === '*') && s.reason !== 'ratioTimes100') return null
  return s && unitInfo(s.unit) ? s : null
}

/**
 * A table of several queries has a value column for each, so a blank unit is decided per column: each query whose
 * metric suggests a unit gets an override on its refId that sets it, ahead of the panel's own overrides (which win).
 * Written by Apply too, so the saved panel draws what the preview did. A panel with a unit of its own, another kind or
 * fewer than two queries is returned as it is.
 */
export function withColumnUnits(panel: Panel): Panel {
  if (panel.kind !== 'table' || panel.fieldDefaults?.unit) return panel
  const qs = drawing(panel)
  if (qs.length < 2) return panel
  const fixed = new Set((panel.overrides ?? []).filter((o) => o.matcher.kind === 'byRefId' && typeof o.set.unit === 'string').map((o) => o.matcher.value))
  const added: NonNullable<Panel['overrides']> = []
  for (const q of qs) {
    if (!q.refId || fixed.has(q.refId)) continue
    const s = autoUnit({ ...panel, queries: [q] })
    if (s) added.push({ matcher: { kind: 'byRefId', value: q.refId }, set: { unit: s.unit } })
  }
  return added.length === 0 ? panel : { ...panel, overrides: [...added, ...(panel.overrides ?? [])] }
}

/** The panel as the editor's preview draws it: a blank unit takes the automatic one, so the picture and the field's "Auto: …" agree. The view of a saved dashboard never does this. */
export function withAutoUnit(panel: Panel): Panel {
  const s = autoUnit(panel)
  if (!s) return withColumnUnits(panel)
  return { ...panel, fieldDefaults: { ...(panel.fieldDefaults ?? {}), unit: s.unit } }
}

/** What Apply writes of the blank fields: a new panel's blank title takes the automatic one (a saved panel's stays blank, as the view draws it), and a blank unit takes the one the preview drew. */
export function filledBlanks(form: { title: string; unit: string }, auto: { isNew: boolean; title: string; unit?: string }): { title: string; unit: string } {
  return { title: form.title.trim() || !auto.isNew ? form.title : auto.title, unit: form.unit.trim() || auto.unit || '' }
}

/** The label a custom legend starts with: the first the query groups its series by, else the first label it filters on, else `pod`. */
export function legendLabel(expr: string): string {
  const a = analyze(expr)
  if (!a.ok) return 'pod'
  const grouping = [...a.state.operations].reverse().find((o) => o.labels && o.labels.length > 0 && !o.without)
  return grouping?.labels?.[0] ?? a.state.labels[0]?.label ?? 'pod'
}

/** A title made of the query's metric: `node_cpu_seconds_total` reads "Node cpu seconds". Blank for a query that names none. */
export function autoTitle(panel: Panel): string {
  const qs = drawing(panel)
  const first = qs.find(isPrometheus)
  if (!first) return ''
  const a = analyze(first.expr ?? '')
  if (!a.ok || !a.state.metric) return ''
  const words = a.state.metric.replace(/_(total|bucket|count|sum)$/, '').split(/[_:]+/).filter(Boolean)
  if (words.length === 0) return ''
  const text = words.join(' ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export interface AutoRange {
  min: number
  max: number
}

/** The range the answer's values fall in, which an empty min and max stand for (a gauge or a bar then draws over it). */
export function autoRange(frames: readonly Pick<Frame, 'values'>[], unit?: string): AutoRange | null {
  if (unit === 'percent') return { min: 0, max: 100 }
  if (unit === 'percentunit') return { min: 0, max: 1 }
  let min = Infinity
  let max = -Infinity
  for (const f of frames) {
    for (const v of f.values) {
      if (v === null || !Number.isFinite(v)) continue
      if (v < min) min = v
      if (v > max) max = v
    }
  }
  return min === Infinity ? null : { min, max }
}

/**
 * What a blank "max data points" and "min interval" stand for in a range: the points a panel asks for (the panel's own
 * when it has one, else the pixels it is wide) and the interval its range gives at that many, never under the panel's
 * smallest interval (the store's scrape interval when none, else 15s). The same rule as panelRequests reads with; null before the width is measured.
 */
export function queryReads(panel: Panel, rangeMs: number, widthPx: number, scrapeIntervals?: ScrapeIntervals): { maxDataPoints: number; interval: string; fromPanel: boolean } | null {
  const e = (panel.ext ?? {}) as { maxDataPoints?: unknown; interval?: unknown }
  const own = typeof e.maxDataPoints === 'number' && e.maxDataPoints > 0
  if (!own && !(widthPx > 0)) return null
  if (!(rangeMs > 0)) return null
  const maxDataPoints = panelPoints(e as Record<string, unknown>, widthPx) ?? Math.max(1, Math.round(widthPx))
  const low = (typeof e.interval === 'string' ? e.interval.replace(/^\s*>=?\s*/, '') : '') || panelScrape(panel, scrapeIntervals) || '15s'
  let screen: { intervalMs: number; interval: string }
  try {
    screen = screenInterval(rangeMs, maxDataPoints, low)
  } catch {
    screen = screenInterval(rangeMs, maxDataPoints, '15s')
  }
  // a stat reads no finer than its box is wide: that step is what its queries take $__interval from
  const floor = panel.kind === 'stat' ? statStepFloor(rangeMs, maxDataPoints, widthPx) : 0n
  const asked = BigInt(screen.intervalMs) * 1_000_000n
  const interval = exactInterval(floor > asked ? floor : asked)
  return { maxDataPoints, interval, fromPanel: own }
}

/** The collapsed line of a query's options: "Max data points = 912 · Interval = 15s". */
export function readsSummary(reads: { maxDataPoints: number; interval: string }, labels: { points: string; interval: string }): string {
  return `${labels.points} = ${reads.maxDataPoints} · ${labels.interval} = ${reads.interval}`
}

/** A number as the dimmed hint writes it: at most three significant digits. */
export function shortNumber(n: number): string {
  if (!Number.isFinite(n)) return '-'
  if (n === 0) return '0'
  const a = Math.abs(n)
  if (a >= 1e6 || a < 1e-3) return n.toExponential(1)
  return String(Number(n.toPrecision(3)))
}
