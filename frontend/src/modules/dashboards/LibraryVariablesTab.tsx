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
import { useConfirm } from '@/services/confirm'
import './strings'
import { changesDashboard, type EditAccess } from './access'
import LibraryAccess from './LibraryAccess'
import LibraryTransfer from './LibraryTransfer'
import { inUseCount } from './libraryPanels'
import { definitionOf, libraryVariablesApi, type LibraryVariableRow } from './libraryVariables'
import { errorText } from './variableState'
import { refusedViewOnlyBy } from './writes'

const COLUMNS = 9
const ROWS = 20

// The library variables the person may read, searched by name: as LibraryPanelsTab. A library variable is changed in
// the variables of a dashboard that uses it, not here; it is deleted here, which the service refuses while it is used.
export default function LibraryVariablesTab() {
  const { t } = useTranslation()
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [open, setOpen] = useState<string | null>(null)
  const q = useDeferredValue(search.trim())
  const list = useQuery({
    queryKey: ['dashboards', 'library-variables', 'list', q],
    queryFn: ({ signal }) => libraryVariablesApi.list({ q: q || undefined }, signal),
    retry: false,
    staleTime: 15_000,
  })
  const items = list.data?.items ?? []
  const shown = pageOf(items, page, ROWS)
  const uses = useQuery({
    queryKey: ['dashboards', 'library-variables', 'uses', open],
    queryFn: () => libraryVariablesApi.uses(open as string),
    enabled: open !== null,
    retry: false,
    staleTime: 15_000,
  })
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, retry: false, staleTime: 30_000 })
  const confirm = useConfirm()
  const queryClient = useQueryClient()
  const [busy, setBusy] = useState('')
  const [failure, setFailure] = useState('')
  const remove = async (row: LibraryVariableRow) => {
    if (!(await confirm({ title: t('dashboards.libraryVariables.deleteTitle'), message: t('dashboards.libraryVariables.deleteMessage', { name: row.name }), confirmLabel: t('dashboards.library.deleteConfirm'), danger: true }))) return
    setBusy(row.id)
    setFailure('')
    try {
      await libraryVariablesApi.remove(row.id)
      await queryClient.invalidateQueries({ queryKey: ['dashboards', 'library-variables'] })
    } catch (err) {
      const n = inUseCount(err)
      setFailure(n !== null ? t('dashboards.libraryVariables.inUse', { name: row.name, count: n }) : t('dashboards.library.failed', { reason: refusal(err, 'libraryDelete') }))
    } finally {
      setBusy('')
    }
  }
  // "view only" turned on since the list was read: said in the console's words, and the list is read again
  const refusal = (err: unknown, said: 'libraryAsk' | 'libraryDelete') => {
    const viewOnly = refusedViewOnlyBy(err)
    const moved = (err as { response?: { status?: number } })?.response?.status === 409
    if (!viewOnly && !moved) return errorText(err)
    reread()
    return t(`dashboards.viewOnly.${viewOnly ? said : 'libraryMoved'}`)
  }
  // the list, and the one definition the panel editor and the variable editor hold
  const reread = () => {
    void queryClient.invalidateQueries({ queryKey: ['dashboards', 'library-variables'] })
    void queryClient.invalidateQueries({ queryKey: ['dashboards', 'library-variable'] })
  }
  // a save of what the library variable holds now, with "Others can" alone changed
  const setAccess = async (row: LibraryVariableRow, access: EditAccess) => {
    setBusy(row.id)
    setFailure('')
    try {
      const now = await libraryVariablesApi.get(row.id)
      await libraryVariablesApi.update(row.id, { name: now.name, folder: now.folder, uid: now.uid, cluster: now.cluster, visibility: now.visibility,
        variable: definitionOf(now.variable), version: now.version, edit_access: access })
      reread()
    } catch (err) {
      setFailure(t('dashboards.library.failed', { reason: refusal(err, 'libraryAsk') }))
    } finally {
      setBusy('')
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3" data-testid="library-variables-tab">
      <SearchInput
          size="small"
          value={search}
          onValueChange={(v) => { setSearch(v); setPage(1) }}
          placeholder={t('dashboards.libraryVariables.search')}
          aria-label={t('dashboards.libraryVariables.search')}
          className="min-w-64 shrink-0"
          data-testid="library-variables-search"
        />
      {failure && <p role="alert" className="text-xs text-fg-critical" data-testid="library-variables-error">{failure}</p>}
      <Card padding="none" className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="relative min-h-0 flex-1 overflow-auto">
          <Table data-testid="library-variables-table">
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
                  <tr className="border-t border-stroke-neutral-subtle text-fg-neutral" data-testid="library-variables-row">
                    <td className="px-4 py-3 font-medium">{p.name}</td>
                    <td className="px-4 py-3 text-fg-neutral-muted">{p.kind}</td>
                    <td className="px-4 py-3 text-fg-neutral-muted">{p.folder || '-'}</td>
                    <td className="px-4 py-3 text-fg-neutral-muted">{p.cluster === '*' ? t('dashboards.list.anyCluster') : p.cluster}</td>
                    <td className="px-4 py-3 text-fg-neutral-muted">{p.visibility === 'shared' ? t('dashboards.list.shared') : t('dashboards.list.private')}</td>
                    <td className="px-4 py-3 text-fg-neutral-muted"><LibraryAccess me={me.data} row={p} busy={busy !== ''} onSet={(access) => void setAccess(p, access)} /></td>
                    <td className="px-4 py-3 text-fg-neutral-muted" data-testid="library-variables-uses">{p.uses}</td>
                    <td className="px-4 py-3 text-fg-neutral-muted" title={utcTitle(p.updated_at)}>{formatTime(p.updated_at)}</td>
                    <td className="px-4 py-3 text-right">
                      <ActionButton size="xsmall" aria-expanded={open === p.id} onClick={() => setOpen(open === p.id ? null : p.id)} data-testid="library-variables-open">
                        {open === p.id ? t('dashboards.libraryList.hide') : t('dashboards.libraryList.whereUsed')}
                      </ActionButton>
                      <LibraryTransfer kind="library-variables" row={p} />
                      {changesDashboard(me.data, p, p.cluster) && (
                        <ActionButton size="xsmall" variant="criticalWeak" className="ml-2" onClick={() => void remove(p)} loading={busy === p.id} disabled={busy !== ''} data-testid="library-variables-delete">{t('dashboards.library.delete')}</ActionButton>
                      )}
                    </td>
                  </tr>
                  {open === p.id && (
                    <tr className="border-t border-stroke-neutral-subtle bg-bg-layer-basement/40" data-testid="library-variables-usage">
                      <td colSpan={COLUMNS} className="px-4 py-3 text-fg-neutral-muted">
                        {uses.isLoading ? t('dashboards.libraryVariables.usesLoading') : uses.error ? t('dashboards.libraryVariables.usesFailed', { reason: errorText(uses.error) }) : (
                          <>
                            {uses.data?.items.length === 0 && <p className="text-fg-neutral-muted">{t('dashboards.libraryVariables.noUses')}</p>}
                            <ul className="flex flex-col gap-1">
                              {uses.data?.items.map((u) => (
                                <li key={`${u.dashboard_id}/${u.variable}`}>
                                  <LinkButton to={`/dashboards/${encodeURIComponent(u.dashboard_id)}`}>{u.title}</LinkButton>
                                  {u.folder ? <span className="text-fg-neutral-muted"> · {u.folder}</span> : null}
                                </li>
                              ))}
                            </ul>
                            {(uses.data?.hidden ?? 0) > 0 && <p className="mt-1 text-xs text-fg-neutral-muted">{t('dashboards.libraryVariables.hidden', { count: uses.data?.hidden })}</p>}
                          </>
                        )}
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
              {!list.isLoading && items.length === 0 && (
                <TableEmptyRow colSpan={COLUMNS} resource="library variables" searching={!!q} error={list.error ?? undefined} onRetry={() => void list.refetch()}>
                  {list.error ? undefined : !q ? t('common.none', 'None') : undefined}
                </TableEmptyRow>
              )}
              {list.isLoading && (
                <TableSkeletonRows columns={COLUMNS} label={t('dashboards.libraryVariables.loading')} />
              )}
            </TableBody>
          </Table>
        </div>
        {list.data?.more && <p className="border-t border-stroke-neutral-muted px-4 py-2 text-xs text-fg-neutral-muted" data-testid="library-variables-more">{t('dashboards.libraryVariables.listMore', { rows: items.length.toLocaleString() })}</p>}
        <ListPager currentPage={shown.page} totalPages={shown.pages} total={items.length} counted={!list.isLoading} rowsPerPage={ROWS} showPageSize={false} endsPage onPageChange={setPage} testId="library-variables-pager" />
      </Card>
    </div>
  )
}
