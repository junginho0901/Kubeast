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
import ko from '@/i18n/locales/ko.json'
import { addDashboardsStrings } from '../strings'
import { ClusterContext } from '@/contexts/ClusterContext'
import { PageContextCtx, type PageContextValue } from '@/components/PageContext'
import { obsSourcesOf } from '@/utils/obsSources'
import type { ClusterFeatures } from '@/services/api'
import ExplorePage from './ExplorePage'
import { paneBlock } from './split/paneBlock'
import { storeStanding } from './explorePanel'
import { otherSignals } from '../ai/queryScope'
import { storeFacts } from '../ai/facts'
import { storesAbsent } from '../panelSources'
import { logStoreOf } from '../useLogStore'
import { traceStoreOf } from '../useTraceStore'

// A cluster whose list of registered clusters was not read, and does not name it: its log, trace and profile stores are
// not known. No screen says there is none, nothing is sent to them, and no screen waits for good.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const unread = { enabled: true, clusters: [], clustersUnread: true }
const listed = { enabled: true, clusters: ['other'] }
const features = (store: typeof unread | typeof listed) => ({ prometheus: { enabled: false }, logSearch: store, traceStore: store, profileStore: store }) as unknown as ClusterFeatures
const sources = (store: typeof unread | typeof listed) => obsSourcesOf({ cluster: 'kind-a', features: features(store), prometheus: undefined, permissionsReady: true, can: () => true })

describe('what is known of the stores', () => {
  it('is unknown with an unread list and off with a read one', () => {
    const not = sources(unread)
    for (const signal of ['logs', 'traces', 'profiles'] as const) expect(not[signal]).toMatchObject({ state: 'unknown', unread: true })
    const read = sources(listed)
    for (const signal of ['logs', 'traces', 'profiles'] as const) {
      expect(read[signal].state).toBe('off')
      expect(read[signal]).not.toHaveProperty('unread')
    }
    expect(obsSourcesOf({ cluster: 'other', features: features(unread as never), prometheus: undefined, permissionsReady: true, can: () => true }).logs.state).toBe('unknown')
    expect(sources({ ...unread, clusters: ['kind-a'] } as never).logs.state).toBe('on')
  })

  it('blocks a pane as unreadable, hides no panel as storeless and tells the AI nothing of them', () => {
    const not = sources(unread)
    const logStore = logStoreOf(features(unread), 'kind-a')
    const traceStore = traceStoreOf(features(unread), 'kind-a')
    expect([logStore, traceStore]).toEqual(['unreadable', 'unreadable'])
    expect(logStoreOf(features(listed), 'kind-a')).toBe('loki')
    for (const store of ['loki', 'tempo'] as const) expect(paneBlock(store, '', { standing: storeStanding(not, store), logStore, traceStore })).toBe('unreadable')
    expect(storesAbsent({ kind: 'logs', title: 'T', queries: [{ refId: 'A', store: 'loki', expr: '{a="b"}' }] }, not)).toBe(false)
    expect(otherSignals(not, 'prometheus')).toBeUndefined()
    expect(storeFacts(not)).toEqual([])
    expect(otherSignals(sources(listed), 'prometheus')).toEqual([])
  })
})

const page: PageContextValue = {
  pageType: 'other', pageTitle: '', path: '/explore',
  registerLayer: () => {}, unregisterLayer: () => {}, consumeContextChanged: () => false,
  getSnapshot: () => ({ pageType: 'other', pageTitle: '', path: '/explore', snapshotAt: '', contextChanged: false, overlays: [] }),
}

function explore(query: string, value: ClusterFeatures) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(['me'], { permissions_matrix: { 'kind-a': ['resource.dashboard.read', 'resource.pod.read'] }, cluster_namespaces: {} })
  qc.setQueryData(['clusters-accessible'], [{ id: 'kind-a', display_name: 'Kind A' }])
  qc.setQueryData(['cluster-features', 'kind-a'], value)
  return renderToStaticMarkup(
    createElement(MemoryRouter, { initialEntries: [`/explore?cluster=kind-a&${query}&from=now-1h&to=now`] },
      createElement(QueryClientProvider, { client: qc },
        createElement(I18nextProvider, { i18n },
          createElement(ClusterContext.Provider, { value: { currentCluster: 'kind-a', setCurrentCluster: () => {}, forgetCluster: () => {}, isSwitching: false } },
            createElement(PageContextCtx.Provider, { value: page }, createElement(ExplorePage)))))))
}

describe('Explore of a cluster whose list of stores was not read', () => {
  const unreadText = () => i18n.t('dashboards.explore.storeUnreadable')

  it('runs no query and no trace ID, says why and does not wait, also for a store named by the address', () => {
    for (const query of ['store=loki&expr=%7Ba%3D%22b%22%7D', 'store=tempo&expr=abcdef0123456789abcdef0123456789', 'store=loki&source=eu&expr=%7Ba%3D%22b%22%7D', 'store=tempo&source=eu&expr=%7B%7D']) {
      const html = explore(query, features(unread)).replaceAll('&#x27;', "'")
      expect(html, query).not.toContain('data-testid="explore-ran"')
      expect(html, query).toContain(unreadText())
      expect(html, query).not.toContain(i18n.t('dashboards.explore.storeWaited'))
      expect(html, query).not.toContain('data-testid="explore-store-missing-text"')
    }
  })
})

describe('the check list line of a store Kubeast does not read', () => {
  it('does not say the cluster has none', () => {
    for (const bundle of [en, ko]) {
      const said = JSON.stringify(bundle)
      expect(said).not.toContain('this cluster has no store for it')
      expect(said).not.toContain('이 클러스터에 저장소가 없음')
    }
    expect(JSON.stringify(en)).toContain('"no_store":"Kubeast reads no such store for this cluster"')
  })
})
