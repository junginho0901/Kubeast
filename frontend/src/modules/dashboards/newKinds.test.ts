import { readFileSync } from 'node:fs'
import { createElement, type ComponentType } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from './strings'
import { DRAWN_KINDS, isDrawn, type Panel } from './model'
import { NUMERIC_KINDS, type Frame } from './queries'
import type { PanelProps, PanelResult } from './panels/common'
import { PANEL_BODIES } from './panels/bodies'
import StateTimelinePanel from './panels/StateTimelinePanel'
import StatusHistoryPanel from './panels/StatusHistoryPanel'
import TrendPanel from './panels/TrendPanel'
import XYChartPanel from './panels/XYChartPanel'
import CandlestickPanel from './panels/CandlestickPanel'
import { cellCount, changesTold, FILL_MAX, lookOf, MAX_CELLS, MAX_PAGE_ROWS, MAX_SPANS, STATE_PALETTE, stateCells, stateFill, stateRows } from './panels/states'
import { candlesOf, extentOf, foldCandles, MAX_CANDLES, xySeries } from './panels/xy'
import { rangeOf } from './panels/common'
import { panelShown } from './panelState'
import { formatTime } from '@/utils/time'
import type { PanelRead } from './usePanelResult'
import { shapeOfFrames, suggestKinds } from './edit/viz/suggest'
import { KIND_OPTIONS, readOptions, writeOptions } from './edit/panel/optionSpecs'

// The five kinds added in 0.9.0 (state timeline, status history, trend, XY chart, candlestick): what each draws from an
// answer as the queries give it, the options chosen in the editor and written under Grafana's names, and the suggestions.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const FROM = Date.UTC(2026, 11, 3, 0, 0, 0)
const TO = FROM + 100 * 1000
const frame = (name: string, values: (number | null)[], refId = 'A', times?: number[]): Frame => ({
  refId, name, labels: {}, times: times ?? values.map((_, i) => FROM / 1000 + i * 10), values,
})
const result = (frames: Frame[]): PanelResult => ({ frames, moreSeries: 0, logs: [], logsTruncated: false })
const draw = (Kind: ComponentType<PanelProps>, panel: Panel, res: PanelResult) =>
  renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(Kind, { panel, title: '', result: res, fromMs: FROM, toMs: TO })))
const attr = (html: string, name: string) => [...html.matchAll(new RegExp(`${name}="([^"]*)"`, 'g'))].map((m) => m[1])

const UP_DOWN = [
  { type: 'value', options: { '1': { text: 'Up', color: 'green', index: 0 }, '0': { text: 'Down', color: 'red', index: 1 } } },
]

describe('the five kinds are registered where every drawn kind is', () => {
  it('draws them, runs their numeric queries and has a body for each', () => {
    for (const k of ['state-timeline', 'status-history', 'trend', 'xychart', 'candlestick']) {
      expect(isDrawn(k)).toBe(true)
      expect(DRAWN_KINDS as readonly string[]).toContain(k)
      expect(NUMERIC_KINDS).toContain(k)
      expect(PANEL_BODIES[k]).toBeTypeOf('function')
    }
  })
})

