// Windowing of a long trace's rows (TraceWaterfall). A row is one line of text, so every row has the same height: up to
// VIRTUAL_ROWS_MIN rows the waterfall draws them all (the browser's find sees every row), past it only the rows in view
// and a few more on each side. The keys that move between rows work on the rows' numbers, not on the buttons drawn, so
// a row that is not drawn can be moved to: the list scrolls to it first and then it is focused.

import { nextRowOf, pageStepOf } from '../panels/tableVirtual'

/** The height of one row in pixels: a 24 px row (min-h-6) and its 1 px top border. */
export const ROW_HEIGHT = 25
/** Up to this many rows are drawn whole. */
export const VIRTUAL_ROWS_MIN = 200
/** Rows drawn above and below the ones in view, so a scroll or a key does not meet an empty list. */
export const OVERSCAN = 8
/** What the list's height is taken to be before it is measured. */
export const DEFAULT_VIEWPORT = 480
/** The most rows the table view draws; the rest are counted. */
export const TABLE_ROWS_MAX = 500
/** The most spans the "read the rest" button asks for (the server's traces.MaxTraceSpansAsked). */
export const TRACE_SPANS_ASKED = 2000

export const virtualRows = (count: number): boolean => count > VIRTUAL_ROWS_MIN

export interface RowWindow {
  // the rows drawn are [first, last)
  first: number
  last: number
  // the height of what is not drawn above and below, in pixels
  before: number
  after: number
}

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n))

/** The largest scroll position of a list of `count` rows in a view of `viewport` pixels. */
export const maxScrollTop = (count: number, viewport: number): number => Math.max(0, count * ROW_HEIGHT - viewport)

/** The rows to draw for a list of `count` rows scrolled to `scrollTop` in a view of `viewport` pixels. */
export function windowOf(count: number, scrollTop: number, viewport: number, overscan = OVERSCAN): RowWindow {
  const top = clamp(Number.isFinite(scrollTop) ? scrollTop : 0, 0, maxScrollTop(count, viewport))
  const first = clamp(Math.floor(top / ROW_HEIGHT) - overscan, 0, count)
  const last = clamp(Math.ceil((top + Math.max(0, viewport)) / ROW_HEIGHT) + overscan, first, count)
  return { first, last, before: first * ROW_HEIGHT, after: (count - last) * ROW_HEIGHT }
}

/** The smallest scroll that brings row `index` fully into view: `scrollTop` itself when it already is. */
export function scrollTopFor(index: number, scrollTop: number, viewport: number, count: number): number {
  const top = index * ROW_HEIGHT
  const bottom = top + ROW_HEIGHT
  const at = top < scrollTop ? top : bottom > scrollTop + viewport ? bottom - viewport : scrollTop
  return clamp(at, 0, maxScrollTop(count, viewport))
}

/**
 * Where a key takes the focus from row `at` of `count`: the row's number and the scroll that shows it, or null where the
 * key is none of ours or the row stays. Arrows move by one row, PageUp and PageDown by the rows in view less one, Home
 * and End to the ends.
 */
export function moveOf(key: string, at: number, count: number, scrollTop: number, viewport: number): { index: number; scrollTop: number } | null {
  const inView = Math.max(1, Math.floor(viewport / ROW_HEIGHT))
  const first = Math.floor(scrollTop / ROW_HEIGHT)
  const index = nextRowOf(key, at, count, pageStepOf(first, first + inView))
  return index === null ? null : { index, scrollTop: scrollTopFor(index, scrollTop, viewport, count) }
}

/** aria-posinset and aria-setsize of a drawn row, set only for a list that is windowed (the rows not drawn are counted by them). */
export const posOf = (index: number, count: number, virtual: boolean): { at: number; of: number } | undefined => (virtual ? { at: index + 1, of: count } : undefined)
