import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { TableEmptyRow } from '@/components/TableEmptyRow'
import { formatTime, utcTitle } from '@/utils/time'
import './strings'
import { daysLeft, trashApi, trashNotServed } from './trash'
import { errorText } from './variableState'

const COLUMNS = 6

// The dashboards deleted less than keep_days ago that the person may bring back, the newest delete first. A restore
// comes back as the version it was deleted at and links its library panels again; its notes come back with it. The list and the dashboards list are read again after it.
export default function TrashTab() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [restored, setRestored] = useState<{ id: string; title: string } | null>(null)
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
      setRestored({ id: done.dashboard.metadata.id ?? '', title: done.dashboard.metadata.title })
      void queryClient.invalidateQueries({ queryKey: ['dashboards', 'trash'] })
      void queryClient.invalidateQueries({ queryKey: ['dashboards', 'list'] })
      void queryClient.invalidateQueries({ queryKey: ['dashboards', 'library'] })
    },
    onError: (err) => {
      setRestored(null)
      setFailure(t('dashboards.trash.restoreFailed', { reason: errorText(err) }))
      void queryClient.invalidateQueries({ queryKey: ['dashboards', 'trash'] })
    },
  })
  const items = list.data?.items ?? []
  const now = Date.now()

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3" data-testid="trash-tab">
      <p className="text-sm text-slate-400" data-testid="trash-note">{t('dashboards.trash.note', { days: list.data?.keep_days ?? 30 })}</p>
      {failure && <p role="alert" className="text-sm text-notice-text-error" data-testid="trash-failure">{failure}</p>}
      {restored && (
        <p role="status" className="text-sm text-slate-200" data-testid="trash-restored">
          {t('dashboards.trash.restored', { title: restored.title })}{' '}
          {restored.id && <Link to={`/dashboards/${encodeURIComponent(restored.id)}`} className="rounded-sm text-primary-400 hover:underline">{t('dashboards.trash.open')}</Link>}
        </p>
      )}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-slate-700 bg-slate-800">
        <div className="relative min-h-0 flex-1 overflow-auto">
          <table className="w-full text-sm" data-testid="trash-table">
            <thead className="bg-slate-800 text-slate-400">
              <tr className="text-left">
                <th scope="col" className="px-4 py-3">{t('dashboards.list.colTitle')}</th>
                <th scope="col" className="px-4 py-3">{t('dashboards.list.colFolder')}</th>
                <th scope="col" className="px-4 py-3">{t('dashboards.list.colCluster')}</th>
                <th scope="col" className="px-4 py-3">{t('dashboards.trash.colDeleted')}</th>
                <th scope="col" className="px-4 py-3">{t('dashboards.trash.colKept')}</th>
                <th scope="col" className="px-4 py-3"><span className="sr-only">{t('dashboards.trash.colRestore')}</span></th>
              </tr>
            </thead>
            <tbody>
              {items.map((d) => (
                <tr key={d.id} className="border-t border-slate-700 text-slate-100" data-testid="trash-row">
                  <td className="px-4 py-3 font-medium">{d.title}</td>
                  <td className="px-4 py-3 text-slate-400">{d.folder || '-'}</td>
                  <td className="px-4 py-3 text-slate-400">{d.scope.cluster === '*' ? t('dashboards.list.anyCluster') : d.scope.cluster}</td>
                  <td className="px-4 py-3 text-slate-400" title={utcTitle(d.deleted_at)}>{formatTime(d.deleted_at)}</td>
                  <td className="px-4 py-3 text-slate-400" title={utcTitle(d.purge_at)}>{t('dashboards.trash.daysLeft', { count: daysLeft(d.purge_at, now) })}</td>
                  <td className="px-4 py-3 text-right">
                    <button type="button" className="btn-row" disabled={restore.isPending} onClick={() => restore.mutate(d.id)} data-testid="trash-restore">
                      {restore.isPending && restore.variables === d.id ? t('dashboards.trash.restoring') : t('dashboards.trash.restore')}
                    </button>
                  </td>
                </tr>
              ))}
              {!list.isLoading && items.length === 0 && (
                <TableEmptyRow colSpan={COLUMNS} resource="deleted dashboards" error={trashNotServed(list.error) ? undefined : list.error ?? undefined} onRetry={() => void list.refetch()}>
                  {list.error ? (trashNotServed(list.error) ? t('dashboards.trash.notServed') : undefined) : t('dashboards.trash.empty')}
                </TableEmptyRow>
              )}
              {list.isLoading && (
                <tr><td colSpan={COLUMNS} className="px-4 py-6 text-center text-notice-text-waiting">{t('dashboards.trash.loading')}</td></tr>
              )}
            </tbody>
          </table>
        </div>
        {list.data?.more && <p className="border-t border-hairline px-4 py-2 text-xs text-slate-400" data-testid="trash-more">{t('dashboards.trash.more', { rows: items.length.toLocaleString() })}</p>}
      </div>
    </div>
  )
}