describe('state timeline', () => {
  const panel: Panel = { kind: 'state-timeline', fieldDefaults: { mappings: UP_DOWN } }

  it('draws a stretch of one state as one block, in the state colour its mapping names, and counts the changes', () => {
    const { rows } = stateRows(panel, [frame('web', [1, 1, 0, 0, 1])], FROM, TO, true)
    expect(rows[0].spans.map((s) => [s.text, s.token])).toEqual([['Up', 'state-ok'], ['Down', 'state-crit'], ['Up', 'state-ok']])
    expect(rows[0].changes).toBe(2)
    expect(rows[0].lastChangeSec).toBe(FROM / 1000 + 40)
    const html = draw(StateTimelinePanel, panel, result([frame('web', [1, 1, 0, 0, 1])]))
    expect(attr(html, 'data-token')).toEqual(['state-ok', 'state-crit', 'state-ok'])
  })

  it('keeps every sample a block of its own when equal neighbours are not joined', () => {
    const joined = draw(StateTimelinePanel, panel, result([frame('web', [1, 1, 1])]))
    const apart = draw(StateTimelinePanel, { ...panel, options: { mergeValues: false } }, result([frame('web', [1, 1, 1])]))
    expect(attr(joined, 'data-token')).toHaveLength(1)
    expect(attr(apart, 'data-token')).toHaveLength(3)
  })

  it('writes the words in a wide block only on auto, in every block on always and in none on never', () => {
    // twenty samples of five seconds: the first block is 5 % of the range, the second the rest
    const values = [1, ...Array.from({ length: 19 }, () => 0)]
    const f = result([frame('web', values, 'A', values.map((_, i) => FROM / 1000 + i * 5))])
    const words = (options: Record<string, unknown>) => (draw(StateTimelinePanel, { ...panel, options: { legend: { showLegend: false }, ...options } }, f).match(/<span class="truncate">/g) ?? []).length
    expect(words({})).toBe(1)
    expect(words({ showValue: 'always' })).toBe(2)
    expect(words({ showValue: 'never' })).toBe(0)
  })

  it('takes a series palette colour for a value no mapping or threshold names, never a state colour', () => {
    const { rows } = stateRows({ kind: 'state-timeline' }, [frame('x', [3, 7, 3])], FROM, TO, true)
    expect(rows[0].spans.map((s) => s.token)).toEqual(['series-1', 'series-2', 'series-1'])
  })

  it('takes the threshold step colour when the field has thresholds', () => {
    const p: Panel = { kind: 'state-timeline', fieldDefaults: { thresholds: { mode: 'absolute', steps: [{ color: 'state-ok' }, { value: 5, color: 'state-crit' }] } } }
    const { rows } = stateRows(p, [frame('x', [1, 9])], FROM, TO, true)
    expect(rows[0].spans.map((s) => s.token)).toEqual(['state-ok', 'state-crit'])
  })

  it('leaves a gap where there is no value and tells the layer counts and a time, never a value', () => {
    const { rows } = stateRows(panel, [frame('web', [1, null, 1])], FROM, TO, true)
    expect(rows[0].spans.map((s) => s.token)).toEqual(['state-ok', undefined, 'state-ok'])
    const told = changesTold(stateRows(panel, [frame('a', [1, 0, 1]), frame('b', [1, 1, 1])], FROM, TO, true).rows)
    expect(told).toEqual({ rows: 1, changes: 2, last_change_at: new Date((FROM / 1000 + 20) * 1000).toISOString() })
    expect(JSON.stringify(told)).not.toMatch(/Up|Down/)
  })

  const spansOf = (frames: Frame[], p: Panel = panel, merge = true) => stateRows(p, frames, FROM, TO, merge).rows.map((r) => r.spans.map((s) => [s.fromSec - FROM / 1000, s.toSec - FROM / 1000, s.text]))

  it('holds a sample for the step and no longer: the end of a series and a hole between samples are gaps (K1)', () => {
    expect(spansOf([frame('a', [1, 1, 1])])).toEqual([[[0, 30, 'Up']]])
    const hole = frame('a', [1, 1, 1], 'A', [0, 10, 80].map((s) => FROM / 1000 + s))
    expect(spansOf([hole])).toEqual([[[0, 20, 'Up'], [80, 90, 'Up']]])
    // the step is the smallest one of the panel: another series that ends early still ends there
    expect(spansOf([frame('a', Array.from({ length: 10 }, () => 1)), frame('b', [1, 1])])[1]).toEqual([[0, 20, 'Up']])
  })

  it('folds a row of more than 400 stretches in time, from the start of the range, and keeps the worst state of a stretch (K2)', () => {
    const n = 1440
    const times = Array.from({ length: n }, (_, i) => FROM / 1000 + (i * 100) / n)
    const flap = frame('flap', Array.from({ length: n }, (_, i) => (i === 700 ? 0 : 1)), 'A', times)
    const apart = stateRows({ ...panel, options: { mergeValues: false } }, [flap], FROM, TO, false).rows[0].spans
    expect(apart.length).toBeLessThanOrEqual(MAX_SPANS)
    expect(apart[0].fromSec).toBe(FROM / 1000)
    expect(apart.some((s) => s.text === 'Down')).toBe(true)
    // the change count is of the row before it was folded
    const alt = frame('alt', Array.from({ length: 900 }, (_, i) => i % 2), 'A', Array.from({ length: 900 }, (_, i) => FROM / 1000 + i * 0.1))
    const r = stateRows(panel, [alt], FROM, TO, true).rows[0]
    expect(r.spans.length).toBeLessThanOrEqual(MAX_SPANS)
    expect(r.changes).toBe(899)
    expect(r.spans[0].fromSec).toBe(FROM / 1000)
  })

  it('joins the values of one threshold step into one stretch, as Grafana does, so a number series is a few stretches (K2)', () => {
    const p: Panel = { kind: 'state-timeline', fieldDefaults: { thresholds: { mode: 'absolute', steps: [{ color: 'state-ok' }, { value: 5, color: 'state-warn' }, { value: 9, color: 'state-crit' }] } } }
    const n = 1440
    const values = Array.from({ length: n }, (_, i) => (i > 1000 ? 12 : 1 + ((i * 7) % 4)))
    const times = Array.from({ length: n }, (_, i) => FROM / 1000 + (i * 100) / n)
    const { rows } = stateRows(p, [frame('cpu', values, 'A', times)], FROM, TO, true)
    expect(rows[0].spans.map((s) => [s.token, s.text])).toEqual([['state-ok', '< 5'], ['state-crit', '≥ 9']])
    expect(rows[0].spans[0].fromSec).toBe(FROM / 1000)
  })

  it('does not count a hole in the data as a change of state (G7)', () => {
    const f = frame('a', [1, null, 1, 0], 'A')
    const r = stateRows(panel, [f], FROM, TO, true).rows[0]
    expect(r.changes).toBe(1)
  })

  it('takes palette colours that are not the green, yellow and red of a state (G2)', () => {
    const { rows } = stateRows({ kind: 'state-timeline' }, [frame('x', Array.from({ length: 9 }, (_, i) => i + 1))], FROM, TO, true)
    const tokens = rows[0].spans.map((s) => s.token)
    expect(tokens.slice(0, 7)).toEqual(STATE_PALETTE)
    for (const t of tokens) expect(['series-3', 'series-4', 'series-5']).not.toContain(t)
  })

  it('draws one page of rows, 20 unless perPage says another, and turns the page (K10)', () => {
    const many = result(Array.from({ length: 45 }, (_, i) => frame(`pod-${i}`, [1, 0, 1], 'A')))
    const rows = (p: Panel) => attr(draw(StateTimelinePanel, p, many), 'data-testid').filter((x) => x === 'state-row').length
    expect(rows(panel)).toBe(20)
    expect(rows({ ...panel, options: { perPage: 7 } })).toBe(7)
    expect(draw(StateTimelinePanel, panel, many)).toContain('row-pager')
    expect(draw(StateTimelinePanel, panel, result([frame('one', [1, 0])]))).not.toContain('row-pager')
  })

  it('draws no more than a page of folded rows, however many samples (K10)', () => {
    const n = 1440
    const times = Array.from({ length: n }, (_, i) => FROM / 1000 + (i * 100) / n)
    const big = result(Array.from({ length: 200 }, (_, k) => frame(`s${k}`, Array.from({ length: n }, (_, i) => i % 2), 'A', times)))
    const html = draw(StateTimelinePanel, { ...panel, options: { mergeValues: false } }, big)
    expect(attr(html, 'data-testid').filter((x) => x === 'state-span').length).toBeLessThanOrEqual(20 * MAX_SPANS)
  })

  it('lays at most FILL_MAX percent of the colour under the words unless the field asks for more (K9)', () => {
    expect(lookOf({ kind: 'state-timeline', ext: { 'fieldConfig.defaults.custom': { fillOpacity: 70 } } }).fillOpacity).toBe(70)
    expect(lookOf({ kind: 'status-history' }).fillOpacity).toBeLessThanOrEqual(FILL_MAX)
    expect(stateFill('state-ok', 70)).toContain('70%')
  })

  it('reads line width 0, perPage 0 and the cells switch', () => {
    const look = lookOf({ kind: 'status-history', options: { perPage: 0, 'kubeast.draw': { cells: 'width' } }, ext: { 'fieldConfig.defaults.custom': { lineWidth: 0 } } })
    expect([look.lineWidth, look.unpaged, look.perPage, look.cellsByWidth]).toEqual([0, true, MAX_PAGE_ROWS, true])
    expect(lookOf({ kind: 'status-history', options: { perPage: 120 } }).perPage).toBe(120)
  })

  it('places a stretch by rowHeight and writes it by alignValue (G5)', () => {
    const f = result([frame('web', [1, 1, 1, 1, 1])])
    const html = draw(StateTimelinePanel, { ...panel, options: { rowHeight: 0.5, alignValue: 'right', showValue: 'always' } }, f)
    expect(html).toContain('height:50%')
    expect(html).toContain('justify-end')
  })

  it('tells the layer the changes of a state timeline, counts and a time and never a name (G5)', () => {
    const res = result([frame('secret-pod-name', [1, 0, 1])])
    const read = { result: res, loading: false, refreshing: false, unavailable: false } as PanelRead
    const told = panelShown(read, 'Pods', 'state-timeline', undefined, panel)
    expect(told.state_changes).toMatchObject({ rows: 1, changes: 2 })
    expect(JSON.stringify(told.state_changes)).not.toMatch(/secret-pod-name|Up|Down/)
    expect(panelShown(read, 'Pods', 'timeseries', undefined, panel).state_changes).toBeUndefined()
  })

  it('holds each series for its own step, so queries of different steps are not drawn in stripes (K12)', () => {
    const at = (n: number, every: number) => Array.from({ length: n }, (_, i) => FROM / 1000 + i * every)
    const a = frame('A', Array.from({ length: 40 }, () => 1), 'A', at(40, 15))
    const b = frame('B', Array.from({ length: 10 }, () => 1), 'B', at(10, 60))
    const rows = stateRows(panel, [a, b], FROM, FROM + 600_000, true).rows
    const spans = (i: number) => rows[i].spans.map((s) => [s.fromSec - FROM / 1000, s.toSec - FROM / 1000])
    expect(spans(0)).toEqual([[0, 600]])
    expect(spans(1)).toEqual([[0, 600]])
    // a series of one sample takes the step of the query it belongs to
    const lone = frame('B-other', [1], 'B', at(1, 0))
    expect(stateRows(panel, [a, b, lone], FROM, FROM + 600_000, true).rows[2].spans.map((s) => s.toSec - s.fromSec)).toEqual([60])
  })

  it('reads the panel notes of a state timeline once for an answer, and again for another one', () => {
    const f = [frame('web', [1, 0, 1])]
    const read = (frames: Frame[]) => panelShown({ result: result(frames), loading: false, refreshing: false, unavailable: false } as PanelRead, 'Pods', 'state-timeline', undefined, panel).state_changes
    expect(read(f)?.changes).toBe(2)
    // the same answer is not worked out again (panelShown is asked on every render of the panel): even a changed array gives the first count
    f[0].values = [1, 1, 1]
    expect(read(f)?.changes).toBe(2)
    expect(read([frame('web', [1, 1, 1])])).toBeUndefined()
  })

  it('holds the fill limit and the token pairs together: every colour a state can take is registered at FILL_MAX (K9)', () => {
    const pairs = (JSON.parse(readFileSync(new URL('../../../scripts/token-pairs.json', import.meta.url), 'utf8')) as { pairs: { id: string; fg: string; bg: string[] }[] }).pairs
    const registered = pairs.filter((p) => p.id.startsWith('state words on') && p.id.endsWith('at the fill limit')).map((p) => p.bg[p.bg.length - 1])
    // above the limit the words sit on a plate of the card ground, which is a pair of its own
    expect(pairs.find((p) => p.id === 'state words on their plate')?.bg).toEqual(['bg-layer-default'])
    for (const token of ['state-ok', 'state-warn', 'state-crit', 'state-info', 'neutral', ...STATE_PALETTE]) expect(registered).toContain(`${token}/${FILL_MAX}`)
    expect(registered).toHaveLength(12)
  })

  it('survives 150,000 samples in a row (K7)', () => {
    const n = 150_000
    const big = frame('big', Array.from({ length: n }, (_, i) => i % 5), 'A', Array.from({ length: n }, (_, i) => FROM / 1000 + i / 1500))
    expect(() => stateRows({ kind: 'state-timeline' }, [big], FROM, TO, true)).not.toThrow()
    expect(() => rangeOf({}, big.values)).not.toThrow()
  })
})

