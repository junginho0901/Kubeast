import { afterEach, describe, expect, it, vi } from 'vitest'

// A read behind an open screen (a reconnect, a save elsewhere) that fails or answers a newer version: an open edit
// stays, the screen keeps its last picture and says what happened.

const seen = vi.hoisted(() => ({ version: 1, fail: false }))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('./screenHooks', () => ({
  useAfter: () => false,
  useForcedColors: () => false,
  resolveColor: (c: string) => c,
  useNearScreen: () => [{ current: null }, false],
  usePageVisible: () => true,
  useWidth: () => [{ current: null }, 800],
}))
vi.mock('./RefreshControls', () => ({ default: () => null }))
vi.mock('./TimeRangePicker', () => ({ default: () => null }))
vi.mock('./VariablesBar', () => ({ default: () => null }))
vi.mock('./ViewMenu', () => ({ default: () => null }))
vi.mock('./edit/LayoutEditor', async () => {
  const { createElement: h } = await import('react')
  type L = { items: { panel: string; x: number; y: number; w: number; h: number }[] }
  return { default: (p: { layout: L; onLayout: (l: L) => void }) => h('button', { 'data-testid': 'move', 'data-x': String(p.layout.items[0].x), onClick: () => p.onLayout({ items: [{ ...p.layout.items[0], x: 6 }] }) }) }
})
vi.mock('@/modules/useModulesOn', () => ({ useModulesOn: () => ({ names: ['dashboards'], known: true }) }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true, namespacesOn: () => null, permissions: {} }) }))
vi.mock('./api', () => ({
  dashboardsApi: {
    get: async () => {
      if (seen.fail) throw Object.assign(new Error('no route'), { response: { status: 502 } })
      return { dashboard: dashboard(), visibility: 'shared', owner_user_id: 'u1', created_at: '', updated_at: '' }
    },
  },
  queryApi: new Proxy({}, { get: () => () => new Promise(() => {}) }),
  QUERY_BASE: '/obs',
}))
vi.mock('@/services/api', async (importActual) => ({ ...(await importActual<typeof import('@/services/api')>()), api: { me: async () => ME } }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: [], isFetched: true }), useClusterSettled: () => true }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: undefined }), useAIState: () => 'off' }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/utils/floatingChatDraft', () => ({ openFloatingChatWith: () => undefined }))

const ME = { id: 'u1', permissions_matrix: { c1: ['resource.dashboard.read', 'resource.dashboard.write'] } }

function dashboard() {
  return {
    apiVersion: 'v1', kind: 'Dashboard',
    metadata: { id: 'd-1', title: `Ops v${seen.version}`, version: seen.version, scope: { cluster: 'c1' } },
    spec: { time: { from: 'now-1h', to: 'now' }, panels: { a: { kind: 'text', title: 'A', queries: [] } }, layout: { items: [{ panel: 'a', x: 0, y: 0, w: 12, h: 8 + seen.version }] } },
  }
}

import { act, createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { mount, type Mounted } from './renderTest'
import DashboardViewPage from './DashboardViewPage'

let mounted: Mounted | null = null
let client: QueryClient

afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  seen.version = 1
  seen.fail = false
})

async function open(address = '/dashboards/d-1') {
  client = new QueryClient()
  client.setQueryData(['me'], ME)
  mounted = await mount(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, { initialEntries: [address] }, createElement(Routes, null, createElement(Route, { path: '/dashboards/:id', element: createElement(DashboardViewPage) })))))
  await mounted.settle()
  return mounted
}

// what a reconnect does: the dashboard's read is asked again behind the screen
async function behind(m: Mounted) {
  await act(async () => { await client.refetchQueries({ queryKey: ['dashboards', 'one', 'd-1'] }) })
  await m.settle()
}
async function edit(m: Mounted) {
  await m.click(m.find('dashboard-edit'))
  await m.settle()
  await m.click(m.find('move'))
  await m.settle()
}

describe('a read behind the view', () => {
  it('that fails keeps the open edit and says so', async () => {
    const m = await open()
    await edit(m)
    seen.fail = true
    await behind(m)
    expect(m.find('dashboard-unreadable')).toBeNull()
    expect(m.props(m.find('move'))['data-x']).toBe('6')
    expect(m.find('dashboard-read-failed')).not.toBeNull()
  })

  it('that answers a newer version keeps the open edit and says it was saved elsewhere', async () => {
    const m = await open()
    await edit(m)
    seen.version = 2
    await behind(m)
    expect(m.props(m.find('move'))['data-x']).toBe('6')
    expect(m.text()).toContain('Ops v1')
    expect(m.find('dashboard-changed-elsewhere')).not.toBeNull()
  })

  it('takes the newer version when nothing is being edited', async () => {
    const m = await open()
    seen.version = 2
    await behind(m)
    expect(m.text()).toContain('Ops v2')
  })

  it('that fails keeps a wall screen\'s last picture and says so', async () => {
    const m = await open('/dashboards/d-1?kiosk=1')
    seen.fail = true
    await behind(m)
    expect(m.find('dashboard-unreadable')).toBeNull()
    expect(m.text()).toContain('Ops v1')
    expect(m.find('dashboard-read-failed')).not.toBeNull()
  })

  it('a first read that fails offers to read again', async () => {
    seen.fail = true
    const m = await open()
    expect(m.find('dashboard-unreadable')).not.toBeNull()
    seen.fail = false
    await m.click(m.find('dashboard-read-retry'))
    await m.settle()
    expect(m.text()).toContain('Ops v1')
  })
})
