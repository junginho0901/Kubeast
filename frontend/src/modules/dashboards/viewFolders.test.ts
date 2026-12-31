import { afterEach, describe, expect, it, vi } from 'vitest'

// A dashboard others do not see, on the view: the line says so, and only its owner shares it again.

const seen = vi.hoisted(() => ({ sent: [] as Array<Record<string, unknown>>, asked: [] as string[], answer: true, notes: null as null | boolean, refuse: false, quickEdit: null as null | (() => void), onSave: null as null | ((panel: unknown) => Promise<unknown>), place: null as null | string, created: [] as Array<{ dashboard: { metadata: { title: string } } }> }))
vi.mock('./useGrafanaAnnotations', () => import('./noGrafanaAnnotations'))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('./ai/useViewAssist', () => ({ useViewAssistAccess: () => ({ fix: false, explain: false }) }))
vi.mock('./panels/useNavSources', () => ({ useNavSources: () => ({ offered: [], metrics: false }) }))
vi.mock('./PanelFrame', () => ({ default: (props: { actions?: { quickEdit?: () => void } }) => { seen.quickEdit = props.actions?.quickEdit ?? seen.quickEdit; return null } }))
vi.mock('./QuickEditDialog', () => ({ default: (props: { onSave: (panel: unknown) => Promise<unknown> }) => { seen.onSave = props.onSave; return null } }))
vi.mock('./RefreshControls', () => ({ default: () => null }))
vi.mock('./TimeRangePicker', () => ({ default: () => null }))
vi.mock('./VariablesBar', () => ({ default: () => null }))
vi.mock('./ViewMenu', async () => {
  const { createElement: h } = await import('react')
  return { default: (p: { items: Array<{ key: string; testId?: string; onSelect?: () => void }> }) => p.items.filter((i) => i.onSelect).map((i) => h('button', { key: i.key, 'data-testid': i.testId, onClick: i.onSelect })) }
})
vi.mock('./PermissionsDialog', async () => {
  const { createElement: h } = await import('react')
  return { default: () => h('div', { 'data-testid': 'the-permissions-window' }) }
})
vi.mock('./NotesBar', () => ({ default: (props: { mayWrite: boolean }) => { seen.notes = props.mayWrite; return null } }))
vi.mock('@/components/ui/Dialog', () => ({ Dialog: (props: { children?: unknown; footer?: unknown }) => [props.children ?? null, props.footer ?? null] }))
vi.mock('./ExportDialog', () => ({ default: () => null }))
vi.mock('./AlertLaneStrip', () => ({ default: () => null }))
vi.mock('./api', () => ({
  dashboardsApi: { validate: async () => ({ valid: true, problems: [], ...(seen.place ? { place: { list: seen.place } } : {}) }), create: async (b: never) => { seen.created.push(b); return b },
    update: async (_id: string, body: Record<string, unknown>) => { seen.sent.push(body); if (seen.refuse) throw Object.assign(new Error('x'), { response: { status: 403, data: { detail: 'view only', code: 'dashboard_view_only' } } }); return {} },
  },
  queryApi: { labels: async () => ({ values: [] }) },
  traceApi: {},
}))
vi.mock('@/services/api', () => ({ api: { me: async () => ({ id: 'u1', permissions_matrix: { c1: ['resource.dashboard.read', 'resource.dashboard.write'] } }) } }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: [], isFetched: true }), useClusterSettled: () => true }))
vi.mock('./useProbeStoresOff', () => ({ useProbeStoresOff: () => ({ logs: false, traces: false }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: undefined }), useAIState: () => 'off' }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/utils/floatingChatDraft', () => ({ openFloatingChatWith: () => undefined }))

vi.mock('./folders', async (original) => ({ ...(await original<typeof import('./folders')>()), foldersApi: { list: async () => [] } }))

import { createElement, Fragment, useState } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'

import { ConfirmContext } from '@/services/confirm'
import { mount, type Mounted } from './renderTest'
import { DashboardView } from './DashboardViewPage'
import type { DashboardEnvelope } from './model'

const envelope = (row: Record<string, unknown>): DashboardEnvelope => ({
  dashboard: { apiVersion: 'v1', kind: 'Dashboard', metadata: { id: 'd1', name: 'ops', title: 'Ops', version: 4, scope: { cluster: 'c1' } }, spec: { time: { from: 'now-1h', to: 'now' }, panels: {}, layout: { items: [] } } },
  visibility: 'shared' as const, owner_user_id: 'u1', created_at: '', updated_at: '', can_edit: true, can_manage: true, ...row,
})

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  Object.assign(seen, { sent: [], asked: [], answer: true, place: null })
})

