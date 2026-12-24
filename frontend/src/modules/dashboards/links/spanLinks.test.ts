import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { AxiosError, type InternalAxiosRequestConfig } from 'axios'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { client } from '@/services/api/client'
import { LINK_ATTRIBUTES_MAX, spanParams, type LinkAnswer, type SpanLike } from '@/utils/signalLinks'
import { addDashboardsStrings } from '../strings'
import SpanLinks, { SpanLinkNote } from './SpanLinks'
import { resultOf, spanLinkResult, type SpanLinkResult } from './spanLinkResult'

// A span's links in the trace view: drawing them, for every span of the biggest trace, asks nothing; a click asks the
// query pool for that one link and becomes where the screen goes or what it says in place.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const adapter = client.defaults.adapter
afterEach(() => {
  client.defaults.adapter = adapter
})

const TRACE = 'ab12'.repeat(8)
const span = (i: number): SpanLike => ({
  spanId: (i + 1).toString(16).padStart(16, '0'), name: `GET /item/${i}`, service: 'shop', namespace: 'apps',
  start: new Date(Date.UTC(2026, 11, 4, 10, 0, 0, i)).toISOString(), durationMs: 12, attributes: { 'k8s.pod.name': `shop-${i % 7}`, 'http.route': '/item/:id' },
})

describe('drawing the links', () => {
  // the largest trace there is: the test counts requests and drawn buttons, not time, so a busy machine gets thirty seconds
  it('of 10 000 spans makes no request at all', { timeout: 30_000 }, () => {
    let requests = 0
    client.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
      requests++
      return { data: {}, status: 200, statusText: 'OK', headers: {}, config }
    }
    const spans = Array.from({ length: 10_000 }, (_, i) => span(i))
    const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(MemoryRouter, null,
      ...spans.map((s) => createElement(SpanLinks, { key: s.spanId, span: s, traceId: TRACE, cluster: 'kind-a' })))))
    expect(requests).toBe(0)
    expect(html.split('data-testid="span-links"').length - 1).toBe(10_000)
    expect(html.split('data-testid="span-link-spanToLogs"').length - 1).toBe(10_000)
    // the buttons say what they do; the place for what a click says is there, empty
    expect(html).toContain('Logs for this span')
    expect(html).toContain('Metrics for this span')
    expect(html).toContain('role="status"')
    expect(html).not.toContain('data-testid="span-link-reason"')
  })
})

