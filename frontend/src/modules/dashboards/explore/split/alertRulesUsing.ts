// "Alert rules using this metric" (9-20): the cluster's alerting rules whose query reads a metric a PromQL query reads. It is
// asked when the person presses the button, once per press: the one list of rules the Alerts screen reads (/prometheus/rules),
// matched here by name; nothing is asked while the page draws.

import { client } from '@/services/api/client'
import { metricNamesOf } from '../../coverage/classify'
import { enginePages, readEngineRules } from '../../coverage/engineRules'
import { rulesView, type RuleRow, type RulesAnswerFull } from '../../alerts/rules/rulesModel'
import { EXPR_MAX } from './panelsUsing'

/** Only a Prometheus query that fits the limit is asked, for a cluster, and never for a grant limited to namespaces (it sees part of the cluster). */
export function mayAskRules(store: string, expr: string, cluster: string, limited: boolean): boolean {
  const e = expr.trim()
  return store === 'prometheus' && !limited && !!cluster && e.length > 0 && e.length <= EXPR_MAX
}

/** The rules that read a metric the expression reads: the metric names of the rule's own query (label matchers cut out, as the expression's are), by whole name. */
export function rulesUsing(rows: RuleRow[], expr: string): RuleRow[] {
  const names = new Set(metricNamesOf(expr))
  if (names.size === 0) return []
  return rows.filter((r) => metricNamesOf(r.query).some((n) => names.has(n))).sort((a, b) => a.name.localeCompare(b.name) || a.group.localeCompare(b.group))
}

/** The rules found, and how many of a shared store's could not be matched for want of a cluster label. */
export async function readAlertRulesUsing(cluster: string, expr: string, signal?: AbortSignal, engine = false): Promise<{ items: RuleRow[]; unlabelled: number }> {
  const { data } = await client.get<RulesAnswerFull>('/cluster/prometheus/rules', { params: { cluster, type: 'alert' }, signal, listStatus: false })
  const view = rulesView(data ?? {})
  // a failed read of the engine's rules is the whole answer's failure: a part of the rules is not "no rule"
  const own = engine ? (await readEngineRules(enginePages(cluster), signal)).map((r) => ({ key: `engine:${r.id}`, name: r.name, group: '', query: r.expr }) as RuleRow) : []
  const rows = [...(view.kind === 'rules' ? view.rows : []), ...own]
  return { items: rulesUsing(rows, expr), unlabelled: view.kind === 'rules' ? view.unlabelled : 0 }
}
