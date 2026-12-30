// Folder permission lists and the giving of one dashboard to people and teams, as the screens read them. The judging is
// the service's: a path here picks which list a mark or a sentence speaks of, never who may do what.

import { client } from '@/services/api/client'

export type ListLevel = 'view' | 'edit' | 'manage'
export type PrincipalKind = 'user' | 'team' | 'everyone'

// how a route names the line of everyone
export const EVERYONE = 'all'
const RANK: Record<string, number> = { view: 1, edit: 2, manage: 3 }
export const widerThan = (to: string, from: string | undefined): boolean => (RANK[to] ?? 0) > (RANK[from ?? ''] ?? 0)

export interface FolderSummary {
  id: string
  path: string
  level: string
  can_change: boolean
}

export interface ListLine {
  kind: PrincipalKind
  principal: string
  name?: string
  email?: string
  level: string
}

export interface FolderList {
  id: string
  path: string
  lines: ListLine[]
  // the shared dashboards this list holds for
  dashboards?: number
}

export interface Person {
  id: string
  name: string
  email: string
}

export interface GrantRow {
  kind: 'user' | 'team'
  principal: string
  name: string
  email?: string
  level: string
  origin: 'share' | 'admin' | 'transfer'
  expires_at?: string
  created_at?: string
}

export interface AccessAnswer {
  owner: Person
  visibility: 'private' | 'shared' | 'team'
  teams?: { id: number; name: string; source: 'manual' | 'oidc' }[]
  edit_access: 'inherit' | 'owner'
  grants: GrantRow[]
  // the list that holds for a shared dashboard
  folder?: FolderList
}

/** The people and teams given it by a person, or left with edit by a change of owner; an ended row gives nothing. An administrator's own row is not shown here. */
export const givenRows = (rows: GrantRow[], now: number): GrantRow[] => rows.filter((g) => g.origin !== 'admin' && (!g.expires_at || Date.parse(g.expires_at) > now))

/** One line a person or team: a removal ends every row of theirs, so the line is the one of the highest level, a former owner's on a tie. */
export function onePerPrincipal(rows: GrantRow[]): GrantRow[] {
  const lines = new Map<string, GrantRow>()
  for (const g of rows) {
    const key = `${g.kind}/${g.principal}`
    const held = lines.get(key)
    if (!held || widerThan(g.level, held.level) || (g.level === held.level && g.origin === 'transfer')) lines.set(key, g)
  }
  return [...lines.values()]
}

/** A folder's path as the service compares it: the parts between slashes, the empty ones left out. */
export const canonicalFolder = (folder: string): string => folder.split('/').filter((p) => p !== '').join('/')

/** The list that holds for folder, the nearest one up its path, among those the person is told of. */
export function governingList<T extends { path: string }>(lists: readonly T[], folder: string): T | undefined {
  let p = canonicalFolder(folder)
  while (p !== '') {
    const found = lists.find((l) => l.path === p)
    if (found) return found
    p = p.slice(0, Math.max(0, p.lastIndexOf('/')))
  }
  return undefined
}

/** The list above path's own, if any. */
export const listAbove = <T extends { path: string }>(lists: readonly T[], path: string): T | undefined =>
  governingList(lists, canonicalFolder(path).split('/').slice(0, -1).join('/'))

/** Who a save that the service says widens would show it to: the sentence its owner is asked. lists undefined: not read. */
export function widenedTo(t: (key: string, o?: { cluster: string }) => string, lists: readonly FolderSummary[] | null | undefined, folder: string, cluster: string): string {
  if (lists === undefined) return t('dashboards.folders.widenUnknown')
  if (governingList(lists ?? [], folder)) return t('dashboards.folders.widenToList')
  return cluster === '*' ? t('dashboards.folders.widenToAnyCluster') : t('dashboards.folders.widenToCluster', { cluster })
}

export const foldersKey = ['dashboards', 'folders'] as const

const part = encodeURIComponent

export const foldersApi = {
  // null where the service serves no folder lists (404), which draws none of their marks and buttons
  list: async (signal?: AbortSignal): Promise<FolderSummary[] | null> => {
    try {
      const { data } = await client.get('/dashboards/folders', { signal })
      return data.folders ?? null
    } catch (err) {
      const status = (err as { response?: { status?: number } } | null)?.response?.status
      // 400: a server before folder lists reads "folders" as a dashboard's id
      if (status === 400 || status === 404 || status === 403) return null
      throw err
    }
  },
  read: async (id: string, signal?: AbortSignal): Promise<FolderList> => (await client.get(`/dashboards/folders/${part(id)}`, { signal })).data,
  create: async (path: string): Promise<FolderList> => (await client.post('/dashboards/folders', { path })).data,
  remove: async (id: string): Promise<void> => { await client.delete(`/dashboards/folders/${part(id)}`) },
  // was: the level the screen showed, "" for no line; the service answers 409 line_changed where it is no longer so
  putLine: async (id: string, kind: PrincipalKind, principal: string, level: string, was: string): Promise<void> => {
    await client.put(`/dashboards/folders/${part(id)}/grants/${kind}/${part(principal)}`, { level, was })
  },
  removeLine: async (id: string, kind: PrincipalKind, principal: string): Promise<void> => {
    await client.delete(`/dashboards/folders/${part(id)}/grants/${kind}/${part(principal)}`)
  },
}

export const grantsApi = {
  access: async (id: string, signal?: AbortSignal): Promise<AccessAnswer> => (await client.get(`/dashboards/${part(id)}/access`, { signal })).data,
  put: async (id: string, kind: 'user' | 'team', principal: string, level: string, was: string): Promise<void> => {
    await client.put(`/dashboards/${part(id)}/grants/${kind}/${part(principal)}`, { level, was })
  },
  remove: async (id: string, kind: 'user' | 'team', principal: string): Promise<void> => {
    await client.delete(`/dashboards/${part(id)}/grants/${kind}/${part(principal)}`)
  },
  people: async (q: string, signal?: AbortSignal): Promise<Person[]> => (await client.get('/dashboards/people', { params: { q }, signal })).data.people,
}
