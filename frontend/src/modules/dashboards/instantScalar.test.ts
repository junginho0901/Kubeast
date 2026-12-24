import { createElement, type ComponentType } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { client } from '@/services/api/client'
import { panelRequests, runRequest, type PanelContext, type RequestResult } from './queries'
import { panelState } from './panelState'
import type { PanelProps, PanelResult } from './panels/common'
import StatPanel from './panels/StatPanel'
import GaugePanel from './panels/GaugePanel'
import TablePanel from './panels/TablePanel'
import { tableOf } from './panels/table'
import type { Panel } from './model'
import { addDashboardsStrings } from './strings'

// An instant panel whose expression is a scalar (scalar(…), time(), a number) or a string, read at the end of its
// range: the routes answer a scalar as one series of no labels with its value, and a string as one series of no labels
// whose value is null and whose text is the string's (k8s-service's instantItems). A stat, a gauge and a table panel
// draw the scalar's value; a stat and a table write the string's text where a value goes. The answers come through the
// API client from a fake gateway.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const adapter = client.defaults.adapter
afterEach(() => {
  client.defaults.adapter = adapter
})

type Sent = { url: string; params: Record<string, unknown> }
function answering(answer: unknown): Sent[] {
  const sent: Sent[] = []
  client.defaults.adapter = async (config) => {
    sent.push({ url: String(config.url), params: { ...(config.params as Record<string, unknown>) } })
    return { data: answer, status: 200, statusText: 'OK', headers: {}, config }
  }
  return sent
}

const FROM = Date.UTC(2026, 11, 4, 0, 0, 0)
const TO = FROM + 3_600_000
const END = TO / 1000
const ctx: PanelContext = { cluster: 'kind-a', fromMs: FROM, toMs: TO, widthPx: 600, scope: { variables: [], fromMs: FROM, toMs: TO }, utcOffsetSec: 0, dashboard: 'd-7f3a' }
const panelOf = (kind: string, expr: string): Panel => ({ kind, title: 'Up', queries: [{ refId: 'A', expr, instant: true }] })

const asDrawn = (r: RequestResult): PanelResult => ({ frames: r.frames, moreSeries: r.moreSeries, logs: [], logsTruncated: false })
function draw(Kind: ComponentType<PanelProps>, panel: Panel, result: PanelResult): string {
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(Kind, { panel, title: 'Up', result, fromMs: FROM, toMs: TO })))
}
const shownState = (result: PanelResult) => panelState({ result, loading: false, refreshing: false, unavailable: false })

describe('an instant panel of a scalar expression', () => {
  it('reads it at the end of the range and draws its value in a stat, a gauge and a table panel', async () => {
    for (const kind of ['stat', 'gauge', 'table']) {
      const panel = panelOf(kind, 'scalar(sum(up))')
      const sent = answering({ available: true, results: [{ metric: {}, value: 42 }] })
      const read = await runRequest(panelRequests(panel, ctx)[0])
      expect(sent.map((s) => [s.url, s.params.query, s.params.time])).toEqual([['/obs/prometheus/query', 'scalar(sum(up))', END]])
      expect(read.frames).toEqual([{ refId: 'A', name: 'scalar(sum(up))', labels: {}, times: [END], values: [42], number: true }])
      const result = asDrawn(read)
      expect(shownState(result), kind).toBe('shown')
      if (kind === 'stat') {
        const html = draw(StatPanel, panel, result)
        expect(html).toContain('data-testid="stat-value"')
        expect(html).toContain('title="42">42</span>')
      } else if (kind === 'gauge') {
        const html = draw(GaugePanel, panel, result)
        expect(html).toContain('data-testid="gauge-arc"')
        expect(html).toContain('data-testid="gauge-text">42</text>')
      } else {
        const table = tableOf(panel, result.frames)
        expect(table.rows.map((row) => [row.cells['value:A'], row.numbers['value:A']])).toEqual([['42', 42]])
        expect(draw(TablePanel, panel, result)).toContain('>42</td>')
      }
    }
  })

  it('draws a scalar Prometheus answered as NaN as no value, as it draws such a vector value', async () => {
    const panel = panelOf('stat', 'scalar(up{job="none"})')
    answering({ available: true, results: [{ metric: {}, value: null }] })
    const read = await runRequest(panelRequests(panel, ctx)[0])
    expect(read.frames.map((f) => [f.times, f.values, f.text])).toEqual([[[END], [null], undefined]])
    const html = draw(StatPanel, panel, asDrawn(read))
    expect(html).toContain('title="-">-</span>')
    expect(draw(GaugePanel, panelOf('gauge', 'scalar(up{job="none"})'), asDrawn(read))).not.toContain('gauge-arc')
  })
})

describe('an instant panel of a string expression', () => {
  it('writes its text where a value goes in a stat and a table panel, and no value in a gauge', async () => {
    answering({ available: true, results: [{ metric: {}, value: null, text: 'build 7' }] })
    const read = await runRequest(panelRequests(panelOf('stat', '"build 7"'), ctx)[0])
    expect(read.frames).toEqual([{ refId: 'A', name: '"build 7"', labels: {}, times: [END], values: [null], text: 'build 7', number: true }])
    const result = asDrawn(read)
    expect(shownState(result)).toBe('shown')
    expect(draw(StatPanel, panelOf('stat', '"build 7"'), result)).toContain('title="build 7">build 7</span>')
    const table = tableOf(panelOf('table', '"build 7"'), result.frames)
    expect(table.rows.map((row) => [row.cells['value:A'], row.numbers['value:A']])).toEqual([['build 7', null]])
    const gauge = draw(GaugePanel, panelOf('gauge', '"build 7"'), result)
    expect(gauge).not.toContain('gauge-arc')
    expect(gauge).toContain('data-testid="gauge-text">-</text>')
  })

  it('leaves the frames of other answers without a text', async () => {
    answering({ available: true, results: [{ metric: { pod: 'a' }, value: 0.25 }, { metric: { pod: 'b' }, points: [{ t: END, v: 1 }] }] })
    const read = await runRequest(panelRequests(panelOf('table', 'up'), ctx)[0])
    for (const f of read.frames) expect(f).not.toHaveProperty('text')
  })
})
