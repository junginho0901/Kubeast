import type { Panel } from '../model'
import { optionsOf } from './common'

// What the legend options of a panel ask for, read the same way for every panel kind that draws a legend. Pure: it reads
// the panel's `options.legend` and nothing else. The keys are Grafana's (showLegend, displayMode, placement, calcs, sortBy,
// sortDesc, width) and, beside them, the two Kubeast adds (`limit` and `overflow`).

export interface LegendLayout {
  show: boolean
  table: boolean
  right: boolean
  /** The calculations of the value columns, in order. */
  calcs: string[]
  /** The legend's CSS width where it stands on the right (a number is px); none lets the names decide. */
  width: string | null
  /** Overflow "wrap": a long name breaks over lines instead of ending in "…". */
  wrap: boolean
  /** The rows listed before "Show all"; none lists every row. */
  limit: number | null
  sortBy?: unknown
  sortDesc?: unknown
}

type Raw = { showLegend?: unknown; displayMode?: unknown; placement?: unknown; calcs?: unknown; width?: unknown; overflow?: unknown; limit?: unknown; sortBy?: unknown; sortDesc?: unknown }

const positive = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null)

/**
 * The legend's width as CSS: a number is px, a string is kept when it holds only numbers, units (px, %, rem, em, ch, vw, vh),
 * min, max, clamp and calc, brackets, commas, spaces and the signs of a sum (Grafana takes "a more complex CSS width property
 * such as max(200px, 20%)"); anything else is left out, so a width can carry no other CSS. A string of digits is px as a number
 * is (a bare "200" is no CSS width); zero, a negative width and two values side by side are left out, so the legend keeps its own width.
 */
export function legendWidthOf(v: unknown): string | null {
  const px = positive(v)
  if (px !== null) return `${px}px`
  if (typeof v !== 'string') return null
  const s = v.trim().toLowerCase()
  if (s === '' || s.length > 80 || !/\d/.test(s) || /^[+-]/.test(s)) return null
  if (/^[\d.]+$/.test(s)) return positive(Number(s)) === null ? null : `${Number(s)}px`
  if (/^0*\.?0*[a-z%]*$/.test(s)) return null
  const bare = s.replace(/\b(min|max|clamp|calc)(?=\()/g, '').replace(/(\d)(px|rem|em|ch|vw|vh|%)/g, '$1')
  if (!/^[\d.,()\s+*/-]+$/.test(bare)) return null
  let depth = 0
  for (const c of bare) {
    if (c === '(') depth++
    else if (c === ')' && --depth < 0) return null
    else if (depth === 0 && /\s/.test(c)) return null
  }
  return depth === 0 ? s : null
}

/** The legend of a panel; `rightByDefault` is where a kind puts its legend when the options name no placement. */
export function legendLayoutOf(panel: Pick<Panel, 'options'>, rightByDefault = false): LegendLayout {
  const raw = (optionsOf(panel as Panel).legend ?? {}) as Raw
  const limit = positive(raw.limit)
  return {
    show: raw.showLegend !== false && raw.displayMode !== 'hidden',
    table: raw.displayMode === 'table',
    right: raw.placement === 'right' || (raw.placement === undefined && rightByDefault),
    calcs: Array.isArray(raw.calcs) ? raw.calcs.filter((c): c is string => typeof c === 'string') : [],
    width: legendWidthOf(raw.width),
    wrap: raw.overflow === 'wrap',
    limit: limit === null ? null : Math.floor(limit),
    sortBy: raw.sortBy,
    sortDesc: raw.sortDesc,
  }
}

/** Whether a legend with `count` rows is drawn: it is not hidden and has a row, one series included (Grafana's Visibility is one switch). */
export const legendDrawn = (layout: Pick<LegendLayout, 'show'>, count: number): boolean => layout.show && count > 0

/** The rows listed under a Limit: the first `limit` rows, or all of them after "Show all"; `more` is what is left out. */
export function limitRows(rows: readonly number[], limit: number | null, all: boolean): { rows: number[]; more: number } {
  if (limit === null || all || rows.length <= limit) return { rows: [...rows], more: 0 }
  return { rows: rows.slice(0, limit), more: rows.length - limit }
}

/**
 * The entries the legend filter keeps. Plain text matches a name, a label's value or a label's name (case ignored);
 * `key=value` keeps the entries that have that label with a value holding the text (quotes round the value are left off),
 * and also those whose name holds the whole text, as a series named `up{job="api"}` does. No text keeps every entry.
 */
export function legendMatchesLabels(entries: ReadonlyArray<{ name: string; labels?: Record<string, string> }>, query: string): number[] {
  const q = query.trim().toLowerCase()
  const out: number[] = []
  const eq = q.indexOf('=')
  entries.forEach((e, i) => {
    const labels = Object.entries(e.labels ?? {}).map(([k, v]) => [k.toLowerCase(), String(v).toLowerCase()] as const)
    let hit: boolean
    if (q === '') hit = true
    else if (eq > 0) {
      const key = q.slice(0, eq).trim()
      const val = q.slice(eq + 1).trim().replace(/^["']|["']$/g, '').replace(/^["']|["']$/g, '')
      hit = e.name.toLowerCase().includes(q) || labels.some(([k, v]) => k === key && v.includes(val))
    } else hit = e.name.toLowerCase().includes(q) || labels.some(([k, v]) => v.includes(q) || k.includes(q))
    if (hit) out.push(i)
  })
  return out
}
