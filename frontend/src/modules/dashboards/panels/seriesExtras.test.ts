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
import StatPanel from './StatPanel'
import TimeseriesPanel from './TimeseriesPanel'
import PieChartPanel from './PieChartPanel'
import BarChartPanel from './BarChartPanel'

// Data links on a stat and a time series panel, and a click that sets a variable on a pie slice and a bar: each is drawn
// only where the dashboard gave the panel its environment, and a click only where it gave it `choose`.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})
const qc = new QueryClient()
const draw = (Kind: ComponentType<PanelProps>, panel: Panel, res: object, extra: Partial<PanelProps> = {}) =>
  renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(Kind, { panel, title: 'x', result: { frames: [], moreSeries: 0, logs: [], logsTruncated: false, ...res } as never, fromMs: 0, toMs: 4000, ...extra })))))
const count = (html: string, part: string) => html.split(part).length - 1
const all = (html: string, re: RegExp) => [...html.matchAll(re)].map((m) => m[1])
const frame = (name: string, labels: Record<string, string>, v: number) => ({ refId: 'A', name, labels, times: [1, 2], values: [v, v] })
const env = (over: object = {}) => ({ cluster: 'c1', rowEnv: { write: (s: string) => s, choose: () => {}, current: () => ['b'], variableNames: ['pick'], ...over } })
const link = { title: 'open ${__field.labels.pod}', url: 'https://example.com/p?x=${__field.labels.pod}' }
const q = [{ refId: 'A', store: 'prometheus' as const, expr: 'up' }]

describe('data links on a stat panel', () => {
  const linked: Panel = { kind: 'stat', queries: q, fieldDefaults: { links: [link] } }
  const frames = [frame('a', { pod: 'a' }, 1), frame('b', { pod: 'b' }, 2)]

  it('makes each tile with links one button over the tile, and draws no chip or link line in it', () => {
    const html = draw(StatPanel, linked, { frames }, env())
    expect(count(html, 'data-testid="stat-tile-menu"')).toBe(2)
    expect(count(html, 'table-row-extras')).toBe(0)
    expect(html).toMatch(/aria-label="a [^"]*: links"/)
    // one item: the tile goes there at once, so it is no menu button
    expect(html).not.toContain('aria-haspopup')
    expect(html).not.toContain('example.com')
  })

  it('is a menu button where the value has more than one item', () => {
    const two: Panel = { ...linked, fieldDefaults: { links: [link, { title: 'second', url: 'https://example.com/q' }] } }
    expect(count(draw(StatPanel, two, { frames }, env()), 'aria-haspopup="menu"')).toBe(2)
  })

  it('draws none in a preview, and none for a panel with no links', () => {
    expect(count(draw(StatPanel, linked, { frames }), 'stat-tile-menu')).toBe(0)
    expect(count(draw(StatPanel, { ...linked, fieldDefaults: {} }, { frames }, env()), 'stat-tile-menu')).toBe(0)
  })
})

describe('data links on a time series panel', () => {
  const linked: Panel = { kind: 'timeseries', queries: q, fieldDefaults: { links: [link] } }
  const frames = [frame('a', { pod: 'a' }, 1), frame('b', { pod: 'b' }, 2)]

  it('gives each legend row a ⋯ menu in the environment only, and lists no link row', () => {
    const html = draw(TimeseriesPanel, linked, { frames }, env())
    expect(count(html, 'data-testid="timeseries-links"')).toBe(0)
    expect(count(html, 'data-testid="table-row-extras"')).toBe(0)
    expect(count(html, 'data-testid="timeseries-row-menu"')).toBe(2)
    expect(count(draw(TimeseriesPanel, linked, { frames }), 'timeseries-row-menu')).toBe(0)
  })
})

