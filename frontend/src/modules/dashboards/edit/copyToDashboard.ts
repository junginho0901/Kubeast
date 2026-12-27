// "Copy panel to another dashboard" (7-12): the dashboards the person may change, to pick one, and the copy that waits in
// the browser for the person to paste and save it there. Nothing here saves: the target's own editor does that (paste panel,
// then the person's save, which asks resource.dashboard.write and leaves its audit row).

import { changesOn, type Grants } from '../access'
import type { DashboardSummary, Panel } from '../model'
import { writePanelClip, type KV } from './panelClip'

/** The most dashboards the window lists: the first page the service answers, cut here. */
export const COPY_TARGETS_MAX = 200

/** The dashboards the person may change on their own cluster (not the one the panel is on), by title. Unknown grants = none. */
export function copyTargets(items: readonly DashboardSummary[], me: Grants | undefined, fromId: string): DashboardSummary[] {
  if (!me) return []
  return items
    .filter((d) => d.id !== fromId && !d.provisioned && changesOn(me, d.scope.cluster))
    .sort((a, b) => a.title.localeCompare(b.title))
    .slice(0, COPY_TARGETS_MAX)
}

/** The targets of the first page and those a search of the service found past it, once each. */
export function searchedTargets(listed: readonly DashboardSummary[], found: readonly DashboardSummary[], me: Grants | undefined, fromId: string): DashboardSummary[] {
  const first = copyTargets(listed, me, fromId)
  const seen = new Set(first.map((d) => d.id))
  return [...first, ...copyTargets(found, me, fromId).filter((d) => !seen.has(d.id))]
}

/** The targets a search leaves (title, folder or cluster); no search = all. */
export function filterTargets(targets: readonly DashboardSummary[], search: string): DashboardSummary[] {
  const needles = search.toLowerCase().split(/\s+/).filter(Boolean)
  return targets.filter((d) => {
    const hay = `${d.title} ${d.folder} ${d.scope.cluster}`.toLowerCase()
    return needles.every((n) => hay.includes(n))
  })
}

/** Where the person goes after the copy: the target dashboard, which they edit, paste into and save. */
export const copyDestination = (target: Pick<DashboardSummary, 'id'>) => `/dashboards/${encodeURIComponent(target.id)}`

/** The panel kept for the paste; false when the browser would not keep it. */
export const stageCopy = (store: KV, panel: Panel, fromTitle: string): boolean => writePanelClip(store, panel, fromTitle)
