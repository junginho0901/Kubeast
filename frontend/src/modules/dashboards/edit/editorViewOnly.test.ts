import { afterEach, describe, expect, it, vi } from 'vitest'

// "View only" in the full editor: what it sends, what it does when the service refuses a save, and where the edit
// address leads a person who may not change the dashboard.

const seen = vi.hoisted(() => ({
  row: {} as Record<string, unknown>,
  refuse: false,
  sent: [] as Array<Record<string, unknown>>,
  asked: [] as string[],
  ai: 'off',
  card: null as null | Record<string, unknown>,
  removeRefused: false,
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
    validate: async () => ({ valid: true, problems: [] }),
    update: async (_id: string, body: Record<string, unknown>) => {
      seen.sent.push(body)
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

import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { mount, type Mounted } from '../renderTest'
import DashboardEditPage from './DashboardEditPage'
import { draftEnvelope } from '../preview'
import { PREVIEW_TOOL } from '@/utils/draftPreview'
import { ConfirmContext } from '@/services/confirm'

const held = new Map<string, string>()
const KEY = 'kubeast.dashboards.draft.d-1'
let mounted: Mounted | null = null

afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  held.clear()
  Object.assign(seen, { row: {}, refuse: false, sent: [], asked: [], ai: 'off', card: null, removeRefused: false })
})

async function open(row: Record<string, unknown>, address = '/dashboards/d-1/edit') {
  seen.row = row
  Object.assign((globalThis as unknown as { window: object }).window, {
    sessionStorage: { getItem: (k: string) => held.get(k) ?? null, setItem: (k: string, v: string) => void held.set(k, v), removeItem: (k: string) => void held.delete(k) },
  })
  const client = new QueryClient()
  client.setQueryData(['me'], ME)
  const confirm = async (o: { title: string }) => { seen.asked.push(o.title); return true }
  mounted = await mount(createElement(QueryClientProvider, { client }, createElement(ConfirmContext.Provider, { value: confirm as never }, createElement(MemoryRouter, { initialEntries: [address] }, createElement(Routes, null, createElement(Route, { path: '/dashboards/:id/edit', element: createElement(DashboardEditPage) }), createElement(Route, { path: '/dashboards/new', element: createElement(DashboardEditPage) }), createElement(Route, { path: '*', element: createElement('p', null, 'ELSEWHERE') }))))))
  await mounted.settle()
  await mounted.settle()
  return mounted
}
const press = async (m: Mounted, id: string) => { await m.click(m.find(id)); await m.settle() }
const save = async (m: Mounted) => { await press(m, 'editor-save'); await press(m, 'editor-save-confirm') }
const retitle = async (m: Mounted, title: string) => { await press(m, 'editor-tab-settings'); await m.change(m.find('settings-title'), title) }

const OWNED = { edit_access: 'inherit', can_edit: true }
const OTHERS = { edit_access: 'owner', can_edit: false, owner_user_id: 'u2' }

describe('"view only" in the full editor', () => {
  it('sends edit_access only when the choice was changed', async () => {
    let m = await open(OWNED)
    await retitle(m, 'Ops 2')
    await save(m)
    expect(seen.sent[0]).not.toHaveProperty('edit_access')
    await m.unmount()
    m = await open(OWNED)
    await press(m, 'editor-tab-settings')
    await press(m, 'settings-access-view')
    await save(m)
    expect(seen.sent[1].edit_access).toBe('owner')
    expect(seen.asked).toEqual([])
  })

  it('offers no choice where the server answers no can_edit', async () => {
    const m = await open({})
    await press(m, 'editor-tab-settings')
    expect(m.find('settings-title')).not.toBeNull()
    expect(m.find('settings-access')).toBeNull()
  })

  it('asks an administrator outside the teams before turning it off', async () => {
    const m = await open({ edit_access: 'owner', can_edit: true, owner_user_id: 'u2', visibility: 'team', teams: [{ id: 7, name: 'ops' }] })
    await press(m, 'editor-tab-settings')
    await press(m, 'settings-access-edit')
    await save(m)
    expect(seen.asked).toEqual(['dashboards.viewOnly.loseTitle'])
    expect(seen.sent[0].edit_access).toBe('inherit')
    expect(m.text()).toContain('ELSEWHERE')
  })

  it('keeps what was typed when the save is refused, and offers a copy', async () => {
    const m = await open(OWNED)
    await retitle(m, 'Typed meanwhile')
    seen.refuse = true
    await save(m)
    expect(m.find('editor-view-only-refused')).not.toBeNull()
    expect(m.find('editor-view-only-copy')).not.toBeNull()
    expect(m.props(m.find('settings-title')).value).toBe('Typed meanwhile')
    expect(held.get(KEY)).toContain('Typed meanwhile')
  })

  it('leads the edit address back to the view', async () => {
    const m = await open(OTHERS)
    expect(m.text()).toContain('ELSEWHERE')
    expect(m.find('editor-save')).toBeNull()
  })

  it('opens the changes left in the tab instead, with no Save and with a copy', async () => {
    const kept = env()
    held.set(KEY, JSON.stringify({ v: 1, base: 1, doc: { ...kept.dashboard, metadata: { ...kept.dashboard.metadata, title: 'Left in the tab' } }, visibility: 'shared', owner: 'u1' }))
    const m = await open(OTHERS)
    expect(m.text()).not.toContain('ELSEWHERE')
    expect(m.find('editor-view-only')).not.toBeNull()
    expect(m.find('editor-save')).toBeNull()
    expect(m.find('editor-save-copy')).not.toBeNull()
  })
})

// The card of the AI's create as the box holds it: the plan the person reads and the envelope made from its arguments.
function card() {
  const dashboard = { apiVersion: 'v1', kind: 'Dashboard', metadata: { name: 'web', title: 'Web', scope: { cluster: 'c1' } }, spec: env().dashboard.spec }
  const envelope = draftEnvelope({ tool: PREVIEW_TOOL, status: 'pending', args: { dashboard, visibility: 'private', edit_access: 'owner' }, cluster: 'c1' } as never)
  return { id: 'a1', envelope, raw: dashboard, plan: { panels: [], variables: [], fields: [{ field: 'edit_access', after: { text: 'owner' } }] } }
}

describe('the AI draft and "Others can"', () => {
  async function draft(visibility: 'private' | 'shared') {
    seen.ai = 'on'
    seen.card = card()
    const m = await open({}, '/dashboards/new')
    expect(m.find('plan-fields')?.textContent).toBe('edit_access=owner')
    await press(m, 'ai-draft-use')
    seen.card = null
    await press(m, 'editor-tab-settings')
    await press(m, `settings-visibility-${visibility}`)
    await save(m)
    return seen.sent[0]
  }

  it('is saved as the plan showed it on a new dashboard', async () => {
    expect(await draft('shared')).toMatchObject({ visibility: 'shared', edit_access: 'owner' })
  })

  it('stays as the plan showed it when the person keeps the dashboard private', async () => {
    expect(await draft('private')).toMatchObject({ visibility: 'private', edit_access: 'owner' })
  })

  it('is neither shown nor changed on a saved dashboard', async () => {
    seen.ai = 'on'
    seen.card = card()
    const m = await open(OWNED)
    expect(m.find('plan-fields')?.textContent).toBe('')
    expect(m.find('ai-draft-access-in-settings')?.textContent).toContain('dashboards.viewOnly.inSettings')
    await press(m, 'ai-draft-use')
    seen.card = null
    await retitle(m, 'Ops by words')
    await save(m)
    expect(seen.sent[0]).not.toHaveProperty('edit_access')
  })
})

describe('what else the editor says once "view only" is on', () => {
  it('says a refused delete in the console\'s words', async () => {
    const m = await open(OWNED)
    seen.removeRefused = true
    await press(m, 'editor-tab-settings')
    await press(m, 'editor-delete')
    expect(m.text()).toContain('dashboards.viewOnly.ask')
    expect(m.text()).not.toContain('the dashboard is view only')
  })

  it('does not tell a person with no Save to press it, and gives no Save back for a draft of another cluster', async () => {
    const kept = env()
    held.set(KEY, JSON.stringify({ v: 1, base: 1, doc: { ...kept.dashboard, metadata: { ...kept.dashboard.metadata, scope: { cluster: 'c2' } } }, visibility: 'shared', owner: 'u1' }))
    const m = await open(OTHERS)
    expect(m.find('editor-restored')?.textContent).toContain('dashboards.provisioning.draftHeld')
    expect(m.find('editor-save')).toBeNull()
  })
})
