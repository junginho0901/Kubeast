import { createElement, type ComponentType } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'
import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('../api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import type { Panel } from '../model'
import type { PanelProps } from './common'
import BarChartPanel from './BarChartPanel'
import HeatmapPanel from './HeatmapPanel'
import StateTimelinePanel from './StateTimelinePanel'
import StatusHistoryPanel from './StatusHistoryPanel'
import { axisChars, labelPx, labelStride, rowMinPx, shortTimeLabels } from './axisFit'

// The axis text of the heatmap, the bar chart's moments and the rows of the state timeline and status history: the numbers
// they are sized by (pure), and what the panels draw from them.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})
const draw = (Kind: ComponentType<PanelProps>, panel: Panel, frames: object[]) =>
  renderToStaticMarkup(createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(Kind, { panel, title: 'x', result: { frames, moreSeries: 0, logs: [], logsTruncated: false } as never, fromMs: 1_700_000_000_000, toMs: 1_700_000_060_000 }))))
const frame = (name: string, v: number, refId = 'A') => ({ refId, name, labels: { pod: name }, times: [1_700_000_000, 1_700_000_030, 1_700_000_060], values: [v, v, v] })
const q = [{ refId: 'A', store: 'prometheus' as const, expr: 'up' }]

describe('axis sizes', () => {
  it('holds a row-name column between its least and most characters', () => {
    expect(axisChars([])).toBe(2)
    expect(axisChars(['a', 'abcd'])).toBe(4)
    expect(axisChars(['kube-apiserver-kubeast-v090-control-plane'])).toBe(18)
    expect(axisChars(['x'.repeat(40)], 2, 10)).toBe(10)
  })

  it('strides the labels so each fits its slot', () => {
    expect(labelStride(labelPx('12:21:30'), 26)).toBe(3)
    expect(labelStride(labelPx('12:21:30'), 80)).toBe(1)
    expect(labelStride(labelPx('12:21:30'), 0)).toBe(1)
    expect(labelStride(0, 26)).toBe(1)
  })

  it('writes moments without what they share', () => {
    expect(shortTimeLabels(['2026-12-14 12:21:30', '2026-12-14 12:23:30'])).toEqual(['12:21:30', '12:23:30'])
    expect(shortTimeLabels(['2026-12-14 23:59:30', '2026-12-15 00:01:30'])).toEqual(['12-14 23:59', '12-15 00:01'])
    expect(shortTimeLabels(['a', 'b'])).toEqual(['a', 'b'])
    expect(shortTimeLabels([])).toEqual([])
  })

  it('gives a rows list the height its rows fit in, never under 14 nor over 20 px', () => {
    expect(rowMinPx(undefined, 9)).toBe(20)
    expect(rowMinPx(0, 9)).toBe(20)
    expect(rowMinPx(170, 9)).toBe(16)
    expect(rowMinPx(198, 9)).toBe(18)
    expect(rowMinPx(100, 9)).toBe(16)
    expect(rowMinPx(400, 3)).toBe(20)
  })
})

describe('the heatmap row names', () => {
  const names = ['kube-apiserver-kubeast-v090-control-plane', 'kube-controller-manager-kubeast-v090-control-plane', 'etcd']
  let html = ''
  beforeAll(() => { html = draw(HeatmapPanel, { kind: 'heatmap', queries: q, options: { calculate: false } }, names.map((n, i) => frame(n, i + 1))) })

  it('gives the name column the width of the names, not the least', () => {
    expect(html).toMatch(/style="grid-template-columns:min\(18ch, 40%\) 1fr"[^>]*data-testid="heatmap-body"/)
  })

  it('keeps each name whole in its title and cuts it at the end', () => {
    for (const n of names) expect(html).toContain(`title="${n}"`)
    expect(html).not.toMatch(/class="[^"]*min-w-8[^"]*"[^>]*data-testid="heatmap-ticks"/)
  })
})

describe('the bar chart with moments on x', () => {
  it('writes a moment without the date it shares, the whole moment in its title', () => {
    const html = draw(BarChartPanel, { kind: 'barchart', queries: q, options: { xField: 'time' } }, [frame('a', 1), frame('b', 2)])
    expect(html).toMatch(/aria-hidden="true"[^>]*>\d\d:\d\d:\d\d</)
    expect(html).not.toMatch(/aria-hidden="true"[^>]*>\d{4}-\d\d-\d\d \d\d:\d\d:\d\d</)
    expect(html).toMatch(/title="\d{4}-\d\d-\d\d \d\d:\d\d:\d\d"/)
  })

  it('keeps the whole moment as text for a screen reader on every bar, with one series or several, in both directions', () => {
    for (const orientation of ['vertical', 'horizontal']) {
      for (const frames of [[frame('a', 1)], [frame('a', 1), frame('b', 2)]]) {
        const html = draw(BarChartPanel, { kind: 'barchart', queries: q, options: { xField: 'time', orientation } }, frames)
        expect(html).toMatch(/class="sr-only">\d{4}-\d\d-\d\d \d\d:\d\d:\d\d</)
        expect(html).toMatch(/aria-hidden="true"[^>]*>\d\d:\d\d:\d\d</)
      }
    }
  })
})

describe.each([
  ['state timeline', StateTimelinePanel, { kind: 'state-timeline' as const, queries: q }, 'state-row'],
  ['status history', StatusHistoryPanel, { kind: 'status-history' as const, queries: q }, 'history-row'],
] as const)('the %s rows', (_, Kind, panel, row) => {
  it('take their least height from the room, 20 px while it is not known', () => {
    const html = draw(Kind, panel, [frame('a', 1), frame('b', 0)])
    expect(html.split(`data-testid="${row}"`).length - 1).toBe(2)
    expect(html).toMatch(new RegExp(`style="min-height:20px"[^>]*data-testid="${row}"|data-testid="${row}"[^>]*style="min-height:20px"`))
  })
})
