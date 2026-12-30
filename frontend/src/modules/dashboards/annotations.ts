// A dashboard's annotations: marks on the time axis of its time series panels (and of a candlestick with the marks switch) for the Kubernetes events and the rollouts
// of the cluster, from the one timeline read the dashboard makes (not one per panel). A dashboard asks for them in its
// `ext` (`kubeast.annotations`); one that does not asks nothing.

import type { Panel, Spec } from './model'
import { drawOf } from './panels/common'
import type { PrometheusRangeSeries, TimelineResult } from '@/services/api/types'

export const ANNOTATIONS_KEY = 'kubeast.annotations'

export interface AnnotationConfig {
  rollouts: boolean
  // 'warning' reads the Warning events only, 'all' every event, 'none' none
  events: 'warning' | 'all' | 'none'
  // a namespace to read the timeline of; none is the whole cluster
  namespace: string
  // PromQL expressions whose rising edges (a sample above 0 after one at 0 or below) are marked; read only when listed
  queries: string[]
}

/** At most this many annotation queries a dashboard runs, and this many marks one of them gives. */
export const QUERIES_MAX = 3
export const QUERY_MARKS_MAX = 20
const QUERY_CHARS = 500

const NAMESPACE = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/

/** What the dashboard asks for, or null when it asks for none. */
export function annotationConfigOf(spec: Pick<Spec, 'ext'>): AnnotationConfig | null {
  const raw = (spec.ext ?? {})[ANNOTATIONS_KEY] as { rollouts?: unknown; events?: unknown; namespace?: unknown; queries?: unknown } | undefined
  if (!raw || typeof raw !== 'object') return null
  const rollouts = raw.rollouts === true
  const events = raw.events === 'all' || raw.events === 'warning' ? raw.events : 'none'
  // an expression with a variable in it is left out: the annotation read is the dashboard's, not a panel's, and writes no variable
  const queries = (Array.isArray(raw.queries) ? raw.queries : [])
    .filter((q): q is string => typeof q === 'string')
    .map((q) => q.trim())
    .filter((q) => q !== '' && q.length <= QUERY_CHARS && !q.includes('$'))
    .slice(0, QUERIES_MAX)
  if (!rollouts && events === 'none' && queries.length === 0) return null
  const namespace = typeof raw.namespace === 'string' && NAMESPACE.test(raw.namespace) ? raw.namespace : ''
  return { rollouts, events, namespace, queries }
}

// 'grafana' is a mark of an imported Grafana annotation (spec.annotations): each has its own switch, so it is no layer of ANNOTATION_LAYERS
export type AnnotationKind = 'rollout' | 'warning' | 'event' | 'query' | 'note' | 'grafana'

/** The layers a person may switch on and off, in the order they are offered. */
export const ANNOTATION_LAYERS: readonly AnnotationKind[] = ['rollout', 'warning', 'event', 'query', 'note']

export interface AnnotationMark {
  // seconds since 1970
  t: number
  // seconds since 1970, for a mark that spans a range (a note with an end): drawn as a band
  tEnd?: number
  kind: AnnotationKind
  text: string
  // the one panel a note is for; none is for every panel
  panel?: string
  // a Grafana annotation's: its theme colour, the panels it is shown on (`only`) or not (`except`), and the words of the tooltip
  colour?: string
  only?: string[]
  except?: string[]
  // a range that began before the dashboard's: its band is drawn with no start line
  begun?: boolean
  note?: { name: string; title: string; body: string; tags: string[] }
}

/** The hours the timeline read covers for a range ending now or before: whole hours from the range's start to now, at most the API's 90 days. */
export function hoursFor(fromMs: number, nowMs: number): number {
  return Math.min(2160, Math.max(1, Math.ceil((nowMs - fromMs) / 3_600_000)))
}

/**
 * How the dashboard starts its annotation layers, in Grafana's words. `enable` is an object of layer name to boolean (a
 * layer not in it is on): `false` starts the layer switched off (read, not drawn, until a person switches it on). `hide`
 * is a list of layer names whose switch is not shown (the marks are still drawn). The older `hidden` list of layer names
 * is read as `enable: false` for each of them, unless `enable` says otherwise; unknown names are left out.
 */
