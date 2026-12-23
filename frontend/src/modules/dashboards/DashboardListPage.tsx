import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { FileUp, LayoutGrid, Plus, RefreshCw, Search, Star, X } from 'lucide-react'

import { api } from '@/services/api'
import { useAIContext } from '@/hooks/useAIContext'
import { ListPager } from '@/components/ListPager'
import { RefreshFailure } from '@/components/RefreshFailure'
import { failureOf } from '@/hooks/useRefresh'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { AdaptiveTableFillerRows } from '@/components/AdaptiveTableFillerRows'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { pageOf } from '@/utils/listPages'
import { formatTime, utcTitle } from '@/utils/time'
import './strings'
import { readList } from './api'
import { changesSomewhere } from './access'
import { listLayer, listRefusedLayer } from './listLayer'
import { errorText } from './variableState'
import { libraryPanelsApi } from './libraryPanels'
import { tabOf, visibleTabs, type ListTabId } from './listTabs'
import LibraryPanelsTab from './LibraryPanelsTab'
import RecentTab from './RecentTab'
import { folderParts, folderPrefix, inFolder, readStarredIds, starsApi, starsFirst } from './stars'
import TemplatesTab from './TemplatesTab'
import PlaylistsTab from './PlaylistsTab'
import TrashTab from './TrashTab'
import { playlistsApi } from './playlists'
import { startsStarredOnly } from './nav/starredLines'
import { useShortcuts } from './useShortcuts'
import { useAIState } from '@/hooks/usePrometheusQuery'
import { getCurrentClusterID } from '@/services/clusterRef'
import { parsePermissions } from '@/utils/permissions'
import { useModulesOn } from '@/modules/useModulesOn'
import { startLinks, type StartLink } from './listEmptyStart'
import { Toggle } from './edit/controls'

function StartLinks({ links }: { links: StartLink[] }) {
  const { t } = useTranslation()
  return (
    <span className="flex flex-col items-center gap-3" data-testid="dashboards-start">
      <span className="text-slate-400">{t('dashboards.list.startHint')}</span>
      <span className="flex flex-wrap justify-center gap-2">
        {links.map((l) => <Link key={l.key} to={l.to} state={l.state} className="btn-row" data-testid={`dashboards-start-${l.key}`}>{t(l.label)}</Link>)}
      </span>
    </span>
  )
}

const COLUMNS = 7

// The body of each tab but the first, which is the list below. A later tab (recently deleted, playlists)
// adds its entry here and in listTabs.
const BODIES: Partial<Record<ListTabId, () => ReactElement>> = { library: LibraryPanelsTab, recent: RecentTab, templates: TemplatesTab, playlists: PlaylistsTab, trash: TrashTab }

