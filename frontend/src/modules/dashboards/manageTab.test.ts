import { afterEach, describe, expect, it, vi } from 'vitest'

// The administrator's tab: offered to an administrator alone, read only when pressed, and a refusal of the service
// shown as it says it.

const seen = vi.hoisted(() => ({ reads: [] as unknown[], writes: [] as string[], rows: [] as unknown[], refuse: null as null | { status: number; code?: string; detail: string } }))
const refused = () => Object.assign(new Error('x'), { response: { status: seen.refuse!.status, data: { detail: seen.refuse!.detail, code: seen.refuse!.code } } })
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key} ${JSON.stringify(o)}` : key) }) }))
vi.mock('./strings', () => ({}))
vi.mock('@/components/ui/Dialog', () => ({ Dialog: (p: { children?: unknown; footer?: unknown }) => [p.children ?? null, p.footer ?? null] }))
vi.mock('@/components/ui/Checkbox', async () => {
  const { createElement: h } = await import('react')
  return { Checkbox: (p: { checked: boolean; onCheckedChange: (on: boolean) => void; 'data-testid'?: string }) => h('button', { 'data-testid': p['data-testid'], onClick: () => p.onCheckedChange(!p.checked) }) }
})
vi.mock('@/components/ui/TablePagination', async () => {
  const { createElement: h } = await import('react')
  return { ListPager: (p: { currentPage: number; onPageChange: (n: number) => void }) => h('button', { 'data-testid': 'manage-pager', onClick: () => p.onPageChange(2) }, `page ${p.currentPage}`) }
})
vi.mock('@/services/api/client', () => ({
  client: {
    get: async (url: string, o?: { params?: unknown }) => {
      if (url === '/dashboards/people') return { data: { people: [{ id: 'u9', name: 'New', email: '' }] } }
      seen.reads.push(o?.params)
      if (seen.refuse) throw refused()
      return { data: { items: seen.rows } }
    },
    post: async (url: string) => { seen.writes.push(`POST ${url}`); if (seen.refuse) throw refused(); return { data: { expires_at: '2026-12-30T00:00:00Z' } } },
    put: async (url: string, body: { owner_user_id: string }) => {
      seen.writes.push(`PUT ${url} ${body.owner_user_id}`)
      if (url.includes('/d2/')) throw Object.assign(new Error('x'), { response: { status: 409, data: { detail: 'locked' } } })
      return { data: { owner: { id: 'u9', name: 'New', email: '' }, name: 'ops-2', renamed_from: 'ops' } }
    },
  },
}))

import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'

import { managesSomewhere } from './access'
import { visibleTabs } from './listTabs'
import ManageTab from './ManageTab'
import { mount, type Mounted } from './renderTest'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  Object.assign(seen, { reads: [], writes: [], rows: [], refuse: null })
})

const row = (id: string, visibility: string) => ({ id, name: 'ops', title: id, folder: '', cluster: 'c1', visibility, owner_user_id: 'u2', owner_name: 'Lee', updated_at: '2026-12-01T00:00:00Z' })
async function open() {
  mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, null, createElement(ManageTab))))
  await mounted.settle()
  await mounted.settle()
  return mounted
}
const press = async (m: Mounted, id: string) => { await m.click(m.find(id)); await m.settle() }

describe('the Manage tab', () => {
  it('is offered to an administrator of some cluster alone', () => {
    const tabs = (perms: string[]) => visibleTabs({ libraryCount: null, mayWrite: true, managesSomewhere: managesSomewhere({ permissions_matrix: { c1: perms } }) }).map((t) => t.id)
    expect(tabs(['resource.dashboard.manage'])).toContain('manage')
    expect(tabs(['resource.dashboard.write', 'resource.dashboard.read'])).not.toContain('manage')
    expect(managesSomewhere({ permissions_matrix: { c1: ['resource.dashboard.manage'] }, cluster_namespaces: { c1: ['a'] } })).toBe(false)
  })

  it('shows the service\'s refusal and no row to one it does not allow', async () => {
    seen.refuse = { status: 403, detail: 'not an administrator' }
    const m = await open()
    expect(m.find('manage-unread')?.textContent).toContain('not an administrator')
    expect(m.find('manage-row')).toBeNull()
  })

  it('offers Get access where the dashboard is not shared, and says a refusal', async () => {
    seen.rows = [row('d1', 'private'), row('d2', 'shared')]
    const m = await open()
    expect(m.find('manage-access-d2')).toBeNull()
    seen.refuse = { status: 409, code: 'access_not_needed', detail: 'You see this dashboard already' }
    await press(m, 'manage-access-d1')
    expect(seen.writes).toEqual(['POST /dashboards/d1/admin-access'])
    expect(m.find('manage-access-failed-d1')?.textContent).toBe('dashboards.manage.seenAlready')
  })

  it('goes to the first page when the filter changes', async () => {
    seen.rows = Array.from({ length: 30 }, (_, i) => row(`d${i}`, 'shared'))
    const m = await open()
    await press(m, 'manage-pager')
    expect(m.find('manage-pager')?.textContent).toBe('page 2')
    await press(m, 'manage-owner-deleted')
    await m.settle()
    expect(m.find('manage-pager')?.textContent).toBe('page 1')
  })

  it('searching again while filtered reads no list of everyone', async () => {
    const m = await open()
    await press(m, 'manage-by-owner')
    await m.change(m.find('person-search'), 'new')
    await press(m, 'person-search-go')
    await press(m, 'person-found-u9')
    expect(seen.reads).toHaveLength(2)
    await m.change(m.find('person-search'), 'other')
    await press(m, 'person-search-go')
    expect(seen.reads).toHaveLength(2)
  })

  it('transfers the picked ones one by one, goes on past a refusal and names it', async () => {
    seen.rows = [row('d1', 'shared'), row('d2', 'shared')]
    const m = await open()
    expect(seen.reads).toHaveLength(1)
    await press(m, 'manage-pick-d1')
    await press(m, 'manage-pick-d2')
    await press(m, 'manage-transfer-picked')
    await m.change(m.find('person-search'), 'new')
    await press(m, 'person-search-go')
    await press(m, 'person-found-u9')
    await press(m, 'transfer-confirm')
    await m.settle()
    expect(seen.writes).toEqual(['PUT /dashboards/d1/owner u9', 'PUT /dashboards/d2/owner u9'])
    expect(m.find('transfer-result-d1')?.textContent).toContain('dashboards.transfer.renamed')
    expect(m.find('transfer-result-d2')?.textContent).toContain('locked')
  })
})
