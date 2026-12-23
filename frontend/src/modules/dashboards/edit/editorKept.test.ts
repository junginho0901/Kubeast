import { afterEach, describe, expect, it, vi } from 'vitest'

// The full editor keeps what was typed: while another save is read behind it, over a later version, after the person's
// own save, when the dashboard is gone, and when the tab cannot keep it.

const seen = vi.hoisted(() => ({ version: 1, status: 0, asked: [] as string[], full: false, logs: false, conflict: false, named: false }))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../strings', () => ({}))
vi.mock('@/components/ModalFrame', async () => {
  const { createElement: h } = await import('react')
  return { ModalFrame: (p: { children?: unknown; footer?: unknown }) => h('div', null, p.children as never, p.footer as never) }
})
vi.mock('./LayoutEditor', async () => {
  const { createElement: h } = await import('react')
  type L = { items: { panel: string; x: number; y: number; w: number; h: number }[] }
  return { default: (p: { layout: L; onLayout: (l: L) => void }) => h('button', { 'data-testid': 'move', 'data-x': String(p.layout.items[0].x), onClick: () => p.onLayout({ items: [{ ...p.layout.items[0], x: p.layout.items[0].x + 1 }] }) }) }
})
// the variable's window: a field that holds what is typed, as VariableEditor's form does
vi.mock('./VariableEditor', async () => {
  const { createElement: h, useState } = await import('react')
  const Window = () => { const [v, set] = useState(''); return h('input', { 'data-testid': 'var-name', value: v, onChange: (e: { target: { value: string } }) => set(e.target.value) }) }
  return { default: Window }
})
vi.mock('./VariableImpactDialog', async () => {
  const { createElement: h } = await import('react')
  return { default: () => h('p', { 'data-testid': 'impact' }) }
})
vi.mock('./PanelEditor', () => ({ default: () => null }))
vi.mock('../ai/draft/DraftBox', () => ({ default: () => null }))
vi.mock('@/modules/useModulesOn', () => ({ useModulesOn: () => ({ names: ['dashboards'], known: true }) }))
vi.mock('@/services/clusterRef', () => ({ getCurrentClusterID: () => 'c1' }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: [], isFetched: true }), useClusterSettled: () => true }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useAIState: () => 'off' }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/services/api', async (importActual) => ({ ...(await importActual<typeof import('@/services/api')>()), api: { me: async () => ME } }))
vi.mock('../api', () => ({
  dashboardsApi: {
    get: async () => {
      if (seen.status) throw Object.assign(new Error('x'), { response: { status: seen.status } })
      return env()
    },
    teams: async () => ({ teams: [], more: false, mine: [] }),
    temporaryLimits: async () => null,
    validate: async () => ({ valid: true, problems: [] }),
    remove: async () => { seen.status = 404 },
    update: async () => {
      if (seen.conflict) throw Object.assign(new Error('x'), { response: { status: 409, data: { detail: 'the dashboard is at version 2' } } })
      seen.version += 1
      return env()
    },
  },
}))

const ME = { id: 'u1', permissions_matrix: { c1: ['resource.dashboard.read', 'resource.dashboard.write'] } }
const LOKI = () => ({ b: { kind: 'logs', title: 'B', queries: Array.from({ length: 12 }, (_, i) => ({ refId: `q${i}`, store: 'loki', expr: '{a="b"}' })) } })
const env = () => ({
  dashboard: {
    apiVersion: 'v1', kind: 'Dashboard',
    metadata: { id: 'd-1', name: 'ops', title: `Ops v${seen.version}`, version: seen.version, scope: { cluster: 'c1' } },
    // the height moves with the version: another save changes what a person sees, not the number alone
    spec: { time: { from: 'now-1h', to: 'now' }, ...(seen.named ? { variables: [{ name: 'ns', kind: 'custom', options: [{ text: 'a', value: 'a' }] }] } : {}), panels: { a: { kind: 'text', title: seen.named ? 'A $ns' : 'A', queries: [] }, ...(seen.logs ? LOKI() : {}) }, ...(seen.logs ? { refresh: '1s' } : {}), layout: { items: [{ panel: 'a', x: 0, y: 0, w: 12, h: 7 + seen.version }] } },
  },
  visibility: 'shared', owner_user_id: 'u1', created_at: '', updated_at: '',
})

import { act, createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { mount, type Mounted } from '../renderTest'
import DashboardEditPage from './DashboardEditPage'
import { ConfirmContext } from '@/services/confirm'

const held = new Map<string, string>()
const KEY = 'kubeast.dashboards.draft.d-1'
let mounted: Mounted | null = null
let client: QueryClient

afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  held.clear()
  Object.assign(seen, { version: 1, status: 0, asked: [], full: false, logs: false, conflict: false, named: false })
})

async function open(me: object = ME) {
  Object.assign((globalThis as unknown as { window: object }).window, {
    sessionStorage: { getItem: (k: string) => held.get(k) ?? null, setItem: (k: string, v: string) => { if (seen.full) throw new Error('quota'); held.set(k, v) }, removeItem: (k: string) => { held.delete(k) } },
  })
  client = new QueryClient()
  client.setQueryData(['me'], me)
  const confirm = async (o: { title: string }) => { seen.asked.push(o.title); return true }
  mounted = await mount(createElement(QueryClientProvider, { client }, createElement(ConfirmContext.Provider, { value: confirm as never }, createElement(MemoryRouter, { initialEntries: ['/dashboards/d-1/edit'] }, createElement(Routes, null, createElement(Route, { path: '/dashboards/:id/edit', element: createElement(DashboardEditPage) }), createElement(Route, { path: '*', element: createElement('p', null, 'ELSEWHERE') }))))))
  await mounted.settle()
  return mounted
}
const behind = async (m: Mounted) => { await act(async () => { await client.refetchQueries({ queryKey: ['dashboards', 'one', 'd-1'] }) }); await m.settle() }
const press = async (m: Mounted, id: string) => { await m.click(m.find(id)); await m.settle() }
const x = (m: Mounted) => m.props(m.find('move'))['data-x']

