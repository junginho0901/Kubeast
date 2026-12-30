import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider, type QueryKey } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import dashboardsEn from '../locales/en.json'
import dashboardsKo from '../locales/ko.json'
import type { CallEdge, CallEnd, CallsAnswer } from '../panels/consoleReads'
import type { AppMapAnswer } from './appMap'

// /app-map: what the screen draws and tells the chat for the answers the one read can give — the folding past ten boxes, a
// source that was not read (never "no callers"), an app the graph does not hold, a refused or failed read.

const told = vi.hoisted(() => ({ layers: [] as unknown[] }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: unknown) => { told.layers.push(input ?? null) } }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('../strings', () => ({}))
const feats = vi.hoisted(() => ({ value: undefined as unknown }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: feats.value }) }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true }) }))

import AppMapPage from './AppMapPage'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: { ...en, dashboards: (dashboardsEn as { dashboards: unknown }).dashboards } }, ko: { translation: { ...ko, dashboards: (dashboardsKo as { dashboards: unknown }).dashboards } } }, interpolation: { escapeValue: false } })
})

const AT = '/app-map?namespace=shop&kind=Deployment&name=web'
const ID = 'Deployment/shop/web'
const end = (name: string): CallEnd => ({ id: `Deployment/shop/${name}`, namespace: 'shop', kind: 'Deployment', name })
const call = (from: CallEnd, to: CallEnd, requests: number, over: Partial<CallEdge> = {}): CallEdge => ({ from, to, sources: ['traces'], requests, errors: 0, error_ratio: 0, ...over })
const calls = (edges: CallEdge[], over: Partial<CallsAnswer> = {}): CallsAnswer => ({ available: true, sources: [{ source: 'traces', read: true }, { source: 'hubble', read: true }], paths: [], suspects: [], edges, edges_total: edges.length, ...over })
const answer = (c: CallsAnswer | null, nodes = [{ id: ID, kind: 'Deployment', name: 'web', namespace: 'shop', status: 'Available' }]): AppMapAnswer => ({ calls: c, nodes, edges: [], forbidden: [] })

const failure = (status: number, detail: string) => Object.assign(new Error(`Request failed with status code ${status}`), { response: { status, data: { detail } } })
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, refetchOnMount: false } } })
const keyOf = (qc: QueryClient): QueryKey => qc.getQueryCache().getAll().find((x) => x.queryKey[1] === 'appmap')!.queryKey
const draw = (qc: QueryClient) => {
  told.layers.length = 0
  const html = renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: [AT] }, createElement(QueryClientProvider, { client: qc }, createElement(I18nextProvider, { i18n }, createElement(AppMapPage)))))
  return { html, layer: told.layers.at(-1) as { summary: string; data: Record<string, unknown> } }
}
const withAnswer = (a: AppMapAnswer) => {
  const qc = client()
  draw(qc)
  qc.setQueryData(keyOf(qc), a)
  return qc
}

// the screen holds its read window from Date.now() cut to the minute: the time stands still, so two draws of one test share a key
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }) })
afterEach(() => { vi.useRealTimers() })

