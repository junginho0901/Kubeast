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
import GaugePanel from './GaugePanel'
import BarGaugePanel from './BarGaugePanel'
import BarChartPanel from './BarChartPanel'
import StateTimelinePanel from './StateTimelinePanel'
import StatusHistoryPanel from './StatusHistoryPanel'
import HeatmapPanel from './HeatmapPanel'
import TrendPanel from './TrendPanel'
import XYChartPanel from './XYChartPanel'
import { heatmapGrid } from './distribution'
import { stateCells, stateRows } from './states'

// The value menu (a button over a tile or a bar, a ⋯ at the end of a row or a legend entry, a click on a state block) on
// the gauge, bar gauge, bar chart, state timeline, status history and heatmap panels: drawn only where the dashboard gave
// the panel its environment and only for a value that has something to list.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})
const qc = new QueryClient()
const draw = (Kind: ComponentType<PanelProps>, panel: Panel, res: object, extra: Partial<PanelProps> = {}) =>
  renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(Kind, { panel, title: 'x', result: { frames: [], moreSeries: 0, logs: [], logsTruncated: false, ...res } as never, fromMs: 0, toMs: 4000, ...extra })))))
const count = (html: string, part: string) => html.split(part).length - 1
const frame = (name: string, labels: Record<string, string>, v: number) => ({ refId: 'A', name, labels, times: [1, 2], values: [v, v] })
const env = () => ({ cluster: 'c1', rowEnv: { write: (s: string) => s, choose: () => {}, current: () => [], variableNames: [] } })
const link = { title: 'open ${__field.labels.pod}', url: 'https://example.com/p?x=${__field.labels.pod}' }
const q = [{ refId: 'A', store: 'prometheus' as const, expr: 'up' }]
const frames = [frame('a', { pod: 'a' }, 1), frame('b', { pod: 'b' }, 2)]

describe.each([
  ['gauge', GaugePanel, 'stat-tile-menu', 2],
  ['bargauge', BarGaugePanel, 'stat-tile-menu', 2],
  ['barchart', BarChartPanel, 'stat-tile-menu', 2],
] as const)('a %s panel with data links', (kind, Kind, id, tiles) => {
  const linked: Panel = { kind, queries: q, fieldDefaults: { links: [link] } }

  it('puts one button over each value, going straight to the one link', () => {
    const html = draw(Kind, linked, { frames }, env())
    expect(count(html, `data-testid="${id}"`)).toBe(tiles)
    expect(html).not.toContain('aria-haspopup')
    expect(html).toMatch(/aria-label="[^"]*: links"/)
  })

  it('opens a menu where the value has more than one item', () => {
    const two: Panel = { ...linked, fieldDefaults: { links: [link, { title: 'second', url: 'https://example.com/q' }] } }
    expect(count(draw(Kind, two, { frames }, env()), 'aria-haspopup="menu"')).toBe(tiles)
  })

  it('draws no button in a preview or for a value with nothing to list', () => {
    expect(count(draw(Kind, linked, { frames }), id)).toBe(0)
    expect(count(draw(Kind, { ...linked, fieldDefaults: {} }, { frames }, env()), id)).toBe(0)
  })
})

