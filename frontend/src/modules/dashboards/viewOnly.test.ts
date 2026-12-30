import { afterEach, describe, expect, it, vi } from 'vitest'

// A "view only" dashboard on the view and in the pickers: the mark for everyone, the controls by can_edit.

const seen = vi.hoisted(() => ({ notes: null as null | boolean, refuse: false, quickEdit: null as null | (() => void), onSave: null as null | ((panel: unknown) => Promise<unknown>), created: [] as Array<{ dashboard: { metadata: { title: string } } }> }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('./ai/useViewAssist', () => ({ useViewAssistAccess: () => ({ fix: false, explain: false }) }))
vi.mock('./panels/useNavSources', () => ({ useNavSources: () => ({ offered: [], metrics: false }) }))
vi.mock('./PanelFrame', () => ({ default: (props: { actions?: { quickEdit?: () => void } }) => { seen.quickEdit = props.actions?.quickEdit ?? seen.quickEdit; return null } }))
vi.mock('./QuickEditDialog', () => ({ default: (props: { onSave: (panel: unknown) => Promise<unknown> }) => { seen.onSave = props.onSave; return null } }))
vi.mock('./RefreshControls', () => ({ default: () => null }))
vi.mock('./TimeRangePicker', () => ({ default: () => null }))
vi.mock('./VariablesBar', () => ({ default: () => null }))
vi.mock('./ViewMenu', () => ({ default: () => null }))
vi.mock('./NotesBar', () => ({ default: (props: { mayWrite: boolean }) => { seen.notes = props.mayWrite; return null } }))
vi.mock('@/components/ui/Dialog', () => ({ Dialog: (props: { children?: unknown; footer?: unknown }) => [props.children ?? null, props.footer ?? null] }))
vi.mock('./ExportDialog', () => ({ default: () => null }))
vi.mock('./AlertLaneStrip', () => ({ default: () => null }))
vi.mock('./api', () => ({
  dashboardsApi: { validate: async () => ({ valid: true, problems: [] }), create: async (b: never) => { seen.created.push(b); return b },
    update: async () => { if (seen.refuse) throw Object.assign(new Error('x'), { response: { status: 403, data: { detail: 'view only', code: 'dashboard_view_only' } } }); return {} },
  },
  queryApi: { labels: async () => ({ values: [] }) },
  traceApi: {},
}))
vi.mock('@/services/api', () => ({ api: { me: async () => ({ id: 'u1', permissions_matrix: { c1: ['resource.dashboard.read', 'resource.dashboard.write'] } }) } }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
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
import { changesDashboard, managesOn, mayOnlyView } from './access'
import { copyTargets } from './edit/copyToDashboard'
import { targetsFor } from './explore/addToDashboard'
import { draftOffered, fixOffered } from './ai/draft/draft'
import { draftKey } from './edit/docHistory'
import { refusedViewOnlyBy, saveDashboard } from './writes'
import type { DashboardSummary } from './model'

const writer = { permissions_matrix: { c1: ['resource.dashboard.read', 'resource.dashboard.write'] } }
const admin = { permissions_matrix: { c1: ['resource.dashboard.read', 'resource.dashboard.write', 'resource.dashboard.manage'] } }
const OTHERS = { edit_access: 'owner' as const, can_edit: false }
const MINE = { edit_access: 'owner' as const, can_edit: true }

describe('who may change a dashboard', () => {
  it('is the service\'s can_edit, and the write where the server answers none', () => {
    expect([OTHERS, MINE, {}, undefined].map((row) => changesDashboard(writer, row, 'c1'))).toEqual([false, true, true, true])
    expect(changesDashboard({ permissions_matrix: {} }, {}, 'c1')).toBe(false)
    // asked of can_edit: a person with the write whom the service says no to, whatever edit_access marks
    expect([OTHERS, MINE, { edit_access: 'inherit' as const, can_edit: false }, {}].map((row) => mayOnlyView(writer, row, 'c1'))).toEqual([true, false, true, false])
    expect(mayOnlyView({ permissions_matrix: {} }, OTHERS, 'c1')).toBe(false)
    expect([writer, admin, { ...admin, cluster_namespaces: { c1: ['web'] } }].map((me) => managesOn(me, 'c1'))).toEqual([false, true, false])
  })

  it('decides what the pickers list', () => {
    const row = (id: string, facts: object) => ({ id, name: id, title: id, folder: '', tags: [], scope: { cluster: 'c1' }, visibility: 'shared', owner_user_id: 'u2', version: 1, updated_at: '', ...facts }) as DashboardSummary
    const rows = [row('others', OTHERS), row('mine', MINE), row('old', {})]
    expect(copyTargets(rows, writer, 'x').map((d) => d.id)).toEqual(['mine', 'old'])
    expect(targetsFor(rows, 'c1', () => true).map((d) => d.id)).toEqual(['mine', 'old'])
  })

  it('offers "Change with the AI" only where the person may change the dashboard, and the draft box as before', () => {
    const offer = { ai: 'on' as const, modulesOn: ['dashboards'], matrix: { c1: ['ai.tool.dashboards_create'] }, me: writer, cluster: 'c1', panels: 1 }
    expect(fixOffered({ ...offer, dashboardCluster: 'c1' })).toBe(true)
    expect(fixOffered({ ...offer, dashboardCluster: 'c1', dashboard: OTHERS })).toBe(false)
    expect(draftOffered({ ...offer, panels: 0 })).toBe(true)
  })

  it('names edit_access in a save only when it is given', async () => {
    const bodies: object[] = []
    const api = { validate: async () => ({ valid: true, problems: [] }), create: async () => ({}), update: async (_id: string, body: object) => { bodies.push(body); throw Object.assign(new Error('x'), { response: { status: 403, data: { detail: 'no', code: 'dashboard_view_only' } } }) } }
    const dashboard = { metadata: { title: 't' }, spec: { panels: {} } } as never
    const out = await saveDashboard(api as never, { id: 'd', dashboard })
    await saveDashboard(api as never, { id: 'd', dashboard, editAccess: 'inherit' })
    expect(bodies[0]).not.toHaveProperty('edit_access')
    expect(bodies[1]).toHaveProperty('edit_access', 'inherit')
    expect(out).toMatchObject({ kind: 'refused', viewOnly: true })
  })
})

const doc = () => ({
  apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard',
  metadata: { id: 'd1', version: 1, name: 'ops', title: 'Ops', scope: { cluster: 'c1' } },
  spec: {
    time: { from: 'now-1h', to: 'now' }, variables: [],
    panels: { p1: { kind: 'timeseries', title: 'CPU', queries: [{ refId: 'A', expr: 'up' }] } },
    layout: { items: [{ panel: 'p1', x: 0, y: 0, w: 12, h: 6 }] },
  },
})
let mounted: Mounted | null = null
const held = new Map<string, string>()
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  held.clear()
  seen.notes = null
  seen.created = []
  seen.refuse = false
  seen.quickEdit = null
  seen.onSave = null
})

async function view(facts: object, ext?: object, search = '') {
  Object.assign(window, { sessionStorage: { getItem: (k: string) => held.get(k) ?? null, setItem: (k: string, v: string) => void held.set(k, v), removeItem: (k: string) => void held.delete(k) } })
  const d = doc()
  const envelope = { dashboard: ext ? { ...d, spec: { ...d.spec, ext } } : d, visibility: 'shared', owner_user_id: 'u2', created_at: '', updated_at: '', ...facts }
  mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, { initialEntries: [`/dashboards/d1${search}`] },
    createElement(DashboardView, { envelope: envelope as never }))))
  await mounted.settle()
  await mounted.settle()
  return mounted
}

