import { afterEach, describe, expect, it, vi } from 'vitest'

// The list: the visibility column, the mark of a folder with a permission list.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useAIState: () => 'off' }))
vi.mock('@/modules/useModulesOn', () => ({ useModulesOn: () => ({ names: ['dashboards'], known: true }) }))
vi.mock('@/services/api', () => ({ api: { me: async () => ({ id: 'u1', permissions_matrix: { c1: ['resource.dashboard.read'] } }) } }))
const row = (id: string, o: Record<string, unknown>) => ({ id, name: id, title: id, folder: '', tags: [], scope: { cluster: 'c1' }, visibility: 'private', owner_user_id: 'u1', version: 1, updated_at: '', ...o })
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  readList: async () => ({ items: [row('mine', {}), row('given', { owner_user_id: 'u2', given: true }), row('opened', { owner_user_id: 'u2', given: false }), row('open', { visibility: 'shared', folder: 'team/web' })], total: 4, more: false }),
}))
vi.mock('./folders', async (original) => ({ ...(await original<typeof import('./folders')>()), foldersApi: { list: async () => [{ id: 'f1', path: 'team', level: 'view', can_change: false }] } }))
vi.mock('./stars', async (original) => ({ ...(await original<typeof import('./stars')>()), readStarredIds: async () => null, starsApi: { recent: async () => ({ items: [] }) } }))
vi.mock('./libraryPanels', async (original) => ({ ...(await original<typeof import('./libraryPanels')>()), libraryPanelsApi: { list: async () => ({ items: [] }) } }))
vi.mock('./libraryVariables', async (original) => ({ ...(await original<typeof import('./libraryVariables')>()), libraryVariablesApi: { list: async () => ({ items: [] }) } }))
vi.mock('./playlists', async (original) => ({ ...(await original<typeof import('./playlists')>()), playlistsApi: { list: async () => ({ items: [] }) } }))

import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'

import { mount, type Mounted } from './renderTest'
import DashboardListPage from './DashboardListPage'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

describe('the dashboard list', () => {
  it('words another\'s private one as given, and marks the folder that has a list', async () => {
    mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, null, createElement(DashboardListPage))))
    await mounted.settle()
    await mounted.settle()
    const cells = mounted.findAll((n) => n.attributes?.['data-testid'] === 'dashboards-row-visibility').map((n) => n.textContent)
    // the one only an administrator's own access opens is worded as what it is
    expect([...cells].sort()).toEqual(['dashboards.list.private', 'dashboards.list.private', 'dashboards.list.shared', 'dashboards.permissions.sharedWithYou'])
    // "team" alone has a list, not "team/web"
    expect(mounted.findAll((n) => n.attributes?.['data-testid'] === 'dashboards-folder-listed')).toHaveLength(1)
  })
})
