// How the editor changes a dashboard's layout: Grafana's grid of 24 columns and rows of 30 px, cut into sections (the
// panels above the first row, then each row with the panels under it, a folded row holding them itself, as the view
// draws them). A section's items keep their cells from the section's first line, so a move inside one section leaves
// the others where they are; writing the sections back gives each row the line after the section above it.
//
// A move puts the panel where it was asked and lets the others fall up into the free cells around it, as Grafana's
// grid does (vertical compaction): a panel dropped on another pushes it below, and one moved past another's height
// changes place with it. Nothing overlaps after a move.

import { GRID_COLUMNS, type LayoutItem, type LayoutRow, type Spec } from '../model'

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

// A panel's place in its section: y counts from the section's first line.
export interface EditItem extends Rect {
  panel: string
}

export interface EditSection {
  // the row heading the section as it came, less its place and its items; none for the panels above the first row
  row?: Omit<LayoutRow, 'y' | 'items'>
  items: EditItem[]
}

const byPlace = (a: Rect, b: Rect) => a.y - b.y || a.x - b.x

function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

/** The layout as the editor's sections, each item at its line within its section. */
export function editSections(layout: Spec['layout']): EditSection[] {
  const rows = [...(layout.rows ?? [])].map((r, i) => ({ r, i })).sort((a, b) => a.r.y - b.r.y || a.i - b.i).map(({ r }) => r)
  const tops = [0, ...rows.map((r) => r.y + 1)]
  const sections: EditSection[] = [{ items: [] }, ...rows.map((r) => {
    const { y: _y, items: _items, ...row } = r
    return { row, items: [] as EditItem[] }
  })]
  const put = (at: number, item: LayoutItem) => {
    sections[at].items.push({ panel: item.panel, x: item.x, y: Math.max(0, item.y - tops[at]), w: item.w, h: item.h })
  }
  for (const item of layout.items ?? []) {
    let at = 0
    rows.forEach((r, i) => { if (r.y <= item.y) at = i + 1 })
    put(at, item)
  }
  rows.forEach((r, i) => { for (const item of r.items ?? []) put(i + 1, item) })
  for (const s of sections) s.items.sort(byPlace)
  return sections
}

/** The sections written back as the model's layout: each row on the line after the section above it, a folded row's panels inside it. */
export function writeLayout(sections: EditSection[], before: Spec['layout']): Spec['layout'] {
  let line = 0
  const items: LayoutItem[] = []
  const rows: LayoutRow[] = []
  for (const s of sections) {
    let row: LayoutRow | undefined
    if (s.row) {
      row = { ...s.row, y: line }
      line += 1
    }
    const placed = [...s.items].sort(byPlace).map((i) => ({ panel: i.panel, x: i.x, y: line + i.y, w: i.w, h: i.h }))
    if (row?.collapsed) row.items = placed
    else items.push(...placed)
    if (row) rows.push(row)
    line += sectionHeight(s.items)
  }
  // the auto grid of the panels above the first row is a setting of the layout, not of a section: it stays
  const auto = before.auto ? { auto: before.auto } : {}
  return before.rows !== undefined || rows.length > 0 ? { items, rows, ...auto } : { items, ...auto }
}

/** The lines a section's panels take. */
export function sectionHeight(items: Rect[]): number {
  return items.reduce((h, i) => Math.max(h, i.y + i.h), 0)
}

/** A rectangle kept on the grid: at least one cell, inside the 24 columns, not above the first line. */
export function clampRect(r: Rect): Rect {
  const w = Math.min(Math.max(Math.round(r.w), 1), GRID_COLUMNS)
  const h = Math.max(Math.round(r.h), 1)
  const x = Math.min(Math.max(Math.round(r.x), 0), GRID_COLUMNS - w)
  const y = Math.max(Math.round(r.y), 0)
  return { x, y, w, h }
}

// The first line from the top where item fits among placed: a line it overlaps one on is left for that one's bottom.
function firstFreeLine(placed: Rect[], item: Rect): number {
  let y = 0
  for (;;) {
    const hit = placed.find((p) => overlaps(p, { ...item, y }))
    if (!hit) return y
    y = hit.y + hit.h
  }
}

/** Each item as high as it goes, in the order of their places: no gaps above a panel, none overlapping. */
export function compact(items: EditItem[]): EditItem[] {
  const out: EditItem[] = []
  for (const item of [...items].sort(byPlace)) out.push({ ...item, y: firstFreeLine(out, item) })
  return out.sort(byPlace)
}

/**
 * The section's items with one panel moved or resized to `target`: that panel is put there first, every other one
 * takes the first free line in its column span, in the order of their places, and then all fall up.
 */
