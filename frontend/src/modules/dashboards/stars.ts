// The personal marks of the Dashboards list: the dashboards a person starred and the ones they opened last
// (dashboards-service /api/v1/dashboards/{id}/star and /recent), and the nested folders a folder written team/web names.
// A mark is the person's own; the service never answers another person's.

import { client } from '@/services/api/client'
import { dashboardsApi, readList } from './api'
import type { DashboardSummary } from './model'

export interface RecentView extends DashboardSummary {
  viewed_at: string
}

export const starsApi = {
  star: async (id: string): Promise<void> => {
    await client.put(`/dashboards/${encodeURIComponent(id)}/star`)
  },
  unstar: async (id: string): Promise<void> => {
    await client.delete(`/dashboards/${encodeURIComponent(id)}/star`)
  },
  recent: async (signal?: AbortSignal): Promise<{ items: RecentView[]; total: number; teams_unread?: boolean }> => {
    const { data } = await client.get('/dashboards/recent', { signal })
    return data
  },
}

/** The ids of the dashboards the person starred, read as a list is (up to the same 1,000 a page holds). */
export async function readStarredIds(signal?: AbortSignal, list = dashboardsApi.list): Promise<Set<string>> {
  const all = await readList({ starred: true }, signal, list)
  return new Set(all.items.map((d) => d.id))
}

/** The rows with the starred ones first, each group in the order it came in. A list without stars is the same list. */
export function starsFirst<T extends { id: string }>(rows: readonly T[], starred: ReadonlySet<string>): T[] {
  if (starred.size === 0) return [...rows]
  return [...rows.filter((r) => starred.has(r.id)), ...rows.filter((r) => !starred.has(r.id))]
}

/** The names of a folder path (team/web is team, web); an empty folder is the top level. */
export function folderParts(folder: string): string[] {
  return folder.split('/').filter((p) => p !== '')
}

/** The path of the first n names of a folder (the crumb the person chooses). */
export function folderPrefix(folder: string, n: number): string {
  return folderParts(folder).slice(0, n).join('/')
}

/** Whether a folder is the chosen one or inside it; no chosen folder holds every one. */
export function inFolder(folder: string, chosen: string): boolean {
  const want = folderParts(chosen).join('/')
  if (want === '') return true
  const have = folderParts(folder).join('/')
  return have === want || have.startsWith(`${want}/`)
}
