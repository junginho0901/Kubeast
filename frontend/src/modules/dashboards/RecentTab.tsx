import { useQuery } from '@tanstack/react-query'
import { Badge } from '@/components/ui/Badge'
import { LinkButton } from '@/components/ui/LinkButton'
import { Card } from '@/components/ui/Card'
import { Table, TableBody, TableHead, Th } from '@/components/ui/Table'
import { TableSkeletonRows } from '@/components/ui/Skeleton'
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
    <Card padding="none" className="flex min-h-0 flex-1 flex-col overflow-hidden" data-testid="dashboards-recent-tab">
      <div className="min-h-0 flex-1 overflow-auto">
        <Table data-testid="dashboards-recent-table">
          <TableHead className="bg-bg-layer-default">
            <tr>
              <Th scope="col">{t('dashboards.list.colTitle')}</Th>
              <Th scope="col">{t('dashboards.list.colFolder')}</Th>
              <Th scope="col">{t('dashboards.list.colCluster')}</Th>
              <Th scope="col">{t('dashboards.stars.colOpened')}</Th>
            </tr>
          </TableHead>
          <TableBody divided={false}>
            {items.map((d) => (
              <tr key={d.id} className="border-t border-stroke-neutral-subtle text-fg-neutral" data-testid="dashboards-recent-row">
                <td className="px-4 py-3 font-medium">
                  <LinkButton to={`/dashboards/${encodeURIComponent(d.id)}`}>{d.title}</LinkButton>
                  {d.edit_access === 'owner' && <Badge className="ml-2" title={t('dashboards.viewOnly.hint')} data-testid="recent-row-view-only">{t('dashboards.viewOnly.mark')}</Badge>}
                </td>
                <td className="px-4 py-3 text-fg-neutral-muted">{d.folder || '-'}</td>
                <td className="px-4 py-3 text-fg-neutral-muted">{d.scope.cluster === '*' ? t('dashboards.list.anyCluster') : d.scope.cluster}</td>
                <td className="px-4 py-3 text-fg-neutral-muted" title={utcTitle(d.viewed_at)}>{formatTime(d.viewed_at)}</td>
              </tr>
            ))}
            {!recent.isLoading && items.length === 0 && (
              <TableEmptyRow colSpan={COLUMNS} resource="dashboards" searching={false} error={recent.error ?? undefined} onRetry={() => void recent.refetch()}>
                {recent.error ? undefined : t('dashboards.stars.none')}
              </TableEmptyRow>
            )}
            {recent.isLoading && (
              <TableSkeletonRows columns={COLUMNS} label={t('dashboards.list.loading')} />
            )}
          </TableBody>
        </Table>
        {recent.error ? <p className="px-4 py-2 text-xs text-fg-critical">{errorText(recent.error)}</p> : null}
        {recent.data?.teams_unread && <p className="border-t border-stroke-neutral-muted px-4 py-2 text-xs text-fg-critical" role="alert" data-testid="dashboards-teams-unread">{t('dashboards.list.teamsUnread')}</p>}
      </div>
    </Card>
  )
}