describe('a bar chart with the moments on x', () => {
  const linked: Panel = { kind: 'barchart', queries: q, options: { xField: 'time' }, fieldDefaults: { links: [link] } }

  it('gives each of several series a ⋯ in the legend in the environment only, and each bar a click, not a button', () => {
    const html = draw(BarChartPanel, linked, { frames }, env())
    expect(count(html, 'data-testid="barchart-row-menu"')).toBe(2)
    expect(count(html, 'data-testid="stat-tile-menu"')).toBe(0)
    expect(count(html, 'data-menu="bar"')).toBe(4)
    const bare = draw(BarChartPanel, linked, { frames })
    expect(count(bare, 'barchart-row-menu')).toBe(0)
    expect(count(bare, 'data-menu')).toBe(0)
    expect(bare).toContain('aria-hidden="true"')
    expect(html).toContain('aria-hidden="true"')
  })

  it('keeps a button on each bar of one series', () => {
    const html = draw(BarChartPanel, linked, { frames: [frames[0]] }, env())
    expect(count(html, 'data-testid="stat-tile-menu"')).toBe(2)
    expect(count(html, 'data-menu="bar"')).toBe(0)
  })

  it('keeps a bar of no length at no length and gives only its button room to take the focus', () => {
    const zero: Panel = { kind: 'barchart', queries: q, fieldDefaults: { links: [link] } }
    const html = draw(BarChartPanel, zero, { frames: [frame('z', { pod: 'z' }, 0)] }, env())
    expect(html).not.toMatch(/min-(height|width)/)
    expect(html).toMatch(/data-testid="stat-tile-menu"[^>]*style="(top:-8px|right:-8px)"|style="(top:-8px|right:-8px)"[^>]*data-testid="stat-tile-menu"/)
  })

  it('leaves the legend of the series of a query without a ⋯, since it names no one series', () => {
    const two = [{ ...frame('a', { pod: 'a' }, 1), refId: 'A' }, { ...frame('b', { pod: 'b' }, 2), refId: 'B' }]
    const html = draw(BarChartPanel, { ...linked, options: {} }, { frames: two }, env())
    expect(count(html, 'barchart-row-menu')).toBe(0)
    expect(count(html, 'data-testid="stat-tile-menu"')).toBe(2)
  })
})

describe('a state timeline and a status history with data links', () => {
  it('gives each row a ⋯ and each state block a click, in the environment only', () => {
    const linked: Panel = { kind: 'state-timeline', queries: q, fieldDefaults: { links: [link] } }
    const html = draw(StateTimelinePanel, linked, { frames }, env())
    expect(count(html, 'data-testid="state-row-menu"')).toBe(2)
    expect(count(html, 'data-menu="span"')).toBeGreaterThan(0)
    const bare = draw(StateTimelinePanel, linked, { frames })
    expect(count(bare, 'state-row-menu')).toBe(0)
    expect(count(bare, 'data-menu')).toBe(0)
    expect(count(draw(StateTimelinePanel, { ...linked, fieldDefaults: {} }, { frames }, env()), 'state-row-menu')).toBe(0)
  })

  it('does the same for a status history\'s rows and cells', () => {
    const linked: Panel = { kind: 'status-history', queries: q, fieldDefaults: { links: [link] } }
    const html = draw(StatusHistoryPanel, linked, { frames }, env())
    expect(count(html, 'data-testid="history-row-menu"')).toBe(2)
    expect(count(html, 'data-menu="cell"')).toBeGreaterThan(0)
    const bare = draw(StatusHistoryPanel, linked, { frames })
    expect(count(bare, 'history-row-menu')).toBe(0)
    expect(count(bare, 'data-menu')).toBe(0)
    expect(count(draw(StatusHistoryPanel, { ...linked, fieldDefaults: {} }, { frames }, env()), 'history-row-menu')).toBe(0)
  })

  it('carries the labels of each series into its row', () => {
    expect(stateRows({ kind: 'state-timeline' }, frames, 0, 4000, true).rows.map((r) => r.labels)).toEqual([{ pod: 'a' }, { pod: 'b' }])
    expect(stateCells({ kind: 'status-history' }, frames[1], 1, 0, 4000, new Map(), 4).labels).toEqual({ pod: 'b' })
  })
})