describe('the view of a "view only" dashboard', () => {
  it('gives another person the mark, a copy and no edit, note or unlock', async () => {
    const m = await view(OTHERS, { editable: false })
    expect(m.find('dashboard-view-only')).not.toBeNull()
    expect(m.find('dashboard-locked')).not.toBeNull()
    expect(m.find('dashboard-save-copy')).not.toBeNull()
    expect(m.find('dashboard-edit')).toBeNull()
    expect(m.find('dashboard-unlock')).toBeNull()
    expect(seen.notes).toBe(false)
  })

  it('gives the owner the mark and the controls as before', async () => {
    const m = await view(MINE)
    expect(m.find('dashboard-view-only')).not.toBeNull()
    expect(m.find('dashboard-edit')).not.toBeNull()
    expect(m.find('dashboard-save-copy')).toBeNull()
    expect(seen.notes).toBe(true)
  })

  it('is as before where the server answers neither field', async () => {
    const m = await view({})
    expect(m.find('dashboard-view-only')).toBeNull()
    expect(m.find('dashboard-edit')).not.toBeNull()
  })

  it('keeps the changes left in the tab for the copy', async () => {
    const d = doc()
    held.set(draftKey('view.d1'), JSON.stringify({ v: 1, base: 1, doc: { ...d, metadata: { ...d.metadata, title: 'Left in the tab' } }, visibility: 'shared' }))
    const m = await view(OTHERS)
    expect(m.find('dashboard-draft-held')?.textContent).toBe('dashboards.provisioning.draftHeld')
    await m.click(m.find('dashboard-save-copy'))
    await m.settle()
    expect(seen.created[0].dashboard.metadata.title).toBe('Left in the tab')
  })
})

