import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { client } from '@/services/api/client'
import { TRACE_SEARCH_LIMIT, TRACE_SEARCH_MAX, isTraceQLMetrics, panelRequests, requestKey, runRequest, type PanelContext } from './queries'
import { panelShown, panelState } from './panelState'
import type { PanelResult } from './panels/common'
import TablePanel from './panels/TablePanel'
import PanelFrame from './PanelFrame'
import { traceRows } from './traces/traceSearch'
import type { Panel } from './model'
import { addDashboardsStrings } from './strings'

// Tempo in the dashboards: a TraceQL search drawn as a table of its traces (a row a trace, its ID a link to the trace
// drawer, ?trace=) and a TraceQL metrics query drawn in the panels of numbers as a Prometheus answer is, both read
// through the query routes' /traces/search and /traces/metrics. The reads are the panels' machinery: two panels asking
// the same share one read, a panel not yet on the screen reads nothing, a search reads no trace of its rows. The
// answers come through the API client from a fake gateway.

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
function answering(answer: (url: string) => unknown): Sent[] {
  const sent: Sent[] = []
  client.defaults.adapter = async (config) => {
    sent.push({ url: String(config.url), params: { ...(config.params as Record<string, unknown>) } })
    return { data: answer(String(config.url)), status: 200, statusText: 'OK', headers: {}, config }
  }
  return sent
}

const FROM = Date.UTC(2026, 11, 4, 0, 0, 0)
const TO = FROM + 3_600_000
const ctx: PanelContext = { cluster: 'kind-a', fromMs: FROM, toMs: TO, widthPx: 600, scope: { variables: [{ name: 'svc', kind: 'custom', value: ['cart'], text: ['cart'], options: ['cart'] }], fromMs: FROM, toMs: TO }, utcOffsetSec: 0, dashboard: 'd-7f3a' }
const SEARCH = '{ resource.service.name = "$svc" && status = error }'
const RATE = '{ resource.service.name = "$svc" } | rate() by (span.http.route)'
const tempo = (kind: string, expr: string, ext?: Record<string, unknown>): Panel => ({ kind, title: 'Traces', queries: [{ refId: 'A', store: 'tempo', expr, ...(ext ? { ext } : {}) }] })

const FOUND = {
  traces: [
    { traceId: '0af7651916cd43dd8448eb211c80319c', matched: 2, spans: [
      { spanId: 'b7ad6b7169203331', name: 'SELECT', start: '2026-12-04T00:10:00.200Z', durationMs: 40 },
      { spanId: 'a7ad6b7169203331', name: 'GET /cart', start: '2026-12-04T00:10:00.000Z', durationMs: 1500, attributes: { 'service.name': 'cart' } },
    ] },
    { traceId: '4bf92f3577b34da6a3ce929d0e0e4736', matched: 1, spans: [{ spanId: '00f067aa0ba902b7', name: 'POST /pay', start: '2026-12-04T00:20:00.000Z', durationMs: 250 }] },
  ],
}

describe('which TraceQL is a metrics query', () => {
  it('reads a metrics function in the pipeline as a metrics query and anything else as a search', () => {
    for (const q of ['{}', SEARCH, '{ name = "rate(x)" }', '{ .a = 1 } | select(span.b)', '{ .a = 1 } | count() > 2']) expect(isTraceQLMetrics(q), q).toBe(false)
    for (const q of [RATE, '{} | count_over_time()', '{ duration > 1s } | quantile_over_time(duration, .99)', '{} | histogram_over_time(duration)', '{ status = error } |compare({ .a = 1 })']) expect(isTraceQLMetrics(q), q).toBe(true)
  })
})

