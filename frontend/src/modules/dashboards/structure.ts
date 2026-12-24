// What Grafana 13 adds to a dashboard's layout, as the view reads it: tabs (rows marked as tabs), auto grids, conditional
// rendering ("show rules") and repeats. Everything here is a pure function of the document, the variables' values and the
// time range; the view draws what it answers and reads nothing that it says is hidden.
//
// Grafana v13.4.0 (public/app/features/dashboard-scene): layout-auto-grid (max columns 3, column width and row height
// modes standard, fill screen off), conditional-rendering/conditions (Data, TimeRangeSize, Variable), layout-tabs.

import { GRID_GAP_PIXELS, type AutoGrid, type LayoutItem, type LayoutRow, type Panel, type ShowCondition, type ShowRule } from './model'
import type { Section } from './layout'
import { ALL } from './variables'

// ---- show rules ----

export type Verdict = 'show' | 'hide' | 'unknown'

/** What a show rule is judged on: the variables as chosen, and how long the time range is. */
export interface ShowInput {
  variables: Array<{ name: string; value: string[]; options: string[] }>
  // the time range's length in ms; null when the range cannot be read
  rangeMs: number | null
}

const UNIT_MS: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }

/** A duration such as 30s, 15m, 6h, 7d or 2w in ms, or null. */
export function durationMs(text: string | undefined): number | null {
  const m = /^(\d+)(s|m|h|d|w)$/.exec((text ?? '').trim())
  return m ? Number(m[1]) * UNIT_MS[m[2]] : null
}

const MAX_PATTERN = 256