async function open(row: Record<string, unknown>) {
  const client = new QueryClient()
  client.setQueryData(['me'], { id: 'u1', permissions_matrix: { c1: ['resource.dashboard.read', 'resource.dashboard.write'] } })
  const confirm = async (o: { message?: string }) => { seen.asked.push(o.message ?? ''); return seen.answer }
  mounted = await mount(createElement(QueryClientProvider, { client }, createElement(ConfirmContext.Provider, { value: confirm }, createElement(MemoryRouter, null, createElement(DashboardView, { envelope: envelope(row) })))))
  await mounted.settle()
  return mounted
}

describe('a dashboard nobody else sees', () => {
  it('is said, and shared again by its owner after a yes', async () => {
    const m = await open({ hidden_from_others: true })
    expect(m.find('dashboard-hidden')).not.toBeNull()
    seen.answer = false
    await m.click(m.find('dashboard-share-again'))
    await m.settle()
    expect(seen.sent).toEqual([])
    seen.answer = true
    await m.click(m.find('dashboard-share-again'))
    await m.settle()
    expect(seen.asked[1]).toBe('dashboards.folders.widenToCluster')
    expect(seen.sent[0]).toMatchObject({ visibility: 'shared', confirm_widen: true })
  })

  it('is shared again by a sentence from the service\'s place', async () => {
    seen.place = 'narrowed'
    seen.answer = false
    const m = await open({ hidden_from_others: true })
    await m.click(m.find('dashboard-share-again'))
    await m.settle()
    expect(seen.asked).toEqual(['dashboards.folders.widenToNarrowed'])
  })

  it('offers an administrator no share, and says nothing where the server does not', async () => {
    let m = await open({ hidden_from_others: true, owner_user_id: 'u2' })
    expect(m.find('dashboard-hidden')).not.toBeNull()
    expect(m.find('dashboard-share-again')).toBeNull()
    await m.unmount()
    m = await open({})
    expect(m.find('dashboard-hidden')).toBeNull()
  })
})

describe('the Permissions window of a dashboard that was transferred', () => {
  it('stays when a later read says the person no longer gives it', async () => {
    function View() {
      const [row, setRow] = useState<Record<string, unknown>>({})
      return createElement(Fragment, null,
        createElement('button', { 'data-testid': 'lose-manage', onClick: () => setRow({ can_manage: false, owner_user_id: 'u9' }) }),
        createElement(DashboardView, { envelope: envelope(row) }))
    }
    const client = new QueryClient()
    client.setQueryData(['me'], { id: 'u1', permissions_matrix: { c1: ['resource.dashboard.read', 'resource.dashboard.write'] } })
    mounted = await mount(createElement(QueryClientProvider, { client }, createElement(ConfirmContext.Provider, { value: async () => true }, createElement(MemoryRouter, null, createElement(View)))))
    await mounted.settle()
    await mounted.click(mounted.find('dashboard-permissions-open'))
    await mounted.click(mounted.find('lose-manage'))
    await mounted.settle()
    expect(mounted.find('the-permissions-window')).not.toBeNull()
    expect(mounted.find('dashboard-permissions-open')).toBeNull()
  })
})
