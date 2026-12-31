import { afterEach, describe, expect, it, vi } from 'vitest'

// A heatmap's chosen area is kept in the page's address under hm.<panel name>: it stays through the range picker and a variable
// pick, a zoom to a new time takes it out in the same write, and a copied link carries it. The panel frame is a part that
// records the actions it was given.

const seen = vi.hoisted(() => ({
  actions: null as null | { area?: { value: string | null; set: (text: string | null) => void }; zoom?: (a: number, b: number) => void; copyLink?: () => void },
  choose: null as null | ((name: string, values: string[]) => void),
  range: null as null | ((r: { from: string; to: string }) => void),
}))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('./panels/useNavSources', () => ({ useNavSources: () => ({ offered: [], metrics: false }) }))
vi.mock('./PanelFrame', () => ({ default: (props: { actions?: typeof seen.actions }) => { seen.actions = props.actions ?? null; return null } }))
vi.mock('./RefreshControls', () => ({ default: () => null }))
vi.mock('./TimeRangePicker', () => ({ default: (props: { onRange: (r: { from: string; to: string }) => void }) => { seen.range = props.onRange; return null } }))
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
      panels: { p1: { kind: 'heatmap', title: 'Latency', queries: [{ refId: 'A', expr: 'up' }] } },
      layout: { items: [{ panel: 'p1', x: 0, y: 0, w: 12, h: 6 }] },
    },
  }
}

let mounted: Mounted | null = null
let written: string[] = []
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  seen.actions = null
  seen.choose = null
  seen.range = null
  written = []
})

async function open(search: string) {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { written.push(text) } } })
  const router = createMemoryRouter([{ path: '/dashboards/preview/:approvalId', element: createElement(DashboardPreviewPage) }], { initialEntries: [`/dashboards/preview/ap1${search}`] })
  mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(RouterProvider, { router })))
  await mounted.settle()
  return router
}

describe('a heatmap area in the dashboard page address', () => {
  it('is read from the address and written back under hm.<panel name>', async () => {
    const router = await open('?hm.p1=a')
    expect(seen.actions?.area?.value).toBe('a')
    seen.actions?.area?.set('b')
    await mounted?.settle()
    expect(new URLSearchParams(router.state.location.search).get('hm.p1')).toBe('b')
    seen.actions?.area?.set(null)
    await mounted?.settle()
    expect(new URLSearchParams(router.state.location.search).has('hm.p1')).toBe(false)
  })

  it('stays through the range picker and a variable pick', async () => {
    const router = await open('?var-env=dev&hm.p1=a')
    seen.range?.({ from: 'now-6h', to: 'now' })
    await mounted?.settle()
    seen.choose?.('env', ['prod'])
    await mounted?.settle()
    const p = new URLSearchParams(router.state.location.search)
    expect(p.get('from')).toBe('now-6h')
    expect(p.get('var-env')).toBe('prod')
    expect(p.get('hm.p1')).toBe('a')
  })

  it('is taken out in the same write as a zoom to a new time', async () => {
    const router = await open('?hm.p1=a')
    seen.actions?.zoom?.(1000, 2000)
    await mounted?.settle()
    const p = new URLSearchParams(router.state.location.search)
    expect(p.get('from')).toBe('1000')
    expect(p.get('to')).toBe('2000')
    expect(p.has('hm.p1')).toBe(false)
  })

  it('goes into a copied link', async () => {
    await open('?hm.p1=a')
    seen.actions?.copyLink?.()
    await mounted?.settle()
    expect(written).toHaveLength(1)
    expect(new URLSearchParams(written[0].split('?')[1]).get('hm.p1')).toBe('a')
  })
})
