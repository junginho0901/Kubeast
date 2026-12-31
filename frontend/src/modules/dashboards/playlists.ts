// The playlists: an ordered list of dashboards a screen plays one after the other (dashboards-service,
// /api/v1/dashboards/playlists). A playlist names dashboards and holds nothing of them: the service leaves out the ones
// the person may not read (hidden) and the ones deleted since (gone), and each write leaves an audit row.

import { client } from '@/services/api/client'
import type { EditAccess } from './access'

export type PlaylistVisibility = 'private' | 'shared'

export interface PlaylistRow {
  id: string
  name: string
  cluster: string
  visibility: PlaylistVisibility
  owner_user_id: string
  interval_seconds: number
  items: number
  version: number
  updated_at: string
  // "owner": view only for others; an older service leaves both out
  edit_access?: EditAccess
  can_edit?: boolean
}

export interface Playlist {
  id: string
  name: string
  cluster: string
  visibility: PlaylistVisibility
  owner_user_id: string
  interval_seconds: number
  version: number
  items: Array<{ dashboard_id: string; title: string; folder: string }>
  hidden: number
  gone: number
  edit_access?: EditAccess
  can_edit?: boolean
  created_at: string
  updated_at: string
}

export interface PlaylistBody {
  name: string
  cluster: string
  visibility: PlaylistVisibility
  interval_seconds: number
  dashboards: string[]
  // an update: the version the playlist was read at
  version?: number
  // sent by its owner or an administrator; left out keeps it
  edit_access?: EditAccess
}

const base = '/dashboards/playlists'

export const playlistsApi = {
  list: async ({ q }: { q?: string } = {}, signal?: AbortSignal): Promise<{ items: PlaylistRow[]; more: boolean }> => {
    const params: Record<string, string> = {}
    if (q) params.q = q
    const { data } = await client.get(base, { params, signal })
    return data
  },
  get: async (id: string, signal?: AbortSignal): Promise<Playlist> => (await client.get(`${base}/${encodeURIComponent(id)}`, { signal })).data,
  // POST: a dashboard.playlist.create row
  create: async (body: PlaylistBody): Promise<Playlist> => (await client.post(base, body)).data,
  // PUT at the version it was read at: a dashboard.playlist.update row; another save in between is a 409
  update: async (id: string, body: PlaylistBody): Promise<Playlist> => (await client.put(`${base}/${encodeURIComponent(id)}`, body)).data,
  // DELETE: a dashboard.playlist.delete row
  remove: async (id: string): Promise<void> => {
    await client.delete(`${base}/${encodeURIComponent(id)}`)
  },
}
