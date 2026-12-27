// What the dashboards list tells the floating chat (useAIContext), as a list page does: the search and tags it is
// narrowed by, how many dashboards it holds, the page on screen and that page's rows (id, title, folder, tags,
// cluster, visibility, last change; a list holds no panel or query). Nothing while the list is read; a refusal or a
// service that does not answer says why, without a count. A failed first read is the empty row's to tell (TableEmptyRow); a failed Refresh
// with rows on screen keeps the rows and says the refresh failed beside them.

import type { AIContextInput } from '@/hooks/useAIContext'
import { failureFields } from '@/utils/aiContext/readFailure'
import { failureText } from '@/utils/failureText'
import type { DashboardSummary } from './model'

export interface ListShown {
  q: string
  tags: string[]
  // the rows after the search and tags, all the screen read
  total: number
  // the service has more past the rows read (LIST_ROWS_READ)
  more: boolean
  // the service could not read the person's teams
  teamsUnread?: boolean
  page: number
  pages: number
  rows: DashboardSummary[]
  // the error of a Refresh that failed while these rows were on screen
  refreshError?: unknown
}

function narrowed(q: string, tags: string[]): string {
  const parts = [q ? `search "${q}"` : '', tags.length ? `tags ${tags.join(', ')}` : ''].filter(Boolean)
  return parts.length ? ` (${parts.join('; ')})` : ''
}

export function listLayer(s: ListShown): AIContextInput {
  const count = s.more ? `the first ${s.total} the screen read; the service has more` : `${s.total}`
  return {
    source: 'base',
    summary: `Dashboards${narrowed(s.q, s.tags)}: ${count} · page ${s.page} of ${s.pages}${s.teamsUnread ? ' — your teams could not be read, so team dashboards are not listed' : ''}${s.refreshError ? ` — refresh failed: ${failureText(s.refreshError)}` : ''}`,
    data: {
      screen: 'dashboards',
      filters: { q: s.q || undefined, tags: s.tags.length ? s.tags : undefined },
      total: s.total,
      ...(s.more ? { more: true } : {}),
      ...(s.teamsUnread ? { teams_unread: true } : {}),
      page: s.page,
      pages: s.pages,
      items: s.rows.map((d) => ({
        id: d.id, title: d.title, folder: d.folder || undefined, tags: d.tags.length ? d.tags : undefined,
        cluster: d.scope.cluster === '*' ? 'every cluster (picked on the dashboard)' : d.scope.cluster, visibility: d.visibility, updated_at: d.updated_at,
      })),
      ...(s.refreshError ? failureFields('refresh', s.refreshError) : {}),
    },
  }
}

export function listRefusedLayer(state: 'refused' | 'not_served', q: string, tags: string[], reason: string): AIContextInput {
  const said = state === 'refused' ? 'the dashboards service refused the list' : 'the dashboards service did not answer'
  return {
    source: 'base',
    summary: `Dashboards${narrowed(q, tags)}: ${said}: ${reason}`,
    data: { screen: 'dashboards', filters: { q: q || undefined, tags: tags.length ? tags : undefined }, state, reason },
  }
}
