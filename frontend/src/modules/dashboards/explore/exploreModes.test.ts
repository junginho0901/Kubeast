import { createElement, type FC, type ReactNode } from 'react'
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
import LogBuilderPanel from './builders/LogBuilderPanel'
import type { CompletionSource } from './source'

// The Code | Builder switch of the card (the log stores and Tempo have it, PromQL does not) and the builder that comes
// with it: one empty line to start from, no problem told before a line is filled, and no "Put in the box" button.
// The builder's changes and the example questions are in exploreModesChange.test.ts (they need a state-keeping render).

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const page: PageContextValue = {
  pageType: 'other', pageTitle: '', path: '/logs',
  registerLayer: () => {}, unregisterLayer: () => {}, consumeContextChanged: () => false,
  getSnapshot: () => ({ pageType: 'other', pageTitle: '', path: '/logs', snapshotAt: '', contextChanged: false, overlays: [] }),
}
type Props = { signal?: 'metrics' | 'logs' | 'traces'; drilldown?: ReactNode }
const PERMS = ['resource.dashboard.read', 'resource.dashboard.write', 'resource.prometheus.read', 'resource.pod.read', 'ai.tool.dashboards_assist']

function draw(signal: 'metrics' | 'logs', address: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(['me'], { permissions_matrix: { 'kind-a': PERMS }, cluster_namespaces: {} })
  qc.setQueryData(['clusters-accessible'], [{ id: 'kind-a', display_name: 'Kind A' }])
  qc.setQueryData(['cluster-features', 'kind-a'], { logSearch: { enabled: true, clusters: ['kind-a'], backend: 'loki' } })
  qc.setQueryData(['obs-prometheus-status', 'kind-a'], { available: true })
  return renderToStaticMarkup(
    createElement(MemoryRouter, { initialEntries: [address] },
      createElement(QueryClientProvider, { client: qc },
        createElement(I18nextProvider, { i18n },
          createElement(ClusterContext.Provider, { value: { currentCluster: 'kind-a', setCurrentCluster: () => {}, forgetCluster: () => {}, isSwitching: false } },
            createElement(PageContextCtx.Provider, { value: page }, createElement(ExplorePage as FC<Props>, { signal })))))))
}
const tag = (html: string, testId: string) => html.match(new RegExp(`<[a-z]+[^>]*data-testid="${testId}"[^>]*>`))?.[0] ?? ''

const source = { scope: undefined, suggest: async () => ({ items: [] }) } as unknown as CompletionSource

describe('the Code | Builder switch', () => {
  it('is drawn on Logs with Code pressed and Builder not, and not on Metrics', () => {
    const logs = draw('logs', '/logs?cluster=kind-a')
    expect(logs).toContain('data-testid="explore-mode"')
    expect(tag(logs, 'explore-mode-code')).toContain('aria-pressed="true"')
    expect(tag(logs, 'explore-builder-toggle')).toContain('aria-pressed="false"')
    expect(draw('metrics', '/metrics?cluster=kind-a')).not.toContain('data-testid="explore-mode"')
  })

  it('draws an empty builder as one empty line, with no problem and no "Put in the box" button', () => {
    const html = renderToStaticMarkup(
      createElement(I18nextProvider, { i18n }, createElement(LogBuilderPanel, { store: 'loki', source, value: '', onChange: () => {}, onRun: () => {}, attempted: 0 })),
    )
    expect(html.match(/data-testid="explore-builder-matcher"/g)).toHaveLength(1)
    expect(html).not.toContain('data-testid="explore-builder-problem"')
    expect(html).not.toContain('data-testid="explore-builder-apply"')
    expect(html).not.toContain('Put in the box')
    expect(html).toContain('Label filters')
  })

  it('tells a problem after Run was pressed on an empty builder', () => {
    const html = renderToStaticMarkup(
      createElement(I18nextProvider, { i18n }, createElement(LogBuilderPanel, { store: 'loki', source, value: '', onChange: () => {}, onRun: () => {}, attempted: 1 })),
    )
    expect(html).toContain('data-testid="explore-builder-problem"')
  })
})