describe('status history', () => {
  const panel: Panel = { kind: 'status-history', fieldDefaults: { mappings: UP_DOWN } }

  it('cuts a row into cells of the range, each the last state read in it', () => {
    const f = frame('web', [1, 0, 1, 1, 1, 1, 1, 1, 1, 0])
    const n = cellCount([f], FROM, TO)
    const { cells } = stateCells(panel, f, 0, FROM, TO, new Map(), n)
    expect(cells).toHaveLength(10)
    expect(cells[1]).toMatchObject({ text: 'Down', token: 'state-crit' })
    expect(cells[9]).toMatchObject({ text: 'Down', token: 'state-crit' })
  })

  it('leaves a cell no sample reached open and never draws more cells than the limit', () => {
    const sparse = frame('web', [1, 1, 1, 1], 'A', [0, 20, 40, 60].map((s) => FROM / 1000 + s))
    const n = cellCount([sparse], FROM, TO)
    const { cells } = stateCells(panel, sparse, 0, FROM, TO, new Map(), n)
    expect(cells).toHaveLength(5)
    expect(cells.map((c) => !!c.token)).toEqual([true, true, true, true, false])
    // a sample every 2 s over 1,000 s would be 500 cells; a cell is never narrower than a second
    const dense = frame('web', Array.from({ length: 500 }, () => 1), 'A', Array.from({ length: 500 }, (_, i) => FROM / 1000 + i * 2))
    expect(cellCount([dense], FROM, FROM + 1000 * 1000)).toBe(MAX_CELLS)
  })

  it('gives every row the same cells, whatever its own samples are (K3)', () => {
    const rows = [frame('a', Array.from({ length: 10 }, () => 1)), frame('b', [1, 1, 1, 1, 1, 1], 'B', [0, 20, 40, 60, 80, 100].map((s) => FROM / 1000 + s)), frame('c', [1], 'C')]
    const html = draw(StatusHistoryPanel, panel, result(rows))
    expect(attr(html, 'data-cells')).toEqual(['10', '10', '10'])
  })

  it('keeps one failed sample among many in its cell, not only the last state (G1)', () => {
    const values = Array.from({ length: 400 }, (_, i) => (i === 1 ? 0 : 1))
    const f = frame('web', values, 'A', Array.from({ length: 400 }, (_, i) => FROM / 1000 + (i * 100) / 400))
    // the step is a fourth of a second, so a cell (100 / 120 s) holds samples 0 to 3 and the Down one, 1, is in the middle of it, not the last
    const { cells } = stateCells(panel, f, 0, FROM, TO, new Map(), MAX_CELLS)
    expect(cells.filter((c) => c.text === 'Down')).toHaveLength(1)
  })

  it('sets a cell by colWidth and lets a row of few cells write its words (G5)', () => {
    const f = result([frame('a', [1, 0])])
    const html = draw(StatusHistoryPanel, { ...panel, options: { colWidth: 0.5, rowHeight: 1, showValue: 'always' } }, f)
    expect(html).toContain('width:50%')
    expect(html).toContain('height:100%')
    expect(html).toContain('>Down<')
  })

  it('draws a cell element a state with its token and a row a series', () => {
    const html = draw(StatusHistoryPanel, panel, result([frame('a', [1, 0]), frame('b', [0, 0])]))
    expect(attr(html, 'data-testid').filter((x) => x === 'history-row')).toHaveLength(2)
    expect(attr(html, 'data-token').sort()).toEqual(['state-crit', 'state-crit', 'state-crit', 'state-ok'])
  })
})

