import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import TraceWaterfall from './TraceWaterfall'
import type { TraceAnswer, TraceSpan } from './traceModel'
import { criticalStretches } from './criticalPath'
import { statsOf } from './stats'
import { spanFlameTree } from './spanFlame'
import { waterfallOf, visibleRows } from './waterfall'
import {
  DEFAULT_VIEWPORT, OVERSCAN, ROW_HEIGHT, TABLE_ROWS_MAX, TRACE_SPANS_ASKED, VIRTUAL_ROWS_MIN, maxScrollTop, moveOf, posOf, scrollTopFor, virtualRows, windowOf,
} from './waterfallWindow'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

// a trace of n spans: one root, then a chain of children of the root in start order (a flat trace: every row is shown)
const spans = (n: number): TraceSpan[] => Array.from({ length: n }, (_, i) => ({
  spanId: i.toString(16).padStart(16, '0'), parentSpanId: i === 0 ? undefined : (0).toString(16).padStart(16, '0'), name: `op-${i}`, service: `svc-${i % 5}`,
  start: new Date(Date.parse('2026-01-01T00:00:00Z') + i * 10).toISOString(), durationMs: 5 + (i % 7),
}))
const trace = (n: number): TraceAnswer => ({ traceId: 'ab12', spans: spans(n), total: n, hidden: 0, errors: 0, truncated: false })
const drawn = (html: string) => html.split('data-testid="trace-span-row"').length - 1
const render = (n: number, max = TRACE_SPANS_ASKED) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(TraceWaterfall, { trace: trace(n), cluster: 'k', maxSpans: max })))

describe('which rows a long trace draws', () => {
  it('draws every row up to 200, as before, with no window numbers', () => {
    const html = render(VIRTUAL_ROWS_MIN)
    expect(drawn(html)).toBe(VIRTUAL_ROWS_MIN)
    expect(html).toContain('data-drawn="all"')
    expect(html).not.toContain('aria-setsize')
    expect(html).not.toContain('trace-rows-after')
  })

  it('draws a window of the rows of 5 000 spans, each with its place among them, and a spacer for the rest', () => {
    const html = render(5000, 5000)
    const rows = drawn(html)
    // 480 px of 25 px rows and 8 more below: the count does not grow with the trace
    expect(rows).toBe(Math.ceil(DEFAULT_VIEWPORT / ROW_HEIGHT) + OVERSCAN)
    expect(html).toContain('data-drawn="window"')
    expect(html).toContain('aria-setsize="5000"')
    expect(html).toContain('aria-posinset="1"')
    expect(html).toContain(`aria-posinset="${rows}"`)
    expect(html).not.toContain(`aria-posinset="${rows + 1}"`)
    expect(html).toMatch(new RegExp(`data-testid="trace-rows-after"[^>]*`))
    expect(html).toContain(`height:${(5000 - rows) * ROW_HEIGHT}px`)
  })

  it('a trace of 2 000 spans (the most one read answers) is a window too, and 201 rows already are', () => {
    expect(drawn(render(TRACE_SPANS_ASKED))).toBeLessThan(40)
    expect(drawn(render(VIRTUAL_ROWS_MIN + 1))).toBeLessThan(40)
    expect(virtualRows(VIRTUAL_ROWS_MIN)).toBe(false)
    expect(virtualRows(VIRTUAL_ROWS_MIN + 1)).toBe(true)
  })
})

describe('the window of rows', () => {
  it('is the rows in view and a few more, cut at both ends', () => {
    expect(windowOf(5000, 0, 480)).toEqual({ first: 0, last: 20 + OVERSCAN, before: 0, after: (5000 - 20 - OVERSCAN) * ROW_HEIGHT })
    const mid = windowOf(5000, 2500 * ROW_HEIGHT, 480)
    expect(mid.first).toBe(2500 - OVERSCAN)
    expect(mid.last).toBe(2500 + 20 + OVERSCAN)
    expect(mid.before).toBe(mid.first * ROW_HEIGHT)
    // a scroll past the end, a list shorter than its view and a scroll that is no number
    expect(windowOf(5000, 1e12, 480).last).toBe(5000)
    expect(windowOf(10, 0, 480)).toMatchObject({ first: 0, last: 10, after: 0 })
    expect(windowOf(5000, Number.NaN, 480).first).toBe(0)
    expect(windowOf(0, 0, 480)).toEqual({ first: 0, last: 0, before: 0, after: 0 })
  })

  it('draws a number of rows that does not depend on where the list is scrolled to', () => {
    for (const at of [0, 777, 123_456, maxScrollTop(5000, 480)]) {
      const w = windowOf(5000, at, 480)
      expect(w.last - w.first).toBeLessThanOrEqual(20 + 1 + 2 * OVERSCAN)
    }
  })

  it('scrolls the least that shows a row, and stays where it is when the row is in view', () => {
    expect(scrollTopFor(10, 0, 480, 5000)).toBe(0)
    expect(scrollTopFor(100, 0, 480, 5000)).toBe(101 * ROW_HEIGHT - 480)
    expect(scrollTopFor(2, 1000, 480, 5000)).toBe(2 * ROW_HEIGHT)
    expect(scrollTopFor(4999, 0, 480, 5000)).toBe(maxScrollTop(5000, 480))
  })
})

