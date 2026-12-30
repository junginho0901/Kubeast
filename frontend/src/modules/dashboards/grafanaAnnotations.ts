// The annotations an imported dashboard keeps from Grafana (spec.annotations), read when the dashboard is viewed: which
// of them are asked, the request each sends (a panel's own, so it passes the same checks) and the marks of the answer.

import type { LogSearchLine } from '@/services/api/types'
import { ANNOTATIONS_KEY, QUERY_MARKS_MAX, type AnnotationMark } from './annotations'
import { parseInterval } from './interval'
import type { Annotation, Dashboard, Ext, Panel } from './model'
import { panelRequests, type PanelContext, type PanelRequest } from './queries'
import { readMinStep } from './storeScrape'
import { variablesNamedBy } from './variables'

/** At most this many Grafana annotations of a dashboard are asked, and this many lines one of them draws. */
export const GRAFANA_ANNOTATIONS_MAX = 5
export const GRAFANA_MARKS_MAX = QUERY_MARKS_MAX

// the width the step is worked out for: about one point in 240 of the range
const POINTS = 240
const NAME_MAX = 200
const BODY_MAX = 500

export type AnnotationStore = 'prometheus' | 'loki' | 'victorialogs'
const STORES: readonly string[] = ['prometheus', 'loki', 'victorialogs']

