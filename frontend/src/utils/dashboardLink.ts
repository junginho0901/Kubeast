import type { ClusterFeatures, PrometheusStatus } from '@/services/api'
import { prometheusReadable } from '@/hooks/usePrometheusQuery'

// The links from console screens into the dashboards module's screens. A link is drawn only while all of these hold:
// the module is on, the cluster's Prometheus is on and open to the caller, this cluster has a metrics source
// (its status says available), and the caller may read pods. Anything else, including a status not yet answered,
// draws nothing.

export const DASHBOARDS_MODULE = 'dashboards'
export const METRICS_PATH = '/metrics'

// routes: the addresses (without the leading slash) the modules on serve; the link needs the Metrics screen among them.
export function dashboardLinkOn(modules: readonly string[], features: ClusterFeatures | undefined, mayRead: boolean, routes: readonly string[], status: PrometheusStatus | undefined): boolean {
  return mayRead && routes.includes(METRICS_PATH.slice(1)) && modules.includes(DASHBOARDS_MODULE) && features?.prometheus?.enabled === true && prometheusReadable(features) && status?.available === true
}

// The span an alert is looked at over: from 15 minutes before it started to when it resolved (or now while it fires),
// and at least an hour wide (the start of the span moves earlier to make it so), in epoch milliseconds. A start that
// does not parse gives no range.
const LEAD_MS = 15 * 60 * 1000
const MIN_SPAN_MS = 60 * 60 * 1000

export function alertRange(startsAt: string, resolvedAt: string | null, now: number): { from: number; to: number } | null {
  const start = Date.parse(startsAt)
  if (Number.isNaN(start)) return null
  const end = resolvedAt ? Date.parse(resolvedAt) : now
  const to = Number.isNaN(end) || end < start ? now : end
  return { from: Math.min(start - LEAD_MS, to - MIN_SPAN_MS), to }
}

// `cluster` is for a link from something that names its own cluster; the page opens on it.
export function metricsHref(range?: { from: number; to: number } | null, namespace?: string, cluster?: string): string {
  const q = new URLSearchParams()
  if (cluster) q.set('cluster', cluster)
  if (range) {
    q.set('from', String(range.from))
    q.set('to', String(range.to))
  }
  if (namespace) q.set('namespace', namespace)
  const s = q.toString()
  return s ? `${METRICS_PATH}?${s}` : METRICS_PATH
}
