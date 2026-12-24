import { afterEach, describe, expect, it, vi } from 'vitest'

// The AI buttons inside the dashboard view (a log line's drawer, the inspector, the notes) work on the cluster the view reads
// and the dashboard's id, not on the cluster chosen in the header: the view page, run in react-dom as scopeNamespacesView.test.ts
// runs it, sets the scope the buttons read (AskNote.tsx AskNoteScope), which is recorded here in place of the buttons.

const seen = vi.hoisted(() => ({ scopes: [] as Array<{ cluster: string; dashboardId: string | undefined }>, scopeCluster: 'c2' }))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('./ai/AskNote', () => ({
  default: () => null,
  AskNoteScope: (p: { cluster: string; dashboardId?: string; children?: unknown }) => {
    seen.scopes.push({ cluster: p.cluster, dashboardId: p.dashboardId })
    return p.children ?? null
  },
}))
vi.mock('./screenHooks', () => ({
  useAfter: () => false,
  useNearScreen: () => [{ current: null }, true],
  usePageVisible: () => true,
  useWidth: () => [{ current: null }, 800],
}))
vi.mock('./usePanelResult', () => ({
  usePanelResult: () => ({ result: { frames: [], moreSeries: 0, logs: [], logsTruncated: false }, loading: false, refreshing: false, unavailable: false }),
}))
vi.mock('./WhyEmpty', () => ({ default: () => null }))
vi.mock('./useLogStore', () => ({ useLogStore: () => 'loki' }))
vi.mock('./useTraceStore', () => ({ useTraceStore: () => 'tempo' }))
vi.mock('@/hooks/useObsSources', async () => {
  const { obsSourcesOf } = await import('@/utils/obsSources')
  return { useObsSources: () => obsSourcesOf({ cluster: '', features: undefined, prometheus: undefined, can: () => true }) }
})
vi.mock('./exemplars', async (importActual) => ({ ...(await importActual<Record<string, unknown>>()), useExemplars: () => null }))
vi.mock('./RefreshControls', () => ({ default: () => null }))
vi.mock('./TimeRangePicker', () => ({ default: () => null }))
vi.mock('./VariablesBar', () => ({ default: () => null }))
vi.mock('./ViewMenu', () => ({ default: () => null }))
vi.mock('@/components/ModalFrame', () => ({ ModalFrame: (props: { children?: unknown }) => props.children ?? null }))
vi.mock('./ExportDialog', () => ({ default: () => null }))
vi.mock('./AlertLaneStrip', () => ({ default: () => null }))
vi.mock('@/modules/useModulesOn', () => ({ useModulesOn: () => ({ names: [], known: true }) }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true, namespacesOn: () => null, permissions: {} }) }))
vi.mock('./api', () => ({
  dashboardsApi: { get: async () => ({ dashboard: dashboard(), visibility: 'shared', owner_user_id: 'u', created_at: '', updated_at: '' }) },
  queryApi: new Proxy({}, { get: () => () => new Promise(() => {}) }),
  QUERY_BASE: '/obs',
}))
vi.mock('@/services/api', () => ({ api: { me: async () => ({ email: 'a@b.c' }) } }))
// the header chooses c1
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: [], isFetched: true }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: undefined }), useAIState: () => 'off' }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/utils/floatingChatDraft', () => ({ openFloatingChatWith: () => undefined }))

function dashboard() {
  return {
    apiVersion: 'v1', kind: 'Dashboard',
    metadata: { id: 'd-1', title: 'Ops', version: 1, scope: { cluster: seen.scopeCluster } },
    spec: {
      time: { from: 'now-1h', to: 'now' }, refresh: '', variables: [],
      panels: { p: { kind: 'timeseries', title: 'P', queries: [{ refId: 'A', expr: 'up' }] } },
      layout: { items: [{ panel: 'p', x: 0, y: 0, w: 12, h: 6 }] },
    },
  }
}

import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { mount, type Mounted } from './renderTest'
import DashboardViewPage from './DashboardViewPage'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  seen.scopes = []
  seen.scopeCluster = 'c2'
})

async function view() {
  mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, { initialEntries: ['/dashboards/d-1'] }, createElement(Routes, null, createElement(Route, { path: '/dashboards/:id', element: createElement(DashboardViewPage) })))))
  await mounted.settle()
}

describe('the cluster the AI buttons of the dashboard view work on', () => {
  it('is the dashboard\'s own cluster and its id when the header chooses another', async () => {
    seen.scopeCluster = 'c2'
    await view()
    expect(seen.scopes.length).toBeGreaterThan(0)
    for (const s of seen.scopes) expect(s).toEqual({ cluster: 'c2', dashboardId: 'd-1' })
  })

  it('is the cluster chosen in the header when the dashboard is of every cluster', async () => {
    seen.scopeCluster = '*'
    await view()
    expect(seen.scopes.length).toBeGreaterThan(0)
    for (const s of seen.scopes) expect(s).toEqual({ cluster: 'c1', dashboardId: 'd-1' })
  })
})
