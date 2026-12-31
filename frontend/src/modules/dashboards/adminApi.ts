// What an administrator does with dashboards that are not theirs, and the change of owner. The service judges and writes
// the audit rows; a screen only asks when a person presses.

import { client } from '@/services/api/client'
import type { Person } from './folders'

export interface ManagedRow {
  id: string
  name: string
  title: string
  folder: string
  cluster: string
  visibility: 'private' | 'shared' | 'team'
  owner_user_id: string
  owner_name?: string
  owner_deleted?: boolean
  updated_at: string
}

export interface TransferAnswer {
  owner: Person
  name: string
  renamed_from?: string
  // links to the old owner's private library items that were filled into the dashboard
  unlinked?: number
  // the panels that stay linked to them, which the new owner does not see
  private_panels?: string[]
}

const part = encodeURIComponent

export const adminApi = {
  // each call leaves an audit row
  managed: async (q: { owner?: string; ownerDeleted?: boolean; after?: string }, signal?: AbortSignal): Promise<{ items: ManagedRow[]; next?: string }> =>
    (await client.get('/dashboards/managed', { params: { ...(q.owner ? { owner: q.owner } : {}), ...(q.ownerDeleted ? { owner_deleted: 'true' } : {}), ...(q.after ? { after: q.after } : {}) }, signal })).data,
  openAccess: async (id: string): Promise<{ expires_at: string }> => (await client.post(`/dashboards/${part(id)}/admin-access`)).data,
  endAccess: async (id: string): Promise<void> => { await client.delete(`/dashboards/${part(id)}/admin-access`) },
  transfer: async (id: string, owner: string): Promise<TransferAnswer> => (await client.put(`/dashboards/${part(id)}/owner`, { owner_user_id: owner })).data,
  transferItem: async (kind: 'library-panels' | 'library-variables', id: string, owner: string): Promise<TransferAnswer> =>
    (await client.put(`/dashboards/${kind}/${part(id)}/owner`, { owner_user_id: owner })).data,
}
