// The coverage map (the dashboards module): for each workload of a cluster, which of six signals a panel or an alert rule
// of the cluster already looks at. Everything here is plain data and pure functions; the reads are in read.ts.

export const SIGNALS = ['requests', 'errors', 'latency', 'saturation', 'logs', 'dependencies'] as const
export type Signal = (typeof SIGNALS)[number]

/** How a panel or a rule came to cover a workload: it names it, a dashboard variable stands for it, or it draws every workload. */
export type Via = 'named' | 'variable' | 'grouped'

export interface Workload {
  namespace: string
  name: string
}

/** One panel of a stored dashboard, reduced to what the map reads: its kind and its queries' store and expression. */
export interface PanelFacts {
  dashboardId: string
  dashboardTitle: string
  panel: string
  title: string
  kind: string
  queries: { store: string; expr: string }[]
}

/** One alerting rule of the cluster's Prometheus. */
export interface RuleFacts {
  name: string
  query: string
  labels: Record<string, string>
}

export interface PanelHit {
  dashboardId: string
  dashboardTitle: string
  panel: string
  title: string
  via: Via
}

export interface RuleHit {
  name: string
  via: Via
}

export interface Cell {
  panels: PanelHit[]
  rules: RuleHit[]
  // covered: a panel or rule names the workload or a dashboard variable stands for it; grouped: only queries that group by
  // a workload label draw it (a hint, not a cover); gap: nothing looks at it; unknown: nothing draws it and what could
  // have covered it (the rules or the dashboards) could not be read, so it is not called a gap
  state: 'covered' | 'grouped' | 'gap' | 'unknown'
  // unknown because a query's job or container filter may or may not pick the workload, with everything read
  filtered?: boolean
}

export interface Row {
  workload: Workload
  cells: Record<Signal, Cell>
  gaps: number
  // cells with a column that are neither covered nor a known gap: what could cover them was not read or cannot be told
  untold?: Signal[]
}

/** Which signals the cluster has a source for: a column of a signal with no source is not drawn. */
export type SignalColumns = Record<Signal, boolean>