const GROUP_QUANTIFIER = /^\s*(?:[*+]|\{\d)/
const BOUNDED_REPEAT = /\{(\d+)(?:,(\d*))?\}/g
export const REGEX_BOUND_MAX = 100
export const REGEX_BOUNDED_MAX = 3
// The most open-ended quantifiers (*, +) a pattern run on the page may hold, and the longest value it is run on: n values of
// that length cost at most about n^REGEX_UNBOUNDED_MAX steps.
export const REGEX_UNBOUNDED_MAX = 3
export const CONDITION_VALUE_MAX = 128

/**
 * What a scan of a pattern finds, as JavaScript reads it (a class ends at the first ] after [ or [^, so [] is an empty
 * class): `nested` is whether a quantified group holds a quantifier (* + ? {n}) or an alternation at any depth ((a+)+,
 * ((a+))+, (a|a)+, (a?a)+; a quantified group counts as a quantifier in the group around it), and `unbounded` the number of
 * * and + quantifiers.
 */
function scanRegex(plain: string): { nested: boolean; unbounded: number } {
  const stack: boolean[] = []
  let unbounded = 0
  let nested = false
  const mark = () => {
    if (stack.length > 0) stack[stack.length - 1] = true
  }
  for (let i = 0; i < plain.length; i++) {
    const c = plain[i]
    if (c === '[') {
      const end = plain.indexOf(']', plain[i + 1] === '^' ? i + 2 : i + 1)
      if (end < 0) break
      i = end
    } else if (c === '(') stack.push(false)
    else if (c === ')') {
      const holds = stack.pop()
      if (holds === undefined) continue
      const quantified = GROUP_QUANTIFIER.test(plain.slice(i + 1))
      if (holds && quantified) nested = true
      if (holds || quantified) mark()
    } else if (c === '*' || c === '+') {
      unbounded++
      mark()
    } else if (c === '|' || (c === '?' && plain[i - 1] !== '(') || (c === '{' && /^\{\d/.test(plain.slice(i)))) mark()
  }
  return { nested, unbounded }
}

/** Whether a pattern repeats too much for RE2 too: a repeat bound over REGEX_BOUND_MAX or more than REGEX_BOUNDED_MAX bounded repeats. */
export function repeatBoundsTooCostly(source: string): boolean {
  const bounds = [...source.replace(/\\./g, 'x').matchAll(BOUNDED_REPEAT)]
  if (bounds.length > REGEX_BOUNDED_MAX) return true
  return bounds.some((m) => Number(m[1]) > REGEX_BOUND_MAX || Number(m[2] || 0) > REGEX_BOUND_MAX)
}

/**
 * Whether a pattern is cheap enough to run on the page, whose engine backtracks (a show rule's pattern; an ad hoc filter's
 * goes to Prometheus, which runs RE2, and takes repeatBoundsTooCostly only): the repeat bounds, no quantified group that
 * holds a quantifier or an alternation at any depth, and at most REGEX_UNBOUNDED_MAX open-ended quantifiers.
 */
export function regexTooCostly(source: string): boolean {
  const scan = scanRegex(source.replace(/\\./g, 'x'))
  return scan.nested || scan.unbounded > REGEX_UNBOUNDED_MAX || repeatBoundsTooCostly(source)
}

/** How many open-ended quantifiers (* and +) a pattern holds. */
export const openRepeats = (source: string): number => scanRegex(source.replace(/\\./g, 'x')).unbounded

/** A variable condition's regular expression, whole-string as Grafana's matches is; null when it is not one this console reads. */
export function conditionPattern(source: string): RegExp | null {
  if (source.length > MAX_PATTERN || regexTooCostly(source)) return null
  try {
    return new RegExp(`^(?:${source})$`)
  } catch {
    return null
  }
}

/**
 * Whether one condition holds: true or false, or undefined while it cannot be said yet (a data condition not read, a
 * variable not read, a time range that cannot be read). hasData is what the caller knows of the panel or section.
 */
export function conditionHolds(c: ShowCondition, input: ShowInput, hasData: boolean | undefined): boolean | undefined {
  switch (c.kind) {
    case 'variable': {
      const v = input.variables.find((x) => x.name === c.variable)
      if (!v || v.value.length === 0) return undefined
      // All stands for every option: a rule on one value of it holds
      const values = v.value.includes(ALL) ? v.options : v.value
      const want = c.value ?? ''
      switch (c.operator ?? 'equals') {
        case 'equals': return values.includes(want)
        case 'notEquals': return !values.includes(want)
        case 'matches': {
          const re = conditionPattern(want)
          return re && values.every((x) => x.length <= CONDITION_VALUE_MAX) ? values.some((x) => re.test(x)) : undefined
        }
        case 'notMatches': {
          const re = conditionPattern(want)
          return re && values.every((x) => x.length <= CONDITION_VALUE_MAX) ? !values.some((x) => re.test(x)) : undefined
        }
        default: return undefined
      }
    }
    case 'timeRangeSize': {
      const limit = durationMs(c.value)
      // Grafana: "time range less than"
      return limit === null || input.rangeMs === null ? undefined : input.rangeMs < limit
    }
    case 'data':
      return hasData === undefined ? undefined : hasData === (c.hasData ?? true)
    default:
      return undefined
  }
}

/**
 * Whether a rule shows what it is on, as Grafana's ConditionalRenderingGroup: the conditions that cannot be said yet are
 * dropped, the rest are combined (all, or any with match or), and visibility hide inverts that. With none left the thing
 * shows ('unknown': the view draws it and a data condition may still arrive).
 */
export function showVerdict(rule: ShowRule | undefined, input: ShowInput, hasData: boolean | undefined = undefined): Verdict {
  if (!rule || rule.conditions.length === 0) return 'show'
  const results = rule.conditions.map((c) => conditionHolds(c, input, hasData)).filter((r): r is boolean => r !== undefined)
  if (results.length === 0) return 'unknown'
  const holds = rule.match === 'or' ? results.some(Boolean) : results.every(Boolean)
  const shown = rule.visibility === 'hide' ? !holds : holds
  return shown ? 'show' : 'hide'
}

/** Whether a rule asks what the data holds, which the view reads (one instant read) only while the thing is on an open section. */
export function asksData(rule: ShowRule | undefined): boolean {
  return !!rule?.conditions.some((c) => c.kind === 'data')
}

// ---- auto grid ----

// Pixel sizes of the width and height modes (Grafana's auto grid: narrow, standard and wide columns; short, standard and tall rows).
export const AUTO_COLUMN_PX: Record<string, number> = { narrow: 192, standard: 448, wide: 768 }
export const AUTO_ROW_PX: Record<string, number> = { short: 168, standard: 320, tall: 512 }
export const AUTO_DEFAULT_COLUMNS = 3
export const AUTO_GAP_PX = GRID_GAP_PIXELS

export interface AutoStyle {
  // the CSS grid-template-columns value
  columns: string
  // the least height of a row in px
  rowPx: number
  fillScreen: boolean
  maxColumns: number
}

/** The CSS an auto grid is drawn with: columns that fit as many as maxColumns, none narrower than the width mode, rows of the height mode. */
export function autoStyle(a: AutoGrid | undefined): AutoStyle {
  const maxColumns = Math.min(Math.max(Math.round(a?.maxColumns ?? AUTO_DEFAULT_COLUMNS) || AUTO_DEFAULT_COLUMNS, 1), 12)
  const widthPx = a?.columnWidthMode === 'custom' && a.columnWidth ? a.columnWidth : AUTO_COLUMN_PX[a?.columnWidthMode ?? 'standard'] ?? AUTO_COLUMN_PX.standard
  const rowPx = a?.rowHeightMode === 'custom' && a.rowHeight ? a.rowHeight : AUTO_ROW_PX[a?.rowHeightMode ?? 'standard'] ?? AUTO_ROW_PX.standard
  const share = `calc((100% - ${(maxColumns - 1) * AUTO_GAP_PX}px) / ${maxColumns})`
  return { columns: `repeat(auto-fit, minmax(min(max(${widthPx}px, ${share}), 100%), 1fr))`, rowPx, fillScreen: !!a?.fillScreen, maxColumns }
}

// ---- tabs ----

export interface TabEntry {
  row: LayoutRow
  // the row's place among the rows (its folded state, its key)
  index: number
  // the tab's own panels, then the rows after it up to the next tab, each with its panels
  sections: Section[]
}

export type Block = { kind: 'section'; section: Section } | { kind: 'tabs'; tabs: TabEntry[]; key: string }

/** The sections as blocks: a run of tab rows is one tab bar, each tab holding the sections up to the next tab. */
export function blocksOf(sections: Section[]): Block[] {
  const out: Block[] = []
  let bar: Extract<Block, { kind: 'tabs' }> | null = null
  for (const s of sections) {
    if (s.row?.tab) {
      if (!bar) {
        bar = { kind: 'tabs', tabs: [], key: `tabs-${s.index}` }
        out.push(bar)
      }
      bar.tabs.push({ row: s.row, index: s.index, sections: [s] })
      continue
    }
    if (bar && s.row) {
      bar.tabs[bar.tabs.length - 1].sections.push(s)
      continue
    }
    // panels above the first row, or a row before any tab
    if (!s.row) bar = null
    out.push({ kind: 'section', section: s })
  }
  return out
}

// ---- repeat ----

/** The most copies of a repeated panel, row or tab drawn; the rest are counted ("n more"). */
export const REPEAT_MAX = 12

/** The values a repeat draws: at most REPEAT_MAX of them, and how many more there are. */
export function repeatValues(values: string[], max = REPEAT_MAX): { shown: string[]; more: number } {
  const unique = [...new Set(values.filter((v) => v !== ALL))]
  return { shown: unique.slice(0, max), more: Math.max(unique.length - max, 0) }
}

export interface Cell {
  key: string
  panel: string
  x: number
  y: number
  w: number
  h: number
  // the variable and the value this copy is drawn with
  repeat?: { variable: string; value: string }
}

const byPlace = (a: { x: number; y: number }, b: { x: number; y: number }) => a.y - b.y || a.x - b.x

/**
 * The items of a section as cells, a repeated panel as many copies as it has values (at most REPEAT_MAX). Direction h
 * puts the copies side by side, 24 / n wide (at most maxPerRow in a row, then another row) on lines of their own: the
 * panels that stood beside the item go under the copies. v stacks them at the item's own width. Whatever lies below
 * moves down by the lines the copies add. more is how many values a panel did not draw.
 */
export function expandRepeats(items: LayoutItem[], panels: Record<string, Panel>, valuesOf: (variable: string) => string[]): { cells: Cell[]; more: Record<string, number> } {
  const sorted = [...items].sort(byPlace)
  const more: Record<string, number> = {}
  // Each item is a block: a panel with no values is its own cell; a v repeat is its cell as many times down; an h repeat
  // takes the dashboard's whole width (Grafana's horizontal repeat) and as many lines as its copies need.
  interface Block {
    it: LayoutItem
    shown: string[]
    direction: 'plain' | 'v' | 'h'
    perRow: number
    x0: number
    x1: number
    h: number
    y: number
  }
  const blocks: Block[] = sorted.map((it) => {
    const rep = panels[it.panel]?.repeat
    const plain: Block = { it, shown: [], direction: 'plain', perRow: 1, x0: it.x, x1: it.x + it.w, h: it.h, y: it.y }
    if (!rep?.variable) return plain
    const { shown, more: extra } = repeatValues(valuesOf(rep.variable))
    if (extra > 0) more[it.panel] = extra
    if (shown.length === 0) return plain
    if (rep.direction === 'v') return { ...plain, shown, direction: 'v', h: shown.length * it.h }
    const perRow = Math.max(1, Math.min(rep.maxPerRow && rep.maxPerRow > 0 ? rep.maxPerRow : shown.length, shown.length, 24))
    return { ...plain, shown, direction: 'h', perRow, x0: 0, x1: 24, h: Math.ceil(shown.length / perRow) * it.h }
  })
  // In the order the layout reads (top to bottom, left to right) each block goes where it stood plus what the blocks before
  // it pushed: a block that ended above it (in the layout as written) pushes it down by the height that block grew by
  // and by what it was itself pushed, so the gaps stay; a block that stood beside it and now reaches its columns (an h
  // repeat is the whole width) puts it under that block's copies. Two blocks never overlap, and a layout with no repeat
  // is not moved.
  const placed: Block[] = []
  for (const b of blocks) {
    let push = 0
    for (const o of placed) {
      const was = o.it.y + o.it.h
      if (was <= b.it.y) push = Math.max(push, o.y + o.h - was)
      else if (b.x0 < o.x1 && o.x0 < b.x1 && !(b.it.x < o.it.x + o.it.w && o.it.x < b.it.x + b.it.w)) push = Math.max(push, o.y + o.h - b.it.y)
    }
    b.y = b.it.y + push
    placed.push(b)
  }
  const cells: Cell[] = []
  for (const b of placed) {
    const { it } = b
    const rep = panels[it.panel]?.repeat
    if (b.direction === 'plain' || !rep) {
      cells.push({ key: it.panel, panel: it.panel, x: it.x, y: b.y, w: it.w, h: it.h })
    } else if (b.direction === 'v') {
      b.shown.forEach((value, i) => cells.push({ key: `${it.panel}#${value}`, panel: it.panel, x: it.x, y: b.y + i * it.h, w: it.w, h: it.h, repeat: { variable: rep.variable, value } }))
    } else {
      const w = Math.max(1, Math.floor(24 / b.perRow))
      b.shown.forEach((value, i) => cells.push({ key: `${it.panel}#${value}`, panel: it.panel, x: (i % b.perRow) * w, y: b.y + Math.floor(i / b.perRow) * it.h, w, h: it.h, repeat: { variable: rep.variable, value } }))
    }
  }
  return { cells: cells.sort(byPlace), more }
}

// ---- what the view draws (the view and its tests read these) ----

/** The variable and value a repeated row, tab or panel copy is drawn with. */
export interface Over {
  variable: string
  value: string
}

/** The tabs of a bar a rule does not hide, the chosen one among them (the first until a person picks), and that tab. */
export function chosenTab(bar: Extract<Block, { kind: 'tabs' }>, verdictOf: (tab: TabEntry) => Verdict, picked: number | undefined): { shown: TabEntry[]; at: number; tab: TabEntry | undefined } {
  const shown = bar.tabs.filter((x) => verdictOf(x) !== 'hide')
  const at = Math.min(picked ?? 0, Math.max(shown.length - 1, 0))
  return { shown, at, tab: shown[at] }
}

/**
 * The sections whose panels the view draws: the ones outside a tab bar, and of a bar only the chosen tab's; a section a
 * rule hides and a row that is folded are left out, so what they hold is not read.
 */
export function drawnSections(blocks: Block[], picked: Record<string, number>, rowVerdict: (s: Section) => Verdict, folded: Record<number, boolean>): Section[] {
  const open = (s: Section) => rowVerdict(s) !== 'hide' && !(s.row && !s.row.tab && folded[s.index])
  const out: Section[] = []
  for (const b of blocks) {
    if (b.kind === 'section') {
      if (open(b.section)) out.push(b.section)
      continue
    }
    const { tab } = chosenTab(b, (x) => rowVerdict(x.sections[0]), picked[b.key])
    for (const s of tab?.sections ?? []) if (open(s)) out.push(s)
  }
  return out
}

// The most open sections whose own variables are read at once (a section that is not open reads nothing).
export const OPEN_SECTION_VARIABLES = 12

/** The one judgement of a row or a tab: the view's verdict of its rule, on the id the data probe of that row has. */
export const rowVerdictOf = (verdict: (rule: ShowRule | undefined, id: string) => Verdict) => (s: Section): Verdict => verdict(s.row?.show, `row:${s.index}`)

/** The judgement of a tab entry: that of its own first section, which holds the tab's rule. */
export const tabVerdictOf = (rowVerdict: (s: Section) => Verdict) => (x: TabEntry): Verdict => rowVerdict(x.sections[0])

/** The sections whose own variables are read: drawn ones that hold some, at most OPEN_SECTION_VARIABLES. */
export function sectionsToRead(blocks: Block[], picked: Record<string, number>, rowVerdict: (s: Section) => Verdict, folded: Record<number, boolean>): Section[] {
  return drawnSections(blocks, picked, rowVerdict, folded).filter((s) => s.row?.variables?.length).slice(0, OPEN_SECTION_VARIABLES)
}

/** The panels the edit mode reads: those of the drawn sections (rows open, the chosen tabs) that no rule of their own hides. */
export function readPanels(blocks: Block[], picked: Record<string, number>, rowVerdict: (s: Section) => Verdict, panelVerdict: (panel: string) => Verdict): Set<string> {
  const out = new Set<string>()
  for (const s of drawnSections(blocks, picked, rowVerdict, {})) for (const i of s.items) if (panelVerdict(i.panel) !== 'hide') out.add(i.panel)
  return out
}

/** The name a copy of a panel is drawn under: the panel's, then each value it is drawn with. */
export const copyName = (panel: string, overs: Over[]): string => (overs.length === 0 ? panel : `${panel}#${overs.map((o) => o.value).join('#')}`)

/**
 * The cells a section draws: its panels but those a rule hides, a repeated panel as its copies. In a repeated row the
 * panel takes the row's value for the variable the row repeats on (one copy, not a copy for each of its values); a panel
 * that repeats on another variable makes its copies for each row's value.
 */
export function drawnCells(
  items: LayoutItem[],
  panels: Record<string, Panel>,
  panelVerdict: (panel: string) => Verdict,
  valuesOf: (variable: string) => string[],
  rowOver?: Over,
): { cells: Array<Cell & { overs: Over[] }>; more: Record<string, number> } {
  const kept = items.filter((i) => panels[i.panel] && panelVerdict(i.panel) !== 'hide')
  const values = (variable: string) => (rowOver && variable === rowOver.variable ? [rowOver.value] : valuesOf(variable))
  const { cells, more } = expandRepeats(kept, panels, values)
  return { cells: cells.map((c) => ({ ...c, overs: [...(rowOver ? [rowOver] : []), ...(c.repeat && c.repeat.variable !== rowOver?.variable ? [c.repeat] : [])] })), more }
}

/** The values a repeated row or tab draws: its variable's, at most REPEAT_MAX; none when it repeats nothing. */
export function sectionRepeats(row: LayoutRow | undefined, valuesOf: (variable: string) => string[]): { values: Array<string | undefined>; more: number } {
  if (!row?.repeat) return { values: [undefined], more: 0 }
  const { shown, more } = repeatValues(valuesOf(row.repeat))
  return { values: shown.length > 0 ? shown : [undefined], more }
}