const left = (title: string) => { const d = doc(); return JSON.stringify({ v: 1, base: 1, doc: { ...d, metadata: { ...d.metadata, title } }, visibility: 'shared' }) }

describe('the view once "view only" is on', () => {
  it('says the full editor holds unsaved changes, with the way to it', async () => {
    held.set(draftKey('d1'), left('Typed in the full editor'))
    const d = JSON.parse(held.get(draftKey('d1'))!)
    held.set(draftKey('d1'), JSON.stringify({ ...d, owner: 'u1' }))
    const m = await view(OTHERS)
    expect(m.find('dashboard-editor-draft')).not.toBeNull()
    expect(m.find('dashboard-editor-draft-open')?.textContent).toBe('dashboards.viewOnly.openChanges')
  })

  it('keeps that line off a kiosk', async () => {
    held.set(draftKey('d1'), JSON.stringify({ ...JSON.parse(left('Typed in the full editor')), owner: 'u1' }))
    const m = await view(OTHERS, undefined, '?kiosk=1')
    // the mark is part of the title, on a kiosk too
    expect(m.find('dashboard-view-only')).not.toBeNull()
    expect(m.find('dashboard-editor-draft')).toBeNull()
  })

  it('keeps the draft when a save of the live edit is refused', async () => {
    held.set(draftKey('view.d1'), left('Typed on the view'))
    const m = await view(MINE)
    seen.refuse = true
    await m.click(m.find('dashboard-live-save'))
    await m.settle()
    await m.click(m.find('dashboard-live-save-confirm'))
    await m.settle()
    expect(m.find('dashboard-view-only-refused')).not.toBeNull()
    expect(m.find('dashboard-view-only-copy')).not.toBeNull()
    expect(held.get(draftKey('view.d1'))).toContain('Typed on the view')
  })

  it('keeps what a refused quick edit typed as the view\'s draft', async () => {
    const m = await view(MINE)
    seen.refuse = true
    seen.quickEdit!()
    await m.settle()
    await m.settle()
    await seen.onSave!({ kind: 'timeseries', title: 'Typed in the quick edit', queries: [{ refId: 'A', expr: 'up' }] })
    await m.settle()
    expect(m.find('dashboard-view-only-refused')).not.toBeNull()
    expect(held.get(draftKey('view.d1'))).toContain('Typed in the quick edit')
  })
})

describe('a write refused elsewhere because "view only" was turned on', () => {
  const refusal = Object.assign(new Error('x'), { response: { status: 403, data: { detail: 'view only', code: 'dashboard_view_only' } } })
  it('is told from any other refusal by the service\'s code', () => {
    const other = Object.assign(new Error('x'), { response: { status: 403, data: { detail: 'view only' } } })
    expect([refusal, other].map(refusedViewOnlyBy)).toEqual([true, false])
  })
})
