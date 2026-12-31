import { afterEach, describe, expect, it, vi } from 'vitest'

// Folder permissions in the full editor: a save that would widen is asked first, the folder field says what a save
// would refuse, and another's folder is changed only where the service says the person manages a shared one.

const seen = vi.hoisted(() => ({
  row: {} as Record<string, unknown>,
  refuse: false,
  sent: [] as Array<Record<string, unknown>>,
  asked: [] as string[],
  ai: 'off',
  card: null as null | Record<string, unknown>,
  removeRefused: false,
  widens: false,
  answer: true,
  refusals: [] as Array<{ code: string; path: string; message: string }>,
  place: null as null | string,
  messages: [] as string[],
}))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: { reason?: string }) => (o?.reason ? `${key}: ${o.reason}` : key) }) }))
vi.mock('../strings', () => ({}))
vi.mock('@/components/ui/Dialog', async () => {
  const { createElement: h } = await import('react')
  return { Dialog: (p: { children?: unknown; footer?: unknown }) => h('div', null, p.children as never, p.footer as never) }
})
vi.mock('./LayoutEditor', () => ({ default: () => null }))
vi.mock('./PanelEditor', () => ({ default: () => null }))
vi.mock('./VariableEditor', () => ({ default: () => null }))
// the AI box is the real one, its turn already ended with the card the test sets
vi.mock('../ai/draft/useDashboardDraft', () => ({
  useDashboardDraft: () => {
    const card = seen.card as null | { id: string; envelope: unknown; plan: unknown }
    return {
      phase: card ? 'done' : 'idle', step: 'start', count: 0, queued: false, say: '', error: '', usage: null, sessionId: null, hiddenGone: [], hiddenRefused: [], card, plan: card?.plan ?? null,
      use: async (onUse: (envelope: unknown, id: string, c: unknown) => void) => { if (card) onUse(card.envelope, card.id, card) }, start: () => {}, stop: () => {}, discard: () => {},
    }
  },
}))
vi.mock('../ai/draft/draftPreviewPane', () => ({ default: () => null }))
vi.mock('@/hooks/useObsSources', () => ({ useObsSources: () => ({ metrics: { state: 'on' }, logs: { state: 'off' }, traces: { state: 'off' } }) }))
vi.mock('@/components/ui/Accordion', async () => {
  const { createElement: h } = await import('react')
  return { Accordion: (p: { children?: unknown }) => h('div', null, p.children as never) }
})
vi.mock('@/components/DashboardPlanTable', async () => {
  const { createElement: h } = await import('react')
  return { DashboardPlanTable: (p: { plan: { fields: { field: string; after?: { text: string } }[] } }) => h('p', { 'data-testid': 'plan-fields' }, p.plan.fields.map((f) => `${f.field}=${f.after?.text}`).join(';')) }
})
vi.mock('@/modules/useModulesOn', () => ({ useModulesOn: () => ({ names: ['dashboards'], known: true }) }))
vi.mock('@/services/clusterRef', () => ({ getCurrentClusterID: () => 'c1' }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: [], isFetched: true }), useClusterSettled: () => true }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useAIState: () => seen.ai }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/services/api', async (importActual) => ({ ...(await importActual<typeof import('@/services/api')>()), api: { me: async () => ME } }))
vi.mock('../api', () => ({
  dashboardsApi: {
    get: async () => env(),
    teams: async () => ({ teams: [], more: false, mine: [] }),
    temporaryLimits: async () => null,
    validate: async () => ({ valid: true, problems: [], refusals: seen.refusals, ...(seen.place ? { place: { list: seen.place } } : {}) }),
    update: async (_id: string, body: Record<string, unknown>) => {
      seen.sent.push(body)
      if (seen.widens && !body.confirm_widen) throw Object.assign(new Error('x'), { response: { status: 409, data: { detail: 'confirm it', code: 'dashboard_widens' } } })
      if (seen.refuse) throw Object.assign(new Error('x'), { response: { status: 403, data: { detail: 'view only', code: 'dashboard_view_only' } } })
      return env()
    },
    create: async (body: Record<string, unknown>) => { seen.sent.push(body); return env() },
    remove: async () => { if (seen.removeRefused) throw Object.assign(new Error('x'), { response: { status: 403, data: { detail: 'the dashboard is view only', code: 'dashboard_view_only' } } }) },
  },
}))

