import { afterEach, describe, expect, it, vi } from 'vitest'

// The view's edit mode keeps an edit and lets it go only when the person means it: over a later version, after the
// person's own save, when the dashboard is gone, locked, or handed to the AI editor.

const seen = vi.hoisted(() => ({ version: 1, status: 0, asked: [] as string[], answer: true, ai: 'off', empty: false, locked: false, full: false, two: false, series: false }))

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
vi.mock('@/components/ModalFrame', async () => {
  const { createElement: h } = await import('react')
  return { ModalFrame: (p: { children?: unknown; footer?: unknown }) => h('div', null, p.children as never, p.footer as never) }
})
vi.mock('./handAnnotations', async (importActual) => ({ ...(await importActual<typeof import('./handAnnotations')>()), handAnnotationsApi: { list: async () => ({ annotations: [] }) } }))
vi.mock('./RefreshControls', () => ({ default: () => null }))
vi.mock('./TimeRangePicker', () => ({ default: () => null }))
vi.mock('./VariablesBar', () => ({ default: () => null }))
vi.mock('./ViewMenu', () => ({ default: () => null }))
// a panel's box as its menu: a button per way into an editor or a window
vi.mock('./PanelFrame', async () => {
  const { createElement: h } = await import('react')
  type A = { edit?: () => void; quickEdit?: () => void; ruleDraft?: { open: () => void } }
  return { default: (p: { name: string; actions: A }) => h('div', null,
    p.actions.edit ? h('button', { 'data-testid': `menu-edit-${p.name}`, onClick: p.actions.edit }) : null,
    p.actions.quickEdit ? h('button', { 'data-testid': `menu-quick-${p.name}`, onClick: p.actions.quickEdit }) : null,
    p.actions.ruleDraft ? h('button', { 'data-testid': `menu-rule-${p.name}`, onClick: p.actions.ruleDraft.open }) : null) }
})
vi.mock('./edit/PanelEditor', async () => {
  const { createElement: h } = await import('react')
  return { default: () => h('p', { 'data-testid': 'panel-editor' }) }
})
vi.mock('./QuickEditDialog', async () => {
  const { createElement: h } = await import('react')
  return { default: (p: { panel: { title?: string }; onSave: (panel: unknown) => void }) => h('button', { 'data-testid': 'quick-save', onClick: () => p.onSave({ ...p.panel, title: 'Quick' }) }) }
})
vi.mock('./alerts/RuleDraftDialog', async () => {
  const { createElement: h, useState } = await import('react')
  const Window = () => { const [v, set] = useState(''); return h('input', { 'data-testid': 'rule-name', value: v, onChange: (e: { target: { value: string } }) => set(e.target.value) }) }
  return { default: Window }
})
vi.mock('./edit/LayoutEditor', async () => {
  const { createElement: h } = await import('react')
  type L = { items: { panel: string; x: number; y: number; w: number; h: number }[] }
  return { default: (p: { layout: L; onLayout: (l: L) => void }) => h('button', { 'data-testid': 'move', 'data-x': String(p.layout.items[0]?.x), onClick: () => p.onLayout({ items: [{ ...p.layout.items[0], x: 6 }] }) }) }
})
vi.mock('@/modules/useModulesOn', () => ({ useModulesOn: () => ({ names: ['dashboards'], known: true }) }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true, namespacesOn: () => null, permissions: {} }) }))
vi.mock('./api', () => ({
  dashboardsApi: {
    get: async () => {
      if (seen.status) throw Object.assign(new Error('x'), { response: { status: seen.status } })
      return env()
    },
    validate: async () => ({ valid: true, problems: [] }),
    update: async () => { seen.version += 1; return env() },
  },
  queryApi: new Proxy({}, { get: () => () => new Promise(() => {}) }),
  QUERY_BASE: '/obs',
}))
vi.mock('@/services/api', async (importActual) => ({ ...(await importActual<typeof import('@/services/api')>()), api: { me: async () => ME } }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: [], isFetched: true }), useClusterSettled: () => true }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: undefined }), useAIState: () => seen.ai }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/utils/floatingChatDraft', () => ({ openFloatingChatWith: () => undefined }))

