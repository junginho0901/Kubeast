// "Used in dashboards": the stored panels of the cluster's dashboards that read the metric a PromQL query reads, from
// the service's one list route (GET /api/v1/dashboards/panels, at most three panels). It is asked when the person
// presses the button, once per query, and never while the page draws; the service does the matching and sends no
// document.

import { client } from '@/services/api/client'

export interface UsedPanel {
  dashboard_id: string
  dashboard_title: string
  panel: string
  panel_title: string
}

export const EXPR_MAX = 4000

/** The request: only a Prometheus query that fits the service's limit is asked. */
export function mayAsk(store: string, expr: string, cluster: string): boolean {
  const e = expr.trim()
  return store === 'prometheus' && !!cluster && e.length > 0 && e.length <= EXPR_MAX
}

/** The panels the service found (more: there are others it left out), or unread: it read no metric name from the query, so nothing was looked up. */
export async function readPanelsUsing(cluster: string, expr: string, signal?: AbortSignal): Promise<{ items: UsedPanel[]; unread: boolean; more: boolean; teamsUnread: boolean }> {
  const { data } = await client.get('/dashboards/panels', { params: { cluster, expr: expr.trim() }, signal })
  return { items: Array.isArray(data?.items) ? (data.items as UsedPanel[]) : [], unread: data?.unread === true, more: data?.more === true, teamsUnread: data?.teams_unread === true }
}

/** Where a panel opens: its dashboard, with the panel large as the view's own address writes it. */
export function panelHref(p: UsedPanel): string {
  return `/dashboards/${encodeURIComponent(p.dashboard_id)}?viewPanel=${encodeURIComponent(p.panel)}`
}
