import { useState } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { Card } from '@/components/ui/Card'
import { Checkbox } from '@/components/ui/Checkbox'
import { LinkButton } from '@/components/ui/LinkButton'
import { Table, TableBody, TableHead, Th } from '@/components/ui/Table'
import { ListPager } from '@/components/ui/TablePagination'
import { pageOf } from '@/utils/listPages'
import { formatTime, utcTitle } from '@/utils/time'
import './strings'
import { adminApi, type ManagedRow } from './adminApi'
import type { Person } from './folders'
import PersonSearch from './PersonSearch'
import TransferDialog from './TransferDialog'
import { errorText } from './variableState'
import { failureOf, reasonOf } from './writes'

const ROWS = 20

/**
 * The administrator's list: names, owners and places of every dashboard of the clusters they administer, no content.
 * Each read leaves an audit row, so it is read when the tab or a filter is pressed and never again by itself.
 */
export default function ManageTab() {
  const { t } = useTranslation()
  const [filtering, setFiltering] = useState(false)
  const [owner, setOwner] = useState<Person | null>(null)
  const [ownerDeleted, setOwnerDeleted] = useState(false)
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  const [moving, setMoving] = useState<ManagedRow[] | null>(null)
  const [opened, setOpened] = useState<Record<string, { until: string } | { failed: string }>>({})
  const [busy, setBusy] = useState('')
  const [page, setPage] = useState(1)
  // not under ['dashboards']: a change elsewhere must not read it again
  const list = useInfiniteQuery({
    queryKey: ['managed-dashboards', owner?.id ?? '', ownerDeleted],
    queryFn: ({ pageParam, signal }) => adminApi.managed({ owner: owner?.id, ownerDeleted, after: pageParam }, signal),
    initialPageParam: '',
    getNextPageParam: (last) => last.next,
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
  const items = list.data?.pages.flatMap((p) => p.items) ?? []
  // the pages of what was read so far: turning one reads nothing
  const shown = pageOf(items, page, ROWS)
  const chosen = items.filter((d) => picked.has(d.id))
  const pick = (id: string, on: boolean) => setPicked((before) => {
    const next = new Set(before)
    if (on) next.add(id)
    else next.delete(id)
    return next
  })
  const getAccess = async (id: string) => {
    setBusy(id)
    try {
      const { expires_at } = await adminApi.openAccess(id)
      setOpened((before) => ({ ...before, [id]: { until: expires_at } }))
    } catch (err) {
      const failed = failureOf(err).code === 'access_not_needed' ? t('dashboards.manage.seenAlready') : reasonOf(err)
      setOpened((before) => ({ ...before, [id]: { failed } }))
    }
    setBusy('')
  }
  const ownerName = (d: ManagedRow) => (d.owner_deleted ? t('dashboards.permissions.deletedUser') : d.owner_name || d.owner_user_id)
  const visibility = (d: ManagedRow) => t(d.visibility === 'team' ? 'dashboards.manage.team' : d.visibility === 'shared' ? 'dashboards.list.shared' : 'dashboards.list.private')
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3" data-testid="manage-tab">
      <p className="text-xs text-fg-neutral-muted">{t('dashboards.manage.about')}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Checkbox checked={ownerDeleted} onCheckedChange={(on) => { setOwnerDeleted(on); setPicked(new Set()); setPage(1) }} label={t('dashboards.manage.ownerDeleted')} data-testid="manage-owner-deleted" />
        <ActionButton size="small" aria-expanded={filtering} onClick={() => { setFiltering(!filtering); if (filtering) { setOwner(null); setPicked(new Set()); setPage(1) } }} data-testid="manage-by-owner">
          {owner ? t('dashboards.manage.byOwnerNamed', { name: owner.name || owner.email }) : t('dashboards.manage.byOwner')}
        </ActionButton>
        <ActionButton size="small" loading={list.isFetching} disabled={list.isFetching} onClick={() => void list.refetch()} data-testid="manage-refresh">{t('dashboards.manage.readAgain')}</ActionButton>
        <ActionButton size="small" disabled={chosen.length === 0} onClick={() => setMoving(chosen)} data-testid="manage-transfer-picked">{t('dashboards.manage.transferPicked', { count: chosen.length })}</ActionButton>
      </div>
      {filtering && <PersonSearch label={t('dashboards.manage.byOwner')} chosen={owner} onChoose={(p) => { if (p) { setOwner(p); setPicked(new Set()); setPage(1) } }} />}
      {list.isError && <p role="alert" className="text-xs text-fg-critical" data-testid="manage-unread">{t('dashboards.manage.unread', { reason: errorText(list.error) })}</p>}
      {list.isLoading && <p role="status" className="text-xs text-fg-neutral-muted">{t('dashboards.permissions.loading')}</p>}
      {list.data && items.length === 0 && <p role="status" className="text-xs text-fg-neutral-muted" data-testid="manage-none">{t('dashboards.manage.none')}</p>}
      {items.length > 0 && (
        <Card padding="none" className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="relative min-h-0 flex-1 overflow-auto">
          <Table data-testid="manage-table">
            <TableHead className="bg-bg-layer-default">
              <tr>
                <Th scope="col"><span className="sr-only">{t('dashboards.manage.select')}</span></Th>
                <Th scope="col">{t('dashboards.manage.colName')}</Th>
                <Th scope="col">{t('dashboards.permissions.owner')}</Th>
                <Th scope="col">{t('dashboards.edit.settings.folder')}</Th>
                <Th scope="col">{t('dashboards.list.colCluster')}</Th>
                <Th scope="col">{t('dashboards.list.colVisibility')}</Th>
                <Th scope="col">{t('dashboards.list.colUpdated')}</Th>
                <Th scope="col"><span className="sr-only">{t('dashboards.manage.colActions')}</span></Th>
              </tr>
            </TableHead>
            <TableBody divided={false}>
              {shown.rows.map((d) => {
                const access = opened[d.id]
                return (
                  <tr key={d.id} className="border-t border-stroke-neutral-subtle text-fg-neutral" data-testid="manage-row">
                    <td className="px-4 py-3"><Checkbox checked={picked.has(d.id)} onCheckedChange={(on) => pick(d.id, on)} aria-label={t('dashboards.manage.selectOf', { title: d.title })} data-testid={`manage-pick-${d.id}`} /></td>
                    <td className="px-4 py-3 font-medium">{d.title}</td>
                    <td className="px-4 py-3 text-fg-neutral-muted">{ownerName(d)}</td>
                    <td className="px-4 py-3 text-fg-neutral-muted">{d.folder || '-'}</td>
                    <td className="px-4 py-3 text-fg-neutral-muted">{d.cluster === '*' ? t('dashboards.list.anyCluster') : d.cluster}</td>
                    <td className="px-4 py-3 text-fg-neutral-muted">{visibility(d)}</td>
                    <td className="px-4 py-3 text-fg-neutral-muted" title={utcTitle(d.updated_at)}>{formatTime(d.updated_at)}</td>
                    <td className="px-4 py-3 text-right">
                      <div className="flex flex-wrap items-center justify-end gap-2">
                        {access && 'until' in access && (
                          <span role="status" className="text-xs">{t('dashboards.manage.openUntil', { until: formatTime(access.until) })} <LinkButton to={`/dashboards/${encodeURIComponent(d.id)}`}>{t('dashboards.manage.open')}</LinkButton></span>
                        )}
                        {access && 'failed' in access && <span role="alert" className="text-xs text-fg-critical" data-testid={`manage-access-failed-${d.id}`}>{access.failed}</span>}
                        {d.visibility !== 'shared' && <ActionButton size="xsmall" loading={busy === d.id} disabled={busy !== ''} onClick={() => void getAccess(d.id)} data-testid={`manage-access-${d.id}`}>{t('dashboards.manage.getAccess')}</ActionButton>}
                        <ActionButton size="xsmall" onClick={() => setMoving([d])} data-testid={`manage-transfer-${d.id}`}>{t('dashboards.transfer.open')}</ActionButton>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </TableBody>
          </Table>
          </div>
          <ListPager currentPage={shown.page} totalPages={shown.pages} total={items.length} rowsPerPage={ROWS} showPageSize={false} endsPage onPageChange={setPage} testId="manage-pager" />
        </Card>
      )}
      {list.hasNextPage && <ActionButton size="small" className="self-start" loading={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()} data-testid="manage-more">{t('dashboards.manage.more')}</ActionButton>}
      {moving && (
        <TransferDialog
          targets={moving}
          keeps={t('dashboards.transfer.keeps')}
          send={adminApi.transfer}
          onDone={() => { setPicked(new Set()); void list.refetch() }}
          onClose={() => setMoving(null)}
        />
      )}
    </div>
  )
}
