import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ range: vi.fn(), instant: vi.fn(), labels: vi.fn(), metrics: vi.fn(), logql: vi.fn(), logLabels: vi.fn() }))
vi.mock('../../api', () => ({ queryApi: api, QUERY_BASE: '/obs', dashboardsApi: { list: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn() } }))

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../../strings'
import { ClusterContext } from '@/contexts/ClusterContext'
import { PageContextCtx, type PageContextValue } from '@/components/PageContext'
import ExplorePage from '../ExplorePage'

// ExplorePage follows its address: it hands the hook the address's params, the chosen cluster and the run on screen, and
// a way to start the run it asks for. Without that call a span's "Logs for this span" opens the page with the old query.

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

function draw(address: string, perms = ['resource.dashboard.read', 'resource.prometheus.read'], labels?: object) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(['me'], { permissions_matrix: { 'kind-a': perms }, cluster_namespaces: {} })
  qc.setQueryData(['clusters-accessible'], [{ id: 'kind-a', display_name: 'Kind A' }])
  qc.setQueryData(['cluster-features', 'kind-a'], { logSearch: { enabled: true, clusters: ['kind-a'], backend: 'loki', ...(labels ? { labels } : {}) }, traceStore: { enabled: true, clusters: ['kind-a'], backend: 'tempo' } })
  qc.setQueryData(['obs-prometheus-status', 'kind-a'], { available: true })
  return renderToStaticMarkup(
    createElement(MemoryRouter, { initialEntries: [address] },
      createElement(QueryClientProvider, { client: qc },
        createElement(I18nextProvider, { i18n },
          createElement(ClusterContext.Provider, { value: { currentCluster: 'kind-a', setCurrentCluster: () => {}, forgetCluster: () => {}, isSwitching: false } },
            createElement(PageContextCtx.Provider, { value: page }, createElement(ExplorePage)))))))
}


describe('the Explore page split in two', () => {
  it('offers the split and draws one pane until it is asked for', () => {
    const html = draw('/explore?cluster=kind-a&store=prometheus&expr=up&from=1&to=2')
    expect(html).toContain('data-testid="explore-split-open"')
    expect(html).not.toContain('data-testid="explore-split-pane"')
    expect(html).not.toContain('data-testid="explore-split-query"')
  })

  it('draws the second pane when the address holds it, and no split button', () => {
    const html = draw('/explore?cluster=kind-a&store=prometheus&expr=up&from=1&to=2&split=1&split_store=prometheus&split_expr=up')
    expect(html).toContain('data-testid="explore-split-pane"')
    expect(html).toContain('data-testid="explore-split-link"')
    expect(html).toContain('data-testid="explore-split-close"')
    expect(html).not.toContain('data-testid="explore-split-open"')
  })

  it('makes no read while it draws: a correlation and the dashboards list are asked by a press', () => {
    api.range.mockClear(); api.instant.mockClear()
    const html = draw('/explore?cluster=kind-a&store=prometheus&expr=up&from=1&to=2&split=1&split_expr=up')
    expect(html).toContain('data-testid="explore-used-in-ask"')
    expect(html).not.toContain('data-testid="explore-used-in-list"')
    expect(html).not.toContain('data-testid="explore-correlate"')
    expect(api.range).not.toHaveBeenCalled()
    expect(api.instant).not.toHaveBeenCalled()
  })

  it("shows the second pane's Loki example in the log store's own label name, and none where no name is told", () => {
    const pane = (namespace?: string) => {
      const html = draw('/explore?cluster=kind-a&store=prometheus&expr=up&from=1&to=2&split=1&split_store=loki', ['resource.pod.read', 'resource.prometheus.read'], namespace === undefined ? undefined : { namespace, pod: '', container: '' })
      return html.slice(html.indexOf('data-testid="explore-split-pane"')).replaceAll('&quot;', '"')
    }
    expect(pane('k8s_namespace_name')).toContain('{k8s_namespace_name="web"}')
    expect(pane()).toContain('{namespace="web"}')
    expect(pane('')).not.toContain('="web"}')
  })

  it('does not offer the dashboards using a metric without the dashboard read grant, or for a log query', () => {
    expect(draw('/explore?cluster=kind-a&store=prometheus&expr=up&from=1&to=2', ['resource.prometheus.read'])).not.toContain('explore-used-in')
    expect(draw('/explore?cluster=kind-a&store=loki&expr=%7Bapp%3D%22web%22%7D&kind=logs&from=1&to=2', ['resource.dashboard.read', 'resource.pod.read'])).not.toContain('explore-used-in')
  })
})
