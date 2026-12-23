// What the time keys of the view (t c, t v, t +) do with the range: copy it as text, read such a text back, and halve it.

import type { Panel } from './model'
import { parseSpan } from './timeCompare'
import { MIN_ZOOM_MS, type MsRange } from './zoom'

/** The range halved around its middle, never shorter than the smallest range a drag may pick. */
export function zoomedIn(r: MsRange): MsRange {
  const span = Math.max(Math.round((r.toMs - r.fromMs) / 2), MIN_ZOOM_MS)
  const middle = (r.fromMs + r.toMs) / 2
  return { fromMs: Math.round(middle - span / 2), toMs: Math.round(middle + span / 2) }
}

/** The range as the text "t c" puts on the clipboard: two times in milliseconds. */
export function rangeClip(r: MsRange): string {
  return JSON.stringify({ from: Math.round(r.fromMs), to: Math.round(r.toMs) })
}

/** The range a clipboard text names (the form rangeClip writes), or null for any other text. */
export function parseRangeClip(text: string): MsRange | null {
  let v: unknown
  try { v = JSON.parse(text) } catch { return null }
  if (v === null || typeof v !== 'object') return null
  const { from, to } = v as { from?: unknown; to?: unknown }
  if (typeof from !== 'number' || typeof to !== 'number' || !Number.isFinite(from) || !Number.isFinite(to)) return null
  return to - from >= MIN_ZOOM_MS ? { fromMs: from, toMs: to } : null
}

// The panel's own time as the viewer sets it from the panel menu (kept nowhere): Grafana's relative time and time shift.

export interface PanelTimeOver {
  timeFrom?: string
  timeShift?: string
}

/** The words (locale keys) for what is wrong with a relative time or a shift: a span written as 1h, 2d, 1w (a relative time may also be a `now…` expression). */
export function panelTimeProblem(over: PanelTimeOver): { timeFrom?: string; timeShift?: string } {
  const bad = (v: string | undefined, allowNow: boolean): boolean => !!v && v.trim() !== '' && parseSpan(v) === null && !(allowNow && v.trim().startsWith('now'))
  return {
    ...(bad(over.timeFrom, true) ? { timeFrom: 'dashboards.panelTime.badSpan' } : {}),
    ...(bad(over.timeShift, false) ? { timeShift: 'dashboards.panelTime.badSpan' } : {}),
  }
}

/** The panel drawn with the viewer's own time laid over its saved one; the panel itself when none is set. */
export function withPanelTime(panel: Panel, over: PanelTimeOver | undefined): Panel {
  if (!over || (!over.timeFrom && !over.timeShift)) return panel
  const ext: Record<string, unknown> = { ...(panel.ext ?? {}) }
  if (over.timeFrom) ext.timeFrom = over.timeFrom; else delete ext.timeFrom
  if (over.timeShift) ext.timeShift = over.timeShift; else delete ext.timeShift
  return { ...panel, ext }
}