describe('the full editor keeps an edit', () => {
  it('holds its version while it holds changes, and says the other save', async () => {
    const m = await open()
    await press(m, 'move')
    seen.version = 2
    await behind(m)
    expect(x(m)).toBe('1')
    expect(m.find('editor-changed-elsewhere')).not.toBeNull()
    expect(m.find('draft-stale')).toBeNull()
  })

  it('takes a title typed letter by letter back in one Undo', async () => {
    const m = await open()
    await press(m, 'editor-tab-settings')
    await m.change(m.find('settings-title'), 'Ops v1a')
    await m.change(m.find('settings-title'), 'Ops v1ab')
    await press(m, 'editor-undo')
    expect(m.props(m.find('editor-undo')).disabled).toBe(true)
  })

  it('offers changes made on an earlier version back, with the choice', async () => {
    let m = await open()
    await press(m, 'move')
    await m.unmount()
    seen.version = 2
    m = await open()
    expect(x(m)).toBe('1')
    expect(m.find('draft-stale')).not.toBeNull()
    expect(m.text()).toContain('dashboards.edit.stale.carryEditor')
    await press(m, 'draft-stale-diff')
    expect(m.find('draft-stale-rows')).not.toBeNull()
    await press(m, 'draft-stale-keep')
    expect(m.find('draft-stale')).toBeNull()
    expect(x(m)).toBe('1')
    await m.unmount()
    m = await open()
    await press(m, 'draft-stale-take')
    expect(seen.asked).toEqual(['dashboards.edit.live.discardTitle'])
    expect(x(m)).toBe('0')
    expect(held.has(KEY)).toBe(false)
  })

  it('puts the saved version on screen when a refused save of old changes is read again', async () => {
    let m = await open()
    await press(m, 'move')
    await m.unmount()
    seen.version = 2
    m = await open()
    seen.conflict = true
    await press(m, 'editor-save')
    await press(m, 'editor-save-confirm')
    expect(m.find('editor-conflict')).not.toBeNull()
    await press(m, 'editor-read-again')
    expect(x(m)).toBe('0')
    expect(m.find('editor-conflict')).toBeNull()
    await press(m, 'move')
    expect(held.has(KEY)).toBe(true)
  })

  it('does not say another one saved after the own save, while other reads are on their way', async () => {
    const m = await open()
    await press(m, 'move')
    const real = client.invalidateQueries.bind(client)
    vi.spyOn(client, 'invalidateQueries').mockImplementation((...args) => { void real(...args); return new Promise<void>(() => {}) })
    await press(m, 'editor-save')
    await press(m, 'editor-save-confirm')
    // away at once: no editor at the new version with the reads still out, and nothing about another save
    expect(m.text()).toBe('ELSEWHERE')
  })

  it('leaves at once after its own delete, while the reads are still out', async () => {
    const m = await open()
    const real = client.invalidateQueries.bind(client)
    vi.spyOn(client, 'invalidateQueries').mockImplementation((...args) => { void real(...args); return new Promise<void>(() => {}) })
    await press(m, 'editor-tab-settings')
    await press(m, 'editor-delete')
    expect(m.text()).toBe('ELSEWHERE')
  })

  it('takes a dashboard that is gone off the screen, but not from under an edit', async () => {
    let m = await open()
    seen.status = 404
    await behind(m)
    expect(m.find('dashboard-unreadable')).not.toBeNull()
    await m.unmount()
    seen.status = 0
    m = await open()
    await press(m, 'move')
    seen.status = 404
    await behind(m)
    expect(x(m)).toBe('1')
    expect(m.text()).toContain('dashboards.view.goneKept')
  })

  it('holds its version while a variable is being typed', async () => {
    const m = await open()
    await press(m, 'editor-tab-variables')
    await press(m, 'variable-add')
    await m.change(m.find('var-name'), 'ns')
    seen.version = 2
    await behind(m)
    expect(m.find('var-name')).not.toBeNull()
    expect(m.props(m.find('var-name')).value).toBe('ns')
  })

  it('holds its version while the places a removal would change are listed', async () => {
    seen.named = true
    const m = await open()
    await press(m, 'editor-tab-variables')
    await press(m, 'variable-remove')
    expect(m.find('impact')).not.toBeNull()
    seen.version = 2
    await behind(m)
    expect(m.find('impact')).not.toBeNull()
  })

  it('says it when the tab cannot keep the draft', async () => {
    const m = await open()
    seen.full = true
    await press(m, 'move')
    expect(m.find('editor-draft-not-kept')).not.toBeNull()
  })

  it('says before the 429 that the refresh reads logs more often than a person may', async () => {
    let m = await open()
    await press(m, 'editor-tab-settings')
    expect(m.find('settings-log-rate')).toBeNull()
    await m.unmount()
    seen.logs = true
    m = await open()
    await press(m, 'editor-tab-settings')
    expect(m.find('settings-log-rate')).not.toBeNull()
  })

  it('keeps no draft that would name no owner', async () => {
    const m = await open({ permissions_matrix: ME.permissions_matrix })
    await press(m, 'move')
    expect(x(m)).toBe('1')
    expect(held.has(KEY)).toBe(false)
  })
})