export function annotationStartOf(spec: Pick<Spec, 'ext'>): { off: AnnotationKind[]; hide: AnnotationKind[] } {
  const raw = (spec.ext ?? {})[ANNOTATIONS_KEY] as { enable?: unknown; hide?: unknown; hidden?: unknown } | undefined
  if (!raw || typeof raw !== 'object') return { off: [], hide: [] }
  const enable = raw.enable && typeof raw.enable === 'object' && !Array.isArray(raw.enable) ? (raw.enable as Record<string, unknown>) : {}
  const older = Array.isArray(raw.hidden) ? (raw.hidden as unknown[]) : []
  const off = ANNOTATION_LAYERS.filter((k) => (enable[k] === undefined ? older.includes(k) : enable[k] === false))
  const hide = Array.isArray(raw.hide) ? ANNOTATION_LAYERS.filter((k) => (raw.hide as unknown[]).includes(k)) : []
  return { off, hide }
}

/**
 * The marks one panel draws, from the dashboard's. A note made for another panel is left out. The panel's own
 * `ext["kubeast.annotations"]` narrows them: `hidden: true` draws none, `layers` lists the only layers it draws,
 * `exclude` the ones it does not. A layer the person switched off (`off`) is left out for every panel. When nothing is
 * left out the same list comes back, so the panel does not draw again for nothing. At most MARKS_MAX of what is left
 * (the newest), cut after the panel's own filter: the dashboard's marks are not cut together, so another panel's notes
 * or a layer a person switched off never push a panel's marks out.
 */
export function marksForPanel(marks: AnnotationMark[], panelId: string, panelExt: Spec['ext'], off: ReadonlySet<AnnotationKind>): AnnotationMark[] {
  const own = (panelExt ?? {})[ANNOTATIONS_KEY] as { hidden?: unknown; layers?: unknown; exclude?: unknown } | undefined
  const set = (v: unknown): Set<unknown> | null => (Array.isArray(v) ? new Set(v) : null)
  if (own && typeof own === 'object' && own.hidden === true) return marks.length === 0 ? marks : []
  const only = own && typeof own === 'object' ? set(own.layers) : null
  const out = own && typeof own === 'object' ? set(own.exclude) : null
  const keep = (m: AnnotationMark) => (!m.panel || m.panel === panelId) && (!m.only || m.only.includes(panelId)) && !m.except?.includes(panelId) && !off.has(m.kind) && (!only || only.has(m.kind)) && !(out && out.has(m.kind))
  const kept = marks.every(keep) ? marks : marks.filter(keep)
  return kept.length > MARKS_MAX ? kept.slice(kept.length - MARKS_MAX) : kept
}

/** The marks of each time series panel, by panel name. */
export type PanelMarks = Record<string, AnnotationMark[]>

type MarkPanel = { kind?: string; ext?: Spec['ext']; options?: unknown }

/** The panels that draw the dashboard's marks: a time series, and a candlestick with the marks switch. */
export const takesMarks = (p: MarkPanel): boolean => p.kind === 'timeseries' || (p.kind === 'candlestick' && drawOf(p as Panel).marks === true)

/**
 * A function that gives `marksForPanel` for every panel that takes marks and the same object again while the marks, the panels
 * and the switched-off layers are the same ones, so a panel is handed the same list and does not draw again for nothing.
 */
export function panelMarksMemo(): (marks: AnnotationMark[], panels: Record<string, MarkPanel>, off: ReadonlySet<AnnotationKind>) => PanelMarks {
  let last: { marks: AnnotationMark[]; panels: object; off: ReadonlySet<AnnotationKind>; out: PanelMarks } | null = null
  return (marks, panels, off) => {
    if (last && last.marks === marks && last.panels === panels && last.off === off) return last.out
    const out: PanelMarks = {}
    // Grafana's annotations are read for the time series panels alone (panelTakes)
    const own = marks.some((m) => m.kind === 'grafana') ? marks.filter((m) => m.kind !== 'grafana') : marks
    for (const [name, p] of Object.entries(panels)) if (takesMarks(p)) out[name] = marksForPanel(p.kind === 'timeseries' ? marks : own, name, p.ext, off)
    last = { marks, panels, off, out }
    return out
  }
}

/** The most marks one panel draws, and the most one source (the timeline, the queries, the notes) gives: more would be a wall of lines. */
export const MARKS_MAX = 100

