// "Add to dashboard": Explore's panel, and a chat graph's query (chat/SaveChartAsPanel), saved through the dashboards
// API as any edit is (dashboards-service's create and update, which check resource.dashboard.write on the dashboard's
// cluster and leave a dashboard.dashboard.create or .update row) — no route of its own. An existing dashboard is read again right before the save and saved at the
// version it was read at, so a change someone made between is never written over (409, said as the service says it).

import { canEditOr } from '../access'
import { dashboardsApi } from '../api'
import type { Dashboard, DashboardEnvelope, DashboardSummary, Panel } from '../model'
import { newDashboard, slugOf, withPanelOnTop } from './explorePanel'

export type AddTarget =
  | { kind: 'existing'; id: string }
  | { kind: 'new'; title: string; cluster: string; range: { from: string; to: string } }

export interface Added {
  id: string
  title: string
  // the panel's name in the dashboard
  panel: string
}

/**
 * Adds the panel to the dashboard the target names (a new one is the person's, private). `prefix` names where the
 * panel came from (explore, chat): the panel's name in the dashboard, and a new dashboard's when its title gives none.
 */
export async function addToDashboard(target: AddTarget, panel: Panel, message: string, now: () => number = Date.now, prefix = 'explore'): Promise<Added> {
  if (target.kind === 'existing') {
    const read: DashboardEnvelope = await dashboardsApi.get(target.id)
    const { dashboard, name } = withPanelOnTop(read.dashboard, panel, prefix)
    const saved = await dashboardsApi.update(target.id, { dashboard, message })
    return { id: saved.dashboard.metadata.id ?? target.id, title: saved.dashboard.metadata.title, panel: name }
  }
  const doc: Dashboard = newDashboard(target.title, target.cluster, target.range, panel, prefix)
  try {
    const saved = await dashboardsApi.create({ dashboard: doc, visibility: 'private', message })
    return { id: saved.dashboard.metadata.id ?? '', title: saved.dashboard.metadata.title, panel: `${prefix}-1` }
  } catch (err) {
    // the name is made from the title and is no one's to choose here: a name another dashboard of the folder has
    // (409 on a create) gets a suffix once
    if ((err as { response?: { status?: number } })?.response?.status !== 409) throw err
    const name = `${slugOf(target.title, prefix).slice(0, 52).replace(/-+$/, '')}-${now().toString(36)}`
    const saved = await dashboardsApi.create({ dashboard: { ...doc, metadata: { ...doc.metadata, name } }, visibility: 'private', message })
    return { id: saved.dashboard.metadata.id ?? '', title: saved.dashboard.metadata.title, panel: `${prefix}-1` }
  }
}

/**
 * The dashboards a panel of `cluster` may go to: those of that cluster or of the cluster each viewer picks (*), on
 * which the person may make the update — the service's can_edit of each row, or its write on that cluster where the
 * server answers none — so the list offers none it would refuse.
 */
export function targetsFor(items: DashboardSummary[], cluster: string, mayWrite: (cluster: string) => boolean): DashboardSummary[] {
  return items
    .filter((d) => !d.provisioned && (d.scope.cluster === cluster || d.scope.cluster === '*') && canEditOr(d, mayWrite(d.scope.cluster)))
    .sort((a, b) => a.title.localeCompare(b.title))
}

/** The service's reason for a refused save, with the problems of a document it found not valid. */
export function saveFailure(err: unknown): string {
  const e = err as { response?: { status?: number; data?: { detail?: unknown; problems?: { path?: string; message?: string }[] } }; message?: string }
  const data = e?.response?.data
  const detail = typeof data?.detail === 'string' && data.detail.trim() ? data.detail.trim() : e?.message || String(err)
  const problems = (data?.problems ?? []).slice(0, 3).map((p) => `${p.path ?? ''}: ${p.message ?? ''}`)
  return problems.length ? `${detail} (${problems.join('; ')})` : detail
}