const ME = { id: 'u1', permissions_matrix: { c1: ['resource.dashboard.read', 'resource.dashboard.write', 'resource.dashboard.manage', 'ai.tool.dashboards_create'], c2: ['resource.dashboard.write'] } }
const env = () => ({
  dashboard: {
    apiVersion: 'v1', kind: 'Dashboard',
    metadata: { id: 'd-1', name: 'ops', title: 'Ops', version: 1, scope: { cluster: 'c1' } },
    spec: { time: { from: 'now-1h', to: 'now' }, panels: { a: { kind: 'text', title: 'A', queries: [] } }, layout: { items: [{ panel: 'a', x: 0, y: 0, w: 12, h: 7 }] } },
  },
  visibility: 'shared', owner_user_id: 'u1', created_at: '', updated_at: '', ...seen.row,
})

vi.mock('../folders', async (original) => ({
  ...(await original<typeof import('../folders')>()),
  foldersApi: { list: async () => [{ id: 'f1', path: 'team', level: 'edit', can_change: false }] },
  grantsApi: { access: async () => ({ grants: [{ kind: 'user', principal: 'u9', name: 'Nine', level: 'view', origin: 'share' }] }) },
}))

import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { mount, type Mounted } from '../renderTest'
import DashboardEditPage from './DashboardEditPage'
import { ConfirmContext } from '@/services/confirm'

const held = new Map<string, string>()
let mounted: Mounted | null = null

afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  held.clear()
  Object.assign(seen, { row: {}, refuse: false, sent: [], asked: [], ai: 'off', card: null, removeRefused: false, widens: false, answer: true, refusals: [], place: null, messages: [] })
})

async function open(row: Record<string, unknown>, address = '/dashboards/d-1/edit') {
  seen.row = row
  Object.assign((globalThis as unknown as { window: object }).window, {
    sessionStorage: { getItem: (k: string) => held.get(k) ?? null, setItem: (k: string, v: string) => void held.set(k, v), removeItem: (k: string) => void held.delete(k) },
  })
  const client = new QueryClient()
  client.setQueryData(['me'], ME)
  const confirm = async (o: { title: string; message?: string }) => { seen.asked.push(o.title); seen.messages.push(o.message ?? ''); return seen.answer }
  mounted = await mount(createElement(QueryClientProvider, { client }, createElement(ConfirmContext.Provider, { value: confirm as never }, createElement(MemoryRouter, { initialEntries: [address] }, createElement(Routes, null, createElement(Route, { path: '/dashboards/:id/edit', element: createElement(DashboardEditPage) }), createElement(Route, { path: '/dashboards/new', element: createElement(DashboardEditPage) }), createElement(Route, { path: '*', element: createElement('p', null, 'ELSEWHERE') }))))))
  await mounted.settle()
  await mounted.settle()
  return mounted
}
const press = async (m: Mounted, id: string) => { await m.click(m.find(id)); await m.settle() }
const save = async (m: Mounted) => { await press(m, 'editor-save'); await press(m, 'editor-save-confirm') }
const retitle = async (m: Mounted, title: string) => { await press(m, 'editor-tab-settings'); await m.change(m.find('settings-title'), title) }

const OWNED = { edit_access: 'inherit', can_edit: true, can_manage: true }
const OTHERS = { ...OWNED, owner_user_id: 'u2' }
const toFolder = async (m: Mounted, folder: string) => {
  await press(m, 'editor-tab-settings')
  await m.change(m.find('settings-folder'), folder)
  // past the field's pause before it asks
  await new Promise((r) => setTimeout(r, 600))
  await m.settle()
}

