// The Alerts screen's Rules tab: the alerting rules of the cluster's Prometheus as /prometheus/rules answers them
// (a read; the tab writes nothing). This file keeps the answer's shape and the pure parts: the rows, the filter and the order.

export interface RuleRow {
  // the place in the answer: two rules may share a group and a name (a warning and a critical step), so a name is no key
  key: string
  group: string
  name: string
  query: string
  forSeconds: number
  state: string
  health: string
  lastError: string
  firing: number
  pending: number
  // only the name and state are known
  hidden?: boolean
}

export interface RulesAnswerFull {
  available?: boolean
  shared?: boolean
  // rules of a shared store without a cluster label: their definitions are not answered
  unlabelled?: number
  rules?: {
    group?: string
    name?: string
    type?: string
    query?: string
    for_seconds?: number
    state?: string
    health?: string
    last_error?: string
    hidden?: boolean
    alerts?: { state?: string }[]
  }[]
}

export type RulesView =
  | { kind: 'none' }
  | { kind: 'rules'; rows: RuleRow[]; shared: boolean; unlabelled: number }

/** The rows of an answer: alerting rules only, and none when the cluster has no Prometheus. */
export function rulesView(a: RulesAnswerFull): RulesView {
  if (a.available === false) return { kind: 'none' }
  const rows = (a.rules ?? [])
    .map((r, index) => ({ r, index }))
    .filter(({ r }) => (r.type ?? 'alerting') === 'alerting' && r.name)
    .map(({ r, index }): RuleRow => ({
      key: String(index),
      group: r.group ?? '',
      name: r.name ?? '',
      query: r.query ?? '',
      forSeconds: r.for_seconds ?? 0,
      state: r.state || 'inactive',
      health: r.health || 'unknown',
      lastError: r.last_error ?? '',
      firing: (r.alerts ?? []).filter((x) => x.state === 'firing').length,
      pending: (r.alerts ?? []).filter((x) => x.state === 'pending').length,
      ...(r.hidden ? { hidden: true } : {}),
    }))
  return { kind: 'rules', rows, shared: a.shared === true, unlabelled: a.unlabelled ?? 0 }
}

const STATE_RANK: Record<string, number> = { firing: 0, pending: 1, inactive: 2 }

/** A rule that is firing, pending, then failing to evaluate comes first; the rest by group and name. */
export function sortRules(rows: RuleRow[]): RuleRow[] {
  const rank = (r: RuleRow) => (r.health === 'err' || r.health === 'error' ? -1 : (STATE_RANK[r.state] ?? 3))
  return [...rows].sort((a, b) => rank(a) - rank(b) || a.group.localeCompare(b.group) || a.name.localeCompare(b.name))
}

/** Rows whose name, group or query holds the typed text, ignoring case. */
export function filterRules(rows: RuleRow[], text: string): RuleRow[] {
  const q = text.trim().toLowerCase()
  if (!q) return rows
  return rows.filter((r) => [r.name, r.group, r.query].some((s) => s.toLowerCase().includes(q)))
}

/** The rule as the person reads it in the chat's input: its name, query and wait, with its group and last error as comments. */
export function ruleFixYaml(r: RuleRow): string {
  const one = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 300)
  return [
    `- alert: ${JSON.stringify(r.name)}`,
    `  expr: ${JSON.stringify(r.query)}`,
    ...(r.forSeconds > 0 ? [`  for: ${r.forSeconds}s`] : []),
    `# group: ${one(r.group)}`,
    ...(r.lastError ? [`# last_error: ${one(r.lastError)}`] : []),
  ].join('\n')
}

export const unhealthy = (r: RuleRow): boolean => r.health === 'err' || r.health === 'error' || r.lastError !== ''