describe('trend', () => {
  it('reads the first series as the axis, ordered by it, and the others as lines along it', () => {
    const x = frame('load', [5, 1, 3], 'X')
    const y = frame('latency', [50, 10, 30], 'Y')
    const { xName, series } = xySeries({ kind: 'trend' }, [x, y])
    expect(xName).toBe('load')
    expect(series[0].points).toEqual([{ x: 1, y: 10 }, { x: 3, y: 30 }, { x: 5, y: 50 }])
  })

  it('takes the series xField names, by name or query letter', () => {
    const a = frame('a', [1, 2], 'A')
    const b = frame('b', [10, 20], 'B')
    expect(xySeries({ kind: 'trend', options: { xField: 'b' } }, [a, b]).series[0].name).toBe('a')
    expect(xySeries({ kind: 'trend', options: { xField: 'B' } }, [a, b]).xName).toBe('b')
  })

  it('goes along time with one series, and draws a line a series with its own series colour', () => {
    expect(xySeries({ kind: 'trend' }, [frame('a', [1, 2])]).byTime).toBe(true)
    const html = draw(TrendPanel, { kind: 'trend' }, result([frame('x', [1, 2, 3]), frame('y', [3, 2, 1], 'B'), frame('z', [1, 1, 1], 'C')]))
    expect(attr(html, 'data-token')).toEqual(['series-2', 'series-3'])
  })

  it('draws no more than 1000 points of a series', () => {
    const long = Array.from({ length: 5000 }, (_, i) => i)
    const times = long.map((i) => FROM / 1000 + i)
    const { series } = xySeries({ kind: 'trend' }, [frame('x', long, 'A', times), frame('y', long, 'B', times)])
    expect(series[0].points.length).toBeLessThanOrEqual(1000)
  })
})

