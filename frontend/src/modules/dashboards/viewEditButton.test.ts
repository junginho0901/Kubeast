import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))

import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { ClusterContext } from '@/contexts/ClusterContext'
import { addDashboardsStrings } from './strings'
import DashboardViewPage from './DashboardViewPage'
import type { DashboardEnvelope } from './model'

// The view's Edit button turns on editing of a draft in place; it does not open the Edit screen, so it is a button of
// another function and its words follow the language. The Import screen's link to the Edit screen is that screen's
// name and the button that opens it, which stay English in every language.

const ID = '00000000-0000-4000-8000-000000000042'
const READ = 'resource.dashboard.read'
const WRITE = 'resource.dashboard.write'
const envelope: DashboardEnvelope = {
  dashboard: {
    apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard',
    metadata: { id: ID, name: 'nodes', title: 'Nodes', scope: { cluster: 'c1' }, version: 3 },
    spec: { time: { from: 'now-6h', to: 'now' }, panels: {}, layout: {} },
  },
  visibility: 'shared', owner_user_id: 'u1', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-03T00:00:00Z',
}

const instances = { en: i18next.createInstance(), ko: i18next.createInstance() }
beforeAll(async () => {
  await instances.en.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(instances.en)
  await instances.ko.use(initReactI18next).init({ lng: 'ko', resources: { ko: { translation: ko } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(instances.ko)
})

function viewIn(lng: 'en' | 'ko'): string {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(['me'], { id: 'u1', name: 'me', permissions_matrix: { c1: [READ, WRITE] } })
  qc.setQueryData(['dashboards', 'one', ID], envelope)
  qc.setQueryData(['clusters-accessible'], [{ id: 'c1', display_name: 'Cluster one' }])
  qc.setQueryDefaults(['dashboards', 'variables'], { initialData: [] })
  return renderToStaticMarkup(
    createElement(MemoryRouter, { initialEntries: [`/dashboards/${ID}`] },
      createElement(QueryClientProvider, { client: qc },
        createElement(I18nextProvider, { i18n: instances[lng] },
          createElement(ClusterContext.Provider, { value: { currentCluster: 'c1', setCurrentCluster: () => {}, forgetCluster: () => {}, isSwitching: false } },
            createElement(Routes, null, createElement(Route, { path: '/dashboards/:id', element: createElement(DashboardViewPage) })))))))
}

const buttonText = (html: string) => /data-testid="dashboard-edit"[^>]*>([^<]*)</.exec(html)?.[1]

describe('the Edit button of the view', () => {
  it('reads Edit in English and the language\'s own word in Korean', () => {
    expect(buttonText(viewIn('en'))).toBe('Edit')
    expect(buttonText(viewIn('ko'))).toBe('편집')
  })

  it('leaves the Edit screen\'s name English in both languages (the Import screen\'s link)', () => {
    expect(instances.ko.t('dashboards.view.edit')).toBe('Edit')
    expect(instances.en.t('dashboards.view.edit')).toBe('Edit')
  })
})