export function place(items: EditItem[], panel: string, target: Rect): EditItem[] {
  const moved: EditItem = { panel, ...clampRect(target) }
  const placed: EditItem[] = [moved]
  for (const other of items.filter((i) => i.panel !== panel).sort(byPlace)) placed.push({ ...other, y: firstFreeLine(placed, other) })
  return compact(placed)
}

function same(a: EditItem[], b: EditItem[]): boolean {
  if (a.length !== b.length) return false
  const at = new Map(b.map((i) => [i.panel, i]))
  return a.every((i) => {
    const o = at.get(i.panel)
    return !!o && o.x === i.x && o.y === i.y && o.w === i.w && o.h === i.h
  })
}

export type Direction = 'up' | 'down' | 'left' | 'right'

/**
 * One keyboard step of a panel: a column left or right, or up or down to the next place the layout changes at (a line
 * down on a compacted grid falls back up, so down passes the panel below and up passes the one above). The items as
 * they were when the panel can go no further that way.
 */
export function nudge(items: EditItem[], panel: string, dir: Direction): EditItem[] {
  const item = items.find((i) => i.panel === panel)
  if (!item) return items
  if (dir === 'left' || dir === 'right') {
    const x = item.x + (dir === 'left' ? -1 : 1)
    if (x < 0 || x + item.w > GRID_COLUMNS) return items
    return place(items, panel, { ...item, x })
  }
  const limit = sectionHeight(items) + 1
  for (let k = 1; k <= limit; k++) {
    const y = item.y + (dir === 'up' ? -k : k)
    if (y < 0) break
    const next = place(items, panel, { ...item, y })
    if (!same(next, items)) return next
  }
  return items
}

/** One keyboard step of a panel's size: a column wider or narrower, a line taller or shorter. */
export function resize(items: EditItem[], panel: string, dir: Direction): EditItem[] {
  const item = items.find((i) => i.panel === panel)
  if (!item) return items
  const w = item.w + (dir === 'right' ? 1 : dir === 'left' ? -1 : 0)
  const h = item.h + (dir === 'down' ? 1 : dir === 'up' ? -1 : 0)
  if (w < 1 || h < 1 || item.x + w > GRID_COLUMNS) return items
  return place(items, panel, { ...item, w, h })
}

/** The section and item of a panel. */
export function findPanel(sections: EditSection[], panel: string): { section: number; item: EditItem } | null {
  for (let s = 0; s < sections.length; s++) {
    const item = sections[s].items.find((i) => i.panel === panel)
    if (item) return { section: s, item }
  }
  return null
}

/** The sections with one section's items replaced. */
export function withItems(sections: EditSection[], index: number, items: EditItem[]): EditSection[] {
  return sections.map((s, i) => (i === index ? { ...s, items } : s))
}

/** A panel moved to another section, under its panels, at the same width and height; the section it left falls up. */
export function moveToSection(sections: EditSection[], panel: string, to: number): EditSection[] {
  const at = findPanel(sections, panel)
  if (!at || at.section === to || !sections[to]) return sections
  const left = compact(sections[at.section].items.filter((i) => i.panel !== panel))
  const target = sections[to].items
  const added = place(target, panel, { ...at.item, y: sectionHeight(target) })
  return sections.map((s, i) => (i === at.section ? { ...s, items: left } : i === to ? { ...s, items: added } : s))
}

/**
 * The layout with a panel where the panel editor's numbers put it: a new one, one moved to another section (under its
 * panels first), or one moved in its own; the layout as it was when nothing moved.
 */
export function placePanel(layout: Spec['layout'], panel: string, at: Rect & { section: number }): Spec['layout'] {
  let sections = editSections(layout)
  const to = Math.min(Math.max(at.section, 0), sections.length - 1)
  const was = findPanel(sections, panel)
  const target = clampRect(at)
  if (was && was.section === to && was.item.x === target.x && was.item.y === target.y && was.item.w === target.w && was.item.h === target.h) return layout
  if (was && was.section !== to) sections = moveToSection(sections, panel, to)
  sections = withItems(sections, to, place(sections[to].items, panel, target))
  return writeLayout(sections, layout)
}

