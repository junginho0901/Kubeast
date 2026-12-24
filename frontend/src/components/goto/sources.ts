import { NON_LISTABLE } from '@/components/search/nonListable'
import { withSearchTypes } from '@/components/search/apiResources'
import type { ResourceTypeOption } from '@/components/search/ResourceTypePicker'
import type { ModuleGoToItem } from '@/modules/contract'
import type { ClusterMeta } from '@/services/api/clusters'
import type { PodListRow } from '@/services/api/types'
import { markOf } from '@/components/clusterMarkStyle'
import type { Recent } from './recent'
import type { GoToGroup, GoToItem } from './types'

// What each group of the Go to window lists, worked out from what the screen already holds: the menu it drew, the
// clusters and the API resources it read. Only the pods and a module's group are read on typing; nothing here reads.

export const PER_GROUP = 6
export const PODS_SHOWN = 10
export const RECENT_SHOWN = 10
// a pod is searched from this many characters, once the typing has stopped for POD_WAIT_MS
export const POD_MIN_CHARS = 2
export const POD_WAIT_MS = 250

/** 0 when the text starts with the query, 1 when a word of it does, 2 when it holds it, -1 when it does not. Case is ignored. */
export function rank(text: string, query: string): number {
  const q = query.trim().toLowerCase()
  if (!q) return 0
  const t = text.toLowerCase()
  if (t.startsWith(q)) return 0
  if (new RegExp(`[\\s/_.:-]${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(t)) return 1
  return t.includes(q) ? 2 : -1
}

/** The items the query matches (by label, else by detail), the closest first, the order given among equals. */
export function matching(items: GoToItem[], query: string): GoToItem[] {
  if (!query.trim()) return items
  return items
    .map((item, i) => {
      const r = Math.min(...[rank(item.label, query), rank(item.detail ?? '', query) >= 0 ? 3 : -1].filter((n) => n >= 0), 99)
      return { item, r, i }
    })
    .filter((x) => x.r < 99)
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.item)
}

export type ScreenLine = { name: string; href: string; group: string }

/** The menu's screens as lines: the entries the person can open, by the menu's own filtering (nothing the menu hides). */
export function screenItems(screens: ScreenLine[]): GoToItem[] {
  return screens.map((s) => ({ id: `screen:${s.href}`, label: s.name, detail: s.group, action: { type: 'navigate', to: s.href } }))
}

export function clusterItems(clusters: ClusterMeta[]): GoToItem[] {
  return clusters.map((c) => ({
    id: `cluster:${c.id}`,
    label: c.display_name,
    ...(markOf(c.display_mark) ? { detail: markOf(c.display_mark)!.label } : {}),
    action: { type: 'cluster', id: c.id },
  }))
}

const lastSegment = (href: string) => href.split('?')[0].split('/').filter(Boolean).pop() ?? ''

/**
 * The kinds the API told of: one with a screen of its own goes to that screen (the menu line whose address ends in the
 * resource name), the others to Advanced Search with the kind chosen.
 */
export function kindItems(resources: ResourceTypeOption[], screens: ScreenLine[]): GoToItem[] {
  const screenOf = new Map<string, string>()
  for (const s of screens) {
    const key = lastSegment(s.href)
    if (key && !screenOf.has(key)) screenOf.set(key, s.href)
  }
  return withSearchTypes(resources.filter((r) => !NON_LISTABLE.has(r.name))).map((r) => {
    const screen = r.group === 'core' || r.group === 'apps' || r.group === 'batch' || r.group === 'networking.k8s.io' ? screenOf.get(r.name) : undefined
    return {
      id: `kind:${r.type}`,
      label: r.kind,
      detail: r.group === 'core' ? undefined : r.group,
      action: { type: 'navigate', to: screen ?? `/cluster/search?types=${encodeURIComponent(r.type)}` },
    }
  })
}

export function recentItems(list: Recent[], cluster: string): GoToItem[] {
  return list
    .filter((r) => r.cluster === cluster)
    .map((r) => ({
      id: `recent:${r.kind}/${r.namespace ?? ''}/${r.name}${r.api ? `@${r.api}` : ''}`,
      label: r.name,
      detail: [r.kind, r.namespace].filter(Boolean).join(' · '),
      action: { type: 'detail', kind: r.kind, namespace: r.namespace, name: r.name, ...(r.api ? { api: r.api } : {}) },
    }))
}

export function podItems(rows: Pick<PodListRow, 'name' | 'namespace' | 'status'>[]): GoToItem[] {
  return rows.map((p) => ({
    id: `pod:${p.namespace}/${p.name}`,
    label: p.name,
    detail: `${p.namespace} · ${p.status}`,
    action: { type: 'detail', kind: 'Pod', namespace: p.namespace, name: p.name },
  }))
}

export function moduleItems(items: ModuleGoToItem[]): GoToItem[] {
  return items.map((m) => ({ id: m.id, label: m.label, detail: m.detail, action: { type: 'navigate', to: m.to } }))
}

/**
 * The expression Advanced Search starts with for the text typed in the window: objects whose name holds it. A text is
 * quoted as JSON, so a quote or a backslash in it stays text.
 */
export function nameExpression(text: string): string {
  return `metadata.name?.includes(${JSON.stringify(text.trim())})`
}

/** The last line: the typed text searched in Advanced Search. */
export function advancedSearchItem(query: string, label: string): GoToItem {
  return { id: 'advanced', label, action: { type: 'navigate', to: `/cluster/search?q=${encodeURIComponent(nameExpression(query))}` } }
}

export type GoToInputs = {
  query: string
  recent: GoToItem[]
  screens: GoToItem[]
  clusters: GoToItem[]
  kinds: GoToItem[]
  // one entry per module group, with its lines (or why it has none)
  modules: GoToGroup[]
  pods: GoToGroup | null
}

/** The groups in the order the window draws them: Recent, Screens, Clusters, Kinds, a module's, Pods. Empty groups with no note are left out. */
export function buildGroups(i: GoToInputs): GoToGroup[] {
  const typed = i.query.trim() !== ''
  const cap = (items: GoToItem[], n: number) => matching(items, i.query).slice(0, n)
  const groups: GoToGroup[] = [
    { id: 'recent', title: 'Recent', items: cap(i.recent, RECENT_SHOWN) },
    { id: 'screens', title: 'Screens', items: cap(i.screens, typed ? PER_GROUP : 8) },
    // the clusters are listed when there is a choice to make
    { id: 'clusters', title: 'Clusters', items: i.clusters.length > 1 ? cap(i.clusters, PER_GROUP) : [] },
    { id: 'kinds', title: 'Kinds', items: typed ? cap(i.kinds, PER_GROUP) : [] },
    ...i.modules.map((m) => ({ ...m, items: typed ? matching(m.items, i.query).slice(0, PER_GROUP) : [] })),
    ...(i.pods ? [i.pods] : []),
  ]
  return groups.filter((g) => g.items.length > 0 || g.note)
}

export type Chosen = { index: number; id: string | null }

/** The position of the chosen line: the line with its id while it is listed, else the position it had, kept inside the list. */
export function activeAt(flat: readonly { id: string }[], chosen: Chosen): number {
  const last = Math.max(flat.length - 1, 0)
  if (chosen.id !== null) {
    const at = flat.findIndex((f) => f.id === chosen.id)
    if (at >= 0) return at
  }
  return Math.min(chosen.index, last)
}

/** What the chat is told of the window: the typed text and how many lines each group lists. */
export function layerData(query: string, groups: GoToGroup[]): { query: string; groups: Record<string, number>; notes?: Record<string, string> } {
  // a group with no lines for a reason (refused, failed, reading) or with lines that are not all of it says so, as the window does
  const notes = Object.fromEntries(groups.filter((g) => g.note).map((g) => [g.title, `${g.note!.kind}: ${g.note!.text}`]))
  return { query: query.trim(), groups: Object.fromEntries(groups.map((g) => [g.title, g.items.length])), ...(Object.keys(notes).length > 0 ? { notes } : {}) }
}
