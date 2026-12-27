// A panel's own time: Grafana's "relative time" (timeFrom) and "time shift" (timeShift) as a panel's ext keeps them, and
// the opt-in comparison with an earlier period (ext.compare). The shifted range is never past the dashboard's own end
// (nothing is read from the future), and a comparison is a second set of the panel's own requests, which go through the
// same pool, limits and shared reads as any request.

import type { Panel } from './model'
import { panelRequests, type PanelContext, type PanelRequest } from './queries'
import type { PanelResult } from './panels/common'
import { parseTime } from './timeRange'

const UNIT_MS: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000, M: 2_592_000_000, y: 31_536_000_000 }

/** A duration as Grafana's panel time options write it (1h, 2d, 1w), in milliseconds; null for anything else. */
export function parseSpan(text: string): number | null {
  const m = /^\s*(\d+(?:\.\d+)?)\s*(ms|s|m|h|d|w|M|y)\s*$/.exec(text)
  return m ? Number(m[1]) * UNIT_MS[m[2]] : null
}

/** The most requests a comparison adds to a panel: one set of its own, whatever it is asked. */
export const COMPARE_SETS = 1
/** The refId suffix of the comparison's requests. */
export const COMPARE_MARK = '~cmp'

const ext = (panel: Panel): Record<string, unknown> => panel.ext ?? {}
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

export interface PanelTime {
  fromMs: number
  toMs: number
  // the shift that was applied, in ms
  shiftMs: number
}

/** The range a panel reads: the dashboard's, with its relative time and its shift written in. */
export function panelTime(panel: Panel, fromMs: number, toMs: number, timezone = ''): PanelTime {
  const e = ext(panel)
  const shift = parseSpan(text(e.timeShift)) ?? 0
  let from = fromMs
  let to = toMs
  const rel = text(e.timeFrom)
  if (rel) {
    const span = parseSpan(rel)
    const parsed = span === null ? parseTime(rel.startsWith('now') ? rel : `now-${rel}`, toMs, false, timezone) : null
    if (span !== null) from = to - span
    else if (parsed !== null) from = parsed
  }
  from -= shift
  to -= shift
  // a shift is never negative (parseSpan takes no sign), so a panel never reads past the dashboard's own end
  return { fromMs: from, toMs: Math.max(to, from + 1000), shiftMs: shift }
}

/**
 * What a panel reads other than the dashboard's time, as written: its relative time and its shift, the ones that were
 * applied (panelTime drops what it cannot read). Null where the panel reads the dashboard's range.
 */
export function ownTimeWritten(panel: Panel, fromMs: number, toMs: number, timezone = ''): { from: string; shift: string } | null {
  const own = panelTime(panel, fromMs, toMs, timezone)
  if (own.fromMs === fromMs && own.toMs === toMs) return null
  const from = own.fromMs + own.shiftMs === fromMs ? '' : text(ext(panel).timeFrom)
  return { from, shift: own.shiftMs > 0 ? text(ext(panel).timeShift) : '' }
}

/** A panel's time shift as written when it cannot be read (1d/d), so it is not applied; '' otherwise. */
export function unreadShift(panel: Panel): string {
  const shift = text(ext(panel).timeShift)
  return shift && parseSpan(shift) === null ? shift : ''
}

/** A panel's relative time as written when it cannot be read (abc), so the dashboard's range is read; '' otherwise. */
export function unreadFrom(panel: Panel, toMs: number, timezone = ''): string {
  const rel = text(ext(panel).timeFrom)
  if (!rel || parseSpan(rel) !== null) return ''
  return parseTime(rel.startsWith('now') ? rel : `now-${rel}`, toMs, false, timezone) === null ? rel : ''
}

/** What Explain reads a panel with: the dashboard's context and range, or the panel's own where it has a time of its own. */
export function ownExplainTime<C extends Pick<PanelContext, 'fromMs' | 'toMs' | 'range'>>(panel: Panel, dash: C, range: { from: string; to: string }, timezone = ''): { ctx: C; time: { from: string; to: string } } {
  const ctx = ownContext(panel, dash, timezone)
  return { ctx, time: ctx === dash ? range : { from: new Date(ctx.fromMs).toISOString(), to: new Date(ctx.toMs).toISOString() } }
}

/**
 * How long before the comparison reads: ext.compare is "previous" (the range's own length) or a span; 0 when it is off.
 * A dashboard imported from Grafana 13.4 keeps its choice as ext.timeCompare: `__previousPeriod`, 1d, 1w or 1M.
 */
export function compareSpan(panel: Panel, fromMs: number, toMs: number): number {
  const c = text(ext(panel).compare) || text(ext(panel).timeCompare)
  if (!c) return 0
  return c === 'previous' || c === '__previousPeriod' ? toMs - fromMs : (parseSpan(c) ?? 0)
}

/** The context of the comparison's reads: the same range one span earlier. */
export function compareContext<T extends Pick<PanelContext, 'fromMs' | 'toMs'>>(ctx: T, span: number): T {
  return { ...ctx, fromMs: ctx.fromMs - span, toMs: ctx.toMs - span }
}

/** The context a panel reads with: the dashboard's, its range moved by the panel's own time, and a range name that says so. */
export function ownContext<C extends Pick<PanelContext, 'fromMs' | 'toMs' | 'range'>>(panel: Panel, dash: C, timezone = ''): C {
  const own = panelTime(panel, dash.fromMs, dash.toMs, timezone)
  if (own.fromMs === dash.fromMs && own.toMs === dash.toMs) return dash
  return { ...dash, fromMs: own.fromMs, toMs: own.toMs, range: `${dash.range ?? ''}|${text(ext(panel).timeFrom)}|${text(ext(panel).timeShift)}` }
}

/**
 * The comparison's requests: the panel's own, one span earlier, only the range queries of Prometheus, named with the
 * mark. None while the panel sends none of its own (not on the screen, a store not known) or the panel does not ask.
 */
export function earlierRequests(panel: Panel, ctx: Omit<PanelContext, 'widthPx'>, span: number, widthPx: number, stores: Pick<PanelContext, 'logStore' | 'traceStore'>, own: PanelRequest[]): PanelRequest[] {
  if (span <= 0 || own.length === 0) return []
  return panelRequests(panel, { ...compareContext(ctx, span), widthPx, ...stores })
    .filter((r) => r.kind === 'prometheus' && !r.instant)
    .map((r) => ({ ...r, refId: `${r.refId}${COMPARE_MARK}` }))
}

// The seconds an earlier series is moved by: the span taken to whole steps, so its samples land on the panel's own times
// (a zoomed range is rarely a multiple of the step). A span under a step moves by itself: a whole step would move it
// twice as far, and none would draw the earlier series on the panel's times unmoved.
const shiftOf = (step: number | undefined, span: number): number => (step && step <= span / 1000 ? Math.round(span / 1000 / step) * step : span / 1000)

/** The answer with the comparison's series drawn over the panel's: named by how long before, moved forward by the span. */
export function mergeCompare(result: PanelResult, span: number, label: string): PanelResult {
  const frames = result.frames.map((f) => (f.refId.endsWith(COMPARE_MARK)
    ? { ...f, refId: f.refId.slice(0, -COMPARE_MARK.length), name: `${f.name} (${label})`, group: 'cmp', tail: ` (${label})`, times: f.times.map((s) => s + shiftOf(f.step, span)) }
    : f))
  return { ...result, frames }
}