describe('XY chart', () => {
  it('asks for a second series when it has one', () => {
    expect(draw(XYChartPanel, { kind: 'xychart' }, result([frame('a', [1, 2])]))).toContain('xychart-needs-two')
  })

  it('takes the x series from the manual mapping, as Grafana writes it, and pairs by time', () => {
    const cpu = frame('cpu', [1, 2, 3], 'A')
    const rps = frame('rps', [10, null, 30], 'B')
    const { xName, series } = xySeries({ kind: 'xychart', options: { mapping: 'manual', series: [{ x: 'rps' }] } }, [cpu, rps])
    expect(xName).toBe('rps')
    expect(series[0].points).toEqual([{ x: 10, y: 1 }, { x: 30, y: 3 }])
  })

  it('reads the x series of every shape Grafana 13 writes: a matcher by name, by names, a list, and the old plain text (K6)', () => {
    const cpu = frame('cpu', [1, 2, 3], 'A')
    const rps = frame('rps', [10, 20, 30], 'B')
    const frameMatcher = { matcher: { id: 'byIndex', options: 0 } }
    const x = (v: unknown) => xySeries({ kind: 'xychart', options: { mapping: 'manual', series: [{ frame: frameMatcher, x: v, y: { matcher: { id: 'byName', options: 'cpu' } } }] } }, [cpu, rps]).xName
    expect(x({ matcher: { id: 'byName', options: 'rps' } })).toBe('rps')
    expect(x({ matcher: { id: 'byNames', options: { mode: 'include', names: ['rps'] } } })).toBe('rps')
    expect(x({ matcher: { id: 'byNames', options: ['rps'] } })).toBe('rps')
    expect(x('rps')).toBe('rps')
  })

  it('draws points of the size fieldConfig asks for, held between 3 and 16, as a point path of round caps', () => {
    const panel = (size: number): Panel => ({ kind: 'xychart', ext: { 'fieldConfig.defaults.custom': { pointSize: { fixed: size } } } })
    const res = result([frame('a', [1, 2, 3]), frame('b', [3, 2, 1], 'B')])
    expect(draw(XYChartPanel, panel(9), res)).toContain('stroke-width="9"')
    expect(draw(XYChartPanel, panel(99), res)).toContain('stroke-width="16"')
    expect(draw(XYChartPanel, panel(1), res)).toContain('stroke-width="3"')
    expect(draw(XYChartPanel, panel(9), res)).toContain('stroke-linecap="round"')
  })
})

