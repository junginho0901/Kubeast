import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ range: vi.fn(), instant: vi.fn(), labels: vi.fn(), metrics: vi.fn(), logql: vi.fn(), logLabels: vi.fn() }))
vi.mock('../api', () => ({ queryApi: api, QUERY_BASE: '/obs', dashboardsApi: { list: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn() } }))

// a query that failed is refetched on mount and so reads as pending when drawn on the server: the kinds are set here
const kinds = vi.hoisted(() => ({ log: null as unknown, trace: null as unknown }))
vi.mock('../useLogStore', () => ({ useLogStore: () => kinds.log }))
vi.mock('../useTraceStore', () => ({ useTraceStore: () => kinds.trace }))

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import { ClusterContext } from '@/contexts/ClusterContext'
import { PageContextCtx, type PageContextValue } from '@/components/PageContext'
import ExplorePage from './ExplorePage'
import { panelRequests, storeWaits, type PanelContext } from '../queries'
import type { Panel } from '../model'

// Explore when a cluster's store kind is not known: a trace ID is still read when the features could not be read, a
// search is not; a run pressed while the kind is being read says so; a panel waits for its store kind and says why
// when it could not be read.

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

// the store kinds the cluster gave: null (not read yet) or 'unreadable' (the read failed)
function explore(query: string, features: null | 'failed') {
  kinds.log = kinds.trace = features === 'failed' ? 'unreadable' : null
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(['me'], { permissions_matrix: { 'kind-a': ['resource.dashboard.read', 'resource.dashboard.write'] }, cluster_namespaces: {} })
  qc.setQueryData(['clusters-accessible'], [{ id: 'kind-a', display_name: 'Kind A' }])
  return renderToStaticMarkup(
    createElement(MemoryRouter, { initialEntries: [`/explore?cluster=kind-a&store=tempo&${query}&from=now-1h&to=now`] },
      createElement(QueryClientProvider, { client: qc },
        createElement(I18nextProvider, { i18n },
          createElement(ClusterContext.Provider, { value: { currentCluster: 'kind-a', setCurrentCluster: () => {}, forgetCluster: () => {}, isSwitching: false } },
            createElement(PageContextCtx.Provider, { value: page }, createElement(ExplorePage)))))))
}

const ID = '4bf92f3577b34da6a3ce929d0e0e4736'
const SEARCH = encodeURIComponent('{ resource.service.name = "cart" }')

describe('Explore when the features of the cluster could not be read', () => {
  it('reads a trace ID all the same and says the kind is unknown for a search', () => {
    const byId = explore(`kind=traces&expr=${ID}`, 'failed')
    expect(byId).toContain('data-testid="explore-ran"')
    expect(byId).not.toContain('could not be read')
    const search = explore(`kind=table&expr=${SEARCH}`, 'failed')
    expect(search).not.toContain('data-testid="explore-ran"')
    expect(search).toContain('could not be read')
  })

  it('says the kind is being read while the features are not in', () => {
    const html = explore(`kind=table&expr=${SEARCH}`, null)
    expect(html).not.toContain('data-testid="explore-ran"')
    expect(html).toContain('Reading the kind of this cluster')
  })
})

describe('a panel and its store kinds', () => {
  const search: Panel = { kind: 'table', title: 'T', queries: [{ refId: 'A', store: 'tempo', expr: '{ resource.service.name = "cart" }' }] }
  const byId: Panel = { kind: 'traces', title: 'T', queries: [{ refId: 'A', store: 'tempo', expr: ID }] }
  const logs: Panel = { kind: 'logs', title: 'L', queries: [{ refId: 'A', store: 'loki', expr: '{a="b"}' }] }
  const hidden: Panel = { kind: 'logs', title: 'L', queries: [{ refId: 'A', store: 'loki', expr: '{a="b"}', hide: true }] }

  it('waits for the kind of the store its queries are read from, a trace ID and a hidden query excepted', () => {
    expect(storeWaits(search, null, null)).toEqual({ logStoreWaited: false, traceStoreWaited: true })
    expect(storeWaits(logs, null, null)).toEqual({ logStoreWaited: true, traceStoreWaited: false })
    expect(storeWaits(byId, null, null)).toEqual({ logStoreWaited: false, traceStoreWaited: false })
    expect(storeWaits(hidden, null, null).logStoreWaited).toBe(false)
    expect(storeWaits(search, 'loki', 'tempo')).toEqual({ logStoreWaited: false, traceStoreWaited: false })
    expect(storeWaits(search, null, 'unreadable').traceStoreWaited).toBe(false)
  })

  it('says why nothing was sent when the kind could not be read', () => {
    const t = i18n.t.bind(i18n)
    const to = Date.UTC(2026, 11, 8, 1, 0, 0)
    const ctx: PanelContext = { cluster: 'kind-a', fromMs: to - 3_600_000, toMs: to, widthPx: 600, scope: { variables: [], fromMs: to - 3_600_000, toMs: to }, traceStore: 'unreadable' }
    const requests = panelRequests(search, ctx)
    expect(requests[0]).toMatchObject({ kind: 'skipped', reason: 'storeUnreadable' })
    const note = t('dashboards.panel.skippedStoreUnreadable', { refId: 'A', store: 'tempo' })
    expect(note).toContain('tempo')
    expect(note).not.toContain('dashboards.panel')
  })
})
