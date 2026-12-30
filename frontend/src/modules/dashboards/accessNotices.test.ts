import { afterEach, describe, expect, it, vi } from 'vitest'

// What a dashboard says of an administrator's access: nothing where the service tells nothing, and End access for the
// administrator it is told to.

const seen = vi.hoisted(() => ({ writes: [] as string[], fail: false }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key} ${JSON.stringify(o)}` : key) }) }))
vi.mock('@/services/api/client', () => ({
  client: { delete: async (url: string) => { seen.writes.push(`DELETE ${url}`); if (seen.fail) throw Object.assign(new Error('x'), { response: { status: 404, data: { detail: 'none' } } }) } },
}))

import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import AccessNotices from './AccessNotices'
import { mount, type Mounted } from './renderTest'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  Object.assign(seen, { writes: [], fail: false })
})

async function open(props: Record<string, unknown>) {
  mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, null, createElement(AccessNotices, { id: 'd1', ...props }))))
  return mounted
}

describe('the access notices', () => {
  it('say nothing where the service tells nothing', async () => {
    const m = await open({})
    expect(m.text()).toBe('')
  })

  it('tell the owner who opened it and who transferred it, with no button', async () => {
    const note = { by: { id: 'a1', name: 'Root', email: '' }, at: '2026-12-28T00:00:00Z', until: '2026-12-29T00:00:00Z' }
    const m = await open({ opened: [note], transferred: { by: { id: 'a2', name: '', email: '' }, at: note.at } })
    expect(m.find('dashboard-admin-opened')?.textContent).toContain('Root')
    expect(m.find('dashboard-transferred')?.textContent).toContain('dashboards.permissions.deletedUser')
    expect(m.find('dashboard-end-access')).toBeNull()
  })

  it('go to the list once the access is ended', async () => {
    const notices = createElement(AccessNotices, { id: 'd1', until: new Date(Date.now() + 60_000).toISOString() })
    const routes = createElement(Routes, null,
      createElement(Route, { path: '/dashboards', element: createElement('p', { 'data-testid': 'the-list' }) }),
      createElement(Route, { path: '/dashboards/:id', element: notices }))
    mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, { initialEntries: ['/dashboards/d1'] }, routes)))
    await mounted.click(mounted.find('dashboard-end-access'))
    await mounted.settle()
    expect(seen.writes).toEqual(['DELETE /dashboards/d1/admin-access'])
    expect(mounted.find('the-list')).not.toBeNull()
  })

  it('end the administrator\'s own access, and say when the service refuses', async () => {
    seen.fail = true
    const m = await open({ until: new Date(Date.now() + 90 * 60_000).toISOString() })
    expect(m.find('dashboard-admin-viewing')?.textContent).toContain('"hours":1')
    await m.click(m.find('dashboard-end-access'))
    await m.settle()
    expect(seen.writes).toEqual(['DELETE /dashboards/d1/admin-access'])
    expect(m.find('dashboard-admin-viewing')?.textContent).toContain('none')
  })
})
