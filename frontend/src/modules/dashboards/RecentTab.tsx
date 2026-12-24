import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { TableEmptyRow } from '@/components/TableEmptyRow'
import { formatTime, utcTitle } from '@/utils/time'
import './strings'
import { starsApi } from './stars'
import { errorText } from './variableState'

const COLUMNS = 4

// The dashboards the person opened last (the newest 20), as the service answers them: those they may still read.
export default function RecentTab() {
  const { t } = useTranslation()
  const recent = useQuery({ queryKey: ['dashboards', 'recent'], queryFn: ({ signal }) => starsApi.recent(signal), retry: false, staleTime: 15_000 })
  const items = recent.data?.items ?? []
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-slate-700 bg-slate-800" data-testid="dashboards-recent-tab">
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full text-sm" data-testid="dashboards-recent-table">
          <thead className="bg-slate-800 text-slate-400">
            <tr className="text-left">
              <th scope="col" className="px-4 py-3">{t('dashboards.list.colTitle')}</th>
              <th scope="col" className="px-4 py-3">{t('dashboards.list.colFolder')}</th>
              <th scope="col" className="px-4 py-3">{t('dashboards.list.colCluster')}</th>
              <th scope="col" className="px-4 py-3">{t('dashboards.stars.colOpened')}</th>
            </tr>
          </thead>
          <tbody>
            {items.map((d) => (
              <tr key={d.id} className="border-t border-slate-700 text-slate-100" data-testid="dashboards-recent-row">
                <td className="px-4 py-3 font-medium">
                  <Link to={`/dashboards/${encodeURIComponent(d.id)}`} className="rounded-sm text-primary-400 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400">{d.title}</Link>
                </td>
                <td className="px-4 py-3 text-slate-400">{d.folder || '-'}</td>
                <td className="px-4 py-3 text-slate-400">{d.scope.cluster === '*' ? t('dashboards.list.anyCluster') : d.scope.cluster}</td>
                <td className="px-4 py-3 text-slate-400" title={utcTitle(d.viewed_at)}>{formatTime(d.viewed_at)}</td>
              </tr>
            ))}
            {!recent.isLoading && items.length === 0 && (
              <TableEmptyRow colSpan={COLUMNS} resource="dashboards" searching={false} error={recent.error ?? undefined} onRetry={() => void recent.refetch()}>
                {recent.error ? undefined : t('dashboards.stars.none')}
              </TableEmptyRow>
            )}
            {recent.isLoading && (
              <tr><td colSpan={COLUMNS} className="px-4 py-6 text-center text-notice-text-waiting">{t('dashboards.list.loading')}</td></tr>
            )}
          </tbody>
        </table>
        {recent.error ? <p className="px-4 py-2 text-xs text-notice-text-failed">{errorText(recent.error)}</p> : null}
      </div>
    </div>
  )
}
