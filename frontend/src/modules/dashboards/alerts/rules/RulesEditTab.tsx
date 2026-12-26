import { useMemo, useState } from 'react'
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
import { SnackbarNotice } from '@/components/ui/SnackbarNotice'
import { Table, TableBody, TableHead } from '@/components/ui/Table'
import { TextField } from '@/components/ui/TextField'
import { useCluster } from '@/contexts/ClusterContext'
import { useAIContext } from '@/hooks/useAIContext'
import { useObsSources } from '@/hooks/useObsSources'
import { usePermission } from '@/hooks/usePermission'
import { alertingApi, type AlertingRuleRow } from '@/services/api/alerting'
import { useConfirm } from '@/services/confirm'
import { failureText } from '@/utils/failureText'
import '../../strings'
import { chatText } from '../ruleDraft'
import { fixHandoff } from './fixHandoff'
import RuleEditDialog from './RuleEditDialog'
import { refusal, storeRow, whyNot, whyObject } from './ruleForm'
import { alertRulesLayer } from './rulesLayer'
import { ruleFixYaml, type RulesView } from './rulesModel'
import { refusedText, warningText } from './ruleText'

const SHOWN = 200

const unhealthy = (r: AlertingRuleRow) => r.health === 'err' || r.health === 'error'

// The Rules tab with alerting.mode b: the cluster's PrometheusRule objects, with what the store says of each rule. It
// reads once when the tab is opened, again on Refresh and after a write; it has no timer.
export default function RulesEditTab() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const confirm = useConfirm()
  const { currentCluster: cluster } = useCluster()
  const { has, clusterNamespaces } = usePermission()
  const limited = !!clusterNamespaces?.length
  const canWrite = !limited && has('resource.alertrule.write')
  const sources = useObsSources(cluster)
  const aiOn = sources.ai === 'on' && sources.write === 'on'
  const [text, setText] = useState('')
  // the window: null is shut, an empty target a new object
  const [open, setOpen] = useState<{ cluster: string; target: { namespace: string; name: string } | null } | null>(null)
  const [told, tell] = useState<{ message: string; testId: string } | null>(null)
  const [status, setStatus] = useState<{ cluster: string; text: string } | null>(null)
  const read = useQuery({
    queryKey: ['dashboards', 'alerting-rules', cluster],
    queryFn: ({ signal }) => alertingApi.list(cluster, signal),
    enabled: !!cluster && !limited,
    staleTime: 60_000,
    gcTime: 120_000,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
  const list = read.data
  const warnings = list?.warnings ?? []
  const stateUnknown = warnings.includes('state_unknown')
  const rows = useMemo(() => {
    const q = text.trim().toLowerCase()
    return (list?.rules ?? []).filter((r) => !q || [r.alert, r.group, r.name, r.namespace, r.expr].some((v) => v.toLowerCase().includes(q)))
  }, [list, text])
  const view: RulesView | null = useMemo(() => (list ? { kind: 'rules', rows: list.rules.map(storeRow), shared: list.shared, unlabelled: 0 } : null), [list])
  const layer = alertRulesLayer({ cluster, limited, error: limited ? null : read.error, view })
  useAIContext(layer, [layer?.summary, JSON.stringify(layer?.data ?? null)])

  const fix = (r: AlertingRuleRow) => navigate(...fixHandoff(chatText({
    cluster, yaml: ruleFixYaml(storeRow(r, 0)), backtest: '', intro: t('dashboards.alertRules.fixIntro', { name: r.alert }), ask: t('dashboards.alertRules.fixAsk'),
  })))
  const remove = async (r: AlertingRuleRow) => {
    const count = list!.rules.filter((x) => x.namespace === r.namespace && x.name === r.name).length
    const ok = await confirm({ title: t('dashboards.rulesEdit.deleteTitle'), message: t(list!.truncated ? 'dashboards.rulesEdit.deleteMessageCut' : 'dashboards.rulesEdit.deleteMessage', { name: `${r.namespace}/${r.name}`, count }), confirmLabel: t('dashboards.rulesEdit.delete'), danger: true })
    if (!ok) return
    setStatus(null)
    // read once more first, as a save does
    try {
      const got = await alertingApi.get(r.namespace, r.name, cluster)
      if (!got.editable || got.input.resourceVersion !== r.resourceVersion) {
        setStatus({ cluster, text: got.editable ? t('dashboards.rulesEdit.deleteConflict') : t('dashboards.rulesEdit.deleteBlocked', { why: t(`dashboards.rulesEdit.why.${whyObject(got)}`, { field: got.unsupported }) }) })
        await read.refetch()
        return
      }
    } catch (e) {
      const gone = (e as { response?: { status?: number } }).response?.status === 404
      setStatus({ cluster, text: gone ? t('dashboards.rulesEdit.deleteConflict') : t('dashboards.rulesEdit.deleteUnchecked', { reason: failureText(e) }) })
      await read.refetch()
      return
    }
    try {
      await alertingApi.remove(r.namespace, r.name, r.resourceVersion, cluster)
      tell({ message: t('dashboards.rulesEdit.deleted'), testId: 'rules-deleted' })
    } catch (e) {
      const said = refusal(e)
      setStatus({ cluster, text: said.kind === 'unknown' ? t('dashboards.rulesEdit.deleteUnknown') : said.reason === 'conflict' ? t('dashboards.rulesEdit.deleteConflict') : refusedText(t, said) })
    }
    await read.refetch()
  }

  return (
    <div className="flex flex-col gap-3" data-testid="alerting-rules">
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-sm text-fg-neutral-muted">{t('dashboards.rulesEdit.about')}</p>
        {!limited && (
          <div className="ml-auto flex flex-wrap gap-2">
            {canWrite && list && <ActionButton size="small" variant="brandSolid" onClick={() => setOpen({ cluster, target: null })} data-testid="alerting-rules-new">{t('dashboards.rulesEdit.newRule')}</ActionButton>}
            <ActionButton size="small" hcPrimary loading={read.isFetching} onClick={() => void read.refetch()} disabled={read.isFetching} data-testid="alerting-rules-refresh" prefixIcon={<RefreshCw size={14} aria-hidden />}>
              {t('dashboards.alertRules.refresh')}
            </ActionButton>
          </div>
        )}
      </div>
      {told && <SnackbarNotice message={told.message} tone="positive" testId={told.testId} onShown={() => tell(null)} />}
      {!canWrite && <p className="text-xs text-fg-neutral-muted" data-testid="alerting-rules-nowrite">{t('dashboards.rulesEdit.noWrite')}</p>}
      {status?.cluster === cluster && <p role="status" className="text-sm text-fg-warning-contrast" data-testid="alerting-rules-status">{status.text}</p>}
      {limited && <ResultSection size="small" title={t('dashboards.alertRules.limited')} data-testid="alerting-rules-limited" />}
      {!limited && read.isPending && <LoadingSection size={24} label={t('dashboards.alertRules.reading')} testId="alerting-rules-reading" />}
      {!limited && read.isError && <ResultSection size="small" tone="critical" title={t('dashboards.alertRules.failed', { reason: failureText(read.error) })} data-testid="alerting-rules-failed" />}
      {list && !limited && (
        <>
          {warnings.map((w) => <p key={w} className="text-xs text-fg-warning-contrast" data-testid={`alerting-rules-warning-${w}`}>{warningText(t, w)}</p>)}
          {list.shared && <p className="text-xs text-fg-neutral-muted">{t('dashboards.alertRules.shared')}</p>}
          {list.truncated && <p className="text-xs text-fg-neutral-muted" data-testid="alerting-rules-truncated">{t('dashboards.rulesEdit.truncated')}</p>}
          <TextField value={text} onChange={(e) => setText(e.target.value)} maxLength={200} placeholder={t('dashboards.alertRules.filter')} aria-label={t('dashboards.alertRules.filter')} data-testid="alerting-rules-filter" className="w-full max-w-md" />
          {list.rules.length === 0 ? (
            !warnings.includes('no_prometheusrule_crd') && <ResultSection size="small" title={t(stateUnknown ? 'dashboards.rulesEdit.emptyUnknown' : 'dashboards.rulesEdit.empty')} data-testid="alerting-rules-empty" />
          ) : (
            <Card scrollX>
              <Table className="text-left" data-testid="alerting-rules-table">
                <TableHead className="text-xs">
                  <tr>
                    {[t('dashboards.alertRules.col.name'), t('dashboards.rulesEdit.object'), t('dashboards.rulesEdit.source'), t('dashboards.alertRules.col.state'), t('dashboards.rulesEdit.loadedColumn'), t('dashboards.alertRules.col.for'), t('dashboards.alertRules.col.query'), t('dashboards.rulesEdit.actions')].map((head) => <th key={head} className="px-3 py-2">{head}</th>)}
                  </tr>
                </TableHead>
                <TableBody divided={false}>
                  {rows.slice(0, SHOWN).map((r, i) => {
                    const why = whyNot(r)
                    return (
                      <tr key={`${r.namespace}/${r.name}/${i}`} className="border-t border-stroke-neutral-faint align-top" data-testid="alerting-rules-row">
                        <td className="px-3 py-2 text-fg-neutral">{r.alert}</td>
                        <td className="px-3 py-2 break-all text-fg-neutral">{r.namespace}/{r.name}</td>
                        <td className="px-3 py-2"><Badge tone="neutral">{t(`dashboards.rulesEdit.from.${r.source}`)}</Badge></td>
                        <td className="px-3 py-2 text-fg-neutral">
                          {r.state ? <Badge tone={r.state === 'firing' ? 'critical' : r.state === 'pending' ? 'warning' : 'neutral'}>{r.state}</Badge> : <span className="text-xs text-fg-neutral-muted">{t('dashboards.rulesEdit.unknown')}</span>}
                          {r.lastError && <div className="max-w-xs break-words text-xs text-fg-critical-contrast">{r.lastError}</div>}
                          {aiOn && unhealthy(r) && <ActionButton size="xsmall" className="mt-1" onClick={() => fix(r)} data-testid="alerting-rules-fix">{t('dashboards.alertRules.fix')}</ActionButton>}
                        </td>
                        <td className="px-3 py-2 text-fg-neutral">{t(r.loaded === 'yes' ? 'dashboards.rulesEdit.loaded.yes' : r.loaded === 'no' ? 'dashboards.rulesEdit.loaded.no' : 'dashboards.rulesEdit.unknown')}</td>
                        <td className="px-3 py-2 text-fg-neutral">{r.for || '-'}</td>
                        <td className="px-3 py-2"><code className="break-all text-xs text-fg-neutral">{r.expr}</code></td>
                        <td className="px-3 py-2">
                          <div className="flex flex-col items-start gap-1">
                            {canWrite && r.editable && <ActionButton size="xsmall" aria-label={t('dashboards.rulesEdit.editNamed', { name: `${r.namespace}/${r.name}` })} onClick={() => setOpen({ cluster, target: { namespace: r.namespace, name: r.name } })} data-testid="alerting-rules-edit">{t('dashboards.rulesEdit.edit')}</ActionButton>}
                            {canWrite && r.editable && list.writeTarget === 'direct' && <ActionButton size="xsmall" aria-label={t('dashboards.rulesEdit.deleteNamed', { name: `${r.namespace}/${r.name}` })} onClick={() => void remove(r)} data-testid="alerting-rules-delete">{t('dashboards.rulesEdit.delete')}</ActionButton>}
                            {why && <span className="max-w-56 text-xs text-fg-neutral-muted" data-testid="alerting-rules-why">{t(`dashboards.rulesEdit.why.${why}`, { field: r.unsupported })}</span>}
                            <LinkButton className="underline" to={`/coverage?rule=${encodeURIComponent(r.alert)}`}>{t('dashboards.alertRules.col.coverage')}</LinkButton>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </TableBody>
              </Table>
            </Card>
          )}
          {rows.length > SHOWN && <p className="text-xs text-fg-neutral-muted">{t('dashboards.alertRules.more', { shown: SHOWN, total: rows.length })}</p>}
        </>
      )}
      {open && open.cluster === cluster && list && (
        <RuleEditDialog
          cluster={cluster}
          target={open.target}
          defaults={list.defaults}
          writeTarget={list.writeTarget}
          onClose={(unanswered) => {
            setOpen(null)
            if (unanswered) void read.refetch()
          }}
          onSaved={(saved, removed) => {
            setOpen(null)
            tell({ message: t(saved.loaded === 'yes' ? 'dashboards.rulesEdit.savedLoaded' : 'dashboards.rulesEdit.savedPending'), testId: 'rules-saved' })
            const kept = removed.length ? t('dashboards.rulesEdit.removedKept', { keys: removed.join(', ') }) : ''
            const unchecked = saved.warnings?.includes('duplicates_unchecked') ? warningText(t, 'duplicates_unchecked') : ''
            setStatus(kept || unchecked ? { cluster, text: [kept, unchecked].filter(Boolean).join(' ') } : null)
            void read.refetch()
          }}
        />
      )}
    </div>
  )
}
