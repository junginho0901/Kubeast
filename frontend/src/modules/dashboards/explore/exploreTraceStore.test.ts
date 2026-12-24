import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ range: vi.fn(), instant: vi.fn(), labels: vi.fn(), metrics: vi.fn(), logql: vi.fn(), logLabels: vi.fn() }))
vi.mock('../api', () => ({ queryApi: api, QUERY_BASE: '/obs', dashboardsApi: { list: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn() } }))

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import { ClusterContext } from '@/contexts/ClusterContext'
import { PageContextCtx, type PageContextValue } from '@/components/PageContext'
import ExplorePage from './ExplorePage'
import { useTraceStore } from '../useTraceStore'
import { isLogsQLStats } from '../logsql'

// Explore on a cluster whose trace store is Jaeger: a TraceQL search runs (the server turns it into a Jaeger query), a
// metrics query does not and the reason shows, by what the query is and not by the address's kind; nothing runs before
// the cluster's store kind is known; and a cluster's kind is read from that cluster's own features only.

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

function drawWith(el: () => ReturnType<typeof createElement>, address: string, features: Record<string, unknown>) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(['me'], { permissions_matrix: { 'kind-a': ['resource.dashboard.read', 'resource.dashboard.write', 'resource.pod.read'] }, cluster_namespaces: {} })
  qc.setQueryData(['clusters-accessible'], [{ id: 'kind-a', display_name: 'Kind A' }])
  for (const [cluster, value] of Object.entries(features)) qc.setQueryData(['cluster-features', cluster], value)
  return renderToStaticMarkup(
    createElement(MemoryRouter, { initialEntries: [address] },
      createElement(QueryClientProvider, { client: qc },
        createElement(I18nextProvider, { i18n },
          createElement(ClusterContext.Provider, { value: { currentCluster: 'kind-a', setCurrentCluster: () => {}, forgetCluster: () => {}, isSwitching: false } },
            createElement(PageContextCtx.Provider, { value: page }, el()))))))
}

const jaeger = { traceStore: { enabled: true, clusters: ['kind-a'], backend: 'jaeger' } }
const SEARCH = encodeURIComponent('{ resource.service.name = "cart" && resource.k8s.namespace.name = "shop" }')
const METRICS = encodeURIComponent('{ resource.service.name = "cart" } | rate()')
const explore = (query: string, features: Record<string, unknown>) => drawWith(() => createElement(ExplorePage), `/explore?cluster=kind-a&store=tempo&${query}&from=now-1h&to=now`, features)

describe('Explore on a Jaeger cluster', () => {
  it('runs a TraceQL search, also from a link that opens as kind traces', () => {
    for (const kind of ['table', 'traces']) {
      const html = explore(`kind=${kind}&expr=${SEARCH}`, { 'kind-a': jaeger })
      expect(html).toContain('data-testid="explore-ran"')
      expect(html).not.toContain('does not answer TraceQL metrics')
    }
  })

  it('does not run a TraceQL metrics query, whatever kind the address names, and says why', () => {
    for (const kind of ['timeseries', 'traces']) {
      const html = explore(`kind=${kind}&expr=${METRICS}`, { 'kind-a': jaeger })
      expect(html).not.toContain('data-testid="explore-ran"')
      expect(html).toContain('does not answer TraceQL metrics queries')
    }
  })

  it('runs nothing before the cluster\'s store kind is known', () => {
    const html = explore(`kind=table&expr=${SEARCH}`, {})
    expect(html).not.toContain('data-testid="explore-ran"')
  })
})

describe('the trace store of a cluster', () => {
  const Probe = ({ cluster }: { cluster: string }) => createElement('span', null, String(useTraceStore(cluster)))
  const probe = (features: Record<string, unknown>) => drawWith(() => createElement(Probe, { cluster: 'kind-a' }), '/', features)

  it('is read from that cluster\'s own features, never another cluster\'s cached answer', () => {
    expect(probe({ 'kind-a': jaeger })).toContain('jaeger')
    // kind-a has no answer yet while kind-b is Jaeger: kind-a's kind is not known
    expect(probe({ 'kind-b': jaeger })).toContain('null')
    // kind-a is Tempo, kind-b is Jaeger
    expect(probe({ 'kind-a': { traceStore: { enabled: true, clusters: ['kind-a'] } }, 'kind-b': jaeger })).toContain('tempo')
  })
})

describe('a LogsQL stats query', () => {
  it('is told as the server tells it: a stats pipe, by, or a stats function and its (', () => {
    for (const q of ['error | stats count()', 'error | count()', 'error | BY (k8s.pod.name) count()', 'error | sum(x) y', '{a="b"} | rate_sum(x)']) expect(isLogsQLStats(q), q).toBe(true)
    for (const q of ['error', 'error | count', 'error | fields x', '"| count()"', 'error # | count()', 'error | (a | count())']) expect(isLogsQLStats(q), q).toBe(false)
  })
})
