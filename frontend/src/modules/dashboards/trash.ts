// The trash of the Dashboards screen: the dashboards that were deleted and are still kept (dashboards-service,
// GET /api/v1/dashboards/trash), and the call that brings one back (POST /api/v1/dashboards/{id}/undelete, a
// dashboard.dashboard.undelete audit row). A person sees only what they could bring back: resource.dashboard.write on the
// dashboard's cluster, no grant limited to namespaces, a shared dashboard or their own.

import { client } from '@/services/api/client'
import type { EditFacts } from './access'
import type { DashboardEnvelope, Scope } from './model'

export interface TrashRow extends EditFacts {
  id: string
  name: string
  title: string
  folder: string
  tags: string[]
  scope: Scope
  visibility: 'private' | 'shared' | 'team'
  owner_user_id: string
  provisioned?: { source: string; missing: boolean }
  version: number
  updated_at: string
  deleted_at: string
  // when the service removes it for good
  purge_at: string
}

export interface TrashList {
  items: TrashRow[]
  total: number
  more: boolean
  keep_days: number
  teams_unread?: boolean
}

export const trashApi = {
  list: async (signal?: AbortSignal): Promise<TrashList> => (await client.get('/dashboards/trash', { signal })).data,
  // No body. 404 for one that is gone or past its days, 409 when its name is taken now or a library panel it uses is gone.
  undelete: async (id: string): Promise<DashboardEnvelope> => (await client.post(`/dashboards/${encodeURIComponent(id)}/undelete`)).data,
}

/** The id of the tab in the Dashboards screen's address (?tab=trash). */
export const TRASH_TAB_ID = 'trash'

/** Whole days a deleted dashboard is kept for still, 0 on its last day or past it. */
export function daysLeft(purgeAt: string, now: number): number {
  const ms = Date.parse(purgeAt) - now
  return Number.isFinite(ms) ? Math.max(0, Math.ceil(ms / 86_400_000)) : 0
}

/** The tab shows to a person who may change dashboards on some cluster: the trash lists nothing to anyone else. */
export const trashTabVisible = (c: { mayWrite: boolean }): boolean => c.mayWrite

/** The answer of a read that the service does not serve (an older service, or the module off): no trash to show. */
export function trashNotServed(err: unknown): boolean {
  return (err as { response?: { status?: number } } | null)?.response?.status === 404
}