// The dashboards the person may read (dashboards-service filters them: shared ones and their own, on clusters where
// they hold resource.dashboard.read), searched by title with Grafana's rules and narrowed by tags, as the service
// answers them: the newest change first, every page of it (readList), paged here by the list footer.
export default function DashboardListPage() {
  const { t } = useTranslation()
  const [search, setSearch] = useState('')
  const [tags, setTags] = useState<string[]>([])
  const [mine, setMine] = useState(false)
  const [folder, setFolder] = useState('')
  const [onlyStarred, setOnlyStarred] = useState(false)
  const [page, setPage] = useState(1)
  const q = useDeferredValue(search.trim())
  // import and create are offered to a person who may write dashboards on some cluster by a grant not limited to
  // namespaces; the service decides the rest
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, retry: false, staleTime: 30_000 })
  const mayWrite = useMemo(() => changesSomewhere(me.data), [me.data])
  // "only mine" narrows by the person's own id: an author's name is not shown to everyone who reads the list
  const who = useDeferredValue(mine ? (me.data?.id ?? '') : '')
  const list = useQuery({
    queryKey: ['dashboards', 'list', q, tags, ...(who ? [who] : [])],
    queryFn: ({ signal }) => readList({ q: q || undefined, tag: tags, author: who || undefined }, signal),
    retry: false,
    staleTime: 15_000,
  })
  // the person's stars and last opens: read where the service serves them (404 where it does not, which shows none of the marks)
  const queryClient = useQueryClient()
  const stars = useQuery({ queryKey: ['dashboards', 'starred'], queryFn: ({ signal }) => readStarredIds(signal), retry: false, staleTime: 15_000 })
  const recent = useQuery({ queryKey: ['dashboards', 'recent'], queryFn: ({ signal }) => starsApi.recent(signal), retry: false, staleTime: 15_000 })
  const starred = stars.data
  const toggleStar = useMutation({
    mutationFn: ({ id, on }: { id: string; on: boolean }) => (on ? starsApi.star(id) : starsApi.unstar(id)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['dashboards', 'starred'] }),
  })
  const items = useMemo(() => {
    const read = list.data?.items ?? []
    const inside = folder ? read.filter((d) => inFolder(d.folder, folder)) : read
    if (!starred) return inside
    return starsFirst(onlyStarred ? inside.filter((d) => starred.has(d.id)) : inside, starred)
  }, [list.data, folder, onlyStarred, starred])
  const { containerRef, bodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({ recalculationKey: `${list.isLoading}:${items.length}` })
  const shown = pageOf(items, page, rowsPerPage)
  const status = (list.error as { response?: { status?: number } } | null)?.response?.status
  // a read that failed tells no count, also while the rows read before stay on screen
  useAIContext(
    status === 403 || status === 404
      ? listRefusedLayer(status === 403 ? 'refused' : 'not_served', q, tags, errorText(list.error))
      : list.data
      ? listLayer({ q, tags, total: items.length, more: list.data.more, page: shown.page, pages: shown.pages, rows: shown.rows, refreshError: list.error ?? undefined })
      : null,
    [list.data, list.error, list.errorUpdatedAt, status, q, tags, shown.page, shown.pages, shown.rows],
  )
  // the tabs: library panels show while there is one to read or the person may make one
  const [params, setParams] = useSearchParams()
  // the sidebar's "All starred" opens this list with ?starred=1: the filter is set when the address asks for it
  const asksStarred = startsStarredOnly(`?${params.toString()}`)
  useEffect(() => {
    if (asksStarred) { setOnlyStarred(true); setPage(1) }
  }, [asksStarred])
  const library = useQuery({
    queryKey: ['dashboards', 'library', 'list', ''],
    queryFn: ({ signal }) => libraryPanelsApi.list({}, signal),
    retry: false,
    staleTime: 15_000,
  })
  const playlists = useQuery({
    queryKey: ['dashboards', 'playlists', 'list', ''],
    queryFn: ({ signal }) => playlistsApi.list({}, signal),
    retry: false,
    staleTime: 15_000,
  })
  const tabCtx = { libraryCount: library.data ? library.data.items.length : null, playlistCount: playlists.data ? playlists.data.items.length : null, mayWrite, recentCount: recent.data ? recent.data.items.length : null }
  const tabs = visibleTabs(tabCtx)
  const tab = tabOf(`?${params.toString()}`, tabCtx)
  const chooseTab = (id: ListTabId) => {
    const next = new URLSearchParams(params)
    if (id === 'dashboards') next.delete('tab')
    else next.set('tab', id)
    setParams(next)
  }
  const Body = BODIES[tab]
  const aiState = useAIState()
  const matrix = useMemo(() => parsePermissions(me.data?.permissions_matrix), [me.data])
  const modulesOn = useModulesOn()
  const startLinksShown = startLinks({
    mayWrite,
    filtered: !!q || tags.length > 0 || !!who || !!folder || onlyStarred,
    offer: { ai: aiState, modulesOn: modulesOn.names, matrix, me: me.data, cluster: getCurrentClusterID() },
  })
  // an address can name a tab past the strip's edge: the strip, not the page, is scrolled to it
  const tabStrip = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const strip = tabStrip.current
    const chosen = strip?.querySelector('[aria-selected="true"]')
    if (!strip || !chosen) return
    const a = chosen.getBoundingClientRect(), b = strip.getBoundingClientRect()
    if (a.right > b.right) strip.scrollLeft += a.right - b.right
    else if (a.left < b.left) strip.scrollLeft -= b.left - a.left
  }, [tab, tabs.length])
  const searchBox = useRef<HTMLInputElement>(null)
  const navigate = useNavigate()
  useShortcuts('list', { search: () => searchBox.current?.focus(), goExplore: () => navigate('/explore'), ...(mayWrite ? { create: () => navigate('/dashboards/new') } : {}) })
  const toggleTag = (tag: string) => {
    setTags((before) => (before.includes(tag) ? before.filter((x) => x !== tag) : [...before, tag]))
    setPage(1)
  }

  return (
    <div className="mx-auto flex h-[calc(100vh-4rem-var(--app-bar-h,0px))] max-w-[1400px] flex-col gap-4 p-6" data-testid="dashboards-list-page">
      <div className="page-head items-center">
        <div>
          <h1 className="flex items-center gap-3 text-3xl font-medium text-ink">
            <LayoutGrid aria-hidden className="h-7 w-7 text-slate-400" />
            {t('nav.dashboards')}
          </h1>
          <p className="mt-1 text-sm text-slate-400">{t('dashboards.list.subtitle')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {mayWrite && (
            <>
              <Link to="/dashboards/import" className="btn btn-primary flex items-center gap-2" data-testid="dashboards-import">
                <FileUp aria-hidden className="h-4 w-4" />
                {t('dashboards.list.import')}
              </Link>
              <Link to="/dashboards/new" className="btn btn-primary flex items-center gap-2" data-testid="dashboards-new">
                <Plus aria-hidden className="h-4 w-4" />
                {t('dashboards.list.new')}
              </Link>
            </>
          )}
          <button type="button" onClick={() => void list.refetch()} disabled={list.isFetching} className="btn btn-primary flex items-center gap-2 disabled:opacity-50" data-testid="dashboards-refresh">
            <RefreshCw aria-hidden className={`h-4 w-4 ${list.isFetching ? 'animate-spin motion-reduce:animate-none' : ''}`} />
            {t('dashboards.view.refresh')}
          </button>
        </div>
      </div>

      {tabs.length > 1 && (
        <div className="shrink-0 border-b border-slate-700">
          <div ref={tabStrip} role="tablist" aria-label={t('dashboards.tabs.label')} className="-mb-px flex gap-1 overflow-x-auto" data-testid="dashboards-tabs">
            {tabs.map((x) => (
              <button
                key={x.id}
                type="button"
                role="tab"
                aria-selected={tab === x.id}
                onClick={() => chooseTab(x.id)}
                className="shrink-0 whitespace-nowrap border-b-2 border-transparent px-4 py-2 text-sm text-slate-400 hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary-400 aria-selected:border-primary-400 aria-selected:text-ink"
                data-testid={x.testId}
              >
                {t(x.label)}
              </button>
            ))}
          </div>
        </div>
      )}

      {Body ? <Body /> : (<>
      <div className="flex shrink-0 flex-wrap items-center gap-3">
        <div className="relative min-w-64 flex-1">
          <Search aria-hidden className="absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400" />
          <input
            ref={searchBox}
            type="search"
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1) }}
            placeholder={t('dashboards.list.search')}
            aria-label={t('dashboards.list.search')}
            className="h-10 w-full rounded-lg border border-control bg-slate-700 pl-10 pr-4 text-sm text-ink placeholder-slate-400 focus:outline-hidden focus:ring-2 focus:ring-primary-500"
            data-testid="dashboards-search"
          />
        </div>
        {me.data?.id && (
          <Toggle on={mine} onChange={(on) => { setMine(on); setPage(1) }} testId="dashboards-author">{t('dashboards.stars.author')}</Toggle>
        )}
        {starred && (
          <Toggle on={onlyStarred} onChange={(on) => { setOnlyStarred(on); setPage(1) }} testId="dashboards-starred-only">{t('dashboards.stars.starredOnly')}</Toggle>
        )}
        {folder && (
          <button type="button" onClick={() => { setFolder(''); setPage(1) }} className="btn-row min-h-6" aria-label={t('dashboards.stars.clearFolder', { folder })} data-testid="dashboards-folder-filter">
            {folder}
            <X aria-hidden className="h-3 w-3" />
          </button>
        )}
        {tags.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5" data-testid="dashboards-tag-filter">
            <span className="text-xs text-slate-400">{t('dashboards.list.tags')}</span>
            {tags.map((tag) => (
              <button key={tag} type="button" onClick={() => toggleTag(tag)} className="btn-row min-h-6" aria-label={t('dashboards.list.removeTag', { tag })}>
                {tag}
                <X aria-hidden className="h-3 w-3" />
              </button>
            ))}
          </div>
        )}
      </div>

      {list.data && list.error && status !== 403 && status !== 404 && <RefreshFailure failure={failureOf(list.error, list.errorUpdatedAt)} />}
      {status === 403 || status === 404 ? (
        <p className="text-sm text-notice-text-failed" data-testid="dashboards-refused">
          {status === 403 ? t('dashboards.error.refused', { reason: errorText(list.error) }) : t('dashboards.error.notServed', { reason: errorText(list.error) })}
        </p>
      ) : (
        <div ref={containerRef} className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-slate-700 bg-slate-800">
          <div ref={bodyRef} className="relative min-h-0 flex-1 overflow-x-auto">
            <table className="w-full text-sm" data-testid="dashboards-table">
              <thead ref={theadRef} className="bg-slate-800 text-slate-400">
                <tr className="text-left">
                  <th scope="col" className="w-10 px-4 py-3"><span className="sr-only">{t('dashboards.stars.colStar')}</span></th>
                  <th scope="col" className="px-4 py-3">{t('dashboards.list.colTitle')}</th>
                  <th scope="col" className="px-4 py-3">{t('dashboards.list.colFolder')}</th>
                  <th scope="col" className="px-4 py-3">{t('dashboards.list.colTags')}</th>
                  <th scope="col" className="px-4 py-3">{t('dashboards.list.colCluster')}</th>
                  <th scope="col" className="px-4 py-3">{t('dashboards.list.colVisibility')}</th>
                  <th scope="col" className="px-4 py-3">{t('dashboards.list.colUpdated')}</th>
                </tr>
              </thead>
              <tbody>
                {shown.rows.map((d, i) => (
                  <tr key={d.id} ref={i === 0 ? firstRowRef : undefined} className="border-t border-slate-700 text-slate-100" data-testid="dashboards-row">
                    <td className="px-4 py-3">
                      {starred && (
                        <button
                          type="button"
                          onClick={() => toggleStar.mutate({ id: d.id, on: !starred.has(d.id) })}
                          disabled={toggleStar.isPending}
                          aria-pressed={starred.has(d.id)}
                          aria-label={t(starred.has(d.id) ? 'dashboards.stars.unstar' : 'dashboards.stars.star', { title: d.title })}
                          className="rounded-sm text-slate-400 hover:text-ink focus-visible:outline-2 focus-visible:outline-primary-400 aria-pressed:text-primary-400 disabled:opacity-50"
                          data-testid="dashboards-star"
                        >
                          <Star aria-hidden className={`h-4 w-4 ${starred.has(d.id) ? 'fill-current' : ''}`} />
                        </button>
                      )}
                    </td>
                    <td className="px-4 py-3 font-medium">
                      <Link to={`/dashboards/${encodeURIComponent(d.id)}`} className="rounded-sm text-primary-400 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400">{d.title}</Link>
                      {d.expires_at && <span className="ml-2 rounded-sm bg-slate-700/60 px-1.5 py-0.5 text-xs font-normal text-slate-400" title={utcTitle(d.expires_at)} data-testid="dashboards-row-temporary">{t('dashboards.temporary.tag')} · {t('dashboards.temporary.ends', { time: formatTime(d.expires_at) })}</span>}
                    </td>
                    <td className="px-4 py-3 text-slate-400">
                      {folderParts(d.folder).length === 0 ? '-' : (
                        <span className="flex flex-wrap items-center gap-x-1" data-testid="dashboards-folder-path">
                          {folderParts(d.folder).map((name, i) => (
                            <span key={i} className="flex items-center gap-x-1">
                              {i > 0 && <span aria-hidden>/</span>}
                              <button type="button" onClick={() => { setFolder(folderPrefix(d.folder, i + 1)); setPage(1) }} className="rounded-sm hover:text-ink hover:underline focus-visible:outline-2 focus-visible:outline-primary-400">{name}</button>
                            </span>
                          ))}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {d.tags.length === 0 ? '-' : (
                        <span className="flex flex-wrap gap-1">
                          {d.tags.map((tag) => (
                            <button
                              key={tag}
                              type="button"
                              onClick={() => toggleTag(tag)}
                              aria-pressed={tags.includes(tag)}
                              className="min-h-6 rounded-sm bg-slate-700/60 px-1.5 text-xs text-slate-400 hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-primary-400 aria-pressed:text-ink"
                            >
                              {tag}
                            </button>
                          ))}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-slate-400">{d.scope.cluster === '*' ? t('dashboards.list.anyCluster') : d.scope.cluster}</td>
                    <td className="px-4 py-3 text-slate-400">{d.visibility === 'shared' ? t('dashboards.list.shared') : t('dashboards.list.private')}</td>
                    <td className="px-4 py-3 text-slate-400" title={utcTitle(d.updated_at)}>{formatTime(d.updated_at)}</td>
                  </tr>
                ))}
                {!list.isLoading && items.length === 0 && (
                  <TableEmptyRow colSpan={COLUMNS} resource="dashboards" searching={!!q || tags.length > 0 || !!who || !!folder || onlyStarred} error={list.error ?? undefined} onRetry={() => void list.refetch()}>
                    {list.error ? undefined : !q && tags.length === 0 && !who && !folder && !onlyStarred ? (startLinksShown.length > 0 ? <StartLinks links={startLinksShown} /> : t('common.none', 'None')) : undefined}
                  </TableEmptyRow>
                )}
                {list.isLoading && (
                  <tr><td colSpan={COLUMNS} className="px-4 py-6 text-center text-notice-text-waiting">{t('dashboards.list.loading')}</td></tr>
                )}
              </tbody>
              <AdaptiveTableFillerRows count={rowsPerPage - shown.rows.length} columnCount={COLUMNS} />
            </table>
          </div>
          {list.data?.more && <p className="border-t border-hairline px-4 py-2 text-xs text-slate-400" data-testid="dashboards-more">{t('dashboards.list.more', { rows: items.length.toLocaleString() })}</p>}
          <ListPager columnsId="dashboards/list" currentPage={shown.page} totalPages={shown.pages} total={items.length} counted={!list.isLoading} rowsPerPage={rowsPerPage} onPageChange={setPage} testId="dashboards-pager" />
        </div>
      )}
      </>)}
    </div>
  )
}