describe('candlestick', () => {
  it('reads series called open, high, low and close as one candle a sample time, volume with them', () => {
    const f = [frame('open', [1, 5]), frame('high', [4, 9], 'B'), frame('low', [0, 4], 'C'), frame('close', [3, 6], 'D'), frame('volume', [100, 200], 'E')]
    const { candles, fromRoles } = candlesOf({ kind: 'candlestick' }, f, FROM, TO)
    expect(fromRoles).toBe(true)
    expect(candles).toEqual([
      { t: FROM / 1000, open: 1, high: 4, low: 0, close: 3, volume: 100 },
      { t: FROM / 1000 + 10, open: 5, high: 9, low: 4, close: 6, volume: 200 },
    ])
  })

  it('reads the series the options name for a role', () => {
    const f = [frame('a', [1]), frame('b', [4], 'B'), frame('c', [0], 'C'), frame('d', [3], 'D')]
    const panel: Panel = { kind: 'candlestick', options: { fields: { open: 'a', high: 'b', low: 'c', close: 'd' } } }
    expect(candlesOf(panel, f, FROM, TO).candles).toEqual([{ t: FROM / 1000, open: 1, high: 4, low: 0, close: 3 }])
    // Grafana's own default names, and the options as the old editor wrote them (no longer read)
    const short = [frame('o', [1]), frame('h', [4], 'B'), frame('l', [0], 'C'), frame('c', [3], 'D')]
    expect(candlesOf({ kind: 'candlestick' }, short, FROM, TO).fromRoles).toBe(true)
    expect(candlesOf({ kind: 'candlestick', options: { open: 'a', high: 'b', low: 'c', close: 'd' } }, f, FROM, TO).fromRoles).toBe(false)
  })

  it('cuts one series into equal spans: the first value opens, the last closes, the largest is the high', () => {
    const values = [2, 8, 1, 5, ...Array.from({ length: 20 }, () => 3)]
    const one = frame('x', values, 'A', values.map((_, i) => FROM / 1000 + i * 4))
    const { candles, fromRoles } = candlesOf({ kind: 'candlestick' }, [one], FROM, FROM + 96_000)
    expect(fromRoles).toBe(false)
    expect(candles).toHaveLength(6)
    expect(candles[0]).toMatchObject({ open: 2, close: 5, high: 8, low: 1 })
    const grouped = foldCandles(candles, 2)
    expect(grouped).toHaveLength(2)
    expect(grouped[0]).toMatchObject({ open: 2, close: 3, high: 8, low: 1 })
  })

  it('does not draw a short series as a row of flat candles: at least four samples to a candle (K5)', () => {
    const values = Array.from({ length: 60 }, (_, i) => 10 + Math.round(5 * Math.sin(i / 2)))
    const { candles } = candlesOf({ kind: 'candlestick' }, [frame('x', values, 'A', values.map((_, i) => FROM / 1000 + i))], FROM, FROM + 60_000)
    expect(candles).toHaveLength(15)
    expect(candles.filter((c) => c.open === c.close && c.high === c.low)).toHaveLength(0)
  })

  it('colours a candle by the panel colours of up, down and flat, and keeps the fill for open against close (G3)', () => {
    const f = [frame('open', [10, 12]), frame('high', [13, 14], 'B'), frame('low', [8, 9], 'C'), frame('close', [9, 11], 'D')]
    const html = draw(CandlestickPanel, { kind: 'candlestick', options: { colorStrategy: 'close-close', colors: { up: 'blue', down: 'purple' } } }, result(f))
    // against its own open the first candle went down (purple) and against the last close the second went up (blue); both closed under where they opened, so both are filled
    expect(attr(html, 'data-hollow')).toEqual(['false', 'false'])
    expect(html).toContain('var(--color-state-info)')
    expect(html).toContain('var(--color-series-2)')
    expect(html).toContain(formatTime(FROM))
  })

  it('folds the candles of named series past the limit as well (G5)', () => {
    const n = 300
    const at = (v: number, id: string) => frame(id, Array.from({ length: n }, () => v), id, Array.from({ length: n }, (_, i) => FROM / 1000 + i))
    const f = [at(1, 'open'), at(2, 'high'), at(0, 'low'), at(1, 'close')]
    expect(candlesOf({ kind: 'candlestick' }, f, FROM, TO).candles.length).toBeLessThanOrEqual(MAX_CANDLES)
  })

  it('draws volume bars when the panel asks for them with the series, and none for candles alone (G5)', () => {
    const f = [frame('open', [1, 5]), frame('high', [4, 9], 'B'), frame('low', [0, 4], 'C'), frame('close', [3, 6], 'D'), frame('volume', [100, 200], 'E')]
    const bars = (options: Record<string, unknown>) => (draw(CandlestickPanel, { kind: 'candlestick', options }, result(f)).match(/fill-opacity="0.35"/g) ?? []).length
    expect(bars({})).toBe(2)
    expect(bars({ mode: 'candles' })).toBe(0)
  })

  it('survives 150,000 values to extent and 200 series of 1,000 points (K7)', () => {
    expect(extentOf(Array.from({ length: 150_000 }, (_, i) => i))).toEqual({ min: 0, max: 149_999 })
    const times = Array.from({ length: 1000 }, (_, i) => FROM / 1000 + i)
    const many = result(Array.from({ length: 200 }, (_, k) => frame(`s${k}`, times.map((_t, i) => i + k), String(k), times)))
    for (const Kind of [TrendPanel, XYChartPanel]) expect(() => draw(Kind, { kind: Kind === TrendPanel ? 'trend' : 'xychart' }, many)).not.toThrow()
    const long = Array.from({ length: 150_000 }, (_, i) => i % 97)
    expect(() => candlesOf({ kind: 'candlestick' }, [frame('x', long, 'A', long.map((_, i) => FROM / 1000 + i / 1500))], FROM, TO)).not.toThrow()
  })

  it('folds past the limit and tells a rise from a fall by the fill, not by a state colour', () => {
    const many = Array.from({ length: 300 }, (_, i) => ({ t: i, open: 1, high: 2, low: 0, close: 1 }))
    expect(foldCandles(many, MAX_CANDLES)).toHaveLength(100)
    const f = [frame('open', [1, 5]), frame('high', [4, 9], 'B'), frame('low', [0, 4], 'C'), frame('close', [3, 4], 'D')]
    const html = draw(CandlestickPanel, { kind: 'candlestick' }, result(f))
    expect(attr(html, 'data-up')).toEqual(['true', 'false'])
    expect(html).toContain('fill="none"')
    expect(html).not.toMatch(/state-(ok|crit|warn)/)
  })

  it('compares a close with the last close when the strategy says so', () => {
    // opens above its close both times (fell inside the candle) but each closes above the one before
    const f = [frame('open', [10, 12]), frame('high', [13, 14], 'B'), frame('low', [8, 9], 'C'), frame('close', [9, 11], 'D')]
    const own = draw(CandlestickPanel, { kind: 'candlestick' }, result(f))
    const last = draw(CandlestickPanel, { kind: 'candlestick', options: { colorStrategy: 'close-close' } }, result(f))
    expect(attr(own, 'data-up')).toEqual(['false', 'false'])
    expect(attr(last, 'data-up')).toEqual(['false', 'true'])
  })

  it('draws bars when asked to', () => {
    const f = [frame('open', [1]), frame('high', [4], 'B'), frame('low', [0], 'C'), frame('close', [3], 'D')]
    const html = draw(CandlestickPanel, { kind: 'candlestick', options: { candleStyle: 'ohlcbars' } }, result(f))
    expect(html).not.toContain('<rect')
    expect(html).toContain('<path')
  })
})

