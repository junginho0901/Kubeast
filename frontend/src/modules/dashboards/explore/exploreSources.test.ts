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

// Explore draws only what the cluster has: the stores it offers, a quiet line for an address of a store it lacks, the
// time range as the view's picker, and the AI parts only where the AI is on and granted.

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

const LOGS = { logSearch: { enabled: true, clusters: ['kind-a'], backend: 'loki' } }
const TRACES = { traceStore: { enabled: true, clusters: ['kind-a'], backend: 'tempo' } }
const BASE = ['resource.dashboard.read', 'resource.pod.read']
const AI = 'ai.tool.dashboards_assist'

function draw(address: string, o: { features?: Record<string, unknown>; metrics?: boolean; perms?: string[]; names?: string[] }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  if (o.names) qc.setQueryData(['dashboards', 'explore', 'metrics', 'kind-a', '', '', 'kept'], { value: { available: true, metrics: o.names.map((name) => ({ name })) } })
  qc.setQueryData(['me'], { permissions_matrix: { 'kind-a': o.perms ?? BASE }, cluster_namespaces: {} })
  qc.setQueryData(['clusters-accessible'], [{ id: 'kind-a', display_name: 'Kind A' }])
  qc.setQueryData(['cluster-features', 'kind-a'], o.features ?? {})
  qc.setQueryData(['obs-prometheus-status', 'kind-a'], { available: o.metrics ?? false })
  return renderToStaticMarkup(
    createElement(MemoryRouter, { initialEntries: [address] },
      createElement(QueryClientProvider, { client: qc },
        createElement(I18nextProvider, { i18n },
          createElement(ClusterContext.Provider, { value: { currentCluster: 'kind-a', setCurrentCluster: () => {}, forgetCluster: () => {}, isSwitching: false } },
            createElement(PageContextCtx.Provider, { value: page }, createElement(ExplorePage)))))))
}

describe('Explore by the stores of the cluster', () => {
  it('draws no store choice when the cluster has one store, and the query box', () => {
    for (const o of [{ metrics: true }, { features: LOGS }, { features: TRACES }]) {
      const html = draw('/explore?cluster=kind-a', o)
      expect(html).not.toContain('data-testid="explore-store"')
      expect(html).not.toContain('data-testid="explore-store-missing"')
      expect(html).toContain('data-testid="explore-query"')
      expect(html).toContain('data-testid="explore-run"')
    }
  })

  it('opens an address without a store on the store the cluster has', () => {
    expect(draw('/explore?cluster=kind-a', { features: LOGS })).toContain('LogQL')
    expect(draw('/explore?cluster=kind-a', { features: TRACES })).toContain('A TraceQL query')
  })

  it('offers the stores there are, and none the cluster lacks', () => {
    const html = draw('/explore?cluster=kind-a', { metrics: true, features: LOGS })
    expect(html).toContain('data-testid="explore-store"')
    expect(html).not.toContain('Traces (TraceQL)</')
    const both = draw('/explore?cluster=kind-a', { metrics: true, features: { ...LOGS, ...TRACES } })
    expect(both).toContain('data-testid="explore-store"')
  })

  it('leaves logs and traces out for a person without the pod read grant', () => {
    const html = draw('/explore?cluster=kind-a&store=loki&expr=%7Bapp%3D%22x%22%7D', { metrics: true, features: { ...LOGS, ...TRACES }, perms: ['resource.dashboard.read'] })
    expect(html).toContain('data-testid="explore-store-missing"')
    expect(html).toContain('data-testid="explore-switch-prometheus"')
    expect(html).not.toContain('data-testid="explore-switch-loki"')
  })

  it('says a quiet line, runs nothing and shows no query box for a store the cluster lacks', () => {
    const html = draw('/explore?cluster=kind-a&store=loki&expr=%7Bapp%3D%22x%22%7D', { metrics: true })
    expect(html).toContain('data-testid="explore-store-missing-text"')
    expect(html).toContain('is not available on this cluster for you')
    expect(html).toContain('data-testid="explore-switch-prometheus"')
    for (const gone of ['explore-query', 'explore-run', 'explore-ran', 'dashboard-panel', 'explore-ai']) expect(html).not.toContain(`data-testid="${gone}"`)
    expect(html).not.toContain('not configured')
    expect(Object.values(api).map((f) => f.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
  })

  it('says there is nothing to explore when the cluster has no store', () => {
    const html = draw('/explore?cluster=kind-a', {})
    expect(html).toContain('This cluster has no data source you may read here.')
    expect(html).not.toContain('data-testid="explore-query"')
    expect(html).not.toContain('data-testid="explore-run"')
  })

  it('draws the view\'s time picker and its nudge buttons in place of the plain list', () => {
    const html = draw('/explore?cluster=kind-a&from=now-6h&to=now', { metrics: true })
    expect(html).toContain('data-testid="dashboard-time-range"')
    expect(html).toContain('Time range: Last 6h')
    for (const id of ['explore-range-back', 'explore-range-zoom-out', 'explore-range-forward']) expect(html).toContain(`data-testid="${id}"`)
    expect(html).not.toContain('data-testid="explore-time-range"')
  })
})

describe('Explore AI parts', () => {
  it('draws none where the AI is off or not granted', () => {
    expect(draw('/explore?cluster=kind-a', { metrics: true, features: { ai: { enabled: false } }, perms: [...BASE, AI, 'resource.dashboard.write'] })).not.toContain('data-testid="explore-ai"')
    expect(draw('/explore?cluster=kind-a', { metrics: true, perms: BASE })).not.toContain('data-testid="explore-ai"')
  })

  it('draws the example questions only for a person who may change dashboards, since a press asks the AI to write the query', () => {
    const reader = draw('/explore?cluster=kind-a', { metrics: true, perms: [...BASE, AI] })
    expect(reader).not.toContain('data-testid="explore-ai-q-a"')
    expect(reader).not.toContain('data-testid="explore-ai-write"')
    const unread = draw('/explore?cluster=kind-a', { metrics: true, perms: [...BASE, AI, 'resource.dashboard.write'] })
    // names not read yet: both questions are shown, as before
    expect(unread).toContain('data-testid="explore-ai-q-a"')
    expect(unread).toContain('data-testid="explore-ai-q-b"')
    const writer = draw('/explore?cluster=kind-a', { metrics: true, perms: [...BASE, AI, 'resource.dashboard.write'], names: ['container_cpu_usage_seconds_total'] })
    expect(writer).toContain('data-testid="explore-ai-q-a"')
    expect(writer).not.toContain('data-testid="explore-ai-q-b"')
    expect(writer).toContain('What is using the most CPU right now?')
  })

  it('draws the query writer for a person who may change dashboards, and no fix before a run failed', () => {
    const html = draw('/explore?cluster=kind-a', { metrics: true, perms: [...BASE, AI, 'resource.dashboard.write'] })
    expect(html).toContain('data-testid="explore-ai-write"')
    expect(html).toContain('data-testid="explore-ai-text"')
    expect(html).not.toContain('data-testid="explore-ai-fix"')
  })

  it('asks the model nothing while drawn', () => {
    draw('/explore?cluster=kind-a', { metrics: true, perms: [...BASE, AI, 'resource.dashboard.write'] })
    expect(Object.values(api).map((f) => f.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
  })
})