describe('a save that would show the dashboard to more people', () => {
  it('asks the owner, and sends confirm_widen only after a yes', async () => {
    const m = await open(OWNED)
    await retitle(m, 'Ops 2')
    seen.widens = true
    await save(m)
    expect(seen.asked).toEqual(['dashboards.folders.widenTitle'])
    expect(seen.sent).toHaveLength(2)
    expect(seen.sent[0]).not.toHaveProperty('confirm_widen')
    expect(seen.sent[1].confirm_widen).toBe(true)
  })

  it('names who by the service\'s place, not by the lists the person is told of', async () => {
    for (const [place, message] of [['narrowed', 'dashboards.folders.widenToNarrowed'], ['none', 'dashboards.folders.widenToCluster']]) {
      const m = await open(OWNED)
      await retitle(m, 'Ops 2')
      Object.assign(seen, { widens: true, answer: false, place, messages: [] })
      await save(m)
      expect(seen.messages).toEqual([message])
      await m.unmount()
      mounted = null
      held.clear()
    }
  })

  it('sends nothing more on a no', async () => {
    const m = await open(OWNED)
    await retitle(m, 'Ops 2')
    seen.widens = true
    seen.answer = false
    await save(m)
    expect(seen.sent).toHaveLength(1)
    expect(m.props(m.find('settings-title')).value).toBe('Ops 2')
  })
})

describe('the folder field', () => {
  it('says the service\'s refusal and that the folder has a list', async () => {
    const m = await open(OWNED)
    seen.refusals = [{ code: 'dashboard_folder', path: 'metadata.folder', message: 'You may not put a dashboard into this folder' }]
    await toFolder(m, 'team/web')
    expect(m.find('folder-refusal')?.textContent).toBe('You may not put a dashboard into this folder')
    expect(m.find('folder-has-list')).not.toBeNull()
    expect(m.find('folder-owner-only-out')).toBeNull()
  })

  it('tells an administrator that only the owner takes it out again', async () => {
    const m = await open(OTHERS)
    await toFolder(m, 'team')
    expect(m.find('folder-owner-only-out')).not.toBeNull()
  })

  it('says of a narrowed list the person is not told of, and that only the owner takes it out', async () => {
    const m = await open(OTHERS)
    seen.place = 'narrowed'
    await toFolder(m, 'hidden/list')
    expect(m.find('folder-has-list')?.textContent).toBe('dashboards.folders.onlyList')
    expect(m.find('folder-owner-only-out')?.textContent).toBe('dashboards.folders.ownerOnlyOutNarrowed')
  })

  it('says nothing of a list where the service says there is none', async () => {
    const m = await open(OTHERS)
    seen.place = 'none'
    await toFolder(m, 'team')
    expect(m.find('folder-has-list')).toBeNull()
    expect(m.find('folder-owner-only-out')).toBeNull()
  })

  it('is open on another\'s dashboard only to one who manages it while it is shared', async () => {
    const readOnly = async (row: Record<string, unknown>) => {
      const m = await open(row)
      await press(m, 'editor-tab-settings')
      const got = m.props(m.find('settings-folder')).readOnly
      await m.unmount()
      mounted = null
      return got
    }
    expect(await readOnly(OTHERS)).toBe(false)
    expect(await readOnly({ ...OTHERS, can_manage: false })).toBe(true)
    expect(await readOnly({ ...OTHERS, visibility: 'team', teams: [{ id: 7, name: 'ops' }] })).toBe(true)
    // a server with no can_manage: as it was
    expect(await readOnly({ edit_access: 'inherit', can_edit: true, owner_user_id: 'u2' })).toBe(false)
  })
})

describe('the settings of who sees it', () => {
  it('says a shared dashboard others do not see is so', async () => {
    let m = await open({ ...OWNED, visibility: 'shared', hidden_from_others: true })
    await press(m, 'editor-tab-settings')
    expect(m.find('settings-hidden')?.textContent).toBe('dashboards.folders.hidden')
    await m.unmount()
    m = await open({ ...OWNED, visibility: 'shared' })
    await press(m, 'editor-tab-settings')
    expect(m.find('settings-hidden')).toBeNull()
  })

  it('offers Permissions only to one who manages it', async () => {
    let m = await open(OWNED)
    await press(m, 'editor-tab-settings')
    expect(m.find('settings-permissions')).not.toBeNull()
    await m.unmount()
    m = await open({ ...OWNED, can_manage: false })
    await press(m, 'editor-tab-settings')
    expect(m.find('settings-permissions')).toBeNull()
  })

  it('says under Private that those given it keep seeing it', async () => {
    const m = await open(OWNED)
    await press(m, 'editor-tab-settings')
    expect(m.find('private-notes')).toBeNull()
    await press(m, 'settings-visibility-private')
    await m.settle()
    expect(m.find('private-still-given')).not.toBeNull()
  })
})
