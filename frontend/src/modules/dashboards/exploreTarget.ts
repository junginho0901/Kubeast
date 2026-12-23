import { exploreHref, exploreKindOf } from '@/utils/signalLinks'
import type { PanelRequest } from './queries'

/**
 * Whether what opens on the console's cluster (Explore, a trace) reads the cluster a panel read: only when both are
 * known and the same, so a panel of another cluster never runs its query on the one chosen in the console.
 */
export const onSelectedCluster = (panelCluster: string, selected: string): boolean => !!panelCluster && panelCluster === selected

/** Explore's address of the query a panel's first reading request holds, with the range; null when no request holds one. */
export function exploreTarget(requests: PanelRequest[], logStore: 'loki' | 'victorialogs', range: { fromMs: number; toMs: number }): string | null {
  for (const r of requests) {
    if (r.kind === 'skipped' || r.kind === 'trace' || !('expr' in r) || !r.expr.trim()) continue
    const store = r.kind === 'prometheus' ? 'prometheus' : r.kind === 'logs' || r.kind === 'logMetric' ? logStore : 'tempo'
    const metrics = r.kind === 'logMetric' || r.kind === 'traceMetric'
    const kind = r.kind === 'prometheus' ? 'timeseries' : exploreKindOf(store, metrics)
    return exploreHref({ store, expr: r.expr, kind, from: range.fromMs, to: range.toMs, source: r.source })
  }
  return null
}
