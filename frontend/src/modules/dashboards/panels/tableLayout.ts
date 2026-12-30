// How a table panel lays its columns and cells out: which columns it shows and in what order, how a cell is aligned,
// whether its text wraps, how tall a cell is and how narrow a column may get. Read from Grafana's names (options.cellHeight,
// custom.align, custom.cellOptions.wrapText, custom.minWidth) and the panel's own `options.columns`.

import type { Panel } from '../model'
import { CUSTOM_KEY } from '../edit/panel/optionTable'
import { optionsOf } from './common'
import type { ColumnConfig } from './table'
import { personStorage } from '@/services/personStorage'

export type CellAlign = 'auto' | 'left' | 'center' | 'right'
export type CellHeight = 'sm' | 'md' | 'lg'

export interface TableLayout {
  // the names of the columns to show, in order; none shows every column
  columns: string[]
  align: CellAlign
  // wrapText as written: true wraps at spaces keeping line breaks, false keeps a cell on one line, none draws as a table always did
  wrap: boolean | undefined
  // a column's fixed width in pixels; 0 sets none
  width: number
  cellHeight: CellHeight
  // the least width of a column in pixels; 0 sets none
  minWidth: number
  // options.showRowNumbers: a first column numbering the rows as shown (1, 2, 3…)
  rowNumbers: boolean
  // options.zebra: every second row tinted
  zebra: boolean
  // options.showTypeIcons: a header icon saying a column holds numbers or text
  typeIcons: boolean
  // custom.hoverOverflow: a long cell is cut to one line and its full text shows on hover
  hoverOverflow: boolean
  // custom.wrapHeaderText: a long header wraps instead of staying on one line
  wrapHeader: boolean
  // options.maxRowHeight: a cell taller than this many pixels scrolls inside itself; 0 sets none
  maxRowHeight: number
}

export function tableLayoutOf(panel: Panel): TableLayout {
  const o = optionsOf(panel)
  const custom = ((panel.ext ?? {})[CUSTOM_KEY] ?? {}) as { align?: string; cellOptions?: { wrapText?: boolean }; minWidth?: number; width?: number; hoverOverflow?: boolean; wrapHeaderText?: boolean }
  const positive = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0)
  const names = Array.isArray(o.columns) ? o.columns.filter((x): x is string => typeof x === 'string' && x !== '') : []
  const a = custom.align
  return {
    columns: names,
    align: a === 'left' || a === 'center' || a === 'right' ? a : 'auto',
    wrap: typeof custom.cellOptions?.wrapText === 'boolean' ? custom.cellOptions.wrapText : undefined,
    width: positive(custom.width),
    cellHeight: o.cellHeight === 'md' || o.cellHeight === 'lg' ? o.cellHeight : 'sm',
    minWidth: typeof custom.minWidth === 'number' && Number.isFinite(custom.minWidth) && custom.minWidth > 0 ? custom.minWidth : 0,
    rowNumbers: o.showRowNumbers === true,
    zebra: o.zebra === true,
    typeIcons: o.showTypeIcons === true,
    hoverOverflow: custom.hoverOverflow === true,
    wrapHeader: custom.wrapHeaderText === true,
    maxRowHeight: positive(o.maxRowHeight),
  }
}

/** The classes of a body row: tinted on every second row when zebra is on (the first row stays plain). */
export function rowClassOf(layout: TableLayout, index: number): string {
  return layout.zebra && index % 2 === 1 ? 'bg-bg-neutral-weak/40' : ''
}

/** The rows before page `page` (from 0) when pages hold `pageSize` rows; none for a table with no pages. */
export const pageStartOf = (page: number, pageSize: number): number => (pageSize > 0 ? page * pageSize : 0)

/** The number a row shows in the row-number column: its place across all pages, from 1. */
export const rowNumberOf = (pageStart: number, index: number): number => pageStart + index + 1

/** The table's own layout class: columns keep their fixed width only when each is given one. */
export const tableClassOf = (layout: TableLayout): string => (layout.width > 0 ? 'w-max table-fixed text-left text-xs' : layout.hoverOverflow ? 'w-full table-fixed text-left text-xs' : 'w-full text-left text-xs')

