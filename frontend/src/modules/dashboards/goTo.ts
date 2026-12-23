import type { ModuleGoToItem } from '@/modules/contract'
import { dashboardsApi } from './api'

/**
 * The lines the Go to window (Ctrl+K) lists from this module: the first page of the dashboards the person may read, as the
 * list screen's first read gives them (one request; the window keeps it 60 seconds). Choosing one only opens it. When
 * the list is longer than that page, the window says so: a name not found there may still be on the screen.
 */
export async function dashboardGoToItems(): Promise<{ items: ModuleGoToItem[]; note?: string }> {
  const list = await dashboardsApi.list({})
  const items = list.items.map((d) => ({
    id: `dashboard:${d.id}`,
    label: d.title || d.name,
    ...(d.folder ? { detail: d.folder } : {}),
    to: `/dashboards/${encodeURIComponent(d.id)}`,
  }))
  return list.more || list.total > list.items.length
    ? { items, note: `Only the first ${list.items.length} of ${list.total} dashboards are searched here. Open Dashboards to find the rest.` }
    : { items }
}