const ME = { id: 'u1', permissions_matrix: { c1: ['resource.dashboard.read', 'resource.dashboard.write', 'ai.tool.dashboards_create'] } }

const doc = () => ({
  apiVersion: 'v1', kind: 'Dashboard',
  metadata: { id: 'd-1', title: 'Ops', version: seen.version, scope: { cluster: 'c1' } },
  spec: {
    time: { from: 'now-1h', to: 'now' },
    panels: seen.empty ? {} : { a: seen.series ? { kind: 'timeseries', title: 'A', queries: [{ refId: 'q', store: 'prometheus', expr: 'up' }] } : { kind: 'text', title: 'A', queries: [] }, ...(seen.two ? { b: { kind: 'text', title: 'B', queries: [] } } : {}) },
    // the height moves with the version: another save changes what a person sees, not the number alone
    layout: { items: seen.empty ? [] : [{ panel: 'a', x: 0, y: 0, w: 12, h: 7 + seen.version }, ...(seen.two ? [{ panel: 'b', x: 12, y: 0, w: 12, h: 8 }] : [])] }, ...(seen.locked ? { ext: { editable: false } } : {}),
  },
})
const env = () => ({ dashboard: doc(), visibility: 'shared', owner_user_id: 'u1', created_at: '', updated_at: '' })

import { act, createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { mount, type Mounted } from './renderTest'
import DashboardViewPage from './DashboardViewPage'
import { ConfirmContext } from '@/services/confirm'

const held = new Map<string, string>()
const KEY = 'kubeast.dashboards.draft.view.d-1'
let mounted: Mounted | null = null
let client: QueryClient

afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  held.clear()
  Object.assign(seen, { version: 1, status: 0, asked: [], answer: true, ai: 'off', empty: false, locked: false, full: false, two: false, series: false })
})

async function open(me: object = ME) {
  Object.assign((globalThis as unknown as { window: object }).window, {
    sessionStorage: { getItem: (k: string) => held.get(k) ?? null, setItem: (k: string, v: string) => { if (seen.full) throw new Error('quota'); held.set(k, v) }, removeItem: (k: string) => { held.delete(k) } },
  })
  client = new QueryClient()
  client.setQueryData(['me'], me)
  const confirm = async (o: { title: string }) => { seen.asked.push(o.title); return seen.answer }
  mounted = await mount(createElement(QueryClientProvider, { client }, createElement(ConfirmContext.Provider, { value: confirm as never }, createElement(MemoryRouter, { initialEntries: ['/dashboards/d-1'] }, createElement(Routes, null, createElement(Route, { path: '/dashboards/:id', element: createElement(DashboardViewPage) }), createElement(Route, { path: '*', element: createElement('p', null, 'ELSEWHERE') }))))))
  await mounted.settle()
  return mounted
}
const behind = async (m: Mounted) => { await act(async () => { await client.refetchQueries({ queryKey: ['dashboards', 'one', 'd-1'] }) }); await m.settle() }
const press = async (m: Mounted, id: string) => { await m.click(m.find(id)); await m.settle() }
const x = (m: Mounted) => m.props(m.find('move'))['data-x']
const edit = async (m: Mounted) => { await press(m, 'dashboard-edit'); await press(m, 'move') }

