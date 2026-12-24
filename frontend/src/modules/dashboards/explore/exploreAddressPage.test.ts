import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ range: vi.fn(), instant: vi.fn(), labels: vi.fn(), metrics: vi.fn(), logql: vi.fn(), logLabels: vi.fn() }))
vi.mock('../api', () => ({ queryApi: api, QUERY_BASE: '/obs', dashboardsApi: { list: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn() } }))
// the page's own use of the hook is what is held here: the real hook runs, and the spy records how the page calls it
const hook = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>> }))
vi.mock('./exploreAddress', async (original) => {
  const actual = await original<typeof import('./exploreAddress')>()
  return { ...actual, useAddressRun: (o: Parameters<typeof actual.useAddressRun>[0]) => { hook.calls.push(o as unknown as Record<string, unknown>); return actual.useAddressRun(o) } }
})

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import { ClusterContext } from '@/contexts/ClusterContext'
import { PageContextCtx, type PageContextValue } from '@/components/PageContext'
import ExplorePage from './ExplorePage'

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

function draw(address: string, perms = ['resource.dashboard.read', 'resource.prometheus.read']) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(['me'], { permissions_matrix: { 'kind-a': perms }, cluster_namespaces: {} })
  qc.setQueryData(['clusters-accessible'], [{ id: 'kind-a', display_name: 'Kind A' }])
  qc.setQueryData(['cluster-features', 'kind-a'], { logSearch: { enabled: true, clusters: ['kind-a'], backend: 'loki' }, traceStore: { enabled: true, clusters: ['kind-a'], backend: 'tempo' } })
  qc.setQueryData(['obs-prometheus-status', 'kind-a'], { available: true })
  return renderToStaticMarkup(
    createElement(MemoryRouter, { initialEntries: [address] },
      createElement(QueryClientProvider, { client: qc },
        createElement(I18nextProvider, { i18n },
          createElement(ClusterContext.Provider, { value: { currentCluster: 'kind-a', setCurrentCluster: () => {}, forgetCluster: () => {}, isSwitching: false } },
            createElement(PageContextCtx.Provider, { value: page }, createElement(ExplorePage)))))))
}

describe('the Explore page and its address', () => {
  it('asks the address hook for the run the address names, on the chosen cluster, with a way to start it', () => {
    hook.calls.length = 0
    draw('/explore?cluster=kind-a&store=prometheus&expr=up&from=1&to=2')
    expect(hook.calls.length).toBeGreaterThan(0)
    const last = hook.calls[hook.calls.length - 1]
    expect(last.cluster).toBe('kind-a')
    expect((last.params as URLSearchParams).get('expr')).toBe('up')
    expect(last.defaults).toEqual({ from: expect.any(String), to: expect.any(String) })
    expect(typeof last.start).toBe('function')
    expect(last.ran).toMatchObject({ store: 'prometheus', expr: 'up', cluster: 'kind-a', namespace: '' })
  })
})

describe('the Explore page on a link of one namespace', () => {
  const WRITER = ['resource.dashboard.read', 'resource.dashboard.write', 'resource.pod.read']
  const LOGS = '/explore?cluster=kind-a&store=loki&expr=%7Bapp%3D%22web%22%7D&kind=logs&from=1&to=2'

  it('runs a log query on that namespace, shows it as a chip and does not offer the run as a dashboard panel', () => {
    hook.calls.length = 0
    const html = draw(`${LOGS}&namespace=apps`, WRITER)
    expect(hook.calls[hook.calls.length - 1].ran).toMatchObject({ store: 'loki', namespace: 'apps' })
    expect(html).toContain('data-testid="explore-namespace"')
    expect(html).toContain('namespace: apps')
    expect(html).toContain('data-testid="explore-namespace-clear"')
    expect(html).not.toContain('data-testid="explore-add"')
    expect(html).toContain('data-testid="explore-add-hidden"')
  })

  it('offers "Add to dashboard" for the same run without a namespace', () => {
    const html = draw(LOGS, WRITER)
    expect(html).not.toContain('data-testid="explore-namespace"')
    expect(html).toContain('data-testid="explore-add"')
  })

  it('does not run a metrics query or a name that is no namespace, and says so', () => {
    for (const address of ['/explore?cluster=kind-a&store=prometheus&expr=up&from=1&to=2&namespace=apps', `${LOGS}&namespace=Apps`, `${LOGS}&namespace=a%2Fb`]) {
      hook.calls.length = 0
      const html = draw(address, WRITER)
      expect(hook.calls[hook.calls.length - 1].ran, address).toBeNull()
      expect(html, address).toContain('data-testid="explore-notice"')
      expect(html, address).toContain('only a log or trace query takes')
      expect(html, address).toContain('data-testid="explore-not-run"')
    }
  })
})
