// What the AI reads of Fleet's Resources tab. The rows come from several clusters, so each names its cluster and none
// carries a kind, a link or the `visible_items` key: ai-service lists those as resources of the selected cluster
// ([RESOURCES IN CONTEXT], which drops the cluster). Each cluster's cell goes as it reads, so one that was not read is
// never a count of 0. Counts are not arrays: a snapshot over the size limit loses rows first and keeps them.

import type { AIContextInput } from '@/hooks/useAIContext'
import type { ResourceKind, TableRow, WorkloadTableRow } from './resources'

const URGENT_ROWS = 8

export interface FleetCluster {
  id: string
  name: string
  /** the words of the cluster's cell */
  cell: string
  /** rows read and rows there are, for a cluster that answered */
  read?: number
  total?: number
}

export interface FleetSnapshot {
  kind: ResourceKind
  conditions: { namespace?: string; search?: string; state?: string; sort: string; dir: string }
  clusters: FleetCluster[]
  /** clusters that are not in the table */
  notInTable: number
  /** clusters that sent only their first rows */
  truncated: string[]
  /** every merged row, and the page of them on screen */
  rows: Array<TableRow | WorkloadTableRow>
  shown: Array<TableRow | WorkloadTableRow>
  selected: string
}

export function fleetContext(s: FleetSnapshot): AIContextInput {
  const seen = new Map<string, number>()
  for (const c of s.clusters) seen.set(c.name, (seen.get(c.name) ?? 0) + 1)
  const labels = new Map(s.clusters.map((c) => [c.id, (seen.get(c.name) ?? 0) > 1 ? `${c.name} (${c.id})` : c.name]))
  const labelOf = (id: string) => labels.get(id) ?? id
  const row = (r: TableRow | WorkloadTableRow) => {
    const head = { cluster: labelOf(r.cluster), namespace: r.namespace, name: r.name, status: r.status }
    return 'desired' in r
      ? { ...head, ...(r.reason ? { reason: r.reason } : {}), ready: `${r.ready}/${r.desired}`, up_to_date: r.updated, available: r.available }
      : { ...head, ready: r.ready, restarts: r.restart_count, node: r.node_name }
  }
  return {
    summary: `fleet resources: ${s.kind} of ${s.clusters.length} clusters in one table`,
    data: {
      resource: s.kind,
      note: `These rows come from several clusters. The tools read only the selected cluster (${s.selected}).`,
      conditions: s.conditions,
      clusters: Object.fromEntries(s.clusters.map((c) => [labelOf(c.id), { cell: c.cell, ...(c.total === undefined ? {} : { rows_read: c.read, total: c.total }) }])),
      clusters_not_in_table: s.notInTable,
      ...(s.truncated.length ? { only_first_rows: `${s.truncated.map(labelOf).join(', ')}: rows past their first may be missing from the table` } : {}),
      rows_on_page: s.shown.map(row),
      rows_needing_attention: s.rows.filter((r) => r.health && r.health !== 'ok').slice(0, URGENT_ROWS).map(row),
    },
  }
}
