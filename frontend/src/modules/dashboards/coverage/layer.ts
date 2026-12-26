import type { AIContextInput } from '@/hooks/useAIContext'
import { SIGNALS, type Row, type SignalColumns } from './model'
import { failureFields } from '@/utils/aiContext/readFailure'
import type { CoverageData, RulesWhy } from './read'

// What the coverage map tells the floating chat: counts of what it shows and the workloads with most gaps by name, never a
// query's text. The first rows are the ones with most gaps (sortRows).

const TOLD = 20

// why the rules were not read, as `readFailure`'s fields say a failed read (`rules_refused: reason`, `rules_failed: { status, reason }`), or no store found
function rulesWhyFields(why: RulesWhy | null | undefined): Record<string, unknown> {
  if (!why) return {}
  if (why.kind === 'noStore') return { rules_store: 'none' }
  if (why.kind === 'refused') return { rules_refused: why.reason }
  return { rules_failed: { status: why.status, reason: why.reason } }
}

// `refreshError`: the map on screen is an earlier read and the last "Read again" failed, as the page's note says beside it
export function coverageLayer(cluster: string, rows: Row[], columns: SignalColumns, d: CoverageData, refreshError?: unknown): AIContextInput {
  const shown = SIGNALS.filter((s) => columns[s])
  const withGap = rows.filter((r) => r.gaps > 0)
  // a count that leaves out cells which could not be told is not a count: it is given as unknown
  const untold = rows.some((r) => !!r.untold?.length)
  const perSignal = Object.fromEntries(shown.map((s) => [s, rows.some((r) => r.untold?.includes(s)) ? 'unknown' : rows.filter((r) => ['gap', 'grouped'].includes(r.cells[s].state)).length]))
  return {
    source: 'base',
    summary: `Coverage map of cluster ${cluster}: ${rows.length} workloads, ${untold ? 'how many have a gap is unknown' : `${withGap.length} with a gap`}`,
    data: {
      screen: 'coverage', cluster, workloads: rows.length, workloads_with_gap: untold ? 'unknown' : withGap.length, ...(untold && withGap.length > 0 ? { workloads_with_gap_at_least: withGap.length } : {}), signals: shown, gaps_by_signal: perSignal,
      rules_read: d.rulesRead, rules_asked: d.rulesAsked, ...(d.rulesUnlabelled ? { rules_without_cluster_label_hidden: d.rulesUnlabelled } : {}), ...rulesWhyFields(d.rulesWhy), dashboard_list_read: d.listRead, dashboards_read: d.dashboardsRead, ...(d.dashboardsLeftOut ? { dashboards_left_out: true } : {}),
      ...(d.dashboardsFailed > 0 ? { dashboards_unread: d.dashboardsFailed } : {}),
      ...(refreshError !== undefined ? failureFields('refresh', refreshError) : {}),
      worst: withGap.slice(0, TOLD).map((r) => ({ workload: `${r.workload.namespace}/${r.workload.name}`, gaps: shown.filter((s) => ['gap', 'grouped'].includes(r.cells[s].state)) })),
      ...(withGap.length > TOLD ? { worst_cut: true } : {}),
    },
  }
}

/** The map could not be drawn: why, as the screen says it. */
export function coverageStateLayer(cluster: string, state: 'limited' | 'sources' | 'failed' | 'sources_failed', error?: unknown): AIContextInput {
  const words = { limited: 'not drawn for a grant held to namespaces', sources: 'not available: the cluster has no source for it', failed: 'could not be drawn: the Deployments could not be read', sources_failed: "could not be drawn: the cluster's sources could not be read" }
  return { source: 'base', summary: `Coverage map of cluster ${cluster}: ${words[state]}`, data: { screen: 'coverage', cluster, state, ...(state === 'failed' && error !== undefined ? failureFields('deployments', error) : {}), ...(state === 'sources_failed' && error !== undefined ? failureFields('sources', error) : {}) } }
}
