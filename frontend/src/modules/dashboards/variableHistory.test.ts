import { afterEach, describe, expect, it, vi } from 'vitest'

// A value picked in a variable is one step of the browser's history: Back gives the value before. The page runs in
// react-dom with the DOM parts of renderTest.ts, the variable bar is a part that records what it was given.

const seen = vi.hoisted(() => ({ choose: null as null | ((name: string, values: string[]) => void) }))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('./panels/useNavSources', () => ({ useNavSources: () => ({ offered: [], metrics: false }) }))
vi.mock('./PanelFrame', () => ({ default: () => null }))
vi.mock('./RefreshControls', () => ({ default: () => null }))
vi.mock('./TimeRangePicker', () => ({ default: () => null }))
vi.mock('./VariablesBar', () => ({ default: (props: { onChange: (name: string, values: string[]) => void }) => { seen.choose = props.onChange; return null } }))
vi.mock('./ViewMenu', () => ({ default: () => null }))
vi.mock('./NotesBar', () => ({ default: () => null }))
vi.mock('@/components/ui/Dialog', () => ({ Dialog: (props: { children?: unknown }) => props.children ?? null }))
vi.mock('./ExportDialog', () => ({ default: () => null }))
vi.mock('./api', () => ({ dashboardsApi: { get: async () => { throw new Error('a stored dashboard was read') } } }))
vi.mock('@/services/api/ai', () => ({ aiApi: { getToolApproval: async () => ({ id: 'ap1', tool: 'dashboards_create', status: 'pending', cluster: 'kind-a', created_at: '', args: { dashboard: doc() } }) } }))
vi.mock('@/services/api', () => ({ api: { me: async () => ({ email: 'a@b.c', permissions_matrix: { '*': ['*'] } }) } }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'kind-a' }) }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: [], isFetched: true }) }))
vi.mock('./useGrafanaAnnotations', () => import('./noGrafanaAnnotations'))
vi.mock('./useProbeStoresOff', () => ({ useProbeStoresOff: () => ({ logs: false, traces: false }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: undefined }), useAIState: () => 'off' }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/utils/floatingChatDraft', () => ({ openFloatingChatWith: () => undefined }))

import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'

import { mount, type Mounted } from './renderTest'
import DashboardPreviewPage from './DashboardPreviewPage'

function doc() {
  return {
    apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard',
    metadata: { name: 'ops', title: 'Ops draft', scope: { cluster: 'kind-a' } },
    spec: {
      time: { from: 'now-1h', to: 'now' }, variables: [{ name: 'env', kind: 'custom', options: [{ text: 'prod', value: 'prod' }, { text: 'dev', value: 'dev' }] }],
      panels: { p1: { kind: 'timeseries', title: 'CPU', queries: [{ refId: 'A', expr: 'up' }] } },
      layout: { items: [{ panel: 'p1', x: 0, y: 0, w: 12, h: 6 }] },
    },
  }
}

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  seen.choose = null
})

describe('a variable picked on the dashboard page', () => {
  it('is a step of the history, and Back gives the value before', async () => {
    const router = createMemoryRouter([{ path: '/dashboards/preview/:approvalId', element: createElement(DashboardPreviewPage) }], { initialEntries: ['/dashboards/preview/ap1?var-env=dev'] })
    mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(RouterProvider, { router })))
    await mounted.settle()
    expect(seen.choose).not.toBeNull()
    seen.choose?.('env', ['prod'])
    await mounted.settle()
    expect(router.state.historyAction).toBe('PUSH')
    expect(router.state.location.search).toContain('var-env=prod')
    await router.navigate(-1)
    await mounted.settle()
    expect(router.state.location.search).toContain('var-env=dev')
  })
})
