import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { PageContextCtx, type PageContextValue } from '@/components/PageContext'
import { addDashboardsStrings } from './strings'
import { HistoryView } from './DashboardHistoryPage'
import type { DashboardEnvelope } from './model'
import type { Template } from './templates'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const page: PageContextValue = {
  pageType: 'other', pageTitle: '', path: '/', registerLayer: () => {}, unregisterLayer: () => {}, consumeContextChanged: () => false,
  getSnapshot: () => ({ pageType: 'other', pageTitle: '', path: '/', snapshotAt: '', contextChanged: false, overlays: [] }),
}
const tpl: Template = { id: 'k8s-nodes', title: 'Nodes', description: '', tags: [], requires: ['up'], panels: 1, dashboard: { apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard', metadata: { name: 'k8s-nodes', title: 'Nodes', scope: { cluster: '*' } }, spec: { time: { from: 'now-1h', to: 'now' }, panels: {}, layout: {} } } }
const env = (tags: string[]): DashboardEnvelope => ({
  dashboard: { apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard', metadata: { id: 'd1', name: 'mine', title: 'Mine', tags, scope: { cluster: '*' }, version: 3 }, spec: { time: { from: 'now-1h', to: 'now' }, panels: {}, layout: {} } },
  visibility: 'private', owner_user_id: 'u', created_at: '', updated_at: '',
})

function draw(tags: string[], perms: string[], withTemplates = true): string {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(['me'], { id: 'u', permissions_matrix: { '*': perms } })
  if (withTemplates) qc.setQueryData(['dashboards', 'templates'], { items: [tpl], tag_prefix: 'template:' })
  return renderToStaticMarkup(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: qc }, createElement(I18nextProvider, { i18n },
    createElement(PageContextCtx.Provider, { value: page }, createElement(HistoryView, { id: 'd1', envelope: env(tags), versions: [{ version: 3, author_user_id: 'u', message: '', created_at: '2026-12-01T00:00:00Z' }], loading: false, refreshing: false, onRefresh: () => {} }))))))
}

describe('"Back to the template" on the history screen', () => {
  const WRITE = ['resource.dashboard.read', 'resource.dashboard.write']
  it('is offered for a dashboard made from a template the service ships, to a person who may change it', () => {
    expect(draw(['template:k8s-nodes'], WRITE)).toContain('history-back-to-template')
  })
  it('is not offered without the tag, for a template the service no longer ships, without write, or before templates are read', () => {
    expect(draw(['ops'], WRITE)).not.toContain('history-back-to-template')
    expect(draw(['template:gone'], WRITE)).not.toContain('history-back-to-template')
    expect(draw(['template:k8s-nodes'], ['resource.dashboard.read'])).not.toContain('history-back-to-template')
    expect(draw(['template:k8s-nodes'], WRITE, false)).not.toContain('history-back-to-template')
  })
})