// The size a new panel starts at, by kind (a stat 6 by 4, a gauge 6 by 6, a time series or table 12 by 8, logs the full
// width 24 by 10, text 12 by 4), so that no size is typed; any other kind is 12 by 8 as Grafana adds one.
const START_SIZES: Record<string, { w: number; h: number }> = {
  stat: { w: 6, h: 4 },
  gauge: { w: 6, h: 6 },
  bargauge: { w: 12, h: 6 },
  timeseries: { w: 12, h: 8 },
  table: { w: 12, h: 8 },
  logs: { w: 24, h: 10 },
  traces: { w: 24, h: 10 },
  text: { w: 12, h: 4 },
  heatmap: { w: 12, h: 8 },
  histogram: { w: 12, h: 8 },
  barchart: { w: 12, h: 8 },
  piechart: { w: 8, h: 8 },
  'state-timeline': { w: 24, h: 8 },
  'status-history': { w: 24, h: 8 },
  datagrid: { w: 12, h: 8 },
  alertlist: { w: 12, h: 8 },
  dashlist: { w: 8, h: 8 },
  annolist: { w: 12, h: 8 },
  nodeGraph: { w: 12, h: 10 },
  issues: { w: 12, h: 8 },
  boxplot: { w: 12, h: 8 },
  hostmap: { w: 12, h: 8 },
  flamegraph: { w: 24, h: 10 },
  canvas: { w: 12, h: 8 },
  geomap: { w: 12, h: 8 },
  slo: { w: 8, h: 6 },
}

/** The size a new panel of this kind starts at. */
export function startSize(kind: string): { w: number; h: number } {
  return START_SIZES[kind] ?? { w: 12, h: 8 }
}

/**
 * The first free cell of the section for a panel of this size, scanning from the top line and from the left (Grafana's
 * findSpaceForNewPanel): a gap among the panels is used before the line under them.
 */
export function findSpace(items: Rect[], size: { w: number; h: number }): { x: number; y: number } {
  const w = Math.min(Math.max(size.w, 1), GRID_COLUMNS)
  const bottom = sectionHeight(items)
  for (let y = 0; y <= bottom; y++) {
    for (let x = 0; x + w <= GRID_COLUMNS; x++) {
      if (!items.some((i) => overlaps(i, { x, y, w, h: size.h }))) return { x, y }
    }
  }
  return { x: 0, y: bottom }
}

/** A new panel in the first free cell of the section, at the size given (the kind's start size by default). */
export function addToSection(sections: EditSection[], index: number, panel: string, size: { w: number; h: number } = { w: 12, h: 8 }): EditSection[] {
  const items = sections[index]?.items ?? []
  return withItems(sections, index, place(items, panel, { ...findSpace(items, size), ...size }))
}

/**
 * The places a held or dragged layout asks for that differ from where the panels stand: the live edit draws the panels
 * where they are while one is held (nothing is resized, so nothing is read again) and these as outlines.
 */
export function ghostsOf(committed: EditItem[], live: EditItem[]): EditItem[] {
  const at = new Map(committed.map((i) => [i.panel, i]))
  return live.filter((i) => {
    const o = at.get(i.panel)
    return !o || o.x !== i.x || o.y !== i.y || o.w !== i.w || o.h !== i.h
  })
}

/** The panels of the row a panel is in: those whose top line is the same, left to right. */
function rowOf(items: EditItem[], panel: string): EditItem[] {
  const item = items.find((i) => i.panel === panel)
  return item ? items.filter((i) => i.y === item.y).sort((a, b) => a.x - b.x) : []
}

/** The panels of one row spread over the 24 columns, equal in width (the rest columns go to the first ones). */
export function fillRow(items: EditItem[], panel: string): EditItem[] {
  const row = rowOf(items, panel)
  if (row.length < 2) return items
  const base = Math.floor(GRID_COLUMNS / row.length)
  const extra = GRID_COLUMNS % row.length
  let x = 0
  const spread = new Map<string, Rect>()
  row.forEach((r, i) => {
    const w = base + (i < extra ? 1 : 0)
    spread.set(r.panel, { x, y: r.y, w, h: r.h })
    x += w
  })
  return compact(items.map((i) => (spread.has(i.panel) ? { ...i, ...(spread.get(i.panel) as Rect) } : i)))
}

/** The panels of one row as tall as the tallest of them. */
export function matchHeight(items: EditItem[], panel: string): EditItem[] {
  const row = rowOf(items, panel)
  if (row.length < 2) return items
  const h = Math.max(...row.map((r) => r.h))
  const inRow = new Set(row.map((r) => r.panel))
  return compact(items.map((i) => (inRow.has(i.panel) ? { ...i, h } : i)))
}

/** A panel out of the layout; its section falls up. */
export function removeFromSections(sections: EditSection[], panel: string): EditSection[] {
  const at = findPanel(sections, panel)
  if (!at) return sections
  return withItems(sections, at.section, compact(sections[at.section].items.filter((i) => i.panel !== panel)))
}