/** The columns named, in the order named; a name no column has is skipped, and when none matches every column stays (never an empty table). */
export function pickColumns<T extends { label: string }>(columns: T[], names: string[]): T[] {
  if (names.length === 0) return columns
  const picked = names.flatMap((n) => columns.filter((c) => c.label === n))
  return picked.length > 0 ? [...new Set(picked)] : columns
}

const PAD: Record<CellHeight, string> = { sm: 'py-1', md: 'py-2', lg: 'py-3' }

const ALIGN: Record<Exclude<CellAlign, 'auto'>, string> = { left: 'text-left', center: 'text-center', right: 'text-right' }

/** The alignment class of a column: the one asked for, else a value column to the right. */
export function headClassOf(layout: TableLayout, numeric: boolean): string {
  return layout.align === 'auto' ? (numeric ? 'text-right' : '') : ALIGN[layout.align]
}

/** The classes of a body or footer cell: its height, its alignment and its wrapping. */
export function cellClassOf(layout: TableLayout, numeric: boolean): string {
  return ['px-2', PAD[layout.cellHeight], headClassOf(layout, numeric), numeric ? 'font-mono' : '', layout.hoverOverflow ? 'truncate whitespace-nowrap hover:whitespace-normal hover:break-words' : layout.wrap === true ? 'whitespace-pre-wrap break-words' : layout.wrap === false ? 'whitespace-nowrap' : ''].filter(Boolean).join(' ')
}

/** The text colour of a coloured-text cell: the notice text token of its state (held to 4.5:1 in every colour mode), the ink colour for any other token. */
export function textColorOf(token: string | undefined): string {
  switch (token) {
    case 'state-crit': return 'var(--color-notice-text-failed)'
    case 'state-warn': return 'var(--color-notice-text-warning)'
    case 'state-ok': return 'var(--color-notice-text-succeeded)'
    default: return 'var(--color-ink)'
  }
}

/** options.frozenColumns.left: how many columns from the left stay in place when the table scrolls sideways (0: none). */
export function frozenCountOf(panel: Panel): number {
  const f = (optionsOf(panel).frozenColumns ?? {}) as { left?: unknown }
  return typeof f.left === 'number' && Number.isFinite(f.left) && f.left > 0 ? Math.floor(f.left) : 0
}

/** The left offset of each of the first `count` columns (the widths of the ones before it, after `lead` pixels of leading columns); later columns have none. */
export function frozenOffsets(widths: number[], count: number, lead = 0): (number | undefined)[] {
  let at = lead
  return widths.map((w, i) => {
    if (i >= count) return undefined
    const left = at
    at += w
    return left
  })
}

/** Pagination switched on with no page size written: the page holds as many rows as the table's height takes. */
export const pageFitsHeight = (panel: Panel): boolean => {
  const o = optionsOf(panel)
  return (((o.footer ?? {}) as { enablePagination?: unknown }).enablePagination === true || (o as { enablePagination?: unknown }).enablePagination === true) && !(typeof o.pageSize === 'number' && o.pageSize > 0)
}

// a row as drawn at the console's spacing: the cell padding, one line of text-xs and the border
const ROW_PX: Record<CellHeight, number> = { sm: 25, md: 32, lg: 39 }

/** Rows that fit a body of `bodyPx` pixels (the header, the footer and the pager already taken off by the caller); at least one. */
export const fitPageSize = (bodyPx: number, height: CellHeight): number => Math.max(1, Math.floor(bodyPx / ROW_PX[height]))

/** The pixels a header row, a footer line and the pager take from the table's height when the page size is fitted to it. */
export const FIT_HEADER_PX = 28
export const FIT_COUNT_LINE_PX = 24

/** The footer's height: a calculation's line is as tall as a row, the count of rows is one short line. */
export const fitFooterPx = (calcs: number, countRows: boolean, height: CellHeight): number => calcs * ROW_PX[height] + (countRows ? FIT_COUNT_LINE_PX : 0)
export const FIT_PAGER_PX = 28