describe('keys between rows that are not drawn', () => {
  it('End goes to the last row, Home to the first, and the scroll makes the row drawn', () => {
    const end = moveOf('End', 3, 5000, 0, 480)
    expect(end?.index).toBe(4999)
    const w = windowOf(5000, end?.scrollTop ?? 0, 480)
    expect(w.first <= 4999 && 4999 < w.last).toBe(true)
    const home = moveOf('Home', 4999, 5000, end?.scrollTop ?? 0, 480)
    expect(home?.index).toBe(0)
    expect(home?.scrollTop).toBe(0)
  })

  it('arrows move by one row and PageDown by the rows in view less one, each row drawn after the scroll', () => {
    const down = moveOf('ArrowDown', 19, 5000, 0, 480)
    expect(down).toMatchObject({ index: 20 })
    expect(scrollTopFor(20, 0, 480, 5000)).toBe(down?.scrollTop)
    const page = moveOf('PageDown', 0, 5000, 0, 480)
    expect(page?.index).toBe(19)
    expect(moveOf('PageUp', 100, 5000, 100 * ROW_HEIGHT, 480)?.index).toBe(81)
    // every row of the list can be reached by arrows, none is skipped because it is not drawn
    let at = 0
    let top = 0
    for (let i = 0; i < 300; i++) {
      const m = moveOf('ArrowDown', at, 5000, top, 480)
      expect(m?.index).toBe(at + 1)
      at = m?.index ?? at
      top = m?.scrollTop ?? top
      const w = windowOf(5000, top, 480)
      expect(w.first <= at && at < w.last).toBe(true)
    }
  })

  it('stays where it is at either end and for a key that is none of ours', () => {
    expect(moveOf('ArrowUp', 0, 5000, 0, 480)).toBeNull()
    expect(moveOf('ArrowDown', 4999, 5000, 0, 480)).toBeNull()
    expect(moveOf('a', 3, 5000, 0, 480)).toBeNull()
    expect(moveOf('End', 0, 0, 0, 480)).toBeNull()
  })

  it('reaches a row folded rows hide only as the rows left after the fold: the numbers are of the rows shown', () => {
    const rows = waterfallOf(trace(1000), TRACE_SPANS_ASKED).rows
    const collapsed = new Set([rows[0].span.spanId])
    const shown = visibleRows(rows, collapsed)
    expect(shown).toHaveLength(1)
    expect(moveOf('End', 0, shown.length, 0, 480)).toBeNull()
  })
})

describe('the place of a drawn row', () => {
  it('is told only for a windowed list', () => {
    expect(posOf(0, 5000, true)).toEqual({ at: 1, of: 5000 })
    expect(posOf(0, 50, false)).toBeUndefined()
  })
  it('names the table cut and the most spans one read asks for', () => {
    expect(TABLE_ROWS_MAX).toBe(500)
    expect(TRACE_SPANS_ASKED).toBe(2000)
  })
})

describe('the views over the 2 000 spans of one read', () => {
  // asked of the brief: the flame, the stats and the critical path of 2 000 spans, timed; over 200 ms is a finding to report, so it fails here
  it('are each worked out in under 200 ms', () => {
    // a flat trace (every span a child of the root) and a deep one (each span the child of the one before)
    const flat = spans(TRACE_SPANS_ASKED)
    const deep = flat.map((x, i) => ({ ...x, parentSpanId: i === 0 ? undefined : flat[i - 1].spanId }))
    const timed = (name: string, f: () => unknown): [string, number] => {
      const from = performance.now()
      f()
      return [name, performance.now() - from]
    }
    const took = [flat, deep].flatMap((t, k) => [
      timed(`critical path ${k}`, () => criticalStretches(t)), timed(`stats by service ${k}`, () => statsOf(t, 'service')), timed(`stats by name ${k}`, () => statsOf(t, 'name')),
      timed(`flame tree ${k}`, () => spanFlameTree(t)), timed(`waterfall rows ${k}`, () => waterfallOf({ spans: t }, TRACE_SPANS_ASKED)),
    ])
    // the deep chain was 474 ms before the flame tree's paths were turned once instead of built by unshift
    expect(took.filter(([, ms]) => ms >= 200).map(([name, ms]) => `${name}: ${ms.toFixed(0)} ms`)).toEqual([])
  })
})
