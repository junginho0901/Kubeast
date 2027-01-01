import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { ActionButton, LinkActionButton } from '@/components/ui/ActionButton'
import { IconButton } from '@/components/ui/IconButton'
import { LinkButton } from '@/components/ui/LinkButton'
import { Card } from '@/components/ui/Card'
import { Badge } from '@/components/ui/Badge'
import { SearchInput } from '@/components/ui/SearchInput'
import { Table, TableBody, TableHead, Th } from '@/components/ui/Table'
import { TableSkeletonRows } from '@/components/ui/Skeleton'
import PageShell from '@/components/ui/PageShell'
import { PageHead } from '@/components/ui/PageHead'
import { ResultSection } from '@/components/ui/ResultSection'
import { Chip } from '@/components/ui/Chip'
import { Tabs } from '@/components/ui/Tabs'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { FileUp, LayoutGrid, Lock, Plus, RefreshCw, Star, X } from '@/components/ui/icons'

import { api } from '@/services/api'
import { useAIContext } from '@/hooks/useAIContext'
import { ListPager } from '@/components/ui/TablePagination'
import { RefreshFailure } from '@/components/RefreshFailure'
import { failureOf } from '@/hooks/useRefresh'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { TableFillerRows } from '@/components/ui/TableFillerRows'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { pageOf } from '@/utils/listPages'
import { formatTime, utcTitle } from '@/utils/time'
import './strings'
import { readList } from './api'
import { changesSomewhere, managesOn, managesSomewhere } from './access'
import { canonicalFolder, foldersApi, foldersKey } from './folders'
import FolderPermissionsDialog from './FolderPermissionsDialog'
import { visibilityLabel } from './visibilityLabel'
import { listLayer, listRefusedLayer } from './listLayer'
import { errorText } from './variableState'
import { libraryPanelsApi } from './libraryPanels'
import { tabOf, visibleTabs, type ListTabId } from './listTabs'
import LibraryPanelsTab from './LibraryPanelsTab'
import ManageTab from './ManageTab'
import LibraryVariablesTab from './LibraryVariablesTab'
import ProvisioningTab from './ProvisioningTab'
import { libraryVariablesApi } from './libraryVariables'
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
import { hasPermission, parsePermissions } from '@/utils/permissions'
import { useModulesOn } from '@/modules/useModulesOn'
import { startLinks, type StartLink } from './listEmptyStart'
import { Toggle } from './edit/controls'

function StartLinks({ links }: { links: StartLink[] }) {
  const { t } = useTranslation()
  return (
    <span className="flex flex-col items-center gap-3" data-testid="dashboards-start">
      <span className="text-fg-neutral-muted">{t('dashboards.list.startHint')}</span>
      <span className="flex flex-wrap justify-center gap-2">
        {links.map((l) => <LinkActionButton key={l.key} size="xsmall" to={l.to} state={l.state} data-testid={`dashboards-start-${l.key}`}>{t(l.label)}</LinkActionButton>)}
      </span>
    </span>
  )
}

const COLUMNS = 7

