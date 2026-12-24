import { afterEach, describe, expect, it, vi } from 'vitest'

// The view's edit mode: an unsaved draft is not lost by a move inside the app, the page's own ways out ask first, and
// nothing is asked or kept when nothing changed. The layout editor is a stand-in that moves a panel on a click.

const seen = vi.hoisted(() => ({ asked: [] as string[], answer: true, navigated: [] as string[], version: 1, items: [] as { key: string; onSelect?: () => void; to?: string }[] }))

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
vi.mock('react-router-dom', async (importActual) => {
  const actual = await importActual<typeof import('react-router-dom')>()
  return { ...actual, useNavigate: () => (to: unknown) => { seen.navigated.push(String(to)) } }
})
vi.mock('./RefreshControls', () => ({ default: () => null }))
vi.mock('./TimeRangePicker', () => ({ default: () => null }))
vi.mock('./VariablesBar', () => ({ default: () => null }))
vi.mock('./ViewMenu', () => ({ default: (p: { items: { key: string; onSelect?: () => void; to?: string }[] }) => { seen.items = p.items; return null } }))
vi.mock('./edit/LayoutEditor', async () => {
  const { createElement: h } = await import('react')
  type L = { items: { panel: string; x: number; y: number; w: number; h: number }[] }
  return { default: (p: { layout: L; onLayout: (l: L) => void }) => h('button', { 'data-testid': 'move', 'data-x': String(p.layout.items[0].x), onClick: () => p.onLayout({ items: [{ ...p.layout.items[0], x: 6 }] }) }) }
})
vi.mock('@/modules/useModulesOn', () => ({ useModulesOn: () => ({ names: ['dashboards'], known: true }) }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true, namespacesOn: () => null, permissions: {} }) }))
vi.mock('./api', () => ({
  dashboardsApi: { get: async () => ({ dashboard: dashboard(), visibility: 'shared', owner_user_id: 'u1', created_at: '', updated_at: '' }) },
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
    metadata: { id: 'd-1', title: 'Ops', version: seen.version, scope: { cluster: 'c1' } },
    spec: { time: { from: 'now-1h', to: 'now' }, panels: { a: { kind: 'text', title: 'A', queries: [] } }, layout: { items: [{ panel: 'a', x: 0, y: 0, w: 12, h: 8 }] } },
  }
}

import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { mount, type Mounted } from './renderTest'
import DashboardViewPage from './DashboardViewPage'
import { ConfirmContext } from '@/services/confirm'

const held = new Map<string, string>()
const KEY = 'kubeast.dashboards.draft.view.d-1'
let mounted: Mounted | null = null

afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  held.clear()
  seen.asked = []
  seen.answer = true
  seen.navigated = []
  seen.version = 1
})

async function open(address = '/dashboards/d-1', me = ME) {
  Object.assign((globalThis as unknown as { window: object }).window, {
    sessionStorage: { getItem: (k: string) => held.get(k) ?? null, setItem: (k: string, v: string) => { held.set(k, v) }, removeItem: (k: string) => { held.delete(k) } },
  })
  const client = new QueryClient()
  client.setQueryData(['me'], me)
  const confirm = async (o: { title: string }) => { seen.asked.push(o.title); return seen.answer }
  mounted = await mount(createElement(QueryClientProvider, { client }, createElement(ConfirmContext.Provider, { value: confirm as never }, createElement(MemoryRouter, { initialEntries: [address] }, createElement(Routes, null, createElement(Route, { path: '/dashboards/:id', element: createElement(DashboardViewPage) }))))))
  await mounted.settle()
  return mounted
}

async function edit(m: Mounted) {
  await m.click(m.find('dashboard-edit'))
  await m.settle()
  await m.click(m.find('move'))
  await m.settle()
}
const x = (m: Mounted) => m.props(m.find('move'))['data-x']
const history = () => seen.items.find((i) => i.key === 'history')!

describe('an unsaved draft of the view', () => {
  it('comes back in the edit mode after the page was left, as a move by the sidebar or Back leaves it', async () => {
    let m = await open()
    await edit(m)
    expect(x(m)).toBe('6')
    await m.unmount()
    m = await open()
    expect(x(m)).toBe('6')
    expect(m.find('dashboard-draft-restored')).not.toBeNull()
    expect(seen.asked).toEqual([])
  })

  it('is not offered to another person, a kiosk or a playlist', async () => {
    let m = await open()
    await edit(m)
    for (const [address, me] of [['/dashboards/d-1?kiosk=1', ME], ['/dashboards/d-1?playlist=p1', ME]] as const) {
      await m.unmount()
      m = await open(address, me)
      expect(m.find('move')).toBeNull()
      expect(held.has(KEY)).toBe(true)
    }
    await m.unmount()
    m = await open('/dashboards/d-1', { ...ME, id: 'u2' })
    expect(m.find('move')).toBeNull()
  })

  it('makes the back link and History ask first: staying keeps it, leaving drops it', async () => {
    const m = await open()
    await edit(m)
    seen.answer = false
    await m.click(m.find('dashboard-back'))
    history().onSelect!()
    await m.settle()
    expect(seen.asked).toEqual(['dashboards.edit.leaveTitle', 'dashboards.edit.leaveTitle'])
    expect(seen.navigated).toEqual([])
    expect(held.has(KEY)).toBe(true)
    seen.answer = true
    await m.click(m.find('dashboard-back'))
    await m.settle()
    expect(seen.navigated).toEqual(['/dashboards'])
    expect(held.has(KEY)).toBe(false)
  })

  it('asks nothing and keeps nothing when nothing changed', async () => {
    const m = await open()
    await m.click(m.find('dashboard-edit'))
    await m.settle()
    expect(held.has(KEY)).toBe(false)
    // the router's own click handler is on the link either way: nothing of the page's is asked through it
    await m.click(m.find('dashboard-back'))
    await m.settle()
    expect(history().onSelect).toBeUndefined()
    expect(history().to).toBe('/dashboards/d-1/history')
    expect(seen.asked).toEqual([])
  })
})
