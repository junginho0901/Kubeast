import { createElement, type ComponentType } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('../api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import type { Panel } from '../model'
import type { PanelProps } from './common'
import StateTimelinePanel from './StateTimelinePanel'
import StatusHistoryPanel from './StatusHistoryPanel'
import CandlestickPanel from './CandlestickPanel'
import TrendPanel from './TrendPanel'
import { candleSlots, candlesOf, cutSpanSec } from './xy'
import { dragRange, DRAG_PX } from './useDragRange'
import { fractionOf, secOf } from './useSharedCursor'
import { nearestPoint, unitsAt, type ProbePoint } from './plotProbe'

// The hover readout of the state timeline, status history and candlestick panels, the drag that zooms their time axis, the
// cursor they share with the graphs, and the point a trend or XY plot reads under the pointer.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})
const qc = new QueryClient()
const draw = (Kind: ComponentType<PanelProps>, panel: Panel, frames: object[], extra: Partial<PanelProps> = {}) =>
  renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(Kind, { panel, title: 'x', result: { frames, moreSeries: 0, logs: [], logsTruncated: false } as never, fromMs: 0, toMs: 40_000, ...extra })))))
const q = [{ refId: 'A', store: 'prometheus' as const, expr: 'up' }]
const times = [0, 10, 20, 30]

describe('hover readout', () => {
  it('names a state block with its state and its span', () => {
    const html = draw(StateTimelinePanel, { kind: 'state-timeline', queries: q }, [{ refId: 'A', name: 'pod-a', labels: {}, times, values: [1, 1, 2, 2] }])
    expect(html).toMatch(/data-testid="state-span"/)
    expect(html).toMatch(/title="pod-a: [^"]+ \([^"]+ - [^"]+\)"[^>]*data-testid="state-span"/)
  })

  it('names a status cell with its state and its span', () => {
    const html = draw(StatusHistoryPanel, { kind: 'status-history', queries: q }, [{ refId: 'A', name: 'pod-a', labels: {}, times, values: [1, 1, 2, 2] }])
    expect(html).toMatch(/title="pod-a: [^"]+ \([^"]+ - [^"]+\)"[^>]*data-testid="history-cell"/)
  })

  it('titles each candle with its open, high, low and close', () => {
    const f = (name: string, values: number[]) => ({ refId: 'A', name, labels: {}, times, values })
    const html = draw(CandlestickPanel, { kind: 'candlestick', queries: q }, [f('open', [1, 2, 3, 4]), f('high', [2, 3, 4, 5]), f('low', [0, 1, 2, 3]), f('close', [2, 3, 4, 5])])
    expect(html).toMatch(/<title>[^<]*open [^<]*high [^<]*low [^<]*close [^<]*<\/title>/)
  })

  it('draws no shared cursor and no drag band until the pointer is used', () => {
    const html = draw(StateTimelinePanel, { kind: 'state-timeline', queries: q }, [{ refId: 'A', name: 'pod-a', labels: {}, times, values: [1, 1, 2, 2] }], { syncKey: 'dash-1', onZoom: () => {} })
    expect(html).not.toContain('shared-cursor')
    expect(html).not.toContain('drag-band')
    expect(html).toContain('data-track')
  })
})

