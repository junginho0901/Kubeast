// How the view lays out a dashboard: Grafana's grid (24 columns, rows of 30 px) in sections — the panels
// above the first row, then each row with the panels under it, which a folded row holds inside itself (the import
// keeps them there). A section's panels keep their cells relative to the section's top, so folding a row moves
// what is below it up instead of leaving its cells empty.

import type { LayoutItem, LayoutRow, Spec } from './model'

export interface Section {
  // the row heading the section; none for the panels above the first row
  row?: LayoutRow
  // the row's place among the rows, for its folded state
  index: number
  items: LayoutItem[]
  // the section's first grid line: items are drawn at y - top
  top: number
}

export function sectionsOf(layout: Spec['layout']): Section[] {
  const rows = [...(layout.rows ?? [])].sort((a, b) => a.y - b.y)
  const sections: Section[] = [{ index: -1, items: [], top: 0 }, ...rows.map((row, index) => ({ row, index, items: [...(row.items ?? [])], top: row.y + 1 }))]
  for (const item of layout.items ?? []) {
    let at = 0
    for (let i = 0; i < rows.length; i++) if (rows[i].y <= item.y) at = i + 1
    sections[at].items.push(item)
  }
  for (const s of sections) {
    s.items.sort((a, b) => a.y - b.y || a.x - b.x)
    s.top = s.items.length ? Math.min(...s.items.map((i) => i.y)) : s.top
  }
  return sections.filter((s) => s.row || s.items.length > 0)
}

/** The panels a view draws with the folded state given: a folded row's are not drawn, so they ask nothing. */
export function drawnPanels(sections: Section[], folded: (s: Section) => boolean): string[] {
  return sections.flatMap((s) => (s.row && folded(s) ? [] : s.items.map((i) => i.panel)))
}

/** The CSS grid place of an item in its section. */
export function gridPlace(item: LayoutItem, top: number): { col: string; row: string; h: number } {
  const x = Math.min(Math.max(item.x, 0), 23)
  const w = Math.min(Math.max(item.w, 1), 24 - x)
  const h = Math.max(item.h, 1)
  return { col: `${x + 1} / span ${w}`, row: `${item.y - top + 1} / span ${h}`, h }
}

/** The fewest 30 px rows a panel takes where the grid is one column (a phone): a stat two rows high is no longer a sliver. */
export const NARROW_MIN_ROWS = 6

/** The rows a panel takes in the one-column grid: its own height, at least NARROW_MIN_ROWS. */
export function narrowRows(h: number): number {
  return Math.max(Math.round(h), NARROW_MIN_ROWS)
}

// A table writes a time for each of its rows, so a named zone's formatter is made once and its offset is kept for each
// day, and for each hour of a day the clocks change in; an hour they change in is asked each time.
const zoneFormats = new Map<string, Intl.DateTimeFormat>()
const zoneOffsets = new Map<string, number | null>()
const OFFSETS_KEPT = 20_000

function askedOffsetSec(format: Intl.DateTimeFormat, atMs: number): number {
  const parts = format.formatToParts(new Date(atMs))
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0)
  const asUTC = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'))
  return Math.round((asUTC - Math.floor(atMs / 1000) * 1000) / 1000)
}

// the offset the whole span has, null when it is not one
function spanOffsetSec(zone: string, format: Intl.DateTimeFormat, atMs: number, spanMs: number): number | null {
  const start = Math.floor(atMs / spanMs) * spanMs
  const key = `${zone}|${spanMs}|${start}`
  let kept = zoneOffsets.get(key)
  if (kept === undefined) {
    const first = askedOffsetSec(format, start)
    kept = first === askedOffsetSec(format, start + spanMs) ? first : null
    if (zoneOffsets.size >= OFFSETS_KEPT) zoneOffsets.clear()
    zoneOffsets.set(key, kept)
  }
  return kept
}

/** The dashboard time zone's offset from UTC in seconds at a time: 0 for utc, the browser's for browser or none. */
export function utcOffsetSec(timezone: string | undefined, atMs: number): number {
  if (timezone === 'utc') return 0
  if (!timezone || timezone === 'browser') return -new Date(atMs).getTimezoneOffset() * 60
  try {
    let format = zoneFormats.get(timezone)
    if (!format) {
      format = new Intl.DateTimeFormat('en-US', { timeZone: timezone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
      zoneFormats.set(timezone, format)
    }
    return spanOffsetSec(timezone, format, atMs, 86_400_000) ?? spanOffsetSec(timezone, format, atMs, 3_600_000) ?? askedOffsetSec(format, atMs)
  } catch {
    return -new Date(atMs).getTimezoneOffset() * 60
  }
}
