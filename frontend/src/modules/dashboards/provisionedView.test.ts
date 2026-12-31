import { afterEach, describe, expect, it, vi } from 'vitest'

const seen = vi.hoisted(() => ({
  frames: [] as Array<Record<string, unknown>>,
  menu: null as null | { items: Array<{ key: string }> },
  approval: null as null | Record<string, unknown>,
  failWith: null as null | number,
  approvalReads: [] as string[],
  dashboardReads: 0,
  notes: null as null | boolean,
  // the library variables the service holds, and the label values asked of the store
  library: {} as Record<string, unknown>,
  labelReads: [] as string[],
  created: [] as Array<{ dashboard: { metadata: { title: string } } }>,
}))
vi.mock('./ai/useViewAssist', () => ({ useViewAssistAccess: () => ({ fix: true, explain: false }) }))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('./panels/useNavSources', () => ({ useNavSources: () => ({ offered: [], metrics: false }) }))
vi.mock('./PanelFrame', () => ({ default: (props: Record<string, unknown>) => { seen.frames.push(props); return null } }))
vi.mock('./RefreshControls', () => ({ default: () => null }))
vi.mock('./TimeRangePicker', () => ({ default: () => null }))
vi.mock('./VariablesBar', () => ({ default: () => null }))
vi.mock('./ViewMenu', () => ({ default: (props: { items: Array<{ key: string }> }) => { seen.menu = props; return null } }))
vi.mock('./NotesBar', () => ({ default: (props: { mayWrite: boolean }) => { seen.notes = props.mayWrite; return null } }))
vi.mock('@/components/ui/Dialog', () => ({ Dialog: (props: { children?: unknown }) => props.children ?? null }))
vi.mock('./ExportDialog', () => ({ default: () => null }))
vi.mock('./AlertLaneStrip', () => ({ default: () => null }))
vi.mock('./api', () => ({
  dashboardsApi: { validate: async () => ({ valid: true, problems: [] }), create: async (b: never) => { seen.created.push(b); return b }, get: async () => { seen.dashboardReads++; throw new Error('a stored dashboard was read') } },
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
import { MemoryRouter } from 'react-router-dom'

import { mount, type Mounted } from './renderTest'
import { DashboardView } from './DashboardViewPage'
import { draftKey } from './edit/docHistory'

const doc = () => ({
  apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard',
  metadata: { name: 'ops', title: 'Ops draft', scope: { cluster: 'kind-a' } },
  spec: {
    time: { from: 'now-1h', to: 'now' }, variables: [],
    panels: { p1: { kind: 'timeseries', title: 'CPU', queries: [{ refId: 'A', expr: 'up' }] } },
    layout: { items: [{ panel: 'p1', x: 0, y: 0, w: 12, h: 6 }] },
  },
})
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
  seen.created = []
  window.sessionStorage?.removeItem(draftKey('view.d1'))
})

// A dashboard kept from files (provisioned): the view offers no change, offers a copy, and lets notes be written.
async function view(provisioned?: { source: string; missing: boolean }) {
  const dashboard = { ...doc(), metadata: { ...doc().metadata, id: 'd1', version: 1 } }
  const envelope = { dashboard, visibility: 'shared', owner_user_id: 'provisioner:platform', created_at: '', updated_at: '', ...(provisioned ? { provisioned } : {}) }
  mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, { initialEntries: ['/dashboards/d1'] },
    createElement(DashboardView, { envelope: envelope as never }))))
  await mounted.settle()
  await mounted.settle()
  return mounted
}

describe('a dashboard kept from files', () => {
  it('has a copy and no edit, and takes notes', async () => {
    const m = await view({ source: 'platform', missing: false })
    expect(m.find('dashboard-provisioned')).not.toBeNull()
    expect(m.find('dashboard-source-gone')).toBeNull()
    expect(m.find('dashboard-save-copy')).not.toBeNull()
    expect(m.find('dashboard-edit')).toBeNull()
    expect(seen.notes).toBe(true)
  })

  it('says its file is gone, and another one is edited as before', async () => {
    let m = await view({ source: 'platform', missing: true })
    expect(m.find('dashboard-source-gone')).not.toBeNull()
    await m.unmount()
    m = await view()
    expect(m.find('dashboard-edit')).not.toBeNull()
    expect(m.find('dashboard-save-copy')).toBeNull()
  })

  it('has no "Fix with AI" on its panels, which would start an edit', async () => {
    const fix = () => (seen.frames.at(-1)?.actions as { fix?: unknown }).fix
    const m = await view()
    expect(fix()).toBeDefined()
    await m.unmount()
    mounted = null
    await view({ source: 'platform', missing: false })
    expect(fix()).toBeUndefined()
  })

  it('does not open the edit left in the tab, and copies it', async () => {
    const held = new Map<string, string>()
    Object.assign(window, { sessionStorage: { getItem: (k: string) => held.get(k) ?? null, setItem: (k: string, v: string) => void held.set(k, v), removeItem: (k: string) => void held.delete(k) } })
    const left = { ...doc(), metadata: { ...doc().metadata, id: 'd1', version: 1, title: 'Left in the tab' } }
    window.sessionStorage.setItem(draftKey('view.d1'), JSON.stringify({ v: 1, base: 1, doc: left, visibility: 'shared' }))
    const m = await view({ source: 'platform', missing: false })
    expect(m.find('dashboard-draft-held')?.textContent).toBe('dashboards.provisioning.draftHeld')
    expect(m.find('dashboard-edit')).toBeNull()
    await m.click(m.find('dashboard-save-copy'))
    await m.settle()
    expect(seen.created[0].dashboard.metadata.title).toBe('Left in the tab')
    expect(window.sessionStorage.getItem(draftKey('view.d1'))).toBeNull()
  })
})