describe('a TraceQL search in a table panel', () => {
  it("is read over the range at the query's limit (20 by default, at most 100) and spans per spanset", () => {
    const [r] = panelRequests(tempo('table', SEARCH, { limit: 50, spss: 5, queryType: 'traceql', tableType: 'traces' }), ctx)
    expect(r).toEqual({
      kind: 'traceSearch', refId: 'A', cluster: 'kind-a', expr: '{ resource.service.name = "cart" && status = error }', dashboard: 'd-7f3a',
      start: new Date(FROM).toISOString(), end: new Date(TO).toISOString(), limit: 50, spss: 5,
    })
    expect(panelRequests(tempo('table', SEARCH), ctx)[0]).toMatchObject({ limit: TRACE_SEARCH_LIMIT, spss: 3 })
    expect(panelRequests(tempo('table', SEARCH, { limit: 5000, spss: 99 }), ctx)[0]).toMatchObject({ limit: TRACE_SEARCH_MAX, spss: 10 })
  })

  it('draws a row a trace, by its first matched span, its ID a link to the trace drawer, and reads nothing for a row', async () => {
    const sent = answering(() => FOUND)
    const read = await runRequest(panelRequests(tempo('table', SEARCH), ctx)[0])
    expect(sent.map((s) => [s.url, s.params.q, s.params.limit, s.params.spss, s.params.dashboard, s.params.cluster])).toEqual([['/obs/traces/search', '{ resource.service.name = "cart" && status = error }', 20, 3, 'd-7f3a', 'kind-a']])
    expect(traceRows(read.traces ?? [])).toEqual([
      { traceId: '0af7651916cd43dd8448eb211c80319c', startMs: Date.parse('2026-12-04T00:10:00.000Z'), service: 'cart', name: 'GET /cart', durationMs: 1500, matched: 2, errors: 0 },
      { traceId: '4bf92f3577b34da6a3ce929d0e0e4736', startMs: Date.parse('2026-12-04T00:20:00.000Z'), service: '', name: 'POST /pay', durationMs: 250, matched: 1, errors: 0 },
    ])
    const result: PanelResult = { frames: [], moreSeries: 0, logs: [], logsTruncated: false, traces: read.traces }
    expect(panelState({ result, loading: false, refreshing: false, unavailable: false })).toBe('shown')
    expect(panelShown({ result, loading: false, refreshing: false, unavailable: false }, 'Errors', 'table')).toEqual({ title: 'Errors', kind: 'table', state: 'shown', traces: 2 })
    const html = renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: ['/dashboards/d-7f3a?var-svc=cart'] },
      createElement(I18nextProvider, { i18n }, createElement(TablePanel, { panel: tempo('table', SEARCH), title: 'Errors', result, fromMs: FROM, toMs: TO }))))
    expect(html.match(/data-testid="trace-search-row"/g)).toHaveLength(2)
    expect(html).toContain('href="/dashboards/d-7f3a?var-svc=cart&amp;trace=0af7651916cd43dd8448eb211c80319c"')
    expect(html).toContain('1.50 s')
    expect(sent).toHaveLength(1)
  })

  it('is not sent from a panel that draws numbers or lines, and says why', () => {
    expect(panelRequests(tempo('stat', SEARCH), ctx)).toEqual([{ kind: 'skipped', refId: 'A', reason: 'traceSearch', store: 'tempo' }])
    expect(panelRequests(tempo('logs', SEARCH), ctx)).toEqual([{ kind: 'skipped', refId: 'A', reason: 'store', store: 'tempo' }])
    expect(i18n.t('dashboards.panel.skippedTraceSearch', { refId: 'A' })).toContain('table panel')
  })
})

describe('a TraceQL metrics query in a panel of numbers', () => {
  it("is read at a Prometheus panel's step, at least the store's 15 s, and drawn as a Prometheus answer is", async () => {
    const narrow = { ...ctx, fromMs: TO - 300_000, scope: { ...ctx.scope, fromMs: TO - 300_000 } }
    const [r] = panelRequests({ ...tempo('timeseries', RATE), queries: [{ refId: 'A', store: 'tempo', expr: RATE, legend: '{{span.http.route}}' }] }, narrow)
    expect(r).toMatchObject({ kind: 'traceMetric', expr: '{ resource.service.name = "cart" } | rate() by (span.http.route)', step: 15, end: TO / 1000, legend: '{{span.http.route}}' })
    const series = [{ metric: { 'span.http.route': '/cart' }, points: [{ t: TO / 1000 - 15, v: 0.5 }, { t: TO / 1000, v: 1.5 }] }]
    const sent = answering(() => ({ series, seriesTotal: 1, stepSeconds: 15 }))
    const read = await runRequest(r)
    expect(sent.map((s) => [s.url, s.params.step, s.params.start, s.params.end])).toEqual([['/obs/traces/metrics', 15, new Date((r as { start: number }).start * 1000).toISOString(), new Date(TO).toISOString()]])
    expect(read.frames).toEqual([{ refId: 'A', name: '/cart', labels: { 'span.http.route': '/cart' }, times: [TO / 1000 - 15, TO / 1000], values: [0.5, 1.5] }])
    expect(panelRequests(tempo('logs', RATE), ctx)).toEqual([{ kind: 'skipped', refId: 'A', reason: 'store', store: 'tempo' }])
  })
})

describe('the reads, as every panel reads', () => {
  it('shares one read between two panels asking the same search or metrics query', async () => {
    for (const panel of [tempo('table', SEARCH), tempo('stat', RATE)]) {
      const a = panelRequests(panel, ctx)[0]
      const b = panelRequests({ ...panel, title: 'Another' }, ctx)[0]
      expect(requestKey(a)).toEqual(requestKey(b))
      const sent = answering(() => (a.kind === 'traceSearch' ? FOUND : { series: [] }))
      const qc = new QueryClient()
      await Promise.all([a, b].map((r) => qc.fetchQuery({ queryKey: requestKey(r), queryFn: () => runRequest(r) })))
      expect(sent).toHaveLength(1)
    }
  })

  it('reads nothing for a panel that is not on the screen yet', () => {
    const sent = answering(() => FOUND)
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() },
      createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(PanelFrame, {
        name: 'errors', panel: tempo('table', SEARCH), title: 'Errors', ctx: { cluster: 'kind-a', fromMs: FROM, toMs: TO, scope: ctx.scope, dashboard: 'd-7f3a' },
      })))))
    expect(html).toContain('data-testid="panel-waiting"')
    expect(sent).toHaveLength(0)
  })
})