describe('suggestions', () => {
  const shape = (...series: (number | null)[][]) => shapeOfFrames(series.map((values) => ({ values })))
  const kinds = (s: ReturnType<typeof shape>) => suggestKinds(s).map((k) => k.kind)
  const run = (n: number, f: (i: number) => number) => Array.from({ length: n }, (_, i) => f(i))

  it('puts the stretches of a state first for 0 and 1 over time, with a cell row for several series', () => {
    expect(kinds(shape(run(10, (i) => i % 2)))[0]).toBe('state-timeline')
    expect(kinds(shape(run(10, (i) => i % 2), run(10, () => 1))).slice(0, 2)).toEqual(['state-timeline', 'status-history'])
  })

  it('adds a measure against another for two series with enough points, and candles for a long one', () => {
    expect(kinds(shape(run(10, (i) => i), run(10, (i) => i * 2 + 0.5)))).toEqual(['timeseries', 'bargauge', 'table', 'xychart', 'trend'])
    expect(kinds(shape(run(30, (i) => i + 0.5)))).toContain('candlestick')
  })

  it('leaves an instant answer and a short one as they were', () => {
    expect(kinds(shape([0.5]))).not.toContain('state-timeline')
    expect(kinds(shape([1, 2, 3], [2, 3, 4]))).toEqual(['timeseries', 'bargauge', 'table'])
  })
})

