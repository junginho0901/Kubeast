import { Fragment, useDeferredValue, useState } from 'react'
import { ActionButton } from '@/components/ui/ActionButton'
import { LinkButton } from '@/components/ui/LinkButton'
import { Card } from '@/components/ui/Card'
import { SearchInput } from '@/components/ui/SearchInput'
import { Table, TableBody, TableHead, Th } from '@/components/ui/Table'
import { TableSkeletonRows } from '@/components/ui/Skeleton'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { ListPager } from '@/components/ui/TablePagination'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { pageOf } from '@/utils/listPages'
import { formatTime, utcTitle } from '@/utils/time'
import { api } from '@/services/api'
import './strings'
import type { EditAccess } from './access'
import LibraryAccess from './LibraryAccess'
import LibraryTransfer from './LibraryTransfer'
import { libraryPanelsApi, type LibraryPanelRow } from './libraryPanels'
import { errorText } from './variableState'
import { refusedViewOnlyBy } from './writes'

const COLUMNS = 9
const ROWS = 20

// The library panels the person may read, searched by name: the kind, the folder, the cluster, how many dashboards use
// each, and the dashboards themselves under "Where used" (the service lists those the person may read and counts the
// others as hidden). A library panel is changed in the editor of a dashboard that uses it; here only "Others can" is set.
export default function LibraryPanelsTab() {
  const { t } = useTranslation()
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [open, setOpen] = useState<string | null>(null)
  const q = useDeferredValue(search.trim())
  const list = useQuery({
    queryKey: ['dashboards', 'library', 'list', q],
    queryFn: ({ signal }) => libraryPanelsApi.list({ q: q || undefined }, signal),
    retry: false,
    staleTime: 15_000,
  })
  const items = list.data?.items ?? []
  const shown = pageOf(items, page, ROWS)
  const uses = useQuery({
    queryKey: ['dashboards', 'library', 'uses', open],
    queryFn: () => libraryPanelsApi.uses(open as string),
    enabled: open !== null,
    retry: false,
    staleTime: 15_000,
  })
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, retry: false, staleTime: 30_000 })
  const queryClient = useQueryClient()
  const [busy, setBusy] = useState('')
  const [failure, setFailure] = useState('')
  // a save of what the library panel holds now, with "Others can" alone changed
  const setAccess = async (row: LibraryPanelRow, access: EditAccess) => {
    setBusy(row.id)
    setFailure('')
    try {
      const now = await libraryPanelsApi.get(row.id)
      await libraryPanelsApi.update(row.id, { name: now.name, folder: now.folder, uid: now.uid, cluster: now.cluster, visibility: now.visibility,
        panel: now.panel, version: now.version, edit_access: access })
      await queryClient.invalidateQueries({ queryKey: ['dashboards', 'library'] })
    } catch (err) {
      const viewOnly = refusedViewOnlyBy(err)
      // another save came in between: the list is read again, so that the choice is made on what it holds now
      const moved = (err as { response?: { status?: number } })?.response?.status === 409
      if (viewOnly || moved) void queryClient.invalidateQueries({ queryKey: ['dashboards', 'library'] })
      setFailure(t('dashboards.library.failed', { reason: viewOnly ? t('dashboards.viewOnly.libraryAsk') : moved ? t('dashboards.viewOnly.libraryMoved') : errorText(err) }))
    } finally {
      setBusy('')
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3" data-testid="library-panels-tab">
      <SearchInput
          size="small"
          value={search}
          onValueChange={(v) => { setSearch(v); setPage(1) }}
          placeholder={t('dashboards.libraryList.search')}
          aria-label={t('dashboards.libraryList.search')}
          className="min-w-64 shrink-0"
          data-testid="library-panels-search"
        />
      {failure && <p role="alert" className="text-xs text-fg-critical" data-testid="library-panels-error">{failure}</p>}
      <Card padding="none" className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="relative min-h-0 flex-1 overflow-auto">
          <Table data-testid="library-panels-table">
            <TableHead className="bg-bg-layer-default">
              <tr>
                <Th scope="col">{t('dashboards.libraryList.colName')}</Th>
                <Th scope="col">{t('dashboards.libraryList.colKind')}</Th>
                <Th scope="col">{t('dashboards.list.colFolder')}</Th>
                <Th scope="col">{t('dashboards.list.colCluster')}</Th>
                <Th scope="col">{t('dashboards.list.colVisibility')}</Th>
                <Th scope="col">{t('dashboards.viewOnly.others')}</Th>
                <Th scope="col">{t('dashboards.libraryList.colUses')}</Th>
                <Th scope="col">{t('dashboards.list.colUpdated')}</Th>
                <Th scope="col"><span className="sr-only">{t('dashboards.libraryList.colOpen')}</span></Th>
              </tr>
            </TableHead>
            <TableBody divided={false}>
              {shown.rows.map((p) => (
                <Fragment key={p.id}>
                  <tr className="border-t border-stroke-neutral-subtle text-fg-neutral" data-testid="library-panels-row">
                    <td className="px-4 py-3 font-medium">{p.name}</td>
                    <td className="px-4 py-3 text-fg-neutral-muted">{p.kind}</td>
                    <td className="px-4 py-3 text-fg-neutral-muted">{p.folder || '-'}</td>
                    <td className="px-4 py-3 text-fg-neutral-muted">{p.cluster === '*' ? t('dashboards.list.anyCluster') : p.cluster}</td>
                    <td className="px-4 py-3 text-fg-neutral-muted">{p.visibility === 'shared' ? t('dashboards.list.shared') : t('dashboards.list.private')}</td>
                    <td className="px-4 py-3 text-fg-neutral-muted"><LibraryAccess me={me.data} row={p} busy={busy !== ''} onSet={(access) => void setAccess(p, access)} /></td>
                    <td className="px-4 py-3 text-fg-neutral-muted" data-testid="library-panels-uses">{p.uses}</td>
                    <td className="px-4 py-3 text-fg-neutral-muted" title={utcTitle(p.updated_at)}>{formatTime(p.updated_at)}</td>
                    <td className="px-4 py-3 text-right">
                      <ActionButton size="xsmall" aria-expanded={open === p.id} onClick={() => setOpen(open === p.id ? null : p.id)} data-testid="library-panels-open">
                        {open === p.id ? t('dashboards.libraryList.hide') : t('dashboards.libraryList.whereUsed')}
                      </ActionButton>
                      <LibraryTransfer kind="library-panels" row={p} />
                    </td>
                  </tr>
                  {open === p.id && (
                    <tr className="border-t border-stroke-neutral-subtle bg-bg-layer-basement/40" data-testid="library-panels-usage">
                      <td colSpan={COLUMNS} className="px-4 py-3 text-fg-neutral-muted">
                        {uses.isLoading ? t('dashboards.libraryList.usesLoading') : uses.error ? t('dashboards.libraryList.usesFailed', { reason: errorText(uses.error) }) : (
                          <>
                            {uses.data?.items.length === 0 && <p className="text-fg-neutral-muted">{t('dashboards.libraryList.noUses')}</p>}
                            <ul className="flex flex-col gap-1">
                              {uses.data?.items.map((u) => (
                                <li key={`${u.dashboard_id}/${u.panel}`}>
                                  <LinkButton to={`/dashboards/${encodeURIComponent(u.dashboard_id)}`}>{u.title}</LinkButton>
                                  {u.folder ? <span className="text-fg-neutral-muted"> · {u.folder}</span> : null}
                                </li>
                              ))}
                            </ul>
                            {(uses.data?.hidden ?? 0) > 0 && <p className="mt-1 text-xs text-fg-neutral-muted">{t('dashboards.libraryList.hidden', { count: uses.data?.hidden })}</p>}
                          </>
                        )}
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
              {!list.isLoading && items.length === 0 && (
                <TableEmptyRow colSpan={COLUMNS} resource="library panels" searching={!!q} error={list.error ?? undefined} onRetry={() => void list.refetch()}>
                  {list.error ? undefined : !q ? t('common.none', 'None') : undefined}
                </TableEmptyRow>
              )}
              {list.isLoading && (
                <TableSkeletonRows columns={COLUMNS} label={t('dashboards.libraryList.loading')} />
              )}
            </TableBody>
          </Table>
        </div>
        {list.data?.more && <p className="border-t border-stroke-neutral-muted px-4 py-2 text-xs text-fg-neutral-muted" data-testid="library-panels-more">{t('dashboards.libraryList.more', { rows: items.length.toLocaleString() })}</p>}
        <ListPager currentPage={shown.page} totalPages={shown.pages} total={items.length} counted={!list.isLoading} rowsPerPage={ROWS} showPageSize={false} endsPage onPageChange={setPage} testId="library-panels-pager" />
      </Card>
    </div>
  )
}