describe('the view keeps an edit', () => {
  it('does not say another one saved after the own save, while other reads are on their way', async () => {
    const m = await open()
    await edit(m)
    const real = client.invalidateQueries.bind(client)
    vi.spyOn(client, 'invalidateQueries').mockImplementation((...args) => { void real(...args); return new Promise<void>(() => {}) })
    await press(m, 'dashboard-live-save')
    await press(m, 'dashboard-live-save-confirm')
    expect(m.find('dashboard-changed-elsewhere')).toBeNull()
    expect(m.find('move')).toBeNull()
    expect(held.has(KEY)).toBe(false)
  })

  it('drops the draft of the tab when it is saved and when it is discarded', async () => {
    let m = await open()
    await edit(m)
    expect(held.has(KEY)).toBe(true)
    await press(m, 'dashboard-live-save')
    await press(m, 'dashboard-live-save-confirm')
    expect(held.has(KEY)).toBe(false)
    await m.unmount()
    m = await open()
    await edit(m)
    await press(m, 'dashboard-live-discard')
    expect(held.has(KEY)).toBe(false)
  })

  it('asks before "reload" drops the edit', async () => {
    const m = await open()
    await edit(m)
    seen.version = 2
    await behind(m)
    seen.answer = false
    await press(m, 'dashboard-changed-reload')
    expect(seen.asked).toEqual(['dashboards.edit.live.discardTitle'])
    expect(x(m)).toBe('6')
    expect(held.has(KEY)).toBe(true)
  })

  it('offers changes made on an earlier version back, with the choice', async () => {
    let m = await open()
    await edit(m)
    await m.unmount()
    seen.version = 2
    m = await open()
    expect(x(m)).toBe('6')
    expect(m.find('draft-stale')).not.toBeNull()
    expect(m.text()).toContain('dashboards.edit.stale.carryView')
    await press(m, 'draft-stale-take')
    expect(seen.asked).toEqual(['dashboards.edit.live.discardTitle'])
    expect(m.find('move')).toBeNull()
    expect(held.has(KEY)).toBe(false)
  })

  it('starts Edit from the changes left in the tab', async () => {
    let m = await open()
    await edit(m)
    const left = held.get(KEY) as string
    await m.unmount()
    held.clear()
    m = await open()
    // as after a kiosk or a playlist: the draft is in the tab and the screen did not take it when it mounted
    held.set(KEY, left)
    await press(m, 'dashboard-edit')
    expect(x(m)).toBe('6')
    expect(m.find('dashboard-draft-restored')).not.toBeNull()
  })

  // the draft is put in the tab after the screen mounted, as after a kiosk or a playlist
  const leftInTab = async (change: (doc: { spec: { panels: Record<string, unknown>; layout: { items: { panel: string }[] } } }) => void) => {
    const first = await open()
    await edit(first)
    const left = JSON.parse(held.get(KEY) as string)
    await first.unmount()
    held.clear()
    const m = await open()
    change(left.doc)
    held.set(KEY, JSON.stringify(left))
    return m
  }

  it('opens a panel from its menu in the changes left in the tab', async () => {
    const m = await leftInTab(() => {})
    await press(m, 'menu-edit-a')
    expect(x(m)).toBe('6')
    expect(m.find('panel-editor')).not.toBeNull()
  })

  it('opens the edit without a window for a panel the changes removed', async () => {
    seen.two = true
    const m = await leftInTab((d) => { delete d.spec.panels.b; d.spec.layout.items = d.spec.layout.items.filter((i) => i.panel !== 'b') })
    await press(m, 'menu-edit-b')
    expect(x(m)).toBe('6')
    expect(m.find('panel-editor')).toBeNull()
  })

  it('leaves the draft in the tab of a person who may not change the dashboard any more', async () => {
    let m = await open()
    await edit(m)
    await m.unmount()
    m = await open({ id: 'u1', permissions_matrix: { c1: ['resource.dashboard.read'] } })
    expect(m.find('move')).toBeNull()
    expect(m.find('dashboard-draft-held')).not.toBeNull()
  })

  it('takes the new version after a quick edit is saved, while other reads are on their way', async () => {
    seen.series = true
    const m = await open()
    await press(m, 'menu-quick-a')
    const real = client.invalidateQueries.bind(client)
    vi.spyOn(client, 'invalidateQueries').mockImplementation((...args) => { void real(...args); return new Promise<void>(() => {}) })
    await press(m, 'quick-save')
    expect(m.find('quick-save')).toBeNull()
    expect(m.find('dashboard-changed-elsewhere')).toBeNull()
  })

  it('holds its version while an alert rule is being typed', async () => {
    seen.series = true
    const m = await open()
    await press(m, 'menu-rule-a')
    await m.change(m.find('rule-name'), 'high')
    seen.version = 2
    await behind(m)
    expect(m.find('rule-name')).not.toBeNull()
    expect(m.props(m.find('rule-name')).value).toBe('high')
  })

  it('holds its version while a note is being typed', async () => {
    const m = await open()
    await press(m, 'dashboard-notes-toggle')
    await m.change(m.find('dashboard-note-text'), 'deploy')
    seen.version = 2
    await behind(m)
    expect(m.find('dashboard-note-text')).not.toBeNull()
    expect(m.props(m.find('dashboard-note-text')).value).toBe('deploy')
  })

  const typeNote = async () => {
    const m = await open()
    await press(m, 'dashboard-notes-toggle')
    await m.change(m.find('dashboard-note-text'), 'deploy')
    return m
  }

  it('lets the version go when the note box is closed', async () => {
    const m = await typeNote()
    await press(m, 'dashboard-notes-toggle')
    seen.version = 2
    await behind(m)
    expect(m.find('dashboard-changed-elsewhere')).toBeNull()
  })

  it('reads the saved version again over a typed note, after a question', async () => {
    const m = await typeNote()
    seen.version = 2
    await behind(m)
    seen.answer = false
    await press(m, 'dashboard-changed-reload')
    expect(m.props(m.find('dashboard-note-text')).value).toBe('deploy')
    seen.answer = true
    await press(m, 'dashboard-changed-reload')
    expect(seen.asked).toEqual(['dashboards.notes.discardTitle', 'dashboards.notes.discardTitle'])
    expect([m.find('dashboard-changed-elsewhere'), m.find('dashboard-note-text')]).toEqual([null, null])
  })

  it('takes a gone dashboard off the screen after the note box is closed', async () => {
    const m = await typeNote()
    await press(m, 'dashboard-notes-toggle')
    seen.status = 404
    await behind(m)
    expect(m.find('dashboard-unreadable')).not.toBeNull()
  })

  it('takes a dashboard that is gone off the screen, but not from under an edit', async () => {
    let m = await open()
    seen.status = 404
    await behind(m)
    expect(m.find('dashboard-unreadable')).not.toBeNull()
    await m.unmount()
    seen.status = 0
    m = await open()
    await edit(m)
    seen.status = 404
    await behind(m)
    expect(x(m)).toBe('6')
    expect(m.text()).toContain('dashboards.view.goneKept')
  })

  it('leaves a modified click on the back link to the browser', async () => {
    const m = await open()
    await edit(m)
    const onClick = m.props(m.find('dashboard-back')).onClick as (e: unknown) => void
    await act(async () => { onClick({ metaKey: true, button: 0, defaultPrevented: false, preventDefault() {} }) })
    expect(seen.asked).toEqual([])
  })

  it('does not open a locked dashboard in the edit mode', async () => {
    let m = await open()
    await edit(m)
    await m.unmount()
    seen.locked = true
    m = await open()
    expect(m.find('move')).toBeNull()
    expect(m.find('dashboard-draft-held')).not.toBeNull()
    expect(held.has(KEY)).toBe(true)
  })

  it('says it when the tab cannot keep the draft', async () => {
    const m = await open()
    seen.full = true
    await edit(m)
    expect(m.find('dashboard-draft-not-kept')).not.toBeNull()
  })

  it('drops the view draft once it is handed to the AI editor', async () => {
    let m = await open()
    await edit(m)
    await m.unmount()
    seen.ai = 'on'
    seen.empty = true
    const left = JSON.parse(held.get(KEY) as string)
    held.set(KEY, JSON.stringify({ ...left, doc: { ...doc(), metadata: { ...doc().metadata, title: 'Mine' } } }))
    m = await open()
    await press(m, 'view-ai-draft-link')
    expect(held.has(KEY)).toBe(false)
    expect(held.has('kubeast.dashboards.draft.d-1')).toBe(true)
  })
})
