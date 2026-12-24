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
import XYChartPanel from './XYChartPanel'
import StateTimelinePanel from './StateTimelinePanel'
import StatusHistoryPanel from './StatusHistoryPanel'
import { xyLookFor } from './xy'
import { connectLimit, stateRows } from './states'

// The XY chart's point shape, outline, fill, line and Hide in area, and the state timeline's Connect null values and
// annotation lines: each read from the panel JSON as Grafana writes it, the series' own overrides on top.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})
const qc = new QueryClient()
const draw = (Kind: ComponentType<PanelProps>, panel: Panel, frames: object[], extra: Partial<PanelProps> = {}) =>
  renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(Kind, { panel, title: 'x', result: { frames, moreSeries: 0, logs: [], logsTruncated: false } as never, fromMs: 0, toMs: 40_000, ...extra })))))
const count = (html: string, part: string) => html.split(part).length - 1
const q = [{ refId: 'A', store: 'prometheus' as const, expr: 'up' }]
const f = (name: string, values: (number | null)[], times = [0, 10, 20]) => ({ refId: 'A', name, labels: {}, times, values })
const xy = (custom: object, extra: Partial<Panel> = {}): Panel => ({ kind: 'xychart', queries: q, ext: { 'fieldConfig.defaults.custom': custom }, ...extra })
const frames = [f('x', [1, 2, 3]), f('y', [3, 1, 2]), f('z', [2, 3, 1])]

describe('XY chart draw options', () => {
  it('draws circles as before and squares for pointShape square', () => {
    expect(draw(XYChartPanel, xy({}), frames)).toContain('stroke-linecap="round"')
    const html = draw(XYChartPanel, xy({ pointShape: 'square' }), frames)
    expect(html).toContain('stroke-linecap="square"')
    expect(html).toContain('data-shape="square"')
  })

  it('draws an outline ring around each point for pointStrokeWidth and none without it', () => {
    expect(draw(XYChartPanel, xy({}), frames)).not.toContain('xy-ring')
    expect(count(draw(XYChartPanel, xy({ pointStrokeWidth: 2 }), frames), 'data-testid="xy-ring"')).toBe(2)
  })

  it('fills the points to the share fillOpacity says', () => {
    expect(draw(XYChartPanel, xy({ fillOpacity: 30 }), frames)).toContain('stroke-opacity="0.3"')
  })

  it('draws the line at lineWidth in the lineStyle dash', () => {
    const html = draw(XYChartPanel, xy({ show: 'lines', lineWidth: 3, lineStyle: { fill: 'dash' } }), frames)
    expect(html).toContain('stroke-dasharray="10 10"')
    expect(html).toContain('stroke-width="3"')
    expect(draw(XYChartPanel, xy({ show: 'lines' }), frames)).not.toContain('stroke-dasharray')
  })

  it('takes the dash an override or the line style lists', () => {
    expect(draw(XYChartPanel, xy({ show: 'lines', lineStyle: { fill: 'dash', dash: [4, 2] } }), frames)).toContain('stroke-dasharray="4 2"')
  })

  it('does not draw a series hidden in the viz, and draws the others', () => {
    const panel = xy({}, { overrides: [{ matcher: { kind: 'byName', value: 'y' }, set: { 'custom.hideFrom': { viz: true } } }] })
    expect(count(draw(XYChartPanel, panel, frames), 'data-testid="xy-dots"')).toBe(1)
    expect(count(draw(XYChartPanel, xy({}), frames), 'data-testid="xy-dots"')).toBe(2)
  })

  it('reads a series own override over the panel default', () => {
    const panel = xy({ pointShape: 'circle' }, { overrides: [{ matcher: { kind: 'byName', value: 'z' }, set: { 'custom.pointShape': 'square', 'custom.hideFrom': { tooltip: true } } }] })
    const [fy, fz] = [frames[1], frames[2]].map((fr) => xyLookFor(panel, fr as never))
    expect([fy.shape, fz.shape]).toEqual(['circle', 'square'])
    expect([fy.hideTooltip, fz.hideTooltip]).toEqual([false, true])
  })
})

describe('Connect null values of a state timeline', () => {
  const state = (custom: object): Panel => ({ kind: 'state-timeline', queries: q, ext: { 'fieldConfig.defaults.custom': custom } })
  const spans = (custom: object, fr: object) => stateRows(state(custom), [fr as never], 0, 60_000, true).rows[0].spans

  it('says what limit a spanNulls value stands for', () => {
    expect([connectLimit(true), connectLimit(false), connectLimit(20_000), connectLimit(undefined)]).toEqual([Infinity, 0, 20, 0])
  })

  it('leaves a null sample as a gap in the row by default', () => {
    const s = spans({}, f('a', [1, null, 1]))
    expect(s.map((x) => !!x.token)).toEqual([true, false, true])
  })

  it('holds the state across a null sample when nulls are connected', () => {
    const s = spans({ spanNulls: true }, f('a', [1, null, 1]))
    expect(s.filter((x) => x.token)).toHaveLength(1)
    expect(s.every((x) => x.token)).toBe(true)
  })

  it('holds the state across a stretch with no samples when nulls are connected, and leaves it a gap otherwise', () => {
    const fr = f('a', [1, 1, 1], [0, 10, 50])
    // by default the state ends one step after its last sample, so the 40 s with no samples is a stretch with no span at all
    expect(spans({}, fr)).toHaveLength(2)
    expect(spans({ spanNulls: true }, fr)).toHaveLength(1)
  })

  it('judges a run of null samples by the whole gap, not by each sample of it', () => {
    const fr = f('a', [1, null, null, 1], [0, 10, 20, 30])
    // each null sample is 10 s, the gap between the values 30 s: 25 s does not hold it, 30 s does
    expect(spans({ spanNulls: 25_000 }, fr).map((x) => !!x.token)).toEqual([true, false, true])
    expect(spans({ spanNulls: 30_000 }, fr)).toHaveLength(1)
  })

  it('leaves nulls after the last value a gap, with nothing to connect them to', () => {
    expect(spans({ spanNulls: true }, f('a', [1, null, null], [0, 10, 20])).map((x) => !!x.token)).toEqual([true, false])
  })

  it('connects only gaps no longer than a number of milliseconds', () => {
    const fr = f('a', [1, 1, 1], [0, 10, 50])
    // the stretch with no samples is 40 s: 20 s does not hold it, 60 s does
    expect(spans({ spanNulls: 20_000 }, fr)).toHaveLength(2)
    expect(spans({ spanNulls: 60_000 }, fr)).toHaveLength(1)
  })
})

describe('annotation lines on the state panels', () => {
  const marks = [{ t: 10, kind: 'warning' as const, text: 'Warning Pod a' }, { t: 100, kind: 'rollout' as const, text: 'outside the range' }]
  const fr = [f('a', [1, 1, 2, 2], [0, 10, 20, 30])]

  it('draws a line at each mark inside the range of a state timeline and a status history', () => {
    for (const [Kind, kind] of [[StateTimelinePanel, 'state-timeline'], [StatusHistoryPanel, 'status-history']] as const) {
      const html = draw(Kind, { kind, queries: q }, fr, { annotations: marks })
      expect(count(html, 'data-testid="state-annotation"'), kind).toBe(1)
      expect(html).toContain('left:25%')
      expect(html).toContain('data-kind="warning"')
    }
  })

  it('draws none for a dashboard that asked for none', () => {
    expect(draw(StateTimelinePanel, { kind: 'state-timeline', queries: q }, fr)).not.toContain('state-annotation')
  })
})
