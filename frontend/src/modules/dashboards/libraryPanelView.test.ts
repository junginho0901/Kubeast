import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'

// A linked panel whose library panel's content was not given (too large for a read to fill in, or not readable by this
// person, or gone) says why on the dashboard, in a sentence: not "No data", which would say a query ran and was empty.

vi.mock('./screenHooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./screenHooks')>()
  return { ...actual, useNearScreen: () => [{ current: null }, true], useWidth: () => [{ current: null }, 600], usePageVisible: () => true }
})

import en from '@/i18n/locales/en.json'
import { ClusterContext } from '@/contexts/ClusterContext'
import { PageContextCtx, type PageContextValue } from '@/components/PageContext'
import { addDashboardsStrings } from './strings'
import DashboardViewPage from './DashboardViewPage'
import { resolveVariables } from './variableState'
import type { DashboardEnvelope } from './model'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const ID = '00000000-0000-4000-8000-000000000007'
const NOW = Date.now()
const CLUSTERS = [{ id: 'kind-a', display_name: 'Kind A' }]

const envelope: DashboardEnvelope = {
  dashboard: {
    apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard',
    metadata: { id: ID, name: 'pods', title: 'Pods', scope: { cluster: '*' }, version: 2 },
    spec: {
      time: { from: 'now-1h', to: 'now' },
      variables: [{ name: 'cluster', kind: 'cluster' }],
      panels: {
        big: { kind: 'timeseries', libraryPanel: { id: '00000000-0000-4000-8000-0000000000aa', name: 'Big CPU', version: 3, uses: 2, tooLarge: true } },
        bigtext: { kind: 'text', libraryPanel: { id: '00000000-0000-4000-8000-0000000000ab', name: 'Runbook', version: 1, uses: 1, tooLarge: true } },
        gone: { kind: 'timeseries', libraryPanel: { id: '00000000-0000-4000-8000-0000000000ac', missing: true } },
      } as never,
      layout: { items: [{ panel: 'big', x: 0, y: 0, w: 12, h: 8 }, { panel: 'bigtext', x: 12, y: 0, w: 12, h: 8 }, { panel: 'gone', x: 0, y: 8, w: 12, h: 8 }] },
    },
  },
  visibility: 'shared', owner_user_id: 'u1', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-03T00:00:00Z',
}

const page: PageContextValue = {
  pageType: 'other', pageTitle: '', path: `/dashboards/${ID}`,
  registerLayer: () => {}, unregisterLayer: () => {}, consumeContextChanged: () => false,
  getSnapshot: () => ({ pageType: 'other', pageTitle: '', path: `/dashboards/${ID}`, snapshotAt: '', contextChanged: false, overlays: [] }),
}

async function draw(): Promise<string> {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(['dashboards', 'one', ID], envelope)
  qc.setQueryData(['me'], { id: 'u1', name: 'me', permissions_matrix: { '*': ['resource.dashboard.read'] } })
  qc.setQueryData(['clusters-accessible'], CLUSTERS)
  qc.setQueryDefaults(['dashboards', 'variables'], {
    initialData: await resolveVariables(envelope.dashboard.spec.variables ?? [], {
      fromMs: NOW - 3_600_000, toMs: NOW, clusters: CLUSTERS.map((c) => ({ id: c.id, name: c.display_name })),
      scopeCluster: '*', selectedCluster: 'kind-a', selections: { cluster: ['kind-a'] },
    }, async () => { throw new Error('no query variable here') }),
  })
  return renderToStaticMarkup(
    createElement(MemoryRouter, { initialEntries: [`/dashboards/${ID}?var-cluster=kind-a`] },
      createElement(QueryClientProvider, { client: qc },
        createElement(I18nextProvider, { i18n },
          createElement(ClusterContext.Provider, { value: { currentCluster: 'kind-a', setCurrentCluster: () => {}, forgetCluster: () => {}, isSwitching: false } },
            createElement(PageContextCtx.Provider, { value: page },
              createElement(Routes, null, createElement(Route, { path: '/dashboards/:id', element: createElement(DashboardViewPage) }))))))))
}

function textOf(html: string, name: string): string {
  const i = html.indexOf(`data-panel="${name}"`)
  const j = html.indexOf('</section>', i)
  return html.slice(i, j).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
}

describe('a linked panel whose library panel was not read', () => {
  it('says why in a sentence, whatever the panel kind, and never "No data"', async () => {
    const html = await draw()
    for (const name of ['big', 'bigtext']) {
      expect(textOf(html, name)).toContain('too large to load')
      expect(textOf(html, name)).not.toContain('No data')
    }
    expect(textOf(html, 'gone')).toContain('You may not read this library panel')
    expect(textOf(html, 'gone')).not.toContain('No data')
  })
})
