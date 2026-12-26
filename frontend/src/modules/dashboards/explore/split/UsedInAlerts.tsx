import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { gpuApi } from '@/services/api/gpu'
import '../../strings'
import { mayAskRules, readAlertRulesUsing } from './alertRulesUsing'
import type { RuleRow } from '../../alerts/rules/rulesModel'

interface Props {
  store: string
  expr: string
  cluster: string
  // a grant limited to namespaces sees part of the cluster, so it reads no rules here (as the Alerts screen)
  limited: boolean
}

type State = { kind: 'idle' } | { kind: 'reading' } | { kind: 'done'; items: RuleRow[]; unlabelled: number } | { kind: 'failed' }

// "Alert rules using this metric": a button under a Prometheus result that reads the cluster's alert rules once, when it is
// pressed, and lists those whose query reads the same metric. A new query forgets the answer; nothing is asked until the next press.
export default function UsedInAlerts({ store, expr, cluster, limited }: Props) {
  const { t } = useTranslation()
  const [state, setState] = useState<State>({ kind: 'idle' })
  const gone = useRef<AbortController | null>(null)
  const key = `${cluster}\u0000${expr}`
  useEffect(() => {
    setState({ kind: 'idle' })
    return () => gone.current?.abort()
  }, [key])
  if (!mayAskRules(store, expr, cluster, limited)) return null
  const ask = () => {
    gone.current?.abort()
    const c = new AbortController()
    gone.current = c
    setState({ kind: 'reading' })
    // alerting.mode c is asked with the press too: its engine's rules alert as the store's do
    gpuApi.getClusterFeatures(cluster).then((f) => readAlertRulesUsing(cluster, expr, c.signal, f?.alerting?.mode === 'c')).then(
      (found) => !c.signal.aborted && setState({ kind: 'done', ...found }),
      () => !c.signal.aborted && setState({ kind: 'failed' }),
    )
  }
  return (
    <div className="flex flex-col gap-1" data-testid="explore-used-alerts">
      <ActionButton size="xsmall" className="self-start" onClick={ask} disabled={state.kind === 'reading'} loading={state.kind === 'reading'} data-testid="explore-used-alerts-ask">
        {t('dashboards.explore.usedInAlerts.ask')}
      </ActionButton>
      {state.kind === 'failed' && <p className="text-xs text-fg-critical" role="alert" data-testid="explore-used-alerts-failed">{t('dashboards.explore.usedInAlerts.failed')}</p>}
      {state.kind === 'done' && state.unlabelled > 0 && <p className="text-xs text-fg-neutral-muted" role="status" data-testid="explore-used-alerts-unlabelled">{t('dashboards.alertRules.unlabelled', { count: state.unlabelled })}</p>}
      {state.kind === 'done' && state.items.length === 0 && state.unlabelled === 0 && <p className="text-xs text-fg-neutral-muted" role="status" data-testid="explore-used-alerts-none">{t('dashboards.explore.usedInAlerts.none')}</p>}
      {state.kind === 'done' && state.items.length > 0 && (
        <ul className="flex flex-col gap-0.5" aria-label={t('dashboards.explore.usedInAlerts.list')} data-testid="explore-used-alerts-list">
          {state.items.map((r) => (
            <li key={r.key} className="text-sm text-fg-neutral" data-testid="explore-used-alerts-row">
              {r.name}{r.group ? ` · ${r.group}` : ''}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