describe('links on a pie chart', () => {
  const linked: Panel = { kind: 'piechart', queries: q, fieldDefaults: { links: [link] } }
  const frames = [frame('a', { pod: 'a' }, 10), frame('b', { pod: 'b' }, 20)]

  it('gives each legend row a ⋯ menu and a slice a click, and no chip or link in the row', () => {
    const html = draw(PieChartPanel, linked, { frames }, env())
    expect(count(html, 'data-testid="piechart-row-menu"')).toBe(2)
    expect(count(html, 'data-menu="slice"')).toBe(2)
    expect(count(html, 'table-row-extras')).toBe(0)
    expect(html).not.toContain('border-stroke-neutral-muted')
    expect(count(draw(PieChartPanel, linked, { frames }), 'piechart-row-menu')).toBe(0)
  })

  it('keeps the variable choice on a slice that has one (no menu there)', () => {
    const both: Panel = { ...linked, ext: { 'kubeast.rowSelect': { column: 'pod', variable: 'pick' } } }
    expect(count(draw(PieChartPanel, both, { frames }, env()), 'data-menu="slice"')).toBe(0)
  })
})

describe('a pie slice that sets a variable', () => {
  const picks: Panel = { kind: 'piechart', queries: q, ext: { 'kubeast.rowSelect': { column: 'pod', variable: 'pick' } } }
  const frames = [frame('a', { pod: 'a' }, 10), frame('b', { pod: 'b' }, 20)]

  it('draws the legend names as buttons, the one holding the variable\'s value pressed', () => {
    const html = draw(PieChartPanel, picks, { frames }, env())
    expect(count(html, 'data-testid="piechart-select"')).toBe(2)
    // the two name buttons, and the two colour marks that are buttons too, both shown
    expect(all(html, /aria-pressed="(true|false)"/g).sort()).toEqual(['false', 'true', 'true', 'true'])
    expect(html).toContain('Set pick to a')
  })

  it('reads the series name when the column is name, and nothing when the label is missing', () => {
    const named: Panel = { ...picks, ext: { 'kubeast.rowSelect': { column: 'name', variable: 'pick' } } }
    expect(count(draw(PieChartPanel, named, { frames }, env()), 'piechart-select')).toBe(2)
    const absent: Panel = { ...picks, ext: { 'kubeast.rowSelect': { column: 'nothing', variable: 'pick' } } }
    expect(count(draw(PieChartPanel, absent, { frames }, env()), 'piechart-select')).toBe(0)
  })

  it('draws plain names while the dashboard is edited, for another variable and in a preview', () => {
    expect(count(draw(PieChartPanel, picks, { frames }, env({ choose: undefined })), 'piechart-select')).toBe(0)
    expect(count(draw(PieChartPanel, picks, { frames }, env({ variableNames: ['other'] })), 'piechart-select')).toBe(0)
    expect(count(draw(PieChartPanel, picks, { frames }), 'piechart-select')).toBe(0)
  })
})

describe('a bar that sets a variable', () => {
  const picks: Panel = { kind: 'barchart', queries: q, options: { xField: 'pod' }, ext: { 'kubeast.rowSelect': { column: 'pod', variable: 'pick' } } }
  const frames = [frame('m', { pod: 'a' }, 10), frame('m', { pod: 'b' }, 20)]

  it('draws the category names as buttons when the column is the category\'s own', () => {
    const html = draw(BarChartPanel, picks, { frames }, env())
    expect(count(html, 'data-testid="barchart-select"')).toBe(2)
    // the two category buttons, and the legend's one name and one colour mark (one series), both shown
    expect(all(html, /aria-pressed="(true|false)"/g).sort()).toEqual(['false', 'true', 'true', 'true'])
  })

  it('draws plain names for a column that is not the category, while edited and in a preview', () => {
    const other: Panel = { ...picks, ext: { 'kubeast.rowSelect': { column: 'namespace', variable: 'pick' } } }
    expect(count(draw(BarChartPanel, other, { frames }, env()), 'barchart-select')).toBe(0)
    expect(count(draw(BarChartPanel, picks, { frames }, env({ choose: undefined })), 'barchart-select')).toBe(0)
    expect(count(draw(BarChartPanel, picks, { frames }), 'barchart-select')).toBe(0)
  })
})
