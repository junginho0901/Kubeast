import { afterEach, describe, expect, it, vi } from 'vitest'

// The preview of an AI draft (DashboardPreviewPage): a waiting card's document drawn as the view draws a dashboard, and
// nothing else of a dashboard's page: no Edit, no history, no Export, no read of a stored dashboard. The page runs in
// react-dom with the DOM parts of renderTest.ts; the panels and the menus are parts that record what they were given.

const seen = vi.hoisted(() => ({
  frames: [] as Array<Record<string, unknown>>,
  menu: null as null | { items: Array<{ key: string }> },
  approval: null as null | Record<string, unknown>,
  failWith: null as null | number,
  approvalReads: [] as string[],
  dashboardReads: 0,
  // the library variables the service holds, and the label values asked of the store
  library: {} as Record<string, unknown>,
  labelReads: [] as string[],
}))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('./panels/useNavSources', () => ({ useNavSources: () => ({ offered: [], metrics: false }) }))
vi.mock('./PanelFrame', () => ({ default: (props: Record<string, unknown>) => { seen.frames.push(props); return null } }))
vi.mock('./RefreshControls', () => ({ default: () => null }))
vi.mock('./TimeRangePicker', () => ({ default: () => null }))
vi.mock('./VariablesBar', () => ({ default: () => null }))
vi.mock('./ViewMenu', () => ({ default: (props: { items: Array<{ key: string }> }) => { seen.menu = props; return null } }))
vi.mock('./NotesBar', () => ({ default: () => { seen.dashboardReads++; return null } }))
vi.mock('@/components/ui/Dialog', () => ({ Dialog: (props: { children?: unknown }) => props.children ?? null }))
vi.mock('./ExportDialog', () => ({ default: () => null }))
vi.mock('./api', () => ({
  dashboardsApi: { get: async () => { seen.dashboardReads++; throw new Error('a stored dashboard was read') } },
  queryApi: { labels: async (_cluster: string, req: { label: string }) => { seen.labelReads.push(req.label); return { values: ['prod'] } } },
  traceApi: {},
}))
vi.mock('@/services/api/client', () => ({
  client: {
    get: async (url: string) => {
      const found = seen.library[url.split('/').pop() as string]
      if (!found) throw Object.assign(new Error('x'), { response: { status: 404 } })
      return { data: found }
    },
  },
}))
vi.mock('@/services/api/ai', () => ({
  aiApi: {
    getToolApproval: async (id: string) => {
      seen.approvalReads.push(id)
      if (seen.failWith) throw Object.assign(new Error('x'), { response: { status: seen.failWith, data: { detail: 'no' } } })
      return seen.approval
    },
  },
}))
// a person who may write dashboards everywhere: on a stored dashboard this shows Edit and Export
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
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { mount, type Mounted } from './renderTest'
import DashboardPreviewPage from './DashboardPreviewPage'

const doc = () => ({
  apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard',
  metadata: { name: 'ops', title: 'Ops draft', scope: { cluster: 'kind-a' } },
  spec: {
    time: { from: 'now-1h', to: 'now' }, variables: [],
    panels: { p1: { kind: 'timeseries', title: 'CPU', queries: [{ refId: 'A', expr: 'up' }] } },
    layout: { items: [{ panel: 'p1', x: 0, y: 0, w: 12, h: 6 }] },
  },
})
const waiting = (over: Record<string, unknown> = {}) => ({ id: 'ap1', tool: 'dashboards_create', status: 'pending', cluster: 'kind-a', created_at: '', args: { dashboard: doc() }, ...over })

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  seen.frames = []
  seen.menu = null
  seen.approval = null
  seen.failWith = null
  seen.approvalReads = []
  seen.dashboardReads = 0
  seen.library = {}
  seen.labelReads = []
})

async function preview() {
  mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, { initialEntries: ['/dashboards/preview/ap1'] },
    createElement(Routes, null, createElement(Route, { path: '/dashboards/preview/:approvalId', element: createElement(DashboardPreviewPage) })))))
  await mounted.settle()
  return mounted
}

describe('the preview of an AI draft', () => {
  it('draws the draft read from the person\'s own approval, with a banner, and reads no stored dashboard', async () => {
    seen.approval = waiting()
    const m = await preview()
    expect(seen.approvalReads).toEqual(['ap1'])
    expect(m.find('dashboard-preview-banner')).not.toBeNull()
    expect(seen.frames.length).toBeGreaterThan(0)
    expect(seen.dashboardReads).toBe(0)
  })

  it('has no Edit, no history and no Export, though the person may write dashboards everywhere', async () => {
    seen.approval = waiting()
    const m = await preview()
    expect(m.find('dashboard-edit')).toBeNull()
    const keys = (seen.menu?.items ?? []).map((i) => i.key)
    expect(keys).toEqual(['png', 'pdf', 'shortcuts'])
  })

  it('says the draft is not there for a card that was decided, another tool\'s, or no approval of the person\'s', async () => {
    seen.approval = waiting({ status: 'executed' })
    expect((await preview()).find('dashboard-preview-missing')).not.toBeNull()
    await mounted?.unmount()
    seen.approval = waiting({ tool: 'dashboards_patch' })
    expect((await preview()).find('dashboard-preview-missing')).not.toBeNull()
    await mounted?.unmount()
    seen.failWith = 404
    expect((await preview()).find('dashboard-preview-missing')).not.toBeNull()
    expect(seen.frames).toEqual([])
  })

  it('says it could not read the draft when the read fails for another reason', async () => {
    seen.failWith = 500
    const m = await preview()
    expect(m.find('dashboard-preview-failed')).not.toBeNull()
    expect(seen.frames).toEqual([])
  })
})

describe('a draft with a linked variable', () => {
  const linkedDoc = () => {
    const d = doc()
    return {
      ...d,
      spec: {
        ...d.spec,
        variables: [{ name: 'env', kind: 'query', libraryVariable: { id: 'lib1' } }],
        panels: { p1: { kind: 'timeseries', title: 'CPU', queries: [{ refId: 'A', expr: 'up{env="$env"}' }] } },
      },
    }
  }
  const scopeOfPanel = () => JSON.stringify(seen.frames.at(-1))

  it('reads the definition as the person, so that its values are asked', async () => {
    seen.library.lib1 = { id: 'lib1', name: 'env', version: 2, uses: 1, variable: { name: 'env', kind: 'query', store: 'prometheus', query: { fn: 'label_values', label: 'env' } } }
    seen.approval = waiting({ args: { dashboard: linkedDoc() } })
    await preview()
    expect(seen.labelReads).toEqual(['env'])
    expect(scopeOfPanel()).toContain('"prod"')
  })

  it('one that cannot be read says so to the panels, which ask nothing with it', async () => {
    seen.approval = waiting({ args: { dashboard: linkedDoc() } })
    await preview()
    expect(seen.labelReads).toEqual([])
    expect(scopeOfPanel()).toContain('"unread":true')
  })
})
