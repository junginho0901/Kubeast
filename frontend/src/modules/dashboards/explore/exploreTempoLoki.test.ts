import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import { ClusterContext } from '@/contexts/ClusterContext'
import { PageContextCtx, type PageContextValue } from '@/components/PageContext'
import ExplorePage from './ExplorePage'
import { STORES, kindForQuery, kindsFor } from './explorePanel'
import { contextAt } from './completion'
import { exploreLayer } from './exploreLayer'

// Explore with the trace store and LogQL metric queries: three stores, and each query drawn in a kind that draws it —
// a LogQL log query as logs and a metric query as numbers, a TraceQL search as a table of traces, a metrics query as
// numbers and a trace ID as a traces panel — through the same reads as the panels.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const page: PageContextValue = {
  pageType: 'other', pageTitle: '', path: '/explore',
  registerLayer: () => {}, unregisterLayer: () => {}, consumeContextChanged: () => false,
  getSnapshot: () => ({ pageType: 'other', pageTitle: '', path: '/explore', snapshotAt: '', contextChanged: false, overlays: [] }),
}

function draw(address: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(['me'], { permissions_matrix: { 'kind-a': ['resource.dashboard.read', 'resource.pod.read'] }, cluster_namespaces: {} })
  qc.setQueryData(['clusters-accessible'], [{ id: 'kind-a', display_name: 'Kind A' }])
  // the cluster's features are in (a Loki and Tempo cluster): a run waits for the kind of its stores
  qc.setQueryData(['cluster-features', 'kind-a'], { logSearch: { enabled: true, clusters: ['kind-a'], backend: 'loki' }, traceStore: { enabled: true, clusters: ['kind-a'], backend: 'tempo' } })
  qc.setQueryData(['obs-prometheus-status', 'kind-a'], { available: true })
  return renderToStaticMarkup(
    createElement(MemoryRouter, { initialEntries: [address] },
      createElement(QueryClientProvider, { client: qc },
        createElement(I18nextProvider, { i18n },
          createElement(ClusterContext.Provider, { value: { currentCluster: 'kind-a', setCurrentCluster: () => {}, forgetCluster: () => {}, isSwitching: false } },
            createElement(PageContextCtx.Provider, { value: page }, createElement(ExplorePage)))))))
}
const at = (store: string, expr: string, kind = '') => `/explore?cluster=kind-a&store=${store}&expr=${encodeURIComponent(expr)}${kind ? `&kind=${kind}` : ''}`

const ID = '0af7651916cd43dd8448eb211c80319c'
const SEARCH = '{ resource.service.name = "cart" && status = error }'
const RATE = '{ resource.service.name = "cart" } | rate()'
const LOG_RATE = 'sum by (pod) (rate({app="web"}[1m]))'

describe('the kind a query is drawn in', () => {
  it('is one that draws it: the chosen one when it does, else the first', () => {
    expect(STORES).toEqual(['prometheus', 'loki', 'tempo'])
    expect(kindsFor('loki', '{app="web"}')).toEqual(['logs'])
    expect(kindForQuery('loki', LOG_RATE, 'logs')).toBe('timeseries')
    expect(kindForQuery('loki', LOG_RATE, 'stat')).toBe('stat')
    expect(kindForQuery('tempo', SEARCH, 'stat')).toBe('table')
    expect(kindForQuery('tempo', RATE, 'table')).toBe('table')
    expect(kindForQuery('tempo', RATE, '')).toBe('timeseries')
    expect(kindForQuery('tempo', ID, 'table')).toBe('traces')
    expect(kindForQuery('prometheus', 'up', 'logs')).toBe('timeseries')
  })
})

describe('the Explore screen', () => {
  it('offers the trace store and says how its queries are drawn', () => {
    const html = draw(at('tempo', SEARCH))
    expect(html).toContain('Traces (TraceQL)')
    // how the store draws a query is a line of the help popover (closed here), not a line on the screen
    expect(html).not.toContain('A TraceQL search is drawn as a table of traces')
    expect(html).toContain('data-testid="explore-keys-toggle"')
    expect(html).toMatch(/data-kind="table"/)
    // one kind: no picker at all
    expect(html).not.toContain('data-testid="explore-kind"')
  })

  it('draws a trace ID as a traces panel, a TraceQL metrics query and a LogQL metric query as numbers', () => {
    expect(draw(at('tempo', ID, 'table'))).toMatch(/data-kind="traces"/)
    const rate = draw(at('tempo', RATE))
    expect(rate).toMatch(/data-kind="timeseries"/)
    expect(rate).not.toMatch(/data-testid="explore-kind"><span class="text-fg-neutral-muted">/)
    expect(draw(at('loki', LOG_RATE, 'logs'))).toMatch(/data-kind="timeseries"/)
    expect(draw(at('loki', LOG_RATE, 'gauge'))).toMatch(/data-kind="gauge"/)
  })

  it('offers no completion for TraceQL yet', () => {
    expect(contextAt('tempo', '{ resource.', 11)).toBeNull()
    expect(contextAt('loki', '{ap', 3)).not.toBeNull()
  })

  it('tells the floating chat the TraceQL run and how many traces it drew', () => {
    const layer = exploreLayer({
      store: 'tempo', cluster: 'kind-a', written: SEARCH,
      ran: { expr: SEARCH, kind: 'table', from: 'now-1h', to: 'now', fromMs: 1000, toMs: 2000 },
      read: { result: { frames: [], moreSeries: 0, logs: [], logsTruncated: false, traces: [{ traceId: ID, matched: 1, spans: [{ spanId: 'a', name: 'GET /cart', start: '2026-12-04T00:00:00Z', durationMs: 12, attributes: { 'service.name': 'cart' } }] }] }, loading: false, refreshing: false, unavailable: false },
    })
    expect(layer.summary).toBe('Explore · TraceQL on kind-a · table · 1 traces')
    expect(layer.data).toMatchObject({ language: 'TraceQL', traces: 1, first_traces: [{ trace_id: ID, service: 'cart', name: 'GET /cart', duration_ms: 12 }] })
  })
})
