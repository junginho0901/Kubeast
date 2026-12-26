import type { AIContextInput } from '@/hooks/useAIContext'
import { failureFields } from '@/utils/aiContext/readFailure'
import { failureText } from '@/utils/failureText'
import { sortRules, unhealthy, type RulesView } from './rulesModel'

const TOLD = 20

/**
 * What the Alerts screen's Rules tab tells the floating chat, as the tab says it: no read for a grant held to namespaces, a read that
 * failed (refused or failed, with the reason), a cluster with no Prometheus, no alerting rules, or the rules counted with the ones
 * that are firing or fail to evaluate by name. With rules on screen from an earlier read, a failed Refresh is told beside them.
 */
export function alertRulesLayer(i: { cluster: string; limited: boolean; error: unknown; view: RulesView | null }): AIContextInput | null {
  const head = { screen: 'alert-rules', cluster: i.cluster }
  if (i.limited) return { source: 'AlertRules', part: true, summary: `Alert rules of cluster ${i.cluster}: not listed for a grant held to namespaces`, data: { ...head, state: 'limited' } }
  const refresh = i.error ? failureFields(i.view ? 'refresh' : '', i.error) : {}
  if (!i.view) {
    return i.error ? { source: 'AlertRules', part: true, summary: `Alert rules of cluster ${i.cluster}: could not be read (${failureText(i.error)})`, data: { ...head, state: 'failed', ...refresh } } : null
  }
  const note = i.error ? ` — refresh failed: ${failureText(i.error)}` : ''
  if (i.view.kind === 'none') return { source: 'AlertRules', part: true, summary: `Alert rules of cluster ${i.cluster}: the cluster has no Prometheus${note}`, data: { ...head, state: 'no_prometheus', ...refresh } }
  const rows = sortRules(i.view.rows)
  const hidden = i.view.unlabelled ? { rules_without_cluster_label_hidden: i.view.unlabelled } : {}
  if (rows.length === 0 && i.view.unlabelled) return { source: 'AlertRules', part: true, summary: `Alert rules of cluster ${i.cluster}: none listed, ${i.view.unlabelled} rules without a cluster label are not shown${note}`, data: { ...head, state: 'hidden', ...hidden, ...refresh } }
  if (rows.length === 0) return { source: 'AlertRules', part: true, summary: `Alert rules of cluster ${i.cluster}: the store has no alerting rules${note}`, data: { ...head, state: 'empty', ...refresh } }
  const bad = rows.filter(unhealthy)
  const firing = rows.filter((r) => r.firing > 0)
  return {
    source: 'AlertRules', part: true,
    summary: `Alert rules of cluster ${i.cluster}: ${rows.length} rules, ${firing.length} firing, ${bad.length} failing to evaluate${note}`,
    data: {
      ...head, state: 'ok', rules: rows.length, firing: firing.length, failing_to_evaluate: bad.length, ...(i.view.shared ? { store_shared: true } : {}), ...hidden,
      listed: rows.slice(0, TOLD).filter((r) => r.state !== 'inactive' || unhealthy(r)).map((r) => ({ rule: r.name, group: r.group, state: r.state, health: r.health })),
      ...(rows.length > TOLD ? { listed_cut: true } : {}), ...refresh,
    },
  }
}