/** The marks of a timeline answer inside the range, oldest first, at most MARKS_MAX (the newest kept). Nothing of a rollout list the server could not read. */
export function marksOf(result: TimelineResult | undefined, cfg: AnnotationConfig, fromMs: number, toMs: number): AnnotationMark[] {
  if (!result) return []
  const marks: AnnotationMark[] = []
  const inside = (ms: number) => Number.isFinite(ms) && ms >= fromMs && ms <= toMs
  if (cfg.rollouts && !result.summary?.rollouts_error) {
    for (const r of result.rollout_history ?? []) {
      const ms = Date.parse(r.created_at)
      if (!inside(ms)) continue
      marks.push({ t: ms / 1000, kind: 'rollout', text: `${r.kind} ${r.namespace}/${r.name} #${r.revision}${r.images?.length ? ` ${r.images.join(', ')}` : ''}` })
    }
  }
  if (cfg.events !== 'none') {
    for (const e of result.events ?? []) {
      if (cfg.events === 'warning' && e.type !== 'Warning') continue
      const ms = Date.parse(e.last_seen || e.timestamp)
      if (!inside(ms)) continue
      marks.push({ t: ms / 1000, kind: e.type === 'Warning' ? 'warning' : 'event', text: `${e.reason} ${e.involved_object?.kind ?? ''} ${e.involved_object?.namespace ?? ''}/${e.involved_object?.name ?? ''}`.replace(/\s+/g, ' ').trim() })
    }
  }
  // each kind is cut by itself (the newest kept), so events never push the rollouts out
  const newest = (list: AnnotationMark[]) => (list.length > MARKS_MAX ? list.slice(list.length - MARKS_MAX) : list)
  const byTime = (a: AnnotationMark, b: AnnotationMark) => a.t - b.t
  const rollouts = newest(marks.filter((m) => m.kind === 'rollout').sort(byTime))
  const events = newest(marks.filter((m) => m.kind !== 'rollout').sort(byTime))
  return [...rollouts, ...events].sort(byTime)
}

export interface MarkColours {
  rollout: string
  warning: string
  event: string
  query: string
  note: string
  // the colour of a Grafana annotation's theme token
  of?: (token: string) => string
}

/** What a timeline answer says it did not read, of what would be shown: a part some namespaces did not give, or the rollout lists. */
export function timelineUnread(result: TimelineResult | undefined, show: { rollouts: boolean; events: string }): string[] {
  const summary = result?.summary
  if (!summary) return []
  const out: string[] = []
  if (show.events !== 'none' && summary.not_read_in?.events) out.push(`events ${summary.not_read_in.events}`)
  if (show.rollouts) {
    const rollouts = summary.not_read_in?.rollouts ?? summary.rollouts_error
    if (rollouts) out.push(`rollouts ${rollouts}`)
  }
  return out
}

/** Whether the dashboard reads the timeline at all: not when it asks for annotation queries alone. */
export const readsTimeline = (cfg: AnnotationConfig): boolean => cfg.rollouts || cfg.events !== 'none'

/**
 * The marks of annotation queries: each series of an answer is marked where a sample is above 0 and the one before it
 * is at 0 or below (a rising edge), inside the range, at most QUERY_MARKS_MAX a query (the newest kept). A query whose
 * answer is not available gives none. The text is the expression and the series' labels.
 */
export function queryMarksOf(answers: Array<{ expr: string; available: boolean; results: PrometheusRangeSeries[] }>, fromMs: number, toMs: number): AnnotationMark[] {
  const out: AnnotationMark[] = []
  for (const a of answers) {
    if (!a.available) continue
    const own: AnnotationMark[] = []
    for (const series of a.results) {
      const labels = Object.entries(series.metric ?? {}).filter(([k]) => k !== '__name__').map(([k, v]) => `${k}=${v}`).join(',')
      const points = series.points ?? []
      for (let i = 1; i < points.length; i++) {
        const ms = points[i].t * 1000
        if (!(points[i].v > 0) || !(points[i - 1].v <= 0) || !Number.isFinite(ms) || ms < fromMs || ms > toMs) continue
        own.push({ t: points[i].t, kind: 'query', text: labels ? `${a.expr} {${labels}}` : a.expr })
      }
    }
    own.sort((x, y) => x.t - y.t)
    out.push(...(own.length > QUERY_MARKS_MAX ? own.slice(own.length - QUERY_MARKS_MAX) : own))
  }
  out.sort((x, y) => x.t - y.t)
  return out.length > MARKS_MAX ? out.slice(out.length - MARKS_MAX) : out
}

