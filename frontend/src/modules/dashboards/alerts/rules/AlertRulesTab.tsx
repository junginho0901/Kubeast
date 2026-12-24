import { useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { RefreshCw } from 'lucide-react'

import { client } from '@/services/api/client'
import { useCluster } from '@/contexts/ClusterContext'
import { usePermission } from '@/hooks/usePermission'
import { useObsSources } from '@/hooks/useObsSources'
import '../../strings'
import { chatText } from '../ruleDraft'
import { useAIContext } from '@/hooks/useAIContext'
import { failureText } from '@/utils/failureText'
import { fixHandoff } from './fixHandoff'
import { alertRulesLayer } from './rulesLayer'
import { filterRules, ruleFixYaml, rulesView, sortRules, unhealthy, type RuleRow, type RulesAnswerFull } from './rulesModel'

const SHOWN = 200

// The Alerts screen's Rules tab: the cluster's alerting rules, state and health as the store reports them. Mounted only
// once the tab is pressed, it reads /prometheus/rules once (again on Refresh); it has no timer and writes nothing.
// A grant limited to namespaces sees part of the cluster, so it reads nothing here, as the Alerts screen itself.
export default function AlertRulesTab() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { currentCluster: cluster } = useCluster()
  const { clusterNamespaces } = usePermission()
  const limited = !!clusterNamespaces?.length
  // the same two answers the menu already holds (no read of its own): the fix button needs the AI and a write grant
  const sources = useObsSources(cluster)
  const aiOn = sources.ai === 'on' && sources.write === 'on'
  const [text, setText] = useState('')
  // opens the AI Chat screen with the rule in its input; nothing is sent until the person sends it, and a change goes through the chat's approval card
  const fix = (r: RuleRow) => navigate(...fixHandoff(chatText({
    cluster,
    yaml: ruleFixYaml(r),
    backtest: '',
    intro: t('dashboards.alertRules.fixIntro', { name: r.name }),
    ask: t('dashboards.alertRules.fixAsk'),
  })))
  const read = useQuery({
    queryKey: ['dashboards', 'alert-rules', cluster],
    queryFn: async ({ signal }) => {
      const { data } = await client.get<RulesAnswerFull>('/cluster/prometheus/rules', { params: { cluster, type: 'alert' }, signal, listStatus: false })
      return data
    },
    enabled: !!cluster && !limited,
    staleTime: 60_000,
    gcTime: 120_000,
    retry: false,
    refetchOnWindowFocus: false,
  })
  const view = useMemo(() => (read.data ? rulesView(read.data) : null), [read.data])
  const rows = useMemo(() => (view?.kind === 'rules' ? filterRules(sortRules(view.rows), text) : []), [view, text])
  const layer = alertRulesLayer({ cluster, limited, error: limited ? null : read.error, view })
  useAIContext(layer, [layer?.summary, JSON.stringify(layer?.data ?? null)])

  return (
    <div className="flex flex-col gap-3" data-testid="alert-rules">
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-sm text-slate-400">{t('dashboards.alertRules.about')}</p>
        {!limited && (
          <button type="button" className="btn btn-primary seed-secondary ml-auto flex items-center gap-2 disabled:opacity-50" onClick={() => void read.refetch()} disabled={read.isFetching} data-testid="alert-rules-refresh">
            <RefreshCw size={14} aria-hidden /> {t('dashboards.alertRules.refresh')}
          </button>
        )}
      </div>
      {limited && <p className="text-sm text-slate-400" data-testid="alert-rules-limited">{t('dashboards.alertRules.limited')}</p>}
      {!limited && read.isPending && <p className="text-sm text-slate-400" data-testid="alert-rules-reading">{t('dashboards.alertRules.reading')}</p>}
      {!limited && read.isError && <p className="text-sm text-slate-400" data-testid="alert-rules-failed">{t('dashboards.alertRules.failed', { reason: failureText(read.error) })}</p>}
      {view?.kind === 'none' && <p className="text-sm text-slate-400" data-testid="alert-rules-none">{t('dashboards.alertRules.none')}</p>}
      {view?.kind === 'rules' && (
        <>
          {view.shared && <p className="text-xs text-slate-400" data-testid="alert-rules-shared">{t('dashboards.alertRules.shared')}</p>}
          <input
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={200}
            placeholder={t('dashboards.alertRules.filter')}
            aria-label={t('dashboards.alertRules.filter')}
            data-testid="alert-rules-filter"
            className="field h-9 w-full max-w-md"
          />
          {view.rows.length === 0 ? (
            <p className="text-sm text-slate-400" data-testid="alert-rules-empty">{t('dashboards.alertRules.empty')}</p>
          ) : (
            <div className="card overflow-x-auto">
              <table className="w-full text-left text-sm" data-testid="alert-rules-table">
                <thead className="text-xs text-slate-400">
                  <tr>
                    <th className="px-3 py-2">{t('dashboards.alertRules.col.name')}</th>
                    <th className="px-3 py-2">{t('dashboards.alertRules.col.group')}</th>
                    <th className="px-3 py-2">{t('dashboards.alertRules.col.state')}</th>
                    <th className="px-3 py-2">{t('dashboards.alertRules.col.health')}</th>
                    <th className="px-3 py-2">{t('dashboards.alertRules.col.for')}</th>
                    <th className="px-3 py-2">{t('dashboards.alertRules.col.query')}</th>
                    <th className="px-3 py-2">{t('dashboards.alertRules.col.coverage')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, SHOWN).map((r) => (
                    <tr key={r.key} className="border-t border-slate-800 align-top" data-testid="alert-rules-row">
                      <td className="px-3 py-2 text-ink">{r.name}</td>
                      <td className="px-3 py-2 text-slate-300">{r.group}</td>
                      <td className="px-3 py-2 text-slate-300">
                        <span className={`badge ${r.state === 'firing' ? 'badge-error' : r.state === 'pending' ? 'badge-warning' : 'badge-neutral'}`}>{r.state}{r.firing > 0 ? ` (${r.firing})` : r.pending > 0 ? ` (${r.pending})` : ''}</span>
                      </td>
                      <td className={`px-3 py-2 ${unhealthy(r) ? 'text-red-300' : 'text-slate-300'}`}>
                        {r.health}
                        {r.lastError && <div className="max-w-xs break-words text-xs" data-testid="alert-rules-error">{r.lastError}</div>}
                        {aiOn && unhealthy(r) && (
                          <button type="button" className="btn-row mt-1" onClick={() => fix(r)} data-testid="alert-rules-fix">{t('dashboards.alertRules.fix')}</button>
                        )}
                      </td>
                      <td className="px-3 py-2 text-slate-300">{r.forSeconds > 0 ? `${r.forSeconds}s` : '-'}</td>
                      <td className="px-3 py-2"><code className="break-all text-xs text-slate-300">{r.query}</code></td>
                      <td className="px-3 py-2"><Link className="link-button underline" to={`/coverage?rule=${encodeURIComponent(r.name)}`} data-testid="alert-rules-coverage">{t('dashboards.alertRules.col.coverage')}</Link></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {rows.length > SHOWN && <p className="text-xs text-slate-400" data-testid="alert-rules-more">{t('dashboards.alertRules.more', { shown: SHOWN, total: rows.length })}</p>}
        </>
      )}
    </div>
  )
}
