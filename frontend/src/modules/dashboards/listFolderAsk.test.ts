import { afterEach, describe, expect, it, vi } from 'vitest'

// GET /folders is asked only where the list does not say there is no folder list.

const seen = vi.hoisted(() => ({ asked: 0, none: true, lists: [] as { id: string; path: string; level: string; can_change: boolean }[] }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useAIState: () => 'off' }))
vi.mock('@/modules/useModulesOn', () => ({ useModulesOn: () => ({ names: ['dashboards'], known: true }) }))
vi.mock('@/services/api', () => ({ api: { me: async () => ({ id: 'u1', permissions_matrix: { c1: ['resource.dashboard.read'] } }) } }))
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  readList: async () => ({
    items: [{ id: 'a', name: 'a', title: 'a', folder: 'team', tags: [], scope: { cluster: 'c1' }, visibility: 'shared', owner_user_id: 'u1', version: 1, updated_at: '' }],
    total: 1,
    more: false,
    ...(seen.none ? { folders: [] } : {}),
  }),
}))
vi.mock('./folders', async (original) => ({ ...(await original<typeof import('./folders')>()), foldersApi: { list: async () => { seen.asked++; return seen.lists } } }))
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
  Object.assign(seen, { asked: 0, none: true, lists: [] })
})

async function open(queries: QueryClient) {
  mounted = await mount(createElement(QueryClientProvider, { client: queries }, createElement(MemoryRouter, null, createElement(DashboardListPage))))
  await mounted.settle()
  await mounted.settle()
  return mounted
}
const marks = (m: Mounted) => m.findAll((n) => n.attributes?.['data-testid'] === 'dashboards-folder-listed').length
const lists = [{ id: 'f1', path: 'team', level: 'view', can_change: false }]

describe('the folder lists of the dashboard list', () => {
  it('are not asked for when the list says there are none', async () => {
    const m = await open(new QueryClient())
    expect(seen.asked).toBe(0)
    expect(marks(m)).toBe(0)
  })

  it('are asked for once when the list says nothing of them', async () => {
    Object.assign(seen, { none: false, lists })
    const m = await open(new QueryClient())
    expect(seen.asked).toBe(1)
    expect(marks(m)).toBe(1)
  })

  it('are marked after one is made, and no longer after it is removed', async () => {
    const queries = new QueryClient()
    const m = await open(queries)
    const read = async () => {
      await queries.invalidateQueries({ queryKey: ['dashboards'] })
      await m.settle()
      await m.settle()
    }
    Object.assign(seen, { none: false, lists })
    await read()
    expect(marks(m)).toBe(1)
    // the answer of GET /folders kept from before must not outlive the list
    Object.assign(seen, { none: true, lists: [] })
    await read()
    expect(marks(m)).toBe(0)
  })
})
