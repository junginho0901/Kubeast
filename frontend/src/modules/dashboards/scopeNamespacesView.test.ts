import { afterEach, describe, expect, it, vi } from 'vitest'

// A dashboard that names namespaces (metadata.scope.namespaces) is read through them by a person whose grant on its cluster is
// limited to namespaces: the view page gives each panel's Prometheus reads those namespaces (the pool's ?namespaces=, which
// narrows the grant to them). A person with the whole cluster gets requests with no such field: their bytes are as before. The
// view page runs in react-dom with a few DOM parts (renderTest.ts), with the panel read replaced by a recorder of its requests.

const seen = vi.hoisted(() => ({ requests: [] as Array<Record<string, unknown>>, limited: null as null | string[], scopeNamespaces: ['a', 'b'] as string[] | undefined }))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('./screenHooks', () => ({
  useAfter: () => false,
  useNearScreen: () => [{ current: null }, true],
  usePageVisible: () => true,
  useWidth: () => [{ current: null }, 800],
}))
vi.mock('./usePanelResult', () => ({
  usePanelResult: (requests: Array<Record<string, unknown>>) => {
    seen.requests.push(...requests)
    return { result: { frames: [], moreSeries: 0, logs: [], logsTruncated: false }, loading: false, refreshing: false, unavailable: false }
  },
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
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true, namespacesOn: () => seen.limited, permissions: {} }) }))
vi.mock('./api', () => ({
  dashboardsApi: { get: async () => ({ dashboard: dashboard(), visibility: 'shared', owner_user_id: 'u', created_at: '', updated_at: '' }) },
  queryApi: new Proxy({}, { get: () => () => new Promise(() => {}) }),
  QUERY_BASE: '/obs',
}))
vi.mock('@/services/api', () => ({ api: { me: async () => ({ email: 'a@b.c' }) } }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'kind-a' }) }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: [], isFetched: true }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: undefined }), useAIState: () => 'off' }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/utils/floatingChatDraft', () => ({ openFloatingChatWith: () => undefined }))

function dashboard() {
  return {
    apiVersion: 'v1', kind: 'Dashboard',
    metadata: { id: 'd-1', title: 'Ops', version: 1, scope: { cluster: 'kind-a', ...(seen.scopeNamespaces ? { namespaces: seen.scopeNamespaces } : {}) } },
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
  seen.requests = []
  seen.limited = null
  seen.scopeNamespaces = ['a', 'b']
})

async function view() {
  mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, { initialEntries: ['/dashboards/d-1'] }, createElement(Routes, null, createElement(Route, { path: '/dashboards/:id', element: createElement(DashboardViewPage) })))))
  await mounted.settle()
}
const promRequests = () => seen.requests.filter((r) => r.kind === 'prometheus')

describe('the namespaces a dashboard names', () => {
  it('go into the Prometheus reads of a person limited to namespaces', async () => {
    seen.limited = ['a', 'b', 'c']
    await view()
    expect(promRequests().length).toBeGreaterThan(0)
    for (const r of promRequests()) expect(r.namespaces).toEqual(['a', 'b'])
  })

  it('go into no read of a person with the whole cluster, whose requests carry no such field', async () => {
    seen.limited = null
    await view()
    expect(promRequests().length).toBeGreaterThan(0)
    for (const r of promRequests()) expect('namespaces' in r).toBe(false)
  })

  it('go into no read of a limited person when the dashboard names none', async () => {
    seen.limited = ['a']
    seen.scopeNamespaces = undefined
    await view()
    expect(promRequests().length).toBeGreaterThan(0)
    for (const r of promRequests()) expect('namespaces' in r).toBe(false)
  })
})