// The body of each tab but the first, which is the list below. A later tab (recently deleted, playlists)
// adds its entry here and in listTabs.
const BODIES: Partial<Record<ListTabId, () => ReactElement>> = { library: LibraryPanelsTab, recent: RecentTab, templates: TemplatesTab, playlists: PlaylistsTab, trash: TrashTab, 'library-variables': LibraryVariablesTab, provisioned: ProvisioningTab, manage: ManageTab }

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
  const [permissionsOf, setPermissionsOf] = useState('')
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
  // the folders with a permission list the person is told of: the marks and the button, the service judges
  // a list answered with folders says there is none, and they are not asked for
  const folderLists = useQuery({ queryKey: foldersKey, queryFn: ({ signal }) => foldersApi.list(signal), enabled: !!list.data && !list.data.folders, retry: false, staleTime: 30_000 })
  const folders = list.data?.folders ?? folderLists.data
  const listed = useMemo(() => new Set((folders ?? []).map((f) => f.path)), [folders])
  const folderAdmin = managesOn(me.data, '*')
  // an administrator always, one who keeps a folder's list where it has one; not where the service serves no lists
  const mayOpenFolder = !!folder && folders !== null && (folderAdmin || !!folders?.some((f) => f.path === canonicalFolder(folder) && f.can_change))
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
      ? listLayer({ q, tags, total: items.length, more: list.data.more, teamsUnread: list.data.teams_unread, page: shown.page, pages: shown.pages, rows: shown.rows, refreshError: list.error ?? undefined })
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
  const libraryVariables = useQuery({
    queryKey: ['dashboards', 'library-variables', 'list', ''],
    queryFn: ({ signal }) => libraryVariablesApi.list({}, signal),
    retry: false,
    staleTime: 15_000,
  })
  const playlists = useQuery({
    queryKey: ['dashboards', 'playlists', 'list', ''],
    queryFn: ({ signal }) => playlistsApi.list({}, signal),
    retry: false,
    staleTime: 15_000,
  })
  const matrix = useMemo(() => parsePermissions(me.data?.permissions_matrix), [me.data])
  const modulesOn = useModulesOn()
  const provisioningOn = modulesOn.names.includes('dashboards-provisioning') && hasPermission(matrix, 'admin.dashboards.provisioning')
  const tabCtx = { provisioningOn, managesSomewhere: managesSomewhere(me.data), libraryCount: library.data ? library.data.items.length : null, libraryVariableCount: libraryVariables.data ? libraryVariables.data.items.length : null, playlistCount: playlists.data ? playlists.data.items.length : null, mayWrite, recentCount: recent.data ? recent.data.items.length : null }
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
  const startLinksShown = startLinks({
    mayWrite,
    filtered: !!q || tags.length > 0 || !!who || !!folder || onlyStarred,
    offer: { ai: aiState, modulesOn: modulesOn.names, matrix, me: me.data, cluster: getCurrentClusterID() },
  })
  // an address can name a tab past the strip's edge: the strip, not the page, is scrolled to it
  const tabStrip = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const strip = tabStrip.current?.querySelector<HTMLElement>('[role="tablist"]')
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
    <PageShell className="mx-auto h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))] max-w-[1400px] gap-4" data-testid="dashboards-list-page">
      <PageHead
        className="items-center"
        title={(
          <span className="flex items-center gap-3">
            <LayoutGrid aria-hidden className="h-7 w-7 text-fg-neutral-muted" />
            {t('nav.dashboards')}
          </span>
        )}
        description={t('dashboards.list.subtitle')}
        actions={(
          <>
            {mayWrite && (
              <>
                <LinkActionButton to="/dashboards/import" variant="brandSolid" hcPrimary prefixIcon={<FileUp aria-hidden className="h-4 w-4" />} data-testid="dashboards-import">
                  {t('dashboards.list.import')}
                </LinkActionButton>
                <LinkActionButton to="/dashboards/new" variant="brandSolid" prefixIcon={<Plus aria-hidden className="h-4 w-4" />} data-testid="dashboards-new">
                  {t('dashboards.list.new')}
                </LinkActionButton>
              </>
            )}
            <ActionButton variant="brandSolid" hcPrimary onClick={() => void list.refetch()} loading={list.isFetching} disabled={list.isFetching} prefixIcon={<RefreshCw aria-hidden className="h-4 w-4" />} data-testid="dashboards-refresh">
              {t('dashboards.view.refresh')}
            </ActionButton>
          </>
        )}
      />

      {tabs.length > 1 && (
        <div ref={tabStrip} className="shrink-0">
          <Tabs
            activation="manual"
            aria-label={t('dashboards.tabs.label')}
            data-testid="dashboards-tabs"
            value={tab}
            onValueChange={chooseTab}
            tabs={tabs.map((x) => ({ value: x.id, label: t(x.label), testId: x.testId }))}
          />
        </div>
      )}

      {Body ? <Body /> : (<>
      <div className="flex shrink-0 flex-wrap items-center gap-3">
        <SearchInput
          ref={searchBox}
          size="small"
          value={search}
          onValueChange={(v) => { setSearch(v); setPage(1) }}
          placeholder={t('dashboards.list.search')}
          aria-label={t('dashboards.list.search')}
          className="min-w-64 flex-1"
          data-testid="dashboards-search"
        />
        {me.data?.id && (
          <Toggle on={mine} onChange={(on) => { setMine(on); setPage(1) }} testId="dashboards-author">{t('dashboards.stars.author')}</Toggle>
        )}
        {starred && (
          <Toggle on={onlyStarred} onChange={(on) => { setOnlyStarred(on); setPage(1) }} testId="dashboards-starred-only">{t('dashboards.stars.starredOnly')}</Toggle>
        )}
        {folder && (
          <ActionButton size="xsmall" onClick={() => { setFolder(''); setPage(1) }} aria-label={t('dashboards.stars.clearFolder', { folder })} data-testid="dashboards-folder-filter">
            {folder}
            <X aria-hidden className="h-3 w-3" />
          </ActionButton>
        )}
        {mayOpenFolder && (
          <ActionButton size="xsmall" onClick={() => setPermissionsOf(folder)} data-testid="dashboards-folder-permissions">{t('dashboards.folders.title')}</ActionButton>
        )}
        {tags.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5" data-testid="dashboards-tag-filter">
            <span className="text-xs text-fg-neutral-muted">{t('dashboards.list.tags')}</span>
            {tags.map((tag) => (
              <ActionButton key={tag} size="xsmall" onClick={() => toggleTag(tag)} aria-label={t('dashboards.list.removeTag', { tag })}>
                {tag}
                <X aria-hidden className="h-3 w-3" />
              </ActionButton>
            ))}
          </div>
        )}
      </div>

      {folderLists.isError && !list.data?.folders && <p role="alert" className="text-xs text-fg-warning-contrast" data-testid="dashboards-folders-unread">{t('dashboards.folders.unread', { reason: errorText(folderLists.error) })}</p>}
      {list.data && list.error && status !== 403 && status !== 404 && <RefreshFailure failure={failureOf(list.error, list.errorUpdatedAt)} />}
      {status === 403 || status === 404 ? (
        <ResultSection
          tone="critical"
          title={status === 403 ? t('dashboards.error.refused', { reason: errorText(list.error) }) : t('dashboards.error.notServed', { reason: errorText(list.error) })}
          data-testid="dashboards-refused"
        />
      ) : (
        <Card ref={containerRef} fill padding="none" className="overflow-hidden">
          <div ref={bodyRef} className="relative min-h-0 flex-1 overflow-x-auto">
            <Table data-testid="dashboards-table">
              <TableHead ref={theadRef} className="bg-bg-layer-default">
                <tr>
                  <Th scope="col" className="w-10"><span className="sr-only">{t('dashboards.stars.colStar')}</span></Th>
                  <Th scope="col">{t('dashboards.list.colTitle')}</Th>
                  <Th scope="col">{t('dashboards.list.colFolder')}</Th>
                  <Th scope="col">{t('dashboards.list.colTags')}</Th>
                  <Th scope="col">{t('dashboards.list.colCluster')}</Th>
                  <Th scope="col">{t('dashboards.list.colVisibility')}</Th>
                  <Th scope="col">{t('dashboards.list.colUpdated')}</Th>
                </tr>
              </TableHead>
              <TableBody divided={false}>
                {shown.rows.map((d, i) => (
                  <tr key={d.id} ref={i === 0 ? firstRowRef : undefined} className="border-t border-stroke-neutral-subtle text-fg-neutral" data-testid="dashboards-row">
                    <td className="px-4 py-3">
                      {starred && (
                        <IconButton
                          size="tiny"
                          onClick={() => toggleStar.mutate({ id: d.id, on: !starred.has(d.id) })}
                          disabled={toggleStar.isPending}
                          pressed={starred.has(d.id)}
                          aria-label={t(starred.has(d.id) ? 'dashboards.stars.unstar' : 'dashboards.stars.star', { title: d.title })}
                          className="aria-pressed:text-fg-brand"
                          data-testid="dashboards-star"
                          icon={<Star on={starred.has(d.id)} className="h-4 w-4" />}
                        />
                      )}
                    </td>
                    <td className="px-4 py-3 font-medium">
                      <LinkButton to={`/dashboards/${encodeURIComponent(d.id)}`}>{d.title}</LinkButton>
                      {d.provisioned && <Badge className="ml-2" title={d.provisioned.missing ? t('dashboards.provisioning.gone') : t('dashboards.provisioning.managedBy', { source: d.provisioned.source })} data-testid="dashboards-row-provisioned">{d.provisioned.missing ? t('dashboards.provisioning.gone') : t('dashboards.provisioning.rowMark')}</Badge>}
                      {d.edit_access === 'owner' && <Badge className="ml-2" title={t('dashboards.viewOnly.hint')} data-testid="dashboards-row-view-only">{t('dashboards.viewOnly.mark')}</Badge>}
                      {d.expires_at && <Badge className="ml-2" title={utcTitle(d.expires_at)} data-testid="dashboards-row-temporary">{t('dashboards.temporary.tag')} · {t('dashboards.temporary.ends', { time: formatTime(d.expires_at) })}</Badge>}
                    </td>
                    <td className="px-4 py-3 text-fg-neutral-muted">
                      {folderParts(d.folder).length === 0 ? '-' : (
                        <span className="flex flex-wrap items-center gap-x-1" data-testid="dashboards-folder-path">
                          {folderParts(d.folder).map((name, i) => (
                            <span key={i} className="flex items-center gap-x-1">
                              {i > 0 && <span aria-hidden>/</span>}
                              <LinkButton onClick={() => { setFolder(folderPrefix(d.folder, i + 1)); setPage(1) }}>{name}</LinkButton>
                              {listed.has(folderPrefix(d.folder, i + 1)) && (
                                <span title={t('dashboards.folders.hasList')} data-testid="dashboards-folder-listed">
                                  <Lock aria-hidden className="h-3 w-3" />
                                  <span className="sr-only">{t('dashboards.folders.hasList')}</span>
                                </span>
                              )}
                            </span>
                          ))}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {d.tags.length === 0 ? '-' : (
                        <span className="flex flex-wrap gap-1">
                          {d.tags.map((tag) => (
                            <Chip key={tag} size="tiny" selected={tags.includes(tag)} onClick={() => toggleTag(tag)}>
                              {tag}
                            </Chip>
                          ))}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-fg-neutral-muted">{d.scope.cluster === '*' ? t('dashboards.list.anyCluster') : d.scope.cluster}</td>
                    <td className="px-4 py-3 text-fg-neutral-muted" data-testid="dashboards-row-visibility">
                      {/* another's private one is listed because it was given or an administrator opened it; an older service says neither */}
                      {d.visibility === 'private' && !!me.data?.id && d.owner_user_id !== me.data.id && (d.given ?? true) ? t('dashboards.permissions.sharedWithYou') : visibilityLabel(t, d.visibility, d.teams)}
                    </td>
                    <td className="px-4 py-3 text-fg-neutral-muted" title={utcTitle(d.updated_at)}>{formatTime(d.updated_at)}</td>
                  </tr>
                ))}
                {!list.isLoading && items.length === 0 && (
                  <TableEmptyRow colSpan={COLUMNS} resource="dashboards" searching={!!q || tags.length > 0 || !!who || !!folder || onlyStarred} error={list.error ?? undefined} onRetry={() => void list.refetch()}>
                    {list.error ? undefined : !q && tags.length === 0 && !who && !folder && !onlyStarred ? (startLinksShown.length > 0 ? <StartLinks links={startLinksShown} /> : t('common.none', 'None')) : undefined}
                  </TableEmptyRow>
                )}
                {list.isLoading && (
                  <TableSkeletonRows columns={COLUMNS} label={t('dashboards.list.loading')} />
                )}
              </TableBody>
              <TableFillerRows count={rowsPerPage - shown.rows.length} columnCount={COLUMNS} />
            </Table>
          </div>
          {list.data?.teams_unread && <p className="border-t border-stroke-neutral-muted px-4 py-2 text-xs text-fg-critical" role="alert" data-testid="dashboards-teams-unread">{t('dashboards.list.teamsUnread')}</p>}
          {list.data?.more && <p className="border-t border-stroke-neutral-muted px-4 py-2 text-xs text-fg-neutral-muted" data-testid="dashboards-more">{t('dashboards.list.more', { rows: items.length.toLocaleString() })}</p>}
          <ListPager columnsId="dashboards/list" currentPage={shown.page} totalPages={shown.pages} total={items.length} counted={!list.isLoading} rowsPerPage={rowsPerPage} onPageChange={setPage} testId="dashboards-pager" />
        </Card>
      )}
      </>)}
      {permissionsOf && <FolderPermissionsDialog path={permissionsOf} admin={folderAdmin} onClose={() => setPermissionsOf('')} />}
    </PageShell>
  )
}
