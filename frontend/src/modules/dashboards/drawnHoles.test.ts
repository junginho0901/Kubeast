// What is drawn: the sparklines and the native histogram keep a hole, and the mapping pattern field is described.

import { createElement, type ComponentType } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'
vi.mock('./api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))
import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from './strings'
import type { Panel } from './model'
import type { PanelProps } from './panels/common'
import StatPanel from './panels/StatPanel'
import GaugePanel from './panels/GaugePanel'
import NativeHistogramPanel from './panels/NativeHistogramPanel'
import MappingRowsEditor from './edit/panel/MappingRowsEditor'
const i18n = i18next.createInstance()
beforeAll(async () => { await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } }); addDashboardsStrings(i18n) })
const wrap = (node: unknown) => renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, node as never))))
const draw = (Kind: ComponentType<PanelProps>, panel: unknown, frames: object[]) => wrap(createElement(Kind, { panel, title: 'x', result: { frames, moreSeries: 0, logs: [], logsTruncated: false }, fromMs: 0, toMs: 1 } as never))
const holed = (over = {}) => ({ refId: 'A', name: 'a', labels: {}, times: [0, 60, 600, 660], values: [1, 2, 3, 4], step: 60, ...over })
const q = [{ refId: 'A', store: 'prometheus', expr: 'up' }]
const lines = (html: string) => (html.match(/<polyline/g) ?? []).length
describe('behaviour', () => {
  it('stat sparkline stops at the hole', () => {
    expect(lines(draw(StatPanel, { kind: 'stat', queries: q, options: { graphMode: 'area' } } as unknown as Panel, [holed()]))).toBe(2)
    expect(lines(draw(StatPanel, { kind: 'stat', queries: q, options: { graphMode: 'area' } } as unknown as Panel, [holed({ times: [0, 60, 120, 180] })]))).toBe(1)
  })
  it('gauge sparkline stops at the hole', () => {
    expect(lines(draw(GaugePanel, { kind: 'gauge', queries: q, options: { sparkline: true } } as unknown as Panel, [holed()]))).toBe(2)
  })
  it('native histogram keeps the hole as columns', () => {
    const s = (t: number) => ({ t, count: 1, sum: 1, buckets: [{ rule: 0, lower: 1, upper: 2, count: 1 }] })
    const html = draw(NativeHistogramPanel, { kind: 'nativehistogram', queries: q } as unknown as Panel, [{ refId: 'A', name: 'a', labels: {}, times: [0, 60, 600], values: [null, null, null], step: 60, histograms: [s(0), s(60), s(600)] }])
    const xs = [...html.matchAll(/data-testid="nativehistogram-cell"[^>]* x="([^"]+)"/g)].map((m) => Number(m[1]))
    expect(xs).toHaveLength(3)
    expect(xs[2]).toBeCloseTo((10 * 400) / 11, 3)
  })
  it('native histogram says so where it averages samples into a column', () => {
    const s = (t: number) => ({ t, count: 10, sum: 1, buckets: [{ rule: 0, lower: 1, upper: 2, count: 10 }] })
    const panel = { kind: 'nativehistogram', queries: q } as unknown as Panel
    const series = (n: number) => [{ refId: 'A', name: 'a', labels: {}, times: [], values: [], step: 15, histograms: Array.from({ length: n }, (_, i) => s(i * 15)) }]
    const many = draw(NativeHistogramPanel, panel, series(241))
    expect(many).toContain('data-testid="nativehistogram-joined"')
    // the summary's largest count is a sample's, not a column's total
    expect(many).toContain('the largest count in a cell is 10.')
    expect(draw(NativeHistogramPanel, panel, series(100))).not.toContain('data-testid="nativehistogram-joined"')
  })
  it('the pattern field is described by the hint, a value field is not', () => {
    const row = (kind: string) => wrap(createElement(MappingRowsEditor, { rows: [{ kind, from: 'a', to: '', text: '', color: '' }], onChange: () => {}, prefix: 'p' } as never))
    const html = row('regex')
    const id = /<p id="([^"]+)"[^>]*>Matches the whole value/.exec(html)?.[1]
    expect(id).toBeTruthy()
    expect(html).toMatch(new RegExp(`aria-describedby="[^"]*${id}[^"]*"[^>]*data-testid="p-mapping-from"|data-testid="p-mapping-from"[^>]*aria-describedby="[^"]*${id}`))
    expect(row('value')).not.toContain('Matches the whole value')
  })
})