describe('a heatmap', () => {
  const upper = (le: string, v: number, pod = 'a') => ({ refId: 'A', name: le, labels: { le, pod }, times: [1, 2], values: [v, v * 2] })

  it('names the series of a row of its own and of a bucket, and none of rows that join series or count values', () => {
    const own = heatmapGrid({ kind: 'heatmap' }, [frame('a', { pod: 'a' }, 1), frame('b', { pod: 'b' }, 2)])
    expect(own.rows.map((r) => r.labels)).toEqual([{ pod: 'a' }, { pod: 'b' }])
    const buckets = heatmapGrid({ kind: 'heatmap' }, [upper('0.1', 1), upper('1', 3), upper('+Inf', 4)])
    expect(buckets.rows.every((r) => r.labels?.pod === 'a')).toBe(true)
    const counted = heatmapGrid({ kind: 'heatmap', options: { calculate: true } }, [frame('a', { pod: 'a' }, 1)])
    expect(counted.rows.every((r) => r.labels === undefined)).toBe(true)
    const many = Array.from({ length: 90 }, (_, i) => frame(`s${i}`, { pod: `p${i}` }, i + 1))
    const folded = heatmapGrid({ kind: 'heatmap' }, many)
    expect(folded.folded).toBe(true)
    expect(folded.rows.every((r) => r.labels === undefined)).toBe(true)
  })

  it('names no series for a bucket row that joins several, and the series for one that does not', () => {
    const bucket = (i: number, pod: string) => ({ refId: 'A', name: `b${i}`, labels: { le: String(i + 1), pod }, times: [1, 2], values: [i + 1, i + 2] })
    const row = (pod: string) => Array.from({ length: 30 }, (_, i) => bucket(i, pod))
    const joined = heatmapGrid({ kind: 'heatmap' }, [...row('a'), ...row('b'), ...row('c')])
    expect(joined.fromLe).toBe(true)
    // the three pods' buckets of one bound are added into one row
    expect(joined.rows).toHaveLength(30)
    expect(joined.rows.every((r) => r.labels === undefined)).toBe(true)
    const one = heatmapGrid({ kind: 'heatmap' }, row('a'))
    expect(one.folded).toBe(false)
    expect(one.rows.every((r) => r.labels?.pod === 'a')).toBe(true)
    const many = heatmapGrid({ kind: 'heatmap' }, Array.from({ length: 45 }, (_, i) => bucket(i, 'a')))
    expect(many.folded).toBe(true)
    expect(many.rows.length).toBeLessThan(45)
    expect(many.rows.every((r) => r.labels?.pod === 'a')).toBe(true)
  })

  it('still draws its cells, its summary and no menu until a cell is clicked', () => {
    const panel: Panel = { kind: 'heatmap', queries: q, fieldDefaults: { links: [link] } }
    const html = draw(HeatmapPanel, panel, { frames }, env())
    expect(count(html, 'data-testid="heatmap-cell"')).toBeGreaterThan(0)
    expect(count(html, 'data-testid="heatmap-summary"')).toBe(1)
    expect(count(html, 'heatmap-cell-menu')).toBe(0)
  })
})

describe.each([
  ['trend', TrendPanel],
  ['xychart', XYChartPanel],
] as const)('a %s panel with data links', (kind, Kind) => {
  const linked: Panel = { kind, queries: q, fieldDefaults: { links: [link] } }
  // the first series is the x axis, so three frames draw two series and two frames one
  const three = [frame('x', { pod: 'x' }, 1), frame('a', { pod: 'a' }, 2), frame('b', { pod: 'b' }, 3)]
  const two = three.slice(0, 2)

  it('gives each legend entry a ⋯, in the environment only', () => {
    const html = draw(Kind, linked, { frames: three }, env())
    expect(count(html, 'data-testid="xy-row-menu"')).toBe(2)
    expect(count(html, 'data-menu="plot"')).toBe(0)
    expect(count(draw(Kind, linked, { frames: three }), 'xy-row-menu')).toBe(0)
  })

  it('makes the plot of one series a click, where there is no legend', () => {
    const html = draw(Kind, linked, { frames: two }, env())
    expect(count(html, 'data-menu="plot"')).toBe(1)
    // and the one entry's ⋯, so the keyboard reaches it too
    expect(count(html, 'data-testid="xy-row-menu"')).toBe(1)
    expect(count(draw(Kind, linked, { frames: two }), 'data-menu')).toBe(0)
  })

  it('draws nothing for a series with no link', () => {
    const bare = { ...linked, fieldDefaults: {} }
    expect(count(draw(Kind, bare, { frames: three }, env()), 'xy-row-menu')).toBe(0)
    expect(count(draw(Kind, bare, { frames: two }, env()), 'xy-row-menu')).toBe(0)
    expect(count(draw(Kind, bare, { frames: two }, env()), 'data-menu')).toBe(0)
  })
})
