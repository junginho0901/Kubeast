import { announceDone, clearDone } from '@/services/createdNoticeStore'
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { ActionFailure } from '@/components/ActionFailure'
import { ActionButton } from '@/components/ui/ActionButton'
import { Card } from '@/components/ui/Card'
import { ResultSection } from '@/components/ui/ResultSection'
import { Table, TableBody, TableFillerRows, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { ListPager } from '@/components/ui/TablePagination'
import { ValueChip } from '@/components/ui/ValueChip'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { pageOf } from '@/utils/listPages'
import { api } from '@/services/api'
import { useConfirm } from '@/services/confirm'
import { useCluster } from '@/contexts/ClusterContext'
import { useAIContext } from '@/hooks/useAIContext'
import { formatTime, utcTitle } from '@/utils/time'
import { failureText } from '@/utils/failureText'
import { classifyReadFailure, failureFields } from '@/utils/aiContext/readFailure'

// The active and pending silences that mute this cluster's alerts in its alert store: its own, and the store's
// others (no cluster condition, or a cluster pattern this cluster meets) marked by their scope. Expiring one of its
// own (resource.alert.silence, with features.alertStore.silences) ends it now and is audited server-side
// (alert.silence.expire); the others are not this cluster's to end. The tab fits the screen as the inbox does: the
// rows that fit (or the footer's fixed choice) and the list footer, since a store keeps every silence of every team.
const COLUMNS = 5

export default function SilenceList({ canExpire }: { canExpire: boolean }) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, opts?: Record<string, unknown>) => t(key, { defaultValue: fallback, ...opts })
  const queryClient = useQueryClient()
  const confirm = useConfirm()
  const { currentCluster } = useCluster()
  // per cluster: another cluster's list is never shown while this one loads
  const { data, isLoading, error, errorUpdatedAt } = useQuery({ queryKey: ['alert-inbox', 'silences', currentCluster], queryFn: api.listAlertSilences, retry: false })
  const expire = useMutation({
    onMutate: () => clearDone(),
    mutationFn: (id: string) => api.expireAlertSilence(id),
    onSuccess: (_, id) => {
      queryClient.invalidateQueries({ queryKey: ['alert-inbox'] })
      announceDone(window.location.pathname, 'alertInbox.silence.ended', 'Ended silence {{id}}', { id })
    },
  })
  const silences = data ?? []
  const scopeOf = (s: { scope?: string }) => s.scope ?? 'cluster'
  const own = silences.filter((s) => scopeOf(s) === 'cluster').length
  const [page, setPage] = useState(1)
  const { containerRef, bodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({ recalculationKey: `${isLoading}:${silences.length}` })
  const shown = pageOf(silences, page, rowsPerPage)
  const skeletonRows = isLoading ? Math.min(5, rowsPerPage) : 0

  // the list read failed: with no earlier answer the table says the store did not answer, with one the rows stay and a line says the refresh failed
  // Kubeast's own refusal (a missing permission, a grant limited to namespaces) is not the store failing to answer
  const refused = !!error && !!classifyReadFailure(error).refused
  const refreshAt = error && data ? formatTime(new Date(errorUpdatedAt || Date.now()).toISOString()) : null
  useAIContext(data ? {
    source: 'SilenceList', part: true,
    // a list read as empty and then not read again says so: a count of 0 would read as none now
    summary: error && silences.length === 0
      ? `silences on this cluster's alerts: refresh failed, the read could not be made (${failureText(error)})`
      : `silences on this cluster's alerts: ${silences.length} (this cluster's ${own}, other scopes ${silences.length - own})${error ? ` — refresh failed: ${failureText(error)}` : ''}`,
    data: {
      silences: silences.map((s) => ({
        state: s.state, scope: scopeOf(s), matchers: s.matchers, created_by: s.createdBy || undefined, comment: s.comment || undefined,
        ends_at: s.endsAt,
      })),
      ...(error ? failureFields('refresh', error) : {}),
    },
  } : error ? {
    source: 'SilenceList', part: true,
    summary: refused
      ? `silences on this cluster's alerts: Kubeast refused the read (${failureText(error)})`
      : `silences on this cluster's alerts: the alert store did not answer (${failureText(error)})`,
    data: { cluster: currentCluster, ...failureFields('', error) },
  } : null, [data, error, currentCluster])

  return (
    <Card ref={containerRef} fill data-testid="silence-list">
      {refreshAt && <p role="alert" className="px-4 pt-3 text-sm text-fg-critical break-words" data-testid="silence-refresh-failed">{tr('common.refreshFailed', 'Refresh failed at {{time}}: {{reason}}', { time: refreshAt, reason: failureText(error) })}</p>}
      <div ref={bodyRef} className="overflow-x-auto flex-1 min-h-0">
      <Table>
        <TableHead ref={theadRef}>
          <tr>
            <Th width={100}>{tr('alertInbox.col.status', 'Status')}</Th>
            <Th>{tr('alertInbox.silence.conditions', 'Label conditions')}</Th>
            <Th width={200}>{tr('alertInbox.silence.by', 'By')}</Th>
            <Th width={170}>{tr('alertInbox.silence.ends', 'Ends at')}</Th>
            <Th width={110} />
          </tr>
        </TableHead>
        <TableBody>
          {shown.rows.map((s, idx) => (
            <tr key={s.id} ref={idx === 0 ? firstRowRef : undefined} className="text-fg-neutral" data-testid={`silence-row-${s.id}`}>
              <td className="py-3 px-4 text-xs">
                {tr(`alertInbox.silence.state.${s.state}`, s.state)}
                {scopeOf(s) !== 'cluster' && (
                  <span className="block mt-1 text-fg-neutral-muted" title={tr(`alertInbox.silence.scopeHint.${scopeOf(s)}`, scopeOf(s))} data-testid="silence-scope">
                    {tr(`alertInbox.silence.scope.${scopeOf(s)}`, scopeOf(s))}
                  </span>
                )}
              </td>
              <td className="py-3 px-4">
                <span className="flex flex-wrap gap-1">
                  {s.matchers.map((m) => <ValueChip key={m} mono className="text-fg-neutral break-all">{m}</ValueChip>)}
                </span>
                {s.comment && <span className="mt-1 block text-xs text-fg-neutral-muted break-words">{s.comment}</span>}
              </td>
              <td className="py-3 px-4 text-xs break-all">{s.createdBy || '-'}</td>
              <td className="py-3 px-4 text-xs whitespace-nowrap" title={utcTitle(s.endsAt)}>{formatTime(s.endsAt)}</td>
              <td className="py-3 px-4 text-right">
                {canExpire && scopeOf(s) === 'cluster' && (
                  <ActionButton
                    size="xsmall"
                    loading={expire.isPending && expire.variables === s.id}
                    disabled={expire.isPending}
                    onClick={async () => {
                      const ok = await confirm({
                        title: tr('alertInbox.silence.expireTitle', 'End the silence'),
                        message: tr('alertInbox.silence.expireConfirm', 'End this silence now? Matching alerts are sent again.'),
                        confirmLabel: tr('alertInbox.silence.expire', 'End now'),
                        danger: true,
                      })
                      if (ok) expire.mutate(s.id)
                    }}
                    data-testid="silence-expire"
                  >
                    {tr('alertInbox.silence.expire', 'End now')}
                  </ActionButton>
                )}
                {expire.variables === s.id && <ActionFailure error={expire.error} action="end" testId="silence-expire-error" className="mt-1 text-xs text-left" />}
              </td>
            </tr>
          ))}
          {isLoading && <TableSkeletonRows columns={COLUMNS} rows={skeletonRows} label={tr('common.loading', 'Loading…')} />}
          {!isLoading && silences.length === 0 && (
            <tr><td colSpan={COLUMNS}>
              <ResultSection size="small" tone={error ? 'critical' : 'neutral'} data-testid={error ? (refused ? 'silence-refused' : 'silence-failed') : undefined} title={error
                ? refused
                  ? tr('alertInbox.silence.refused', 'Kubeast does not show the silences to you: {{reason}}', { reason: failureText(error) })
                  : tr('alertInbox.silence.listFailed', 'The alert store did not answer: {{reason}}', { reason: failureText(error) })
                : tr('common.listEmpty', 'No items.')} />
            </td></tr>
          )}
        </TableBody>
        <TableFillerRows count={rowsPerPage - shown.rows.length - skeletonRows} columnCount={COLUMNS} />
      </Table>
      </div>
      <ListPager columnsId="alerts/silences" currentPage={shown.page} totalPages={shown.pages} total={silences.length} rowsPerPage={rowsPerPage} onPageChange={setPage} testId="silences-pager" />
    </Card>
  )
}
