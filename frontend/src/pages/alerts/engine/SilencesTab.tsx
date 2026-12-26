import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { ActionFailure } from '@/components/ActionFailure'
import { matcherText } from '@/components/alertEngine/notifyModel'
import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { Card } from '@/components/ui/Card'
import { ResultSection } from '@/components/ui/ResultSection'
import { Table, TableBody, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { ListPager } from '@/components/ui/TablePagination'
import { ValueChip } from '@/components/ui/ValueChip'
import { clusterLabel, useKnownClusters } from '@/hooks/useKnownClusters'
import { usePermission } from '@/hooks/usePermission'
import { alertEngineRecordApi, type EngineSilence } from '@/services/api/alertEngine'
import { useConfirm } from '@/services/confirm'
import { failureText } from '@/utils/failureText'
import { formatTime, utcTitle } from '@/utils/time'
import SilenceWindow from './SilenceWindow'

const PAGE = 50
const COLUMNS = 5
const SILENCE_PERMISSION = 'resource.alert.silence'

// The engine's own silences of the selected cluster: they stop its notifications, not the judging.
export default function SilencesTab({ cluster }: { cluster: string }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const confirm = useConfirm()
  const { has } = usePermission()
  const clusters = useKnownClusters()
  const [page, setPage] = useState(1)
  const [making, setMaking] = useState(false)
  const { data, isLoading, error } = useQuery({ queryKey: ['alert-engine', 'silences', cluster, page], queryFn: () => alertEngineRecordApi.silences(cluster, PAGE, (page - 1) * PAGE), retry: false })
  const expire = useMutation({
    mutationFn: (s: EngineSilence) => alertEngineRecordApi.expireSilence(s),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['alert-engine'] }),
  })
  const items = data?.items ?? []
  const total = data?.total ?? 0
  const pages = Math.max(1, Math.ceil(total / PAGE))
  if (data && page > pages) setPage(pages)

  return (
    <>
      <p className="shrink-0 text-xs text-fg-neutral-muted">{t('alertEngine.silences.about')}</p>
      {cluster && has(SILENCE_PERMISSION, cluster)
        ? <ActionButton variant="brandSolid" size="small" className="shrink-0 self-end" onClick={() => setMaking(true)} data-testid="engine-silence-new">{t('alertEngine.silences.new')}</ActionButton>
        : <p className="shrink-0 text-xs text-fg-neutral-muted">{cluster ? t('alertEngine.silences.readOnly', { permission: SILENCE_PERMISSION }) : t('alertEngine.silences.pickCluster')}</p>}
      <ActionFailure error={expire.error} action="end" testId="engine-silence-end-failed" />
      <Card fill data-testid="engine-silences">
        <div className="overflow-x-auto flex-1 min-h-0">
          <Table minWidth={760}>
            <TableHead>
              <tr>
                <Th width={110}>{t('alertEngine.col.state')}</Th>
                <Th>{t('alertEngine.col.conditions')}</Th>
                <Th width={200}>{t('alertEngine.col.by')}</Th>
                <Th width={170}>{t('alertEngine.col.ends')}</Th>
                <Th width={110} />
              </tr>
            </TableHead>
            <TableBody>
              {items.map((s) => (
                <tr key={s.id} className="text-fg-neutral" data-testid={`engine-silence-${s.id}`}>
                  <td className="py-3 px-4"><Badge tone={s.ended ? 'neutral' : 'informative'}>{s.ended ? t('alertEngine.silences.ended') : t('alertEngine.silences.running')}</Badge></td>
                  <td className="py-3 px-4">
                    <span className="flex flex-wrap gap-1">{s.matchers.map((m) => <ValueChip key={matcherText(m)} mono className="text-fg-neutral break-all">{matcherText(m)}</ValueChip>)}</span>
                    {!cluster && <span className="block text-xs text-fg-neutral-muted">{clusterLabel(clusters, s.cluster_id)}</span>}
                    <span className="mt-1 block text-xs text-fg-neutral-muted break-words">{s.comment}</span>
                  </td>
                  <td className="py-3 px-4 text-xs break-all">{s.created_by}</td>
                  <td className="py-3 px-4 text-xs whitespace-nowrap" title={utcTitle(s.ends_at)}>{formatTime(s.ends_at)}</td>
                  <td className="py-3 px-4 text-right">
                    {!s.ended && has(SILENCE_PERMISSION, s.cluster_id) && (
                      <ActionButton
                        size="xsmall"
                        disabled={expire.isPending}
                        onClick={async () => {
                          const ok = await confirm({ title: t('alertEngine.silences.endTitle'), message: t('alertEngine.silences.endConfirm'), confirmLabel: t('alertEngine.silences.end'), danger: true })
                          if (ok) expire.mutate(s)
                        }}
                        data-testid="engine-silence-end"
                      >
                        {t('alertEngine.silences.end')}
                      </ActionButton>
                    )}
                  </td>
                </tr>
              ))}
              {isLoading && <TableSkeletonRows columns={COLUMNS} rows={3} label={t('common.loading', { defaultValue: 'Loading…' })} />}
              {!isLoading && items.length === 0 && (
                <tr><td colSpan={COLUMNS}>
                  <ResultSection size="small" tone={error ? 'critical' : 'neutral'} title={error ? t('alertEngine.readFailed', { reason: failureText(error) }) : t('alertEngine.silences.empty')} />
                </td></tr>
              )}
            </TableBody>
          </Table>
        </div>
        <ListPager currentPage={page} totalPages={Math.ceil(total / PAGE)} total={total} rowsPerPage={PAGE} showPageSize={false} onPageChange={setPage} testId="engine-silences-pager" />
      </Card>
      {making && <SilenceWindow cluster={cluster} onClose={() => setMaking(false)} />}
    </>
  )
}