describe('/app-map', () => {
  it('reads nothing and says so until an app is named', () => {
    const qc = client()
    told.layers.length = 0
    const html = renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: ['/app-map'] }, createElement(QueryClientProvider, { client: qc }, createElement(I18nextProvider, { i18n }, createElement(AppMapPage)))))
    expect(html).toContain('data-testid="app-map-pick"')
    expect(qc.getQueryCache().getAll().every((q) => q.state.fetchStatus === 'idle' && q.state.data === undefined)).toBe(true)
    expect((told.layers.at(-1) as { data: unknown }).data).toMatchObject({ screen: 'app-map', state: 'no_app' })
  })

  it('shows ten boxes of a side and folds the rest behind a count', () => {
    const many = Array.from({ length: 12 }, (_, i) => call(end(`c${String(i).padStart(2, '0')}`), end('web'), 100 - i))
    const qc = withAnswer(answer(calls(many)))
    const { html, layer } = draw(qc)
    expect(html.match(/data-testid="app-map-peer"/g)).toHaveLength(10)
    expect(html).toContain('2 more')
    expect(html).not.toContain('>c10<')
    expect(layer.data).toMatchObject({ state: 'shown', callers: 12, callees: 0 })
    expect(layer.summary).not.toContain('c00')
  })

  it('says what the metrics store warns of the calls', () => {
    const { html } = draw(withAnswer(answer(calls([call(end('web'), end('api'), 1)], { warnings: ['This store holds several clusters'] }))))
    expect(html).toContain('This store holds several clusters')
  })

  it('does not say "nothing called this app" for a side where a source was not read', () => {
    const c = calls([], { sources: [{ source: 'traces', read: true }, { source: 'hubble', read: false, reason: 'permission' }] })
    const { html, layer } = draw(withAnswer(answer(c)))
    expect(html).not.toContain('Nothing called this app')
    expect(html).toContain('None in what was read')
    expect(html).toContain('hubble: not read')
    expect(layer.data).toMatchObject({ unread: ['hubble: permission'] })
  })

  it('says nothing called it only when every source was read', () => {
    const { html } = draw(withAnswer(answer(calls([]))))
    expect(html).toContain('Nothing called this app in this window.')
    expect(html).toContain('This app called nothing in this window.')
  })

  it('says why no call was read, apart from an empty list', () => {
    const { html, layer } = draw(withAnswer(answer(calls([], { available: false, reason: 'namespace_limited' }))))
    expect(html).toContain('A grant limited to namespaces cannot read the service graph metrics.')
    expect(html).toContain('Not read: the calls are not available here.')
    expect(html).not.toContain('Nothing called this app')
    expect(layer.data).toMatchObject({ state: 'calls_off: namespace_limited' })
  })

  it('says an app the graph does not hold', () => {
    const { html, layer } = draw(withAnswer(answer(calls([]), [])))
    expect(html).toContain('data-testid="app-map-missing"')
    expect(layer.data).toMatchObject({ state: 'not_in_graph' })
  })

  it('draws a name for a peer the source named no pod for', () => {
    const { html } = draw(withAnswer(answer(calls([call({ unnamed: true }, end('web'), 5)]))))
    expect(html).toContain('Peer the source did not name')
  })

  it('says a refused read apart from a failed one, with the reason', () => {
    for (const [status, text, key] of [[403, 'You may not read this here: reason here', 'refused'], [500, 'Could not read it: reason here', 'failed']] as const) {
      const qc = client()
      draw(qc)
      const q = qc.getQueryCache().find({ queryKey: keyOf(qc) })!
      q.setState({ ...q.state, status: 'error', error: failure(status, 'reason here'), errorUpdatedAt: Date.now(), fetchFailureCount: 1 })
      const { html, layer } = draw(qc)
      expect(html).toContain(text)
      expect(html).toContain(`data-testid="${status === 403 ? 'app-map-refused' : 'app-map-error'}"`)
      expect(layer.data).toMatchObject({ state: 'failed' })
      expect(JSON.stringify(layer.data)).toContain('reason here')
      expect(Object.keys(layer.data).some((k) => k.startsWith(key))).toBe(true)
    }
  })

  it('tells the chat what the connections can be read from, and that nothing was read until a press', () => {
    feats.value = { networkFlows: { enabled: true, clusters: ['c1'], providers: { c1: 'hubble' } } }
    try {
      const { html, layer } = draw(withAnswer(answer(calls([]))))
      expect(layer.data).toMatchObject({ connections: { available: ['hubble'], state: 'idle' } })
      expect(html).toContain('Show connections')
      expect(html).toContain('recorded in the audit log')
      expect(html).not.toContain('app-map-conn-count')
    } finally {
      feats.value = undefined
    }
  })

  it('gives the reason in place of the button where the cluster has no source', () => {
    feats.value = { networkFlows: { enabled: true, clusters: ['c1'], providers: { c1: 'calico' } } }
    try {
      const { html, layer } = draw(withAnswer(answer(calls([]))))
      expect(html).toContain('Calico names a set of pods')
      expect(html).not.toContain('Show connections')
      expect(layer.data).toMatchObject({ connections: { available: 'calico' } })
    } finally {
      feats.value = undefined
    }
  })

  it('has its words in Korean too', async () => {
    await i18n.changeLanguage('ko')
    try {
      const { html } = draw(withAnswer(answer(calls([]))))
      expect(html).toContain('이 기간에 이 앱을 부른 곳이 없습니다.')
    } finally {
      await i18n.changeLanguage('en')
    }
  })

  it('keeps the same keys in both catalogs', () => {
    const keys = (o: unknown, p = ''): string[] => Object.entries(o as Record<string, unknown>).flatMap(([k, v]) => (typeof v === 'object' && v ? keys(v, `${p}${k}.`) : [`${p}${k}`]))
    const a = (dashboardsEn as { dashboards: { appMap: unknown } }).dashboards.appMap
    const b = (dashboardsKo as { dashboards: { appMap: unknown } }).dashboards.appMap
    expect(keys(b).sort()).toEqual(keys(a).sort())
  })
})