/** The marks near a moment, for the tooltip: a line within `tolerance` seconds, or a band the moment is in. */
export function grafanaMarksNear(marks: readonly AnnotationMark[], atSec: number, tolerance: number): AnnotationMark[] {
  return marks.filter((m) => m.kind === 'grafana' && atSec >= m.t - tolerance && atSec <= (m.tEnd ?? m.t) + tolerance)
}

// the most the bands of the Grafana annotations darken a moment, all of them together
const GRAFANA_BANDS_MAX_ALPHA = 0.3

// The bands of one colour are joined and painted once, and each colour's share keeps the sum of all under the most.
function drawGrafanaBands(u: Parameters<typeof drawMarks>[0], marks: AnnotationMark[], colours: MarkColours): void {
  const { ctx, bbox } = u
  const spans = new Map<string, [number, number][]>()
  for (const m of marks) {
    if (m.kind !== 'grafana' || m.tEnd === undefined || !(m.tEnd > m.t)) continue
    const left = Math.max(bbox.left, u.valToPos(m.t, 'x', true))
    const right = Math.min(bbox.left + bbox.width, u.valToPos(m.tEnd, 'x', true))
    if (!(right > left)) continue
    const colour = colours.of?.(m.colour ?? '') ?? colours.query
    spans.set(colour, [...(spans.get(colour) ?? []), [left, right]])
  }
  if (spans.size === 0) return
  const alpha = Math.min(0.15, 1 - (1 - GRAFANA_BANDS_MAX_ALPHA) ** (1 / spans.size))
  for (const [colour, list] of spans) {
    list.sort((a, b) => a[0] - b[0])
    const joined: [number, number][] = []
    for (const [from, to] of list) {
      const last = joined[joined.length - 1]
      if (last && from <= last[1]) last[1] = Math.max(last[1], to)
      else joined.push([from, to])
    }
    ctx.save()
    ctx.globalAlpha = alpha
    ctx.fillStyle = colour
    for (const [from, to] of joined) ctx.fillRect(from, bbox.top, to - from, bbox.height)
    ctx.restore()
  }
}

/** Draws each mark as a vertical line over the plotting area, a range mark also as a band (a layer after the series, no element per mark). Returns how many marks it drew. */
export function drawMarks(
  u: { ctx: CanvasRenderingContext2D; bbox: { left: number; top: number; width: number; height: number }; valToPos: (v: number, scale: string, canvas?: boolean) => number },
  marks: AnnotationMark[], colours: MarkColours, pxRatio: number,
): number {
  if (marks.length === 0) return 0
  const { ctx, bbox } = u
  ctx.save()
  ctx.beginPath()
  ctx.rect(bbox.left, bbox.top, bbox.width, bbox.height)
  ctx.clip()
  ctx.lineWidth = pxRatio
  ctx.setLineDash([4 * pxRatio, 3 * pxRatio])
  drawGrafanaBands(u, marks, colours)
  let drawn = 0
  for (const m of marks) {
    const x = u.valToPos(m.t, 'x', true)
    const colour = m.kind === 'grafana' ? (colours.of?.(m.colour ?? '') ?? colours.query) : colours[m.kind]
    if (m.tEnd !== undefined && m.tEnd > m.t) {
      // a range: a faint band from its start to its end, kept inside the plotting area, and the start line over it
      const x2 = u.valToPos(m.tEnd, 'x', true)
      const left = Math.max(bbox.left, x)
      const right = Math.min(bbox.left + bbox.width, x2)
      if (Number.isFinite(x) && Number.isFinite(x2) && right > left) {
        if (m.kind !== 'grafana') {
          ctx.save()
          ctx.globalAlpha = 0.15
          ctx.fillStyle = colour
          ctx.fillRect(left, bbox.top, right - left, bbox.height)
          ctx.restore()
        }
        if (m.begun || !(x >= bbox.left && x <= bbox.left + bbox.width)) { drawn++; continue }
      }
    }
    if (!Number.isFinite(x) || x < bbox.left || x > bbox.left + bbox.width) continue
    ctx.strokeStyle = colour
    ctx.beginPath()
    ctx.moveTo(x, bbox.top)
    ctx.lineTo(x, bbox.top + bbox.height)
    ctx.stroke()
    drawn++
  }
  ctx.restore()
  return drawn
}
