import { afterEach, describe, expect, it, vi } from 'vitest'

// A view only playlist: no Edit or Delete where the service says the person may not, and who is offered the switch.

const seen = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>>, sent: [] as Array<Record<string, unknown>> }))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/services/confirm', () => ({ useConfirm: () => async () => true }))
vi.mock('@/services/api', () => ({ api: { me: async () => ({ id: 'me', permissions_matrix: { c1: ['resource.*.read', 'resource.dashboard.write'] } }) } }))
vi.mock('@/components/ui/Dialog', () => ({ Dialog: (p: { children?: unknown; footer?: unknown }) => [p.children ?? null, p.footer ?? null] }))
vi.mock('./api', () => ({ dashboardsApi: { list: async () => ({ items: [] }) } }))
vi.mock('./playlists', () => ({
  playlistsApi: {
    list: async () => ({ items: seen.rows, more: false }),
    create: async (body: Record<string, unknown>) => { seen.sent.push(body) },
  },
}))

import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'

import PlaylistEditor from './PlaylistEditor'
import PlaylistsTab from './PlaylistsTab'
import { mount, type Mounted } from './renderTest'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  Object.assign(seen, { rows: [], sent: [] })
})

const row = (over: Record<string, unknown>) => ({ id: 'p1', name: 'wall', cluster: 'c1', visibility: 'shared', owner_user_id: 'other', interval_seconds: 60, items: 0, version: 1, updated_at: '2026-01-01T00:00:00Z', ...over })
const show = async (node: ReturnType<typeof createElement>) => {
  mounted = await mount(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: new QueryClient() }, node)))
  await mounted.settle()
  return mounted
}

describe('a view only playlist in the list', () => {
  it('has no Edit or Delete for one the service says may not change it', async () => {
    seen.rows = [row({ edit_access: 'owner', can_edit: false })]
    const m = await show(createElement(PlaylistsTab))
    expect(m.find('playlists-view-only')).toBeTruthy()
    expect(m.find('playlists-play')).toBeTruthy()
    expect(m.find('playlists-edit')).toBeNull()
    expect(m.find('playlists-delete')).toBeNull()
  })

  it('has them where the service says so', async () => {
    seen.rows = [row({ edit_access: 'owner', can_edit: true })]
    const m = await show(createElement(PlaylistsTab))
    expect(m.find('playlists-edit')).toBeTruthy()
    expect(m.find('playlists-delete')).toBeTruthy()
  })
})

describe('the switch in a playlist\'s window', () => {
  const playlist = { ...row({ edit_access: 'owner' as const }), items: [], hidden: 0, gone: 0, created_at: '' }
  const editor = (maySetAccess: boolean) => createElement(PlaylistEditor, { playlist: playlist as never, cluster: 'c1', ownerOnlyLocked: true, maySetAccess, onSave: async (b) => { seen.sent.push(b as never) }, onClose: () => undefined })

  it('is not offered to another writer, whose save says nothing of it', async () => {
    const m = await show(editor(false))
    expect(m.find('playlist-access')).toBeNull()
    await m.click(m.find('playlist-save'))
    await m.settle()
    expect(seen.sent).toHaveLength(1)
    expect('edit_access' in seen.sent[0]).toBe(false)
  })

  it('is sent when changed alone, so an older service is not sent what it does not read', async () => {
    let m = await show(editor(true))
    await m.click(m.find('playlist-save'))
    await m.settle()
    expect('edit_access' in seen.sent[0]).toBe(false)
    await m.unmount()
    m = await show(editor(true))
    await m.click(m.find('playlist-access-edit'))
    await m.click(m.find('playlist-save'))
    await m.settle()
    expect(seen.sent[1].edit_access).toBe('inherit')
  })
})
