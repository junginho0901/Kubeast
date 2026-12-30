import { Badge } from '@/components/ui/Badge'
import { useNavigate } from 'react-router-dom'
import { useState } from 'react'
import { ActionButton } from '@/components/ui/ActionButton'
import { Card } from '@/components/ui/Card'
import { Table, TableBody, TableHead, Th } from '@/components/ui/Table'
import { TableSkeletonRows } from '@/components/ui/Skeleton'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { TableEmptyRow } from '@/components/TableEmptyRow'
import { formatTime, utcTitle } from '@/utils/time'
import './strings'
import { daysLeft, trashApi, trashNotServed } from './trash'
import { errorText } from './variableState'
import { refusedViewOnlyBy } from './writes'
import { useSnackbar } from '@/components/ui/snackbarContext'

const COLUMNS = 6

// The dashboards deleted less than keep_days ago that the person may bring back, the newest delete first. A restore
// comes back as the version it was deleted at and links its library panels again; its notes come back with it. The list and the dashboards list are read again after it.
export default function TrashTab() {
  const { t } = useTranslation()
  const { show } = useSnackbar()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [failure, setFailure] = useState('')
  const list = useQuery({
    queryKey: ['dashboards', 'trash'],
    queryFn: ({ signal }) => trashApi.list(signal),
    retry: false,
    staleTime: 15_000,
  })
  const restore = useMutation({
    mutationFn: (id: string) => trashApi.undelete(id),
    onSuccess: (done) => {
      setFailure('')
      const restoredId = done.dashboard.metadata.id ?? ''
      show({
        message: t('dashboards.trash.restored', { title: done.dashboard.metadata.title }),
        tone: 'positive',
        testId: 'trash-restored',
        ...(restoredId ? { action: { label: t('dashboards.trash.open'), onClick: () => navigate(`/dashboards/${encodeURIComponent(restoredId)}`) } } : {}),
      })
      void queryClient.invalidateQueries({ queryKey: ['dashboards', 'trash'] })
      void queryClient.invalidateQueries({ queryKey: ['dashboards', 'list'] })
      void queryClient.invalidateQueries({ queryKey: ['dashboards', 'library'] })
    },
    onError: (err) => {
      setFailure(t('dashboards.trash.restoreFailed', { reason: refusedViewOnlyBy(err) ? t('dashboards.viewOnly.ask') : errorText(err) }))
      void queryClient.invalidateQueries({ queryKey: ['dashboards', 'trash'] })
    },
  })
  const items = list.data?.items ?? []
  const now = Date.now()

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3" data-testid="trash-tab">
      <p className="text-sm text-fg-neutral-muted" data-testid="trash-note">{t('dashboards.trash.note', { days: list.data?.keep_days ?? 30 })}</p>
      {failure && <p role="alert" className="text-sm text-fg-critical" data-testid="trash-failure">{failure}</p>}
      <Card padding="none" className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="relative min-h-0 flex-1 overflow-auto">
          <Table data-testid="trash-table">
            <TableHead className="bg-bg-layer-default">
              <tr>
                <Th scope="col">{t('dashboards.list.colTitle')}</Th>
                <Th scope="col">{t('dashboards.list.colFolder')}</Th>
                <Th scope="col">{t('dashboards.list.colCluster')}</Th>
                <Th scope="col">{t('dashboards.trash.colDeleted')}</Th>
                <Th scope="col">{t('dashboards.trash.colKept')}</Th>
                <Th scope="col"><span className="sr-only">{t('dashboards.trash.colRestore')}</span></Th>
              </tr>
            </TableHead>
            <TableBody divided={false}>
              {items.map((d) => (
                <tr key={d.id} className="border-t border-stroke-neutral-subtle text-fg-neutral" data-testid="trash-row">
                  <td className="px-4 py-3 font-medium">
                    {d.title}
                    {d.edit_access === 'owner' && <Badge className="ml-2" title={t('dashboards.viewOnly.hint')} data-testid="trash-row-view-only">{t('dashboards.viewOnly.mark')}</Badge>}
                    {d.provisioned && <Badge className="ml-2" title={t('dashboards.provisioning.managedBy', { source: d.provisioned.source })} data-testid="trash-row-provisioned">{t('dashboards.provisioning.rowMark')}</Badge>}
                  </td>
                  <td className="px-4 py-3 text-fg-neutral-muted">{d.folder || '-'}</td>
                  <td className="px-4 py-3 text-fg-neutral-muted">{d.scope.cluster === '*' ? t('dashboards.list.anyCluster') : d.scope.cluster}</td>
                  <td className="px-4 py-3 text-fg-neutral-muted" title={utcTitle(d.deleted_at)}>{formatTime(d.deleted_at)}</td>
                  <td className="px-4 py-3 text-fg-neutral-muted" title={utcTitle(d.purge_at)}>{t('dashboards.trash.daysLeft', { count: daysLeft(d.purge_at, now) })}</td>
                  <td className="px-4 py-3 text-right">
                    <ActionButton size="xsmall" loading={restore.isPending && restore.variables === d.id} disabled={restore.isPending} onClick={() => restore.mutate(d.id)} data-testid="trash-restore">
                      {t('dashboards.trash.restore')}
                    </ActionButton>
                  </td>
                </tr>
              ))}
              {!list.isLoading && items.length === 0 && (
                <TableEmptyRow colSpan={COLUMNS} resource="deleted dashboards" error={trashNotServed(list.error) ? undefined : list.error ?? undefined} onRetry={() => void list.refetch()}>
                  {list.error ? (trashNotServed(list.error) ? t('dashboards.trash.notServed') : undefined) : t('dashboards.trash.empty')}
                </TableEmptyRow>
              )}
              {list.isLoading && (
                <TableSkeletonRows columns={COLUMNS} label={t('dashboards.trash.loading')} />
              )}
            </TableBody>
          </Table>
        </div>
        {list.data?.teams_unread && <p className="border-t border-stroke-neutral-muted px-4 py-2 text-xs text-fg-critical" role="alert" data-testid="dashboards-teams-unread">{t('dashboards.list.teamsUnread')}</p>}
        {list.data?.more && <p className="border-t border-stroke-neutral-muted px-4 py-2 text-xs text-fg-neutral-muted" data-testid="trash-more">{t('dashboards.trash.more', { rows: items.length.toLocaleString() })}</p>}
      </Card>
    </div>
  )
}
