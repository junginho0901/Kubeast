import { useCallback, useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'

import { NamespaceFilters } from '@/components/NamespaceFilters'
import { RefreshFailure } from '@/components/RefreshFailure'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { openOnPress } from '@/components/openOnPress'
import { sortHeaderProps } from '@/components/sortHeaderProps'
import { Accordion } from '@/components/ui/Accordion'
import { ActionButton } from '@/components/ui/ActionButton'
import { Callout } from '@/components/ui/Callout'
import { Card } from '@/components/ui/Card'
import { watchLoading } from '@/components/ui/loadingStage'
import { LinkButton } from '@/components/ui/LinkButton'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import { StatCards } from '@/components/ui/Stat'
import { Table, TableBody, TableFillerRows, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { ListPager } from '@/components/ui/TablePagination'
import { LayoutGrid, RefreshCw } from '@/components/ui/icons'
import { useCluster } from '@/contexts/ClusterContext'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { useAIContext } from '@/hooks/useAIContext'
import { useNamespaceParam } from '@/hooks/useNamespaceParam'
import { failureOf, refreshList, useRefresh } from '@/hooks/useRefresh'
import { useStateParam } from '@/hooks/useStateParam'
import { rowsInState, stateCounts } from '@/pages/workloads/stateCards'
import { api, type AppRow, type ApplicationList } from '@/services/api'
import { classifyReadFailure, failureFields } from '@/utils/aiContext/readFailure'
import { appSourceText, NO_GROUP } from '@/utils/appNames'
import { failureText } from '@/utils/failureText'
import { pageOf } from '@/utils/listPages'
import { useHiddenColumns } from '@/utils/tableColumns'
import { formatTime } from '@/utils/time'

import { AppStatusCell } from './AppStatusCell'
import {
  APP_STATES, APPLICATIONS_LIVE_MAX, STATE_IDS, STATUS_KINDS, WORKLOAD_KINDS, appAddress, countsText, countsTotal, dashWord, listAddress,
  kindNotReadText, emptyUnread, nothingRead, refreshEvery, rowLabels, searchRows, sortRows, statusHelp, unreadFor, workloadCount, type SortKey, type Tr,
} from './applicationRows'

const COLUMNS = 9

const namespacesText = (r: AppRow) => `${r.namespaces.slice(0, 2).join(', ')}${r.namespaces.length > 2 ? ` +${r.namespaces.length - 2}` : ''}`

// What is deployed, one row for each application: from Argo CD's and Helm's marks and the app.kubernetes.io/ labels.
// Read-only.
export default function Applications() {
  const { t } = useTranslation()
  const tr: Tr = useCallback((key, fallback, options) => t(key, { defaultValue: fallback, ...options }) as string, [t])
  const navigate = useNavigate()
  const { currentCluster: cluster } = useCluster()
  const queryClient = useQueryClient()
  const [selectedNamespace, setSelectedNamespace, selectedNamespaces] = useNamespaceParam()
  const [search, setSearch] = useState('')
  const [stateFilter, setStateFilter] = useStateParam(STATE_IDS)
  const [sortKey, setSortKey] = useState<SortKey | null>(null)
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [page, setPage] = useState(1)

  const { data: namespaces } = useQuery({ queryKey: ['namespaces'], queryFn: () => api.getNamespaces() })
  const chosen = selectedNamespaces.join(',')
  const queryKey = useMemo(() => ['applications', cluster, chosen], [cluster, chosen])
  const query = useQuery({
    queryKey,
    queryFn: () => api.getApplications(selectedNamespaces),
    retry: false,
    // a hidden tab is not read (react-query's default)
    refetchInterval: (q) => refreshEvery(q.state.data as ApplicationList | undefined),
  })
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!query.isLoading) return
    const stop = watchLoading((stage) => setSlow(stage === 'slow'))
    return () => { stop(); setSlow(false) }
  }, [query.isLoading, queryKey])
  const failure = query.isError ? classifyReadFailure(query.error) : undefined
  // a refusal takes what an earlier answer held off the screen; any other failed read keeps it and says so
  const list = failure?.refused ? undefined : query.data
  const refetchFailure = query.isError && list ? failureOf(query.error, query.errorUpdatedAt) : null
  const { refresh, refreshing, failure: refreshFailure } = useRefresh(() => refreshList(queryClient, queryKey, () => api.getApplications(selectedNamespaces, true)))

  const rows = useMemo(() => list?.applications ?? [], [list])
  const labels = useMemo(() => rowLabels(rows), [rows])
  const searched = useMemo(() => searchRows(rows, labels, search), [rows, labels, search])
  const counts = useMemo(() => stateCounts(searched, APP_STATES), [searched])
  const visible = useMemo(() => sortRows(rowsInState(searched, APP_STATES, stateFilter), labels, sortKey, sortDir), [searched, stateFilter, labels, sortKey, sortDir])
  const { containerRef, bodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({ recalculationKey: visible.length })
  const paged = pageOf(visible, page, rowsPerPage)
  useEffect(() => { setPage(1) }, [search, chosen, stateFilter, cluster])

  const sort = (key: SortKey) => {
    if (sortKey !== key) {
      setSortKey(key)
      setSortDir('asc')
    } else if (sortDir === 'asc') setSortDir('desc')
    else setSortKey(null)
  }
  const sortHead = sortHeaderProps(sortKey, sortDir, sort)
  const th = (key: SortKey, label: string, width?: number, className?: string) => (
    <Th width={width} className={className} {...sortHead(key)} sort={sortKey === key && sortDir}>{label}</Th>
  )

  // the row's help: how many objects this screen counted, and of which kinds
  const counted = (r: AppRow) => {
    const all: Record<string, number> = { ...r.workloads, Pod: r.pods.total, Service: r.services, Ingress: r.ingresses, PersistentVolumeClaim: r.pvcs }
    const some = Object.fromEntries(Object.entries(all).filter(([, n]) => n > 0))
    return `${tr('applications.objects', 'Objects: {{count}}', { count: countsTotal(some) })} (${countsText(some)})`
  }

  const open = (r: AppRow) => navigate(`${appAddress(r.key, r.namespaces)}${cluster ? `&cluster=${encodeURIComponent(cluster)}` : ''}`)

  const kindsNotRead = list?.kinds_not_read ?? []
  const unread = !!list && nothingRead(list, selectedNamespaces)
  const noneInRead = !!list && !unread && emptyUnread(list)
  const known = !!list && !unread && !noneInRead
  const noneTotal = list ? countsTotal(list.none) : 0
  const notReadTotal = list ? countsTotal(list.not_read) : 0

  useAIContext(
    known
      ? {
          source: 'base',
          summary: `Applications: ${searched.length} (Error ${counts.error}, Warning ${counts.warning})`,
          data: {
            filters: { namespace: chosen || 'all', search: search || undefined, state: stateFilter ?? undefined },
            stats: { total: searched.length, error: counts.error, warning: counts.warning, healthy: counts.healthy, unknown: searched.filter((r) => r.status === 'unknown').length, none: searched.filter((r) => r.status === 'none').length },
            // "unknown" (not read) and "none" (stopped, or nothing with a status) stay apart
            applications: paged.rows.map((r) => ({ app: r.key, name: labels[r.key], status: r.status, namespaces: r.namespaces })),
            kinds_not_read: kindsNotRead,
            no_application: noneTotal,
            application_not_read: notReadTotal,
            limited_to_namespaces: list?.limited_to_namespaces,
          },
        }
      : unread
        ? { source: 'base', summary: 'Applications: not read', data: { kinds_not_read: kindsNotRead } }
        : noneInRead
          ? { source: 'base', summary: 'Applications: none found in what was read', data: { kinds_not_read: kindsNotRead } }
        : query.isError
          ? { source: 'base', summary: 'Applications: not read', data: failureFields('applications', query.error) }
          : null,
    [list, query.isError, searched.length, counts, chosen, search, stateFilter, paged.page, rowsPerPage, sortKey, sortDir],
  )

  // a kind read nowhere has no count: "–", told apart from a 0
  const unreadCell = (text: string) => <span title={text}><span aria-hidden>–</span><span className="sr-only">{text}</span></span>
  const whyUnread = (kind: string) => kindNotReadText(kindsNotRead.find((k) => k.kind === kind) ?? { kind }, tr)
  const count = (r: AppRow, kind: string, n: number) => (unreadFor(kindsNotRead, kind, r.namespaces) ? unreadCell(whyUnread(kind)) : n)

  const workloads = (r: AppRow) => {
    const left = WORKLOAD_KINDS.filter((k) => unreadFor(kindsNotRead, k, r.namespaces)).map(whyUnread)
    const title = [countsText(r.workloads), ...left].filter(Boolean).join(' ')
    const n = workloadCount(r)
    return (
      <span title={title || undefined}>
        {n === 0 && left.length ? <span aria-hidden>–</span> : n}
        {title && <span className="sr-only">{title}</span>}
      </span>
    )
  }

  // what the folded columns say: Source folds first, Namespace after it, and a column turned off is not said
  const hidden = useHiddenColumns('applications')
  const underName = (r: AppRow) => {
    const shown = (key: SortKey) => sortKey === key || !hidden.includes(key)
    const namespace = shown('namespace') ? namespacesText(r) : ''
    const source = shown('source') ? appSourceText(r.source) : ''
    return (
      <span data-testid="application-under-name" title={[namespace, source].filter(Boolean).join(' · ')} className="hidden truncate text-xs font-normal text-fg-neutral-muted in-data-[fold]:block">
        {namespace && <span className="hidden in-data-[fold=low]:inline">{namespace}{source && ' · '}</span>}
        {source}
      </span>
    )
  }

  const pods = (r: AppRow) => {
    if (unreadFor(kindsNotRead, 'Pod', r.namespaces)) return unreadCell(whyUnread('Pod'))
    const past = r.pods.past_failed ? tr('applications.pastFailed', 'Past failed Pods not counted: {{count}}.', { count: r.pods.past_failed }) : ''
    return (
      <span title={past || undefined}>
        {r.pods.ready}/{r.pods.total}
        {r.pods.error > 0 && ' '}
        {r.pods.error > 0 && <span className="ml-1 text-fg-critical">{tr('applications.podErrors', '{{count}} in error', { count: r.pods.error })}</span>}
        {past && <span className="sr-only">{past}</span>}
      </span>
    )
  }

  return (
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))]" data-testid="applications-page">
      <PageHead
        className="shrink-0 items-center"
        title={<span className="flex items-center gap-3"><LayoutGrid aria-hidden className="h-7 w-7 text-fg-neutral-muted" />Applications</span>}
        description={tr('applications.subtitle', 'What runs in the cluster, one row for each application.')}
        actions={
          <ActionButton onClick={refresh} loading={refreshing} disabled={refreshing} prefixIcon={<RefreshCw className="h-4 w-4" />}>
            {tr('applications.refresh', 'Refresh')}
          </ActionButton>
        }
      />

      <RefreshFailure failure={refreshFailure ?? refetchFailure} />

      <NamespaceFilters
        searchQuery={search}
        setSearchQuery={setSearch}
        selectedNamespace={selectedNamespace}
        setSelectedNamespace={setSelectedNamespace}
        selectedNamespaces={selectedNamespaces}
        namespaces={namespaces}
        searchPlaceholder={tr('applications.search', 'Search by application or namespace…')}
        allNamespacesLabel={tr('applications.allNamespaces', 'All namespaces')}
      />

      <StatCards
        cards={[
          { state: null, label: tr('applications.card.total', 'Total'), value: known ? searched.length : '-', labelClass: 'text-fg-neutral-muted' },
          { state: 'error', label: tr('applications.status.error', 'Error'), value: known ? counts.error : '-', labelClass: 'text-fg-critical-contrast' },
          { state: 'warning', label: tr('applications.status.warning', 'Warning'), value: known ? counts.warning : '-', labelClass: 'text-fg-warning-contrast' },
          { state: 'healthy', label: tr('applications.status.healthy', 'Healthy'), value: known ? counts.healthy : '-', labelClass: 'text-fg-positive-contrast' },
          { state: 'nostatus', label: tr('applications.card.noStatus', 'No status'), value: known ? counts.nostatus : '-', labelClass: 'text-fg-neutral-muted' },
        ]}
        active={stateFilter}
        onPick={setStateFilter}
        className="grid shrink-0 grid-cols-2 md:grid-cols-5"
        testId="applications-stat-cards"
      />
      <p className={stateFilter === 'nostatus' ? 'shrink-0 text-sm text-fg-neutral-muted' : 'sr-only'}>{tr('applications.card.noStatusHelp', 'No status: not known, stopped, or nothing with a status.')}</p>

      {list && (list.limited_to_namespaces || kindsNotRead.length > 0) && (
        <Callout tone="warning" role="status" data-testid="applications-notice" className="shrink-0 space-y-1">
          {list.limited_to_namespaces && <p>{tr('applications.limited', 'Only the namespaces you may open are read.')}</p>}
          {kindsNotRead.map((k) => (
            <p key={k.kind} data-testid="applications-kind-not-read" data-kind={k.kind}>
              {kindNotReadText(k, tr)}
              {k.namespaces?.length && STATUS_KINDS.includes(k.kind) ? ` ${tr('applications.chooseOthers', 'Choose other namespaces to see the status of applications there.')}` : ''}
            </p>
          ))}
        </Callout>
      )}

      {list && (
        <p className="shrink-0 text-sm text-fg-neutral-muted" data-testid="applications-read-at">
          {tr('applications.readAt', 'Read at {{time}}.', { time: formatTime(list.read_at) })}
          {refreshEvery(list) === false && <span data-testid="applications-not-live"> {tr('applications.notLive', 'This list does not update by itself past {{max}} objects. Use Refresh.', { max: APPLICATIONS_LIVE_MAX })}</span>}
        </p>
      )}

      <Card ref={containerRef} fill>
        <div ref={bodyRef} className="relative min-h-0 flex-1 overflow-x-auto">
          <Table fixed minWidth={900}>
            <TableHead ref={theadRef}>
              <tr>
                {th('name', 'Application')}
                {th('source', tr('applications.col.source', 'Source'), 192, 'col-optional')}
                {th('namespace', 'Namespace', 140, 'col-low')}
                {th('status', tr('applications.col.status', 'Status'), 120)}
                {th('workloads', 'Workloads', 110)}
                {th('pods', 'Pods', 130)}
                {th('services', 'Services', 96)}
                {th('ingresses', 'Ingresses', 120)}
                {th('pvcs', 'PVCs', 76)}
              </tr>
            </TableHead>
            <TableBody>
              {paged.rows.map((r, idx) => (
                <tr
                  ref={idx === 0 ? firstRowRef : undefined}
                  key={r.key}
                  data-testid="application-row"
                  data-app={r.key}
                  className="cursor-pointer text-fg-neutral hover:bg-bg-layer-default/60"
                  {...openOnPress(() => open(r))}
                >
                  <td className="px-4 py-3 font-medium" title={`${labels[r.key]}. ${counted(r)}`}>
                    <span className="block truncate" data-testid="application-name">{labels[r.key]}</span>
                    {underName(r)}
                  </td>
                  <td className="col-optional px-4 py-3 text-xs" title={appSourceText(r.source)}>
                    <span className="block truncate">{appSourceText(r.source)}</span>
                  </td>
                  <td className="col-low px-4 py-3 font-mono text-xs" title={r.namespaces.join(', ')}>
                    <span className="block truncate">{namespacesText(r)}</span>
                  </td>
                  <td className="px-4 py-3 text-xs"><AppStatusCell status={r.status} help={statusHelp(r, kindsNotRead, tr)} word={dashWord(r, tr)} tr={tr} /></td>
                  <td className="px-4 py-3 text-xs tabular-nums">{workloads(r)}</td>
                  <td className="whitespace-nowrap px-4 py-3 text-xs tabular-nums">{pods(r)}</td>
                  <td className="px-4 py-3 text-xs tabular-nums">{count(r, 'Service', r.services)}</td>
                  <td className="px-4 py-3 text-xs tabular-nums">{count(r, 'Ingress', r.ingresses)}</td>
                  <td className="px-4 py-3 text-xs tabular-nums">{count(r, 'PersistentVolumeClaim', r.pvcs)}</td>
                </tr>
              ))}
              {query.isLoading && slow && (
                <tr>
                  <td colSpan={COLUMNS} className="px-4 py-3 text-center text-fg-neutral-muted">
                    <span role="status" data-testid="applications-slow">{tr('ui.loading.slow', 'This is taking longer than usual.')}</span>
                  </td>
                </tr>
              )}
              {query.isLoading && <TableSkeletonRows columns={COLUMNS} label={tr('common.loading', 'Loading…')} />}
              {!query.isLoading && failure?.refused && (
                <TableEmptyRow colSpan={COLUMNS} testId="applications-refused">{tr('applications.refused', 'You do not have permission to view this list: {{reason}}', { reason: failure.reason })}</TableEmptyRow>
              )}
              {!query.isLoading && failure && !failure.refused && !list && (
                <TableEmptyRow colSpan={COLUMNS} testId="applications-failed-read">{tr('applications.readFailed', 'Could not read the list: {{reason}}', { reason: failureText(query.error) })}</TableEmptyRow>
              )}
              {unread && (
                <TableEmptyRow colSpan={COLUMNS} testId="applications-nothing-read">{tr('applications.nothingRead', 'Not read.')}</TableEmptyRow>
              )}
              {noneInRead && (
                <TableEmptyRow colSpan={COLUMNS} testId="applications-none-in-read">{tr('applications.noneInRead', 'No applications found in what was read.')}</TableEmptyRow>
              )}
              {known && visible.length === 0 && (
                <TableEmptyRow colSpan={COLUMNS} testId="applications-empty">{search || stateFilter ? tr('common.noSearchResults', 'No results found.') : tr('common.listEmpty', 'No items.')}</TableEmptyRow>
              )}
            </TableBody>
            <TableFillerRows count={rowsPerPage - paged.rows.length} columnCount={COLUMNS} />
          </Table>
        </div>
        <ListPager columnsId="applications" currentPage={paged.page} totalPages={paged.pages} total={visible.length} rowsPerPage={rowsPerPage} onPageChange={setPage} />
      </Card>

      {list && (
        <div className="shrink-0 space-y-1 text-sm text-fg-neutral-muted">
          {noneTotal > 0 && (
            <Accordion variant="inline" data-testid="applications-none" title={tr('applications.none', 'No application (objects: {{count}})', { count: noneTotal })}>
              <ul className="flex flex-wrap gap-x-3">
                {Object.entries(list.none).sort(([x], [y]) => x.localeCompare(y)).map(([kind, n]) => {
                  const to = listAddress(kind, NO_GROUP, selectedNamespaces)
                  return (
                    <li key={kind}>
                      {to ? <LinkButton size="sm" to={cluster ? `${to}&cluster=${encodeURIComponent(cluster)}` : to} data-testid={`applications-none-link-${kind}`}>{kind} {n}</LinkButton> : `${kind} ${n}`}
                    </li>
                  )
                })}
              </ul>
            </Accordion>
          )}
          {notReadTotal > 0 && (
            <Accordion variant="inline" data-testid="applications-not-read" title={tr('applications.notReadObjects', 'Not read (objects: {{count}})', { count: notReadTotal })}>
              <p>{tr('applications.notReadHelp', 'The application of these objects could not be told: you may not read what owns them, there were too many to read, or the owner was made after this was read.')}</p>
              <p>{countsText(list.not_read)}</p>
            </Accordion>
          )}
          <p>{tr('applications.listed', 'Applications with no workload, Pod, Service, Ingress or PVC are not listed.')}</p>
        </div>
      )}
    </PageShell>
  )
}