/** custom.inspect (the panel's, or a column's own override): cells have a button that shows the whole value. */
export const inspectOf = (panel: Panel): boolean => (((panel.ext ?? {})[CUSTOM_KEY] ?? {}) as { inspect?: unknown }).inspect === true

// ---- per-column layout and dragged widths ----

export const DEFAULT_COLUMN_WIDTH = 150
export const MIN_COLUMN_WIDTH = 40
export const MAX_COLUMN_WIDTH = 2000

/** The layout of one column: the panel's with the width, least width, alignment and wrapping the column's overrides set. */
export function columnLayoutOf(layout: TableLayout, config: ColumnConfig | undefined): TableLayout {
  if (!config) return layout
  return {
    ...layout,
    ...(config.align ? { align: config.align } : {}),
    ...(config.wrap !== undefined ? { wrap: config.wrap } : {}),
    ...(config.width ? { width: config.width } : {}),
    ...(config.minWidth ? { minWidth: config.minWidth } : {}),
  }
}

export const clampWidth = (n: number): number => Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, Math.round(n)))

/** The width a column has after a drag: its width at the start of the drag and how far the pointer moved. */
export const draggedWidth = (start: number, delta: number): number => clampWidth(start + delta)

/** The table keeps its columns at their widths (fixed layout) when any column has one, from the panel, an override or a drag. */
export function anyColumnWidth(layout: TableLayout, columns: { config?: ColumnConfig }[], dragged: Record<string, number>): boolean {
  return layout.width > 0 || columns.some((c) => !!c.config?.width) || Object.keys(dragged).length > 0
}

/** The class of a table that has widths: as wide as its columns, at least its panel. */
export const FIXED_TABLE_CLASS = 'min-w-full w-max table-fixed text-left text-xs'

/** A column's style: the width dragged, else its own or the panel's; in a fixed table a column with none takes its least width or the default. */
export function columnStyle(layout: TableLayout, config: ColumnConfig | undefined, dragged: number | undefined, fixed: boolean): { minWidth?: number; width?: number; maxWidth?: number } | undefined {
  const own = columnLayoutOf(layout, config)
  if (dragged !== undefined) return { width: dragged, minWidth: dragged, maxWidth: dragged }
  const s = widthStyle(own)
  if (s || !fixed) return s
  const w = DEFAULT_COLUMN_WIDTH
  return { width: w, minWidth: w }
}

/** Where a table's dragged widths are kept in the browser: by the panel's title and its columns, so a panel that changes its columns starts again. */
export const widthsKeyOf = (title: string, labels: string[]): string => `kubeast.table.columnWidths:${title}:${labels.join('|')}`

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

const storeOf = (): Store | null => {
  try {
    return typeof localStorage === 'undefined' ? null : personStorage
  } catch {
    return null
  }
}

/** The widths kept for a table; a broken value, a number out of range and a store the browser refuses read as none. */
export function readWidths(key: string, store: Store | null = storeOf()): Record<string, number> {
  try {
    const raw = store?.getItem(key)
    const v = raw ? (JSON.parse(raw) as unknown) : null
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, n]) => typeof n === 'number' && Number.isFinite(n) && n >= MIN_COLUMN_WIDTH && n <= MAX_COLUMN_WIDTH)) as Record<string, number>
  } catch {
    return {}
  }
}

/** Keeps the widths; none left removes the entry. A store that refuses is no error. */
export function writeWidths(key: string, widths: Record<string, number>, store: Store | null = storeOf()): void {
  try {
    if (Object.keys(widths).length === 0) store?.removeItem(key)
    else store?.setItem(key, JSON.stringify(widths))
  } catch {
    // a full or refused store keeps the widths for this view only
  }
}

/** A column's width: fixed when custom.width is set (the least width is then the same), else its least width, else none. */
export function widthStyle(layout: TableLayout): { minWidth?: number; width?: number; maxWidth?: number } | undefined {
  if (layout.width > 0) return { width: layout.width, minWidth: layout.width, maxWidth: layout.width }
  return layout.minWidth > 0 ? { minWidth: layout.minWidth } : undefined
}
