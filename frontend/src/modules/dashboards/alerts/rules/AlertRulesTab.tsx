import { lazy, Suspense, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { RefreshCw } from '@/components/ui/icons'

import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { Card } from '@/components/ui/Card'
import { LinkButton } from '@/components/ui/LinkButton'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { ResultSection } from '@/components/ui/ResultSection'
import { Table, TableBody, TableHead } from '@/components/ui/Table'
import { TextField } from '@/components/ui/TextField'
import { client } from '@/services/api/client'
import { useCluster } from '@/contexts/ClusterContext'
import { usePermission } from '@/hooks/usePermission'
import { useObsSources } from '@/hooks/useObsSources'
import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import '../../strings'
import { chatText } from '../ruleDraft'
import { useAIContext } from '@/hooks/useAIContext'
import { failureText } from '@/utils/failureText'
import { fixHandoff } from './fixHandoff'
import { alertRulesLayer } from './rulesLayer'
import { filterRules, ruleFixYaml, rulesView, sortRules, unhealthy, type RuleRow, type RulesAnswerFull } from './rulesModel'

const SHOWN = 200

const RulesEditTab = lazy(() => import('./RulesEditTab'))

// The Alerts screen's Rules tab: the editing screen (RulesEditTab) with alerting.mode b, else the cluster's alerting rules, state and health as the store reports them. Mounted only
// once the tab is pressed, it reads /prometheus/rules once (again on Refresh); it has no timer and writes nothing.
// A grant limited to namespaces sees part of the cluster, so it reads nothing here, as the Alerts screen itself.
export default function AlertRulesTab() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { currentCluster: cluster } = useCluster()
  // the editing screen reads and tells the AI for itself
  const features = useClusterFeatures()
  const editing = features.data?.alerting?.mode === 'b'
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
    enabled: !!cluster && !limited && !editing && !features.isPlaceholderData,
    staleTime: 60_000,
    gcTime: 120_000,
    retry: false,
    refetchOnWindowFocus: false,
  })
  const view = useMemo(() => (read.data ? rulesView(read.data) : null), [read.data])
  const rows = useMemo(() => (view?.kind === 'rules' ? filterRules(sortRules(view.rows), text) : []), [view, text])
  const layer = editing ? null : alertRulesLayer({ cluster, limited, error: limited ? null : read.error, view })
  useAIContext(layer, [layer?.summary, JSON.stringify(layer?.data ?? null)])
  if (editing) return <Suspense fallback={<LoadingSection size={24} label={t('dashboards.alertRules.reading')} />}><RulesEditTab /></Suspense>

  return (
    <div className="flex flex-col gap-3" data-testid="alert-rules">
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-sm text-fg-neutral-muted">{t('dashboards.alertRules.about')}</p>
        {!limited && (
          <ActionButton hcPrimary className="ml-auto" loading={read.isFetching} onClick={() => void read.refetch()} disabled={read.isFetching} data-testid="alert-rules-refresh" prefixIcon={<RefreshCw size={14} aria-hidden />}>
            {t('dashboards.alertRules.refresh')}
          </ActionButton>
        )}
      </div>
      {limited && <ResultSection size="small" title={t('dashboards.alertRules.limited')} data-testid="alert-rules-limited" />}
      {!limited && read.isPending && <LoadingSection size={24} label={t('dashboards.alertRules.reading')} testId="alert-rules-reading" />}
      {!limited && read.isError && <ResultSection size="small" tone="critical" title={t('dashboards.alertRules.failed', { reason: failureText(read.error) })} data-testid="alert-rules-failed" />}
      {view?.kind === 'none' && <ResultSection size="small" title={t('dashboards.alertRules.none')} data-testid="alert-rules-none" />}
      {view?.kind === 'rules' && (
        <>
          {view.shared && <p className="text-xs text-fg-neutral-muted" data-testid="alert-rules-shared">{t('dashboards.alertRules.shared')}</p>}
          {view.unlabelled > 0 && <p className="text-xs text-fg-neutral-muted" data-testid="alert-rules-unlabelled">{t('dashboards.alertRules.unlabelled', { count: view.unlabelled })}</p>}
          <TextField
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={200}
            placeholder={t('dashboards.alertRules.filter')}
            aria-label={t('dashboards.alertRules.filter')}
            data-testid="alert-rules-filter"
            className="w-full max-w-md"
          />
          {view.rows.length === 0 ? (
            view.unlabelled === 0 && <ResultSection size="small" title={t('dashboards.alertRules.empty')} data-testid="alert-rules-empty" />
          ) : (
            <Card scrollX>
              <Table className="text-left" data-testid="alert-rules-table">
                <TableHead className="text-xs">
                  <tr>
                    <th className="px-3 py-2">{t('dashboards.alertRules.col.name')}</th>
                    <th className="px-3 py-2">{t('dashboards.alertRules.col.group')}</th>
                    <th className="px-3 py-2">{t('dashboards.alertRules.col.state')}</th>
                    <th className="px-3 py-2">{t('dashboards.alertRules.col.health')}</th>
                    <th className="px-3 py-2">{t('dashboards.alertRules.col.for')}</th>
                    <th className="px-3 py-2">{t('dashboards.alertRules.col.query')}</th>
                    <th className="px-3 py-2">{t('dashboards.alertRules.col.coverage')}</th>
                  </tr>
                </TableHead>
                <TableBody divided={false}>
                  {rows.slice(0, SHOWN).map((r) => (
                    <tr key={r.key} className="border-t border-stroke-neutral-faint align-top" data-testid="alert-rules-row">
                      <td className="px-3 py-2 text-fg-neutral">{r.name}</td>
                      <td className="px-3 py-2 text-fg-neutral">{r.group}</td>
                      <td className="px-3 py-2 text-fg-neutral-muted">
                        <Badge tone={r.state === 'firing' ? 'critical' : r.state === 'pending' ? 'warning' : 'neutral'}>{r.state}{r.firing > 0 ? ` (${r.firing})` : r.pending > 0 ? ` (${r.pending})` : ''}</Badge>
                      </td>
                      <td className={`px-3 py-2 ${unhealthy(r) ? 'text-fg-critical-contrast' : 'text-fg-neutral'}`}>
                        {r.health}
                        {r.lastError && <div className="max-w-xs break-words text-xs" data-testid="alert-rules-error">{r.lastError}</div>}
                        {aiOn && unhealthy(r) && (
                          <ActionButton size="xsmall" className="mt-1" onClick={() => fix(r)} data-testid="alert-rules-fix">{t('dashboards.alertRules.fix')}</ActionButton>
                        )}
                      </td>
                      <td className="px-3 py-2 text-fg-neutral">{r.forSeconds > 0 ? `${r.forSeconds}s` : '-'}</td>
                      <td className="px-3 py-2">{r.hidden ? <span className="text-xs text-fg-neutral-muted">{t('dashboards.alertRules.hidden')}</span> : <code className="break-all text-xs text-fg-neutral">{r.query}</code>}</td>
                      <td className="px-3 py-2"><LinkButton className="underline" to={`/coverage?rule=${encodeURIComponent(r.name)}`} data-testid="alert-rules-coverage">{t('dashboards.alertRules.col.coverage')}</LinkButton></td>
                    </tr>
                  ))}
                </TableBody>
              </Table>
            </Card>
          )}
          {rows.length > SHOWN && <p className="text-xs text-fg-neutral-muted" data-testid="alert-rules-more">{t('dashboards.alertRules.more', { shown: SHOWN, total: rows.length })}</p>}
        </>
      )}
    </div>
  )
}
