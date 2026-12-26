import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { ActionFailure } from '@/components/ActionFailure'
import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import type { Tone } from '@/components/ui/badgeTone'
import { Callout } from '@/components/ui/Callout'
import { Card } from '@/components/ui/Card'
import { ResultSection } from '@/components/ui/ResultSection'
import { Table, TableBody, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { ListPager } from '@/components/ui/TablePagination'
import { eventsForbidden, warningOf, WRITE_PERMISSION } from '@/components/alertEngine/model'
import RuleEditor from '@/components/alertEngine/RuleEditor'
import { clusterLabel, useKnownClusters } from '@/hooks/useKnownClusters'
import { usePermission } from '@/hooks/usePermission'
import { holdsOnAnyCluster } from '@/utils/permissions'
import { alertEngineApi, type EngineRule } from '@/services/api/alertEngine'
import { useConfirm } from '@/services/confirm'
import { failureText } from '@/utils/failureText'
import { formatTime, utcTitle } from '@/utils/time'
import EngineStatusLine from './EngineStatusLine'

const PAGE = 50
const COLUMNS = 7

const healthTone: Record<string, Tone> = { ok: 'positive', nodata: 'warning', error: 'critical', unknown: 'neutral' }

// The engine's rules of the selected cluster (alerting.mode c): what each gave last, and the switch and delete for
// whoever writes that cluster's rules.
export default function RulesTab({ cluster, onHistory }: { cluster: string; onHistory: (ruleId: string) => void }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const confirm = useConfirm()
  const { has, permissions } = usePermission()
  const clusters = useKnownClusters()
  const [page, setPage] = useState(1)
  // null: closed; 'new' or the rule being changed
  const [editing, setEditing] = useState<EngineRule | 'new' | null>(null)
  const rules = useQuery({ queryKey: ['alert-engine', 'rules', cluster, page], queryFn: () => alertEngineApi.listRules(cluster, PAGE, (page - 1) * PAGE), retry: false })
  // the same read the status line makes
  const status = useQuery({ queryKey: ['alert-engine', 'status'], queryFn: alertEngineApi.status, retry: false })
  const [told, setTold] = useState<string[]>([])
  const reread = () => queryClient.invalidateQueries({ queryKey: ['alert-engine'] })
  const toggle = useMutation({
    mutationFn: (r: EngineRule) => alertEngineApi.setRuleEnabled(r, !r.enabled),
    onMutate: () => setTold([]),
    onSuccess: (answer: { warnings?: string[] } | undefined) => setTold(answer?.warnings ?? []),
    onSettled: reread,
  })
  const remove = useMutation({ mutationFn: (r: EngineRule) => alertEngineApi.deleteRule(r), onSettled: reread })
  const items = rules.data?.items ?? []
  const total = rules.data?.total ?? 0
  const writes = has(WRITE_PERMISSION)
  // the last rule of the last page was deleted: go back to a page that has rows
  const pages = Math.max(1, Math.ceil(total / PAGE))
  if (rules.data && page > pages) setPage(pages)
  const warningText = (code: string) => {
    const w = warningOf(code)
    return 'text' in w ? w.text : t(w.key, w.values)
  }

  const state = (r: EngineRule) => {
    if (!r.enabled) return <Badge tone="neutral">{t('alertEngine.rules.off')}</Badge>
    if (r.firing) return <Badge tone="critical">{t('alertEngine.rules.firing', { count: r.firing })}</Badge>
    if (r.pending) return <Badge tone="warning">{t('alertEngine.rules.pending', { count: r.pending })}</Badge>
    // without the counts nothing is said to be quiet
    if (r.firing === undefined) return <span className="text-xs text-fg-neutral-muted">-</span>
    if (r.health === 'nodata') return <Badge tone="neutral">{t('alertEngine.health.nodata')}</Badge>
    return <Badge tone="positive">{t('alertEngine.rules.quiet')}</Badge>
  }

  return (
    <>
      <EngineStatusLine />
      <p className="shrink-0 text-xs text-fg-neutral-muted">{t('alertEngine.rules.about')}</p>
      {status.data?.default_contact === false && <Callout tone="warning" className="shrink-0" data-testid="engine-rules-nowhere">{t(status.data.alertmanager_contact ? 'alertEngine.rules.onlyAlertmanager' : 'alertEngine.rules.nowhere')}</Callout>}
      {told.length > 0 && <Callout tone="warning" className="shrink-0">{told.map((w) => <p key={w}>{warningText(w)}</p>)}</Callout>}
      {holdsOnAnyCluster(permissions, WRITE_PERMISSION) && (
        <ActionButton variant="brandSolid" size="small" className="shrink-0 self-end" onClick={() => setEditing('new')} data-testid="engine-rule-new">{t('alertEngine.rules.new')}</ActionButton>
      )}
      {!writes && <p className="shrink-0 text-xs text-fg-neutral-muted" data-testid="engine-rules-readonly">{t('alertEngine.rules.readOnly', { permission: WRITE_PERMISSION })}</p>}
      <ActionFailure error={eventsForbidden(toggle.error) ? new Error(t('alertEngine.edit.eventsForbidden')) : toggle.error} action="change" testId="engine-rule-toggle-failed" />
      <ActionFailure error={remove.error} action="delete" testId="engine-rule-delete-failed" />
      <Card fill data-testid="engine-rules">
        <div className="overflow-x-auto flex-1 min-h-0">
          <Table minWidth={900}>
            <TableHead>
              <tr>
                <Th width={130}>{t('alertEngine.col.state')}</Th>
                <Th>{t('alertEngine.col.rule')}</Th>
                <Th width={110}>{t('alertEngine.col.health')}</Th>
                <Th width={170}>{t('alertEngine.col.lastEval')}</Th>
                <Th width={90}>{t('alertEngine.col.queryTime')}</Th>
                <Th width={130}>{t('alertEngine.col.owner')}</Th>
                <Th width={280} />
              </tr>
            </TableHead>
            <TableBody>
              {items.map((r) => (
                <tr key={r.id} className="text-fg-neutral" data-testid={`engine-rule-${r.id}`}>
                  <td className="py-3 px-4">{state(r)}</td>
                  <td className="py-3 px-4">
                    <span className="block break-all font-medium">{r.name}</span>
                    {!cluster && <span className="block text-xs text-fg-neutral-muted">{clusterLabel(clusters, r.cluster_id)}</span>}
                    <span className="block break-all font-mono text-xs text-fg-neutral-muted">{r.kind === 'event' ? t('alertEngine.kind.event') : r.expr}</span>
                    {!r.enabled && r.disabled_reason && <span className="block text-xs text-fg-warning-contrast">{t(`alertEngine.disabled.${r.disabled_reason}`, { defaultValue: r.disabled_reason })}</span>}
                    {r.owner_locked && <span className="block text-xs text-fg-warning-contrast">{t('alertEngine.rules.ownerLocked')}</span>}
                    {r.enabled && r.health === 'nodata' && <span className="block text-xs text-fg-neutral-muted">{t('alertEngine.rules.noSeries')}</span>}
                    {r.no_receiver && <span className="block text-xs text-fg-warning-contrast">{t('alertEngine.rules.noReceiver')}</span>}
                    {r.last_error && <span className="block break-words text-xs text-fg-critical">{r.last_error}</span>}
                  </td>
                  <td className="py-3 px-4"><Badge tone={healthTone[r.health ?? 'unknown'] ?? 'neutral'}>{t(`alertEngine.health.${r.health ?? 'unknown'}`, { defaultValue: r.health })}</Badge></td>
                  <td className="py-3 px-4 text-xs whitespace-nowrap" title={r.last_eval_at ? utcTitle(r.last_eval_at) : undefined}>{r.last_eval_at ? formatTime(r.last_eval_at) : '-'}</td>
                  <td className="py-3 px-4 text-xs tabular-nums">{r.last_eval_at ? `${r.last_duration_ms ?? 0} ms` : '-'}</td>
                  <td className="py-3 px-4 text-xs break-all">{r.owner_user_id}</td>
                  <td className="py-3 px-4 text-right whitespace-nowrap">
                    <ActionButton size="xsmall" className="mr-1" onClick={() => onHistory(r.id)} data-testid="engine-rule-history">{t('alertEngine.rules.history')}</ActionButton>
                    {has(WRITE_PERMISSION, r.cluster_id) && (
                      <span className="inline-flex gap-1">
                        <ActionButton size="xsmall" onClick={() => setEditing(r)} data-testid="engine-rule-edit">{t('alertEngine.edit.open')}</ActionButton>
                        <ActionButton size="xsmall" loading={toggle.isPending && toggle.variables?.id === r.id} disabled={toggle.isPending} onClick={() => toggle.mutate(r)} data-testid="engine-rule-toggle">
                          {r.enabled ? t('alertEngine.rules.turnOff') : t('alertEngine.rules.turnOn')}
                        </ActionButton>
                        <ActionButton
                          size="xsmall"
                          disabled={remove.isPending}
                          onClick={async () => {
                            const ok = await confirm({
                              title: t('alertEngine.rules.deleteTitle'),
                              message: t('alertEngine.rules.deleteConfirm', { name: r.name, cluster: clusterLabel(clusters, r.cluster_id) }),
                              confirmLabel: t('alertEngine.delete'),
                              danger: true,
                            })
                            if (ok) remove.mutate(r)
                          }}
                          data-testid="engine-rule-delete"
                        >
                          {t('alertEngine.delete')}
                        </ActionButton>
                      </span>
                    )}
                  </td>
                </tr>
              ))}
              {rules.isLoading && <TableSkeletonRows columns={COLUMNS} rows={5} label={t('common.loading', { defaultValue: 'Loading…' })} />}
              {!rules.isLoading && items.length === 0 && (
                <tr><td colSpan={COLUMNS}>
                  <ResultSection size="small" tone={rules.error ? 'critical' : 'neutral'} title={rules.error ? t('alertEngine.readFailed', { reason: failureText(rules.error) }) : t('alertEngine.rules.empty')} />
                </td></tr>
              )}
            </TableBody>
          </Table>
        </div>
        <ListPager currentPage={page} totalPages={Math.ceil(total / PAGE)} total={total} rowsPerPage={PAGE} showPageSize={false} onPageChange={setPage} testId="engine-rules-pager" />
      </Card>
      {editing && <RuleEditor rule={editing === 'new' ? undefined : editing} cluster={cluster} onClose={() => setEditing(null)} />}
    </>
  )
}
