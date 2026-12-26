import { useInfiniteQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { Card } from '@/components/ui/Card'
import { Chip } from '@/components/ui/Chip'
import { ResultSection } from '@/components/ui/ResultSection'
import { Table, TableBody, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { clusterLabel, useKnownClusters } from '@/hooks/useKnownClusters'
import { alertEngineRecordApi } from '@/services/api/alertEngine'
import { failureText } from '@/utils/failureText'
import { formatTime, utcTitle } from '@/utils/time'

const COLUMNS = 4

// The changes of state, newest first; one rule's alone when ruleId is given. Older pages are read on a press.
export default function HistoryTab({ cluster, ruleId, onAllRules }: { cluster: string; ruleId: string; onAllRules: () => void }) {
  const { t } = useTranslation()
  const clusters = useKnownClusters()
  const { data, isLoading, error, hasNextPage, isFetchingNextPage, fetchNextPage } = useInfiniteQuery({
    queryKey: ['alert-engine', 'history', cluster, ruleId],
    queryFn: ({ pageParam }) => alertEngineRecordApi.history(cluster, ruleId, pageParam),
    initialPageParam: '',
    getNextPageParam: (last) => last.next || undefined,
    retry: false,
    refetchOnWindowFocus: false,
  })
  const items = data?.pages.flatMap((p) => p.items) ?? []
  const state = (s: string) => t(`alertEngine.history.state.${s}`, { defaultValue: s })

  return (
    <>
      {ruleId && <div><Chip size="small" selected onClick={onAllRules} data-testid="engine-history-all">{t('alertEngine.history.oneRule')}</Chip></div>}
      <Card fill data-testid="engine-history">
        <div className="overflow-x-auto flex-1 min-h-0">
          <Table minWidth={760}>
            <TableHead>
              <tr>
                <Th width={170}>{t('alertEngine.col.time')}</Th>
                <Th>{t('alertEngine.col.alert')}</Th>
                <Th width={220}>{t('alertEngine.col.change')}</Th>
                <Th width={130}>{t('alertEngine.col.value')}</Th>
              </tr>
            </TableHead>
            <TableBody>
              {items.map((h, i) => (
                <tr key={`${h.rule_id}:${h.fingerprint}:${h.at}:${i}`} className="text-fg-neutral">
                  <td className="py-3 px-4 text-xs whitespace-nowrap" title={utcTitle(h.at)}>{formatTime(h.at)}</td>
                  <td className="py-3 px-4">
                    <span className="block break-all">{h.labels.alertname ?? h.rule_id}</span>
                    {!cluster && <span className="block text-xs text-fg-neutral-muted">{clusterLabel(clusters, h.cluster_id)}</span>}
                    <span className="block break-all font-mono text-xs text-fg-neutral-muted">{Object.entries(h.labels).filter(([k]) => k !== 'alertname').map(([k, v]) => `${k}=${v}`).join(' ')}{h.labels_truncated ? ' …' : ''}</span>
                  </td>
                  <td className="py-3 px-4 text-xs">{state(h.from_state)} → {state(h.to_state)}{h.reason && <span className="block text-fg-neutral-muted break-words">{t(`alertEngine.history.reason.${h.reason}`, { defaultValue: h.reason })}</span>}</td>
                  <td className="py-3 px-4 text-xs tabular-nums">{h.value ?? '-'}</td>
                </tr>
              ))}
              {isLoading && <TableSkeletonRows columns={COLUMNS} rows={5} label={t('common.loading', { defaultValue: 'Loading…' })} />}
              {!isLoading && items.length === 0 && (
                <tr><td colSpan={COLUMNS}>
                  <ResultSection size="small" tone={error ? 'critical' : 'neutral'} title={error ? t('alertEngine.readFailed', { reason: failureText(error) }) : t('alertEngine.history.empty')} />
                </td></tr>
              )}
            </TableBody>
          </Table>
        </div>
        {error && items.length > 0 && <p role="alert" className="px-4 py-2 text-sm text-fg-critical">{t('alertEngine.readFailed', { reason: failureText(error) })}</p>}
        {hasNextPage && <div className="flex shrink-0 justify-center px-4 py-3"><ActionButton size="small" loading={isFetchingNextPage} onClick={() => void fetchNextPage()} data-testid="engine-history-older">{t('alertEngine.history.older')}</ActionButton></div>}
      </Card>
    </>
  )
}