export interface GrafanaAnnotation {
  // its place in spec.annotations
  index: number
  name: string
  store: AnnotationStore
  expr: string
  // the smallest step of a Prometheus read, as Grafana writes a duration; '' is none
  interval: string
  titleFormat: string
  textFormat: string
  tagKeys: string[]
  colour: string
  enable: boolean
  hide: boolean
  only?: string[]
  except?: string[]
  // its time is read from the value or a field (useValueForTime, mappings.time): not asked and not drawn
  byValueTime: boolean
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** Whether an entry of spec.annotations is Grafana's own built-in one (kept, never shown). */
export const isBuiltInAnnotation = (ext: Ext | undefined): boolean => ext?.builtIn === 1 || ext?.builtIn === true

/** The annotations of a dashboard that are read from a metrics or log store: not the built-in one, not one with no expression. */
export function grafanaAnnotationsOf(spec: Pick<Dashboard['spec'], 'annotations'>): GrafanaAnnotation[] {
  const out: GrafanaAnnotation[] = []
  for (const [index, a] of (spec.annotations ?? []).entries()) {
    const ext = obj(a.ext)
    if (isBuiltInAnnotation(a.ext) || !STORES.includes(a.store ?? '')) continue
    const target = obj(ext.target)
    const expr = (str(target.expr) || a.expr || '').trim()
    if (!expr) continue
    const filter = obj(ext.filter)
    const ids = Array.isArray(filter.ids) ? filter.ids.filter((n): n is number => typeof n === 'number').map((n) => `p${n}`) : null
    out.push({
      index,
      name: a.name,
      store: a.store as AnnotationStore,
      expr,
      interval: str(target.interval) || str(ext.step),
      titleFormat: str(ext.titleFormat) || str(target.titleFormat),
      textFormat: str(ext.textFormat) || str(target.textFormat),
      tagKeys: (str(ext.tagKeys) || str(target.tagKeys)).split(',').map((k) => k.trim()).filter(Boolean),
      colour: a.color || 'state-info',
      enable: a.enable === true,
      hide: ext.hide === true,
      ...(ids ? (filter.exclude === true ? { except: ids } : { only: ids }) : {}),
      byValueTime: ext.useValueForTime === true || target.useValueForTime === true || obj(ext.mappings).time !== undefined,
    })
  }
  return out
}

/** An entry of Grafana's own annotation store (tags of a dashboard) with no expression: kept, and not read here. */
export function isGrafanaOwn(a: Annotation): boolean {
  const ext = obj(a.ext)
  const source = obj(ext.datasource)
  // an imported file writes it as {type: datasource, uid: grafana}
  const own = (source.type === 'datasource' && source.uid === 'grafana') || source.type === 'grafana' || source.uid === '-- Grafana --' || ext.datasource === '-- Grafana --'
  return own && !str(obj(ext.target).expr) && !a.expr
}

/** Whether the screen draws the Grafana annotations: not while editing, not in an embedded view such as a draft's preview. */
export const drawsGrafana = (s: { ready: boolean; editing: boolean; embedded: boolean }): boolean => s.ready && !s.editing && !s.embedded

/** The read annotations as texts the variables are searched in: one that only an annotation names is a used one. */
export const annotationTexts = (spec: Pick<Dashboard['spec'], 'annotations'>): Record<string, { title: string; expr: string }> =>
  Object.fromEntries(grafanaAnnotationsOf(spec).map((a) => [`annotation:${a.index}`, { title: a.name, expr: a.expr }]))

/** The variables an annotation reads: the bar does not fold them away as unused (they are no panel, so no badge counts them). */
export const annotationVariables = (spec: Pick<Dashboard['spec'], 'annotations'>, names: string[]): string[] =>
  variablesNamedBy(Object.values(annotationTexts(spec)), names)

/** Whether one panel draws an annotation: a time series panel its filter and its own `ext` leave it on. */
export function panelTakes(name: string, panel: Panel, a: Pick<GrafanaAnnotation, 'only' | 'except'>): boolean {
  if (panel.kind !== 'timeseries') return false
  if ((a.only && !a.only.includes(name)) || a.except?.includes(name)) return false
  const own = obj((panel.ext ?? {})[ANNOTATIONS_KEY])
  if (own.hidden === true) return false
  if (Array.isArray(own.layers) && !own.layers.includes('grafana')) return false
  return !(Array.isArray(own.exclude) && own.exclude.includes('grafana'))
}

/** The step of the automatic read: the range in about 240 steps, at least 15 s. */
export const autoStepSec = (fromMs: number, toMs: number): number => Math.max(15, Math.ceil((toMs - fromMs) / 1000 / POINTS))

// the larger of the interval written and the automatic step; one that cannot be read leaves the automatic step
function minStepOf(a: GrafanaAnnotation, fromMs: number, toMs: number, scope: PanelContext['scope']): string {
  const auto = autoStepSec(fromMs, toMs)
  // only a dashboard variable is filled in here (a built-in step is kept or dropped as written), so the scope needs no step
  const written = a.interval ? readMinStep(a.interval, { ...scope, interval: '', intervalMs: 0 }) : ''
  try {
    if (written && parseInterval(written) > BigInt(auto) * 1_000_000_000n) return written
  } catch {
    // a built-in step variable: the automatic step stands
  }
  return `${auto}s`
}

/** The panel an annotation's read is sent as, so it is written, checked and skipped as a panel's query is. */
export function annotationPanel(a: GrafanaAnnotation, fromMs: number, toMs: number, scope: PanelContext['scope']): Panel {
  const metrics = a.store === 'prometheus'
  return {
    kind: metrics ? 'timeseries' : 'logs',
    queries: [{ refId: 'A', store: a.store, expr: a.expr, ...(metrics ? { minStep: minStepOf(a, fromMs, toMs, scope) } : {}) }],
  }
}

export type AnnotationContext = Omit<PanelContext, 'widthPx' | 'screen' | 'adhoc' | 'filterLabels' | 'clusters' | 'logStore'> & {
  // null while the cluster's answer is not in: a log annotation waits, as a log panel does
  logStore: PanelContext['logStore'] | null
}

export type SentRequest = Extract<PanelRequest, { kind: 'prometheus' | 'logs' }>
export interface AnnotationRead { annotation: GrafanaAnnotation; request: SentRequest; panel: Panel }

export interface ReadPlan {
  reads: AnnotationRead[]
  // on and shown, but past the first five: not asked
  over: GrafanaAnnotation[]
  // on and shown, but not sendable: the reason a panel would give
  skipped: { annotation: GrafanaAnnotation; request: Extract<PanelRequest, { kind: 'skipped' }> }[]
}

/**
 * The reads of a dashboard's annotations, in the saved order: one for each that is switched on, is not read by value and
 * is drawn by some panel, at most GRAFANA_ANNOTATIONS_MAX. One switched off is not asked.
 */
export function planGrafanaReads(annotations: GrafanaAnnotation[], isOn: (a: GrafanaAnnotation) => boolean, panels: Record<string, Panel>, ctx: AnnotationContext): ReadPlan {
  const plan: ReadPlan = { reads: [], over: [], skipped: [] }
  let waiting = 0
  for (const a of annotations) {
    if (!isOn(a) || a.byValueTime || !Object.entries(panels).some(([name, p]) => panelTakes(name, p, a))) continue
    const full = plan.reads.length + waiting >= GRAFANA_ANNOTATIONS_MAX
    if (a.store !== 'prometheus' && ctx.logStore === null) {
      if (full) plan.over.push(a)
      else waiting++
      continue
    }
    const panel = annotationPanel(a, ctx.fromMs, ctx.toMs, ctx.scope)
    const request = panelRequests(panel, { ...ctx, logStore: ctx.logStore ?? undefined, widthPx: POINTS, screen: 'dashboard' })[0]
    if (!request) continue
    if (request.kind === 'skipped') plan.skipped.push({ annotation: a, request })
    else if (request.kind !== 'prometheus' && request.kind !== 'logs') continue
    else if (full) plan.over.push(a)
    else plan.reads.push({ annotation: a, request, panel })
  }
  return plan
}

export interface AnnotationMarks { marks: AnnotationMark[]; cut: boolean; wholeRange: boolean; outOfScope?: string[] }

const has = (labels: Record<string, string>, name: string): boolean => Object.prototype.hasOwnProperty.call(labels, name)

// the format is cut before it is searched; `keep` leaves a name with no label as written (a log line has few labels)
const fill = (format: string, labels: Record<string, string>, keep = false): string =>
  format.slice(0, 2 * BODY_MAX).replace(/\{\{\s*(.+?)\s*\}\}/g, (written, name: string) => (has(labels, name) ? labels[name] : keep ? written : '')).trim()

const labelText = (labels: Record<string, string>): string => Object.entries(labels).filter(([k]) => k !== '__name__').map(([k, v]) => `${k}=${v}`).join(', ')

// Plain text only: it is drawn as text, never as markup or a link. `text` is what the screen's summary and the AI's note
// of the marks take; a log line stays out of it (`line`) and is in the tooltip alone, so no line is sent on by itself.
function markOf(a: GrafanaAnnotation, labels: Record<string, string>, fallback: string, t: number, tEnd?: number, line = false): AnnotationMark {
  const title = fill(a.titleFormat, labels, line).slice(0, NAME_MAX)
  const body = (fill(a.textFormat, labels, line) || (title ? '' : fallback)).slice(0, BODY_MAX)
  const tags = a.tagKeys.filter((k) => has(labels, k) && labels[k]).map((k) => `${k}=${labels[k]}`.slice(0, NAME_MAX))
  const name = a.name.slice(0, NAME_MAX)
  return {
    t, ...(tEnd !== undefined ? { tEnd } : {}), kind: 'grafana', colour: a.colour,
    ...(a.only ? { only: a.only } : {}), ...(a.except ? { except: a.except } : {}),
    note: { name, title, body, tags },
    text: [name, title, line && body === fallback.slice(0, BODY_MAX) ? '' : body, tags.join(', ')].filter(Boolean).join(' · '),
  }
}

const newest = (marks: AnnotationMark[], wholeRange: boolean, cut = false): AnnotationMarks => {
  marks.sort((x, y) => x.t - y.t)
  const over = marks.length > GRAFANA_MARKS_MAX
  return { marks: over ? marks.slice(marks.length - GRAFANA_MARKS_MAX) : marks, cut: cut || over, wholeRange }
}

/**
 * The marks of a Prometheus annotation: every sample with a value counts, 0 too. The samples of a series no further
 * apart than 1.5 steps are one mark, a line at the first and a faint band to the last. A mark that covers the range from
 * end to end has no band (`wholeRange` says so).
 */
export function seriesMarksOf(a: GrafanaAnnotation, frames: { labels?: Record<string, string>; times: number[]; values: (number | null)[] }[], stepSec: number, fromMs: number, toMs: number): AnnotationMarks {
  const from = fromMs / 1000
  const to = toMs / 1000
  const gap = 1.5 * stepSec
  const marks: AnnotationMark[] = []
  let wholeRange = false
  for (const f of frames) {
    const labels = f.labels ?? {}
    let start: number | null = null
    let end = 0
    const close = () => {
      if (start === null || end < from || start > to) return
      const whole = start <= from + gap && end >= to - gap
      wholeRange ||= whole
      const t = Math.max(start, from)
      const tEnd = Math.min(end, to)
      const mark = markOf(a, labels, labelText(labels), t, !whole && tEnd > t ? tEnd : undefined)
      // already going at the start of the range (a range on the step reads its first sample there): no start line
      if (start <= from && mark.tEnd !== undefined) mark.begun = true
      marks.push(mark)
    }
    for (let i = 0; i < f.times.length; i++) {
      if (f.values[i] === null) continue
      const t = f.times[i]
      if (start !== null && t - end > gap) {
        close()
        start = null
      }
      start ??= t
      end = t
    }
    close()
  }
  return newest(marks, wholeRange)
}

/** The marks of a log annotation: one line of the answer, one mark. */
export function logMarksOf(a: GrafanaAnnotation, lines: LogSearchLine[], truncated: boolean, fromMs: number, toMs: number): AnnotationMarks {
  const marks: AnnotationMark[] = []
  for (const l of lines) {
    const ms = Date.parse(l.ts)
    if (!Number.isFinite(ms) || ms < fromMs || ms > toMs) continue
    const labels: Record<string, string> = { namespace: l.namespace, pod: l.pod, container: l.container, ...(l.service ? { service: l.service } : {}) }
    marks.push(markOf(a, labels, l.line, ms / 1000, undefined, true))
  }
  return newest(marks, false, truncated || lines.length >= GRAFANA_MARKS_MAX)
}

/** Whether a panel left lines of the annotations out: it draws at most MARKS_MAX marks of every kind, the newest. */
export function panelLeftLinesOut(marks: readonly AnnotationMark[], panels: Record<string, Panel>, drawn: Record<string, readonly AnnotationMark[]>): boolean {
  if (!marks.some((m) => m.kind === 'grafana')) return false
  return Object.entries(panels).some(([name, p]) => {
    const meant = marks.filter((m) => m.kind === 'grafana' && panelTakes(name, p, m)).length
    return meant > 0 && meant > (drawn[name] ?? []).filter((m) => m.kind === 'grafana').length
  })
}

// the data source a Grafana file names for a store
const PLUGIN_OF: Record<AnnotationStore, string> = { prometheus: 'prometheus', loki: 'loki', victorialogs: 'victoriametrics-logs-datasource' }

/**
 * An annotation as the settings change it. A new expression is written where Grafana reads it too (`ext.target.expr`);
 * a new store takes the place of the data source the file named, so the file and the console read the same one.
 */
export function editAnnotation(a: Annotation, change: Partial<Pick<Annotation, 'name' | 'store' | 'expr' | 'color' | 'enable'>>): Annotation {
  const next: Annotation = { ...a, ...change }
  const ext: Ext = { ...(a.ext ?? {}) }
  if (change.expr !== undefined && ext.target && typeof ext.target === 'object') ext.target = { ...obj(ext.target), expr: change.expr }
  // one of Grafana's own given an expression reads the store chosen
  if (change.expr && isGrafanaOwn(a) && STORES.includes(next.store ?? '')) ext.datasource = { type: PLUGIN_OF[next.store as AnnotationStore] }
  if (change.store !== undefined && STORES.includes(change.store)) ext.datasource = { type: PLUGIN_OF[change.store as AnnotationStore] }
  // a colour chosen here is the one the file carries out
  if (change.color !== undefined) delete ext.iconColor
  if (Object.keys(ext).length > 0) next.ext = ext
  else delete next.ext
  return next
}

/** An annotation made in the settings. */
export const newAnnotation = (name: string): Annotation => ({ name, store: 'prometheus', expr: '', color: 'state-info', enable: true, ext: { datasource: { type: PLUGIN_OF.prometheus } } })