describe('a click', () => {
  const answer = (a: Partial<LinkAnswer>): LinkAnswer => ({ mode: 'auto', kind: 'spanToLogs', ...a })

  it('of the logs goes to Explore with the one query and its window, or says the lines are approximate', () => {
    const exact = resultOf('spanToLogs', answer({ logs: { on: true, query: '{k8s_namespace_name="apps"} | trace_id="x"', start: '2026-12-04T09:59:58Z', end: '2026-12-04T10:00:02.012Z', filter: 'traceId' } }))
    expect(exact.state).toBe('go')
    const href = new URL((exact as { href: string }).href, 'https://k.example')
    expect(href.pathname).toBe('/explore')
    expect(Object.fromEntries(href.searchParams)).toEqual({
      store: 'loki', expr: '{k8s_namespace_name="apps"} | trace_id="x"', kind: 'logs',
      from: String(Date.UTC(2026, 11, 4, 9, 59, 58)), to: String(Date.UTC(2026, 11, 4, 10, 0, 2, 12)),
    })
    const near = resultOf('spanToLogs', answer({ logs: { on: true, query: '{k8s_pod_name="p"}', start: '2026-12-04T09:59:58Z', end: '2026-12-04T10:00:02Z', approximate: true, dropped: ['k8s_container_name'] } }))
    expect(near.state).toBe('approximate')
    const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(MemoryRouter, null, createElement(SpanLinkNote, { result: near }))))
    expect(html).toContain('Approximate: these are the lines of the span&#x27;s Pod or service in its time')
    expect(html).toContain('a label the log store does not hold: k8s_container_name.')
    expect(html).toContain('data-testid="span-link-open-lines"')
    expect(html).toContain('href="/explore?store=loki&amp;expr=%7Bk8s_pod_name%3D%22p%22%7D&amp;kind=logs')
  })

  it('of the metrics lists each query, each opened by itself in its store, and what was left out', () => {
    const r = resultOf('spanToMetrics', answer({
      kind: 'spanToMetrics',
      metrics: {
        on: true, start: '2026-12-04T09:58:00Z', end: '2026-12-04T10:02:00Z',
        queries: [{ name: 'Request rate', store: 'tempo', query: '{resource.service.name = "shop"} | rate()' }, { name: 'Pod CPU (cores)', store: 'prometheus', query: 'sum(x)' }],
        off: [{ name: 'Span calls', reason: 'none held' }],
      },
    }))
    const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(MemoryRouter, null, createElement(SpanLinkNote, { result: r }))))
    expect(html.split('data-testid="span-link-metric-query"').length - 1).toBe(2)
    expect(html).toContain('data-store="tempo"')
    expect(html).toContain('store=tempo&amp;expr=%7Bresource.service.name+%3D+%22shop%22%7D+%7C+rate%28%29&amp;kind=timeseries')
    expect(html).toContain('Left out, Span calls: none held')
  })

  it('of the pod opens its drawer; a link that is off or a failed ask says why', async () => {
    expect(resultOf('spanToPod', answer({ kind: 'spanToPod', pod: { on: true, namespace: 'apps', pod: 'shop-1' } }))).toEqual({ kind: 'spanToPod', state: 'pod', namespace: 'apps', pod: 'shop-1' })
    const off = resultOf('spanToPod', answer({ kind: 'spanToPod', pod: { on: false, reason: 'the span has no k8s.namespace.name and k8s.pod.name' } }))
    expect(off).toEqual({ kind: 'spanToPod', state: 'off', reason: 'the span has no k8s.namespace.name and k8s.pod.name' })
    const failed = await spanLinkResult('spanToLogs', span(1), TRACE, 'kind-a', async () => {
      throw new AxiosError('Request failed', 'ERR_BAD_REQUEST', undefined, null, { status: 429, statusText: 'Too Many Requests', headers: {}, config: {} as InternalAxiosRequestConfig, data: { detail: 'too many queries: 240 a minute' } })
    })
    expect(failed).toEqual({ kind: 'spanToLogs', state: 'failed', reason: 'too many queries: 240 a minute' })
    const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(SpanLinkNote, { result: failed as SpanLinkResult })))
    expect(html).toContain('Could not ask for the link: too many queries: 240 a minute')
  })

  it('asks the pool once, on the click, with the span and its trace', async () => {
    const asked: { url?: string; params: Record<string, unknown> }[] = []
    client.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
      asked.push({ url: config.url, params: config.params as Record<string, unknown> })
      return { data: { link: { mode: 'auto', kind: 'spanToPod', pod: { on: true, namespace: 'apps', pod: 'shop-1' } } }, status: 200, statusText: 'OK', headers: {}, config }
    }
    const r = await spanLinkResult('spanToPod', span(1), TRACE, 'kind-a')
    expect(r.state).toBe('pod')
    expect(asked).toHaveLength(1)
    expect(asked[0].url).toBe('/obs/logsearch/status')
    expect(asked[0].params).toMatchObject({ link: 'spanToPod', cluster: 'kind-a', traceId: TRACE, namespace: 'apps', pod: 'shop-1', service: 'shop', durationMs: '12' })
  })
})

describe('the span a link is asked of', () => {
  it('sends its attributes within their number and room, the ones auto reads first', () => {
    const many: Record<string, string> = { 'http.route': '/a', zz: 'z', 'k8s.container.name': 'app', long: 'x'.repeat(600), 'bad key': 'v' }
    for (let i = 0; i < 60; i++) many[`attr.${String(i).padStart(2, '0')}`] = String(i)
    const p = spanParams({ ...span(0), attributes: many }, TRACE)
    const attrs = p.attr as string[]
    expect(attrs).toHaveLength(LINK_ATTRIBUTES_MAX)
    expect(attrs.slice(0, 2)).toEqual(['http.route=/a', 'k8s.container.name=app'])
    expect(attrs.some((a) => a.startsWith('long=') || a.startsWith('bad key='))).toBe(false)
    const roomy = spanParams({ ...span(0), attributes: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`k${i}`, 'v'.repeat(400)])) }, TRACE)
    expect((roomy.attr as string[]).join('').length).toBeLessThanOrEqual(4096)
    expect(spanParams({ ...span(0), pod: 'own', attributes: {} }, TRACE).pod).toBe('own')
  })
})