describe('candles on the time axis', () => {
  const f = (name: string, tt: number[], values: number[]) => ({ refId: 'A', name, labels: {}, times: tt, values })
  const four = (tt: number[]) => [f('open', tt, tt.map(() => 1)), f('high', tt, tt.map(() => 3)), f('low', tt, tt.map(() => 0)), f('close', tt, tt.map(() => 2))]

  it('puts candles of sample times 20 s and 30 s of a 40 s range at 50 % and 75 %', () => {
    const { candles, fromRoles } = candlesOf({ kind: 'candlestick' }, four([20, 30]) as never, 0, 40_000)
    const slots = candleSlots(candles, cutSpanSec(fromRoles, undefined, 0, 40_000), 0, 40_000)
    expect(slots.map((s) => s.cx)).toEqual([50, 75])
    expect(slots[0].w).toBe(25)
  })

  it('draws them there and not at 25 % and 75 % in the order they came', () => {
    const html = draw(CandlestickPanel, { kind: 'candlestick', queries: q }, four([20, 30]), { toMs: 40_000 })
    expect(html).toMatch(/<line x1="50" x2="50"/)
    expect(html).toMatch(/<line x1="75" x2="75"/)
    expect(html).not.toMatch(/<line x1="25" x2="25"/)
  })

  it('puts a cut span at the middle of the time it covers', () => {
    const frame = f('x', [30, 31, 32, 33, 34, 35, 36, 37, 38, 39], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    const { candles, fromRoles } = candlesOf({ kind: 'candlestick' }, [frame] as never, 0, 40_000)
    expect(candles.map((c) => c.t)).toEqual([20])
    const slots = candleSlots(candles, cutSpanSec(fromRoles, frame as never, 0, 40_000), 0, 40_000)
    expect(slots).toEqual([{ cx: 75, w: 50 }])
  })

  it('starts a candle folded from several samples at its first sample and gives it the time of its fold', () => {
    const tt = Array.from({ length: 300 }, (_, i) => i)
    const { candles, fromRoles, folded } = candlesOf({ kind: 'candlestick' }, four(tt) as never, 0, 300_000)
    expect(folded).toBe(true)
    expect(candles).toHaveLength(100)
    const slots = candleSlots(candles, cutSpanSec(fromRoles, undefined, 0, 300_000), 0, 300_000, folded)
    // the first candle holds the samples of 0 s to 3 s: it stands in the first percent of the axis, not half a candle to the left of it
    expect(slots[0]).toEqual({ cx: 0.5, w: 1 })
    expect(slots[1].cx).toBe(1.5)
    // and a drag over its edges is its time
    expect(dragRange({ left: 0, width: 3000 }, 30, 60, 0, 300_000)).toEqual({ fromMs: 3_000, toMs: 6_000 })
    // not folded: unchanged, centred on the sample
    expect(candleSlots(candlesOf({ kind: 'candlestick' }, four([20, 30]) as never, 0, 40_000).candles, null, 0, 40_000)[0].cx).toBe(50)
  })

  it('reads the drag over a candle as the time of that candle', () => {
    // the 400 px axis of a 40 s range: from the first candle's left edge (37.5 %) to the second's right edge (87.5 %)
    expect(dragRange({ left: 0, width: 400 }, 150, 350, 0, 40_000)).toEqual({ fromMs: 15_000, toMs: 35_000 })
  })
})

describe('a trend whose x values do not rise', () => {
  const frames = (xs: number[]) => [{ refId: 'A', name: 'x', labels: {}, times: [1, 2, 3], values: xs }, { refId: 'A', name: 'y', labels: {}, times: [1, 2, 3], values: [1, 2, 3] }]
  it('says so, and says nothing for values that rise', () => {
    expect(draw(TrendPanel, { kind: 'trend', queries: q }, frames([3, 1, 2]))).toContain('data-testid="trend-not-ascending"')
    expect(draw(TrendPanel, { kind: 'trend', queries: q }, frames([1, 2, 3]))).not.toContain('trend-not-ascending')
  })
})

describe('drag to zoom', () => {
  const area = { left: 100, width: 400 }
  it('is no zoom for a press that did not move', () => {
    // 3 px of a 400 px axis over 1 000 s is 7.5 s: a range, were the drag threshold not there
    expect(dragRange(area, 200, 200 + DRAG_PX - 1, 0, 1_000_000)).toBeNull()
  })
  it('maps the two positions to a range, whichever way it is dragged', () => {
    expect(dragRange(area, 200, 400, 0, 100_000)).toEqual({ fromMs: 25_000, toMs: 75_000 })
    expect(dragRange(area, 400, 200, 0, 100_000)).toEqual({ fromMs: 25_000, toMs: 75_000 })
  })
  it('clamps a drag that leaves the axis', () => {
    expect(dragRange(area, 50, 700, 0, 100_000)).toEqual({ fromMs: 0, toMs: 100_000 })
  })
  it('is no zoom for a span shorter than the shortest range', () => {
    expect(dragRange({ left: 0, width: 1000 }, 10, 20, 0, 1000)).toBeNull()
  })
})

describe('shared cursor time', () => {
  it('places a graph cursor time inside the range and drops one outside it', () => {
    expect(fractionOf(10, 0, 40_000)).toBe(0.25)
    expect(fractionOf(50, 0, 40_000)).toBeNull()
    expect(fractionOf(-1, 0, 40_000)).toBeNull()
    expect(fractionOf(null, 0, 40_000)).toBeNull()
  })
  it('turns a place back into the time it stands for', () => {
    expect(secOf(0.25, 0, 40_000)).toBe(10)
  })
})

describe('the point a plot reads under the pointer', () => {
  const pts: ProbePoint[] = [
    { s: 0, x: 10, y: 50, vx: 1, vy: 1 },
    { s: 1, x: 50, y: 50, vx: 2, vy: 2 },
  ]
  it('finds the nearest point in pixels, not in plot units', () => {
    // 1000 px across: 10 units are 100 px, so a pointer 5 units (50 px) from either is outside the radius
    expect(nearestPoint(pts, 30, 50, 1000, 100)).toBeNull()
    expect(nearestPoint(pts, 12, 50, 1000, 100)?.s).toBe(0)
    expect(nearestPoint(pts, 48, 52, 1000, 100)?.s).toBe(1)
  })
  it('reads nothing from an empty box', () => {
    expect(nearestPoint(pts, 10, 50, 0, 100)).toBeNull()
    expect(unitsAt({ left: 0, top: 0, width: 0, height: 0 }, 5, 5)).toBeNull()
  })
  it('turns a pointer place into plot units', () => {
    expect(unitsAt({ left: 100, top: 50, width: 200, height: 100 }, 200, 100)).toEqual({ fx: 50, fy: 50 })
  })
})
