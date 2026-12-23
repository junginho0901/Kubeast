import { Fragment, useDeferredValue, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Search } from 'lucide-react'

import { ListPager } from '@/components/ListPager'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { pageOf } from '@/utils/listPages'
import { formatTime, utcTitle } from '@/utils/time'
import './strings'
import { libraryPanelsApi } from './libraryPanels'
import { errorText } from './variableState'

const COLUMNS = 8
const ROWS = 20

// The library panels the person may read, searched by name: the kind, the folder, the cluster, how many dashboards use
// each, and the dashboards themselves under "Where used" (the service lists those the person may read and counts the
// others as hidden). A library panel is changed in the editor of a dashboard that uses it, not here.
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

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3" data-testid="library-panels-tab">
      <div className="relative min-w-64 shrink-0">
        <Search aria-hidden className="absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400" />
        <input
          type="search"
          value={search}
          onChange={(e) => { setSearch(e.target.value); setPage(1) }}
          placeholder={t('dashboards.libraryList.search')}
          aria-label={t('dashboards.libraryList.search')}
          className="h-10 w-full rounded-lg border border-control bg-slate-700 pl-10 pr-4 text-sm text-ink placeholder-slate-400 focus:outline-hidden focus:ring-2 focus:ring-primary-500"
          data-testid="library-panels-search"
        />
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-slate-700 bg-slate-800">
        <div className="relative min-h-0 flex-1 overflow-auto">
          <table className="w-full text-sm" data-testid="library-panels-table">
            <thead className="bg-slate-800 text-slate-400">
              <tr className="text-left">
                <th scope="col" className="px-4 py-3">{t('dashboards.libraryList.colName')}</th>
                <th scope="col" className="px-4 py-3">{t('dashboards.libraryList.colKind')}</th>
                <th scope="col" className="px-4 py-3">{t('dashboards.list.colFolder')}</th>
                <th scope="col" className="px-4 py-3">{t('dashboards.list.colCluster')}</th>
                <th scope="col" className="px-4 py-3">{t('dashboards.list.colVisibility')}</th>
                <th scope="col" className="px-4 py-3">{t('dashboards.libraryList.colUses')}</th>
                <th scope="col" className="px-4 py-3">{t('dashboards.list.colUpdated')}</th>
                <th scope="col" className="px-4 py-3"><span className="sr-only">{t('dashboards.libraryList.colOpen')}</span></th>
              </tr>
            </thead>
            <tbody>
              {shown.rows.map((p) => (
                <Fragment key={p.id}>
                  <tr className="border-t border-slate-700 text-slate-100" data-testid="library-panels-row">
                    <td className="px-4 py-3 font-medium">{p.name}</td>
                    <td className="px-4 py-3 text-slate-400">{p.kind}</td>
                    <td className="px-4 py-3 text-slate-400">{p.folder || '-'}</td>
                    <td className="px-4 py-3 text-slate-400">{p.cluster === '*' ? t('dashboards.list.anyCluster') : p.cluster}</td>
                    <td className="px-4 py-3 text-slate-400">{p.visibility === 'shared' ? t('dashboards.list.shared') : t('dashboards.list.private')}</td>
                    <td className="px-4 py-3 text-slate-400" data-testid="library-panels-uses">{p.uses}</td>
                    <td className="px-4 py-3 text-slate-400" title={utcTitle(p.updated_at)}>{formatTime(p.updated_at)}</td>
                    <td className="px-4 py-3 text-right">
                      <button type="button" className="btn-row" aria-expanded={open === p.id} onClick={() => setOpen(open === p.id ? null : p.id)} data-testid="library-panels-open">
                        {open === p.id ? t('dashboards.libraryList.hide') : t('dashboards.libraryList.whereUsed')}
                      </button>
                    </td>
                  </tr>
                  {open === p.id && (
                    <tr className="border-t border-slate-700 bg-slate-900/40" data-testid="library-panels-usage">
                      <td colSpan={COLUMNS} className="px-4 py-3 text-slate-300">
                        {uses.isLoading ? t('dashboards.libraryList.usesLoading') : uses.error ? t('dashboards.libraryList.usesFailed', { reason: errorText(uses.error) }) : (
                          <>
                            {uses.data?.items.length === 0 && <p className="text-slate-400">{t('dashboards.libraryList.noUses')}</p>}
                            <ul className="flex flex-col gap-1">
                              {uses.data?.items.map((u) => (
                                <li key={`${u.dashboard_id}/${u.panel}`}>
                                  <Link to={`/dashboards/${encodeURIComponent(u.dashboard_id)}`} className="rounded-sm text-primary-400 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400">{u.title}</Link>
                                  {u.folder ? <span className="text-slate-400"> · {u.folder}</span> : null}
                                </li>
                              ))}
                            </ul>
                            {(uses.data?.hidden ?? 0) > 0 && <p className="mt-1 text-xs text-slate-400">{t('dashboards.libraryList.hidden', { count: uses.data?.hidden })}</p>}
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
                <tr><td colSpan={COLUMNS} className="px-4 py-6 text-center text-notice-text-waiting">{t('dashboards.libraryList.loading')}</td></tr>
              )}
            </tbody>
          </table>
        </div>
        {list.data?.more && <p className="border-t border-hairline px-4 py-2 text-xs text-slate-400" data-testid="library-panels-more">{t('dashboards.libraryList.more', { rows: items.length.toLocaleString() })}</p>}
        <ListPager currentPage={shown.page} totalPages={shown.pages} total={items.length} counted={!list.isLoading} rowsPerPage={ROWS} showPageSize={false} onPageChange={setPage} testId="library-panels-pager" />
      </div>
    </div>
  )
}