describe('the chosen options', () => {
  it('writes each option under the name Grafana gives it and reads it back', () => {
    const by = (kind: string, id: string) => KIND_OPTIONS[kind].find((s) => s.id === id) as Extract<(typeof KIND_OPTIONS)[string][number], { type: 'choice' }>
    const set = by('state-timeline', 'rowHeight').set({}, '0.5')
    expect(set).toEqual({ rowHeight: 0.5 })
    expect(by('state-timeline', 'rowHeight').get(set)).toBe('0.5')
    expect(by('candlestick', 'mode').set({}, 'candles')).toEqual({ mode: 'candles' })
  })

  it('writes an XY chart x series as the manual mapping and takes it away again', () => {
    const x = KIND_OPTIONS.xychart[0] as Extract<(typeof KIND_OPTIONS)[string][number], { type: 'series' }>
    const on = x.set({}, 'rps')
    // the frame and y matchers Grafana needs to keep the series are written with it (K11), and go with it when x is blanked
    expect(on).toEqual({
      mapping: 'manual',
      series: [{ frame: { matcher: { id: 'byIndex', options: 0 } }, x: { matcher: { id: 'byName', options: 'rps' } }, y: { matcher: { id: 'byType', options: 'number' } } }],
    })
    expect(x.get(on)).toBe('rps')
    expect(x.set(on, '')).toEqual({})
  })

  it('shows an x series of Grafana 13 chosen, and keeps its frame and y matchers when another is picked (K6)', () => {
    const x = KIND_OPTIONS.xychart[0] as Extract<(typeof KIND_OPTIONS)[string][number], { type: 'series' }>
    const frameMatcher = { matcher: { id: 'byIndex', options: 0 } }
    const y = { matcher: { id: 'byName', options: 'cpu' } }
    const saved = { mapping: 'manual', series: [{ frame: frameMatcher, x: { matcher: { id: 'byName', options: 'rps' } }, y }] }
    expect(x.get(saved)).toBe('rps')
    expect(x.set(saved, 'load')).toEqual({ mapping: 'manual', series: [{ frame: frameMatcher, x: { matcher: { id: 'byName', options: 'load' } }, y }] })
  })

  it('writes a candlestick role under options.fields, as Grafana does, and takes it away with the empty map (K4)', () => {
    const close = KIND_OPTIONS.candlestick.find((s) => s.id === 'close') as Extract<(typeof KIND_OPTIONS)[string][number], { type: 'series' }>
    const on = close.set({ mode: 'candles' }, 'last')
    expect(on).toEqual({ mode: 'candles', fields: { close: 'last' } })
    expect(close.get(on)).toBe('last')
    expect(close.set(on, '')).toEqual({ mode: 'candles' })
  })

  it('takes a blank series pick out of the options and keeps what else is there', () => {
    const open = KIND_OPTIONS.candlestick.find((s) => s.id === 'open') as Extract<(typeof KIND_OPTIONS)[string][number], { type: 'series' }>
    expect(open.set({ mode: 'candles', fields: { open: 'a' } }, '')).toEqual({ mode: 'candles' })
  })

  it('reads the options text as an object, and says null for text that is not one', () => {
    expect(readOptions('')).toEqual({})
    expect(readOptions('{"a":1}')).toEqual({ a: 1 })
    expect(readOptions('[1]')).toBeNull()
    expect(readOptions('{oops')).toBeNull()
    expect(writeOptions({})).toBe('')
  })
})
