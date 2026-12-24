import { useEffect, useMemo, useRef, useState, useCallback } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type PodListRow, type PodPage, type PodPageParams } from '@/services/api'
import { podPagePollEvery, podRowChanged, readPodPageSince } from '@/services/podPageRead'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import ResourceYamlCreateDialog from '@/components/ResourceYamlCreateDialog'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { useAIContext } from '@/hooks/useAIContext'
import { usePermission } from '@/hooks/usePermission'
import { useWritesRefusedIn } from '@/hooks/useCanCreate'
import { podNeedsALook } from '@/utils/aiContext/podCounts'
import { summarizeList } from '@/utils/aiContext/summarizeList'
import { buildResourceLink } from '@/utils/resourceLink'
import { Plus, RefreshCw } from 'lucide-react'
import { labelSelectorError, type SortKey } from './pods/podHelpers'
import { PodFilters } from './pods/PodFilters'
import { PodTable } from './pods/PodTable'
import { useNamespaceParam } from '@/hooks/useNamespaceParam'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { RefreshFailure } from '@/components/RefreshFailure'
import { NOT_COUNTED } from '@/utils/listCounts'
import { keepSameRead } from '@/utils/keepSameRead'
import { unlessRefused } from '@/services/queryDefaults'
import { StatCards, type StatCardDef } from '@/components/StatCards'
import { useStateParam } from '@/hooks/useStateParam'
import { useBulkList } from '../useBulkList'
import type { BulkTarget } from '@/components/bulk/bulkSelection'

const PAGE_BLOCK = 50
/** the states the server's `state=` takes: the summary cards */
const POD_STATES = ['ready', 'not_ready', 'pending', 'terminating', 'error', 'restarted', 'completed'] as const
const podTarget = (p: PodListRow): BulkTarget => ({ namespace: p.namespace, name: p.name, createdAt: p.created_at })

export default function Pods() {
  const queryClient = useQueryClient()
  const { t } = useTranslation()
  const tr = useCallback((key: string, fallback: string, options?: Record<string, any>) => t(key, { defaultValue: fallback, ...options }), [t])
  const { open: openDetail, target: detail } = useResourceDetail()

  const [searchQuery, setSearchQuery] = useState('')
  const [selectedNamespace, setSelectedNamespace, selectedNamespaces] = useNamespaceParam()
  const [stateFilter, setStateFilter] = useStateParam(POD_STATES)
  const [labelText, setLabelText] = useState('')
  const [labelSelector, setLabelSelector] = useState('')
  useEffect(() => {
    const id = setTimeout(() => setLabelSelector(labelText.trim()), 400)
    return () => clearTimeout(id)
  }, [labelText])
  const [sortKey, setSortKey] = useState<SortKey>(null)
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [currentPage, setCurrentPage] = useState(1)
  const [totalRows, setTotalRows] = useState(0)
  const [createDialogOpen, setCreateDialogOpen] = useState(false)

  const { data: namespaces } = useQuery({
    queryKey: ['namespaces'],
    queryFn: () => api.getNamespaces(),
    staleTime: 30000,
  })

  const { has } = usePermission()
  const writesRefused = useWritesRefusedIn()
  const canCreate = has('resource.pod.create') && !writesRefused(selectedNamespace)

  // The server filters, sorts, counts and pages (k8s-service pods_page.go): a large
  // cluster's pods never come to the browser whole. The search goes out after a pause.
  const [search, setSearch] = useState('')
  useEffect(() => {
    const id = setTimeout(() => setSearch(searchQuery.trim()), 250)
    return () => clearTimeout(id)
  }, [searchQuery])

  const { containerRef: tableContainerRef, bodyRef: tableBodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({
    recalculationKey: totalRows,
  })

  // Rows are asked in blocks of PAGE_BLOCK, so the Fit row count settling while the
  // cards appear does not ask again; the page is cut from the block.
  const firstRow = (currentPage - 1) * rowsPerPage
  const blockStart = Math.floor(firstRow / PAGE_BLOCK) * PAGE_BLOCK
  const blockLimit = Math.min(500, Math.ceil((firstRow + rowsPerPage - blockStart) / PAGE_BLOCK) * PAGE_BLOCK)
  const pageParams = useMemo<PodPageParams>(() => ({
    namespace: selectedNamespace === 'all' ? undefined : selectedNamespace,
    // two or more: the server reads the rows of each, one page read as before (sorted so the same choice is one answer)
    namespaces: selectedNamespaces.length > 1 ? [...selectedNamespaces].sort().join(',') : undefined,
    q: search || undefined,
    state: stateFilter ?? undefined,
    label_selector: labelSelector || undefined,
    sort: sortKey ?? undefined,
    dir: sortKey ? sortDir : undefined,
    offset: blockStart,
    limit: blockLimit,
  }), [selectedNamespace, selectedNamespaces, search, stateFilter, labelSelector, sortKey, sortDir, blockStart, blockLimit])
  const pageKey = useMemo(() => ['workloads', 'pods-page', pageParams], [pageParams])

  // A poll sends the revision it has; while nothing a row shows changed the server
  // answers "unchanged" and the page keeps what it has. The rows stay while another page or order of them loads;
  // another namespace or search waits for its own answer.
  const { data: page, isLoading: isLoadingPods, error: pageError } = useQuery({
    queryKey: pageKey,
    queryFn: () => readPodPageSince(queryClient, pageKey, pageParams),
    placeholderData: keepSameRead(pageKey, ['offset', 'limit', 'sort', 'dir']),
    refetchInterval: (query) => unlessRefused(query.state.error, podPagePollEvery(query.state.data)),
  })
  // in the render the answer comes, so no frame counts its rows with the total of the answer before
  if (page && page.total !== totalRows) setTotalRows(page.total)

  // An open Pod drawer follows the list: when its row changed, its describe is read again.
  const lastPage = useRef<PodPage | undefined>(undefined)
  useEffect(() => {
    const before = lastPage.current
    lastPage.current = page
    if (!page?.revision || !before?.revision || page.revision === before.revision) return
    if (detail?.kind === 'Pod' && podRowChanged(before?.items, page.items, detail)) {
      queryClient.invalidateQueries({ queryKey: ['pod-describe', detail.namespace, detail.name] })
    }
  }, [page, detail, queryClient])

  const podStats = useMemo(() => {
    const st = page?.stats
    return {
      total: st?.total ?? 0,
      ready: st?.ready ?? 0,
      notReady: st?.not_ready ?? 0,
      pending: st?.pending ?? 0,
      terminating: st?.terminating ?? 0,
      error: st?.error ?? 0,
      restarted: st?.restarted ?? 0,
      completed: st?.completed ?? 0,
      topReasons: (st?.top_reasons ?? []).map((r) => [r.reason, r.count] as [string, number]),
    }
  }, [page?.stats])

  // A server that does not filter by several namespaces counts every namespace: its numbers are not those of the choice
  const countsTheChoice = !!page && (selectedNamespaces.length < 2 || page.unchanged === true || !!page.filters?.namespaces?.length)
  const summaryCards = useMemo<StatCardDef[]>(
    () => {
      const n = (v: number) => (countsTheChoice ? v : NOT_COUNTED)
      const card = (state: string | null, label: string, v: number, color: string): StatCardDef => ({
        state,
        label,
        value: n(v),
        labelClass: countsTheChoice && v > 0 ? color : 'text-slate-400',
        boxClass: 'border-l first:border-l-0 border-slate-700/70',
      })
      return [
        card(null, tr('pods.stats.total', 'Total'), podStats.total, 'text-slate-400'),
        card('ready', tr('pods.stats.ready', 'Ready'), podStats.ready, 'text-emerald-300'),
        card('not_ready', tr('pods.stats.notReady', 'Not ready'), podStats.notReady, 'text-amber-300'),
        card('pending', tr('pods.stats.pending', 'Pending'), podStats.pending, 'text-yellow-300'),
        card('terminating', tr('pods.stats.terminating', 'Terminating'), podStats.terminating, 'text-amber-300'),
        card('error', tr('pods.stats.error', 'Error'), podStats.error, 'text-summary-text-error'),
        card('restarted', tr('pods.stats.restarted', 'Restarted'), podStats.restarted, 'text-slate-400'),
        card('completed', tr('pods.stats.completed', 'Completed'), podStats.completed, 'text-slate-300'),
      ]
    },
    [podStats.completed, podStats.error, podStats.notReady, podStats.pending, podStats.ready, podStats.restarted, podStats.terminating, podStats.total, tr, countsTheChoice],
  )

  const createPodYamlTemplate = useMemo(() => {
    const ns = selectedNamespace !== 'all' ? selectedNamespace : 'default'
    return `apiVersion: v1
kind: Pod
metadata:
  name: sample-pod
  namespace: ${ns}
  labels:
    app: sample
spec:
  containers:
    - name: sample
      image: nginx:stable
      ports:
        - containerPort: 80
`
  }, [selectedNamespace])

  // the count of the answer on screen (none while another namespace or search loads)
  const shownTotal = page?.total ?? 0
  const totalPages = Math.max(1, Math.ceil(shownTotal / rowsPerPage))

  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery, selectedNamespace, selectedNamespaces, stateFilter, labelSelector])

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages)
    }
  }, [currentPage, totalPages])

  const pagedPods = useMemo<PodListRow[]>(
    () => (page?.items ?? []).slice(firstRow - blockStart, firstRow - blockStart + rowsPerPage),
    [page?.items, firstRow, blockStart, rowsPerPage],
  )

  // What is chosen on this list. A block of the answer holds the rows it was asked for, so a chosen pod missing from it is gone
  // only when the block is the whole answer; any other is sent with the creation time it was chosen at (a pod made since is refused 409)
  const bulk = useBulkList<PodListRow>({
    kind: 'Pod',
    scope: [search, [...selectedNamespaces].sort().join(','), stateFilter ?? '', labelSelector].join('|'),
    rows: page?.items ?? [],
    complete: !!page && blockStart === 0 && page.items.length >= page.total,
    pageRows: pagedPods,
    target: podTarget,
    reread: () => { void queryClient.invalidateQueries({ queryKey: ['workloads', 'pods-page'] }) },
  })

  // 플로팅 AI 위젯용 스냅샷 — Pod 목록 요약 + 문제 항목 + interpretations
  const aiSnapshot = useMemo(() => {
    if (!page) return null
    const nsLabel = selectedNamespaces.length > 1 ? selectedNamespaces.join(', ') : selectedNamespace === 'all' ? 'all namespaces' : selectedNamespace
    const alertParts: string[] = []
    if (podStats.error > 0) alertParts.push(`errors ${podStats.error}`)
    if (podStats.notReady > 0) alertParts.push(`Not Ready ${podStats.notReady}`)
    if (podStats.pending > 0) alertParts.push(`Pending ${podStats.pending}`)
    if (podStats.terminating > 0) alertParts.push(`Terminating ${podStats.terminating}`)
    const prefix = podStats.error > 0 ? '⚠️ ' : ''
    const alert = alertParts.length ? `, ${alertParts.join(', ')}` : ''
    const summary = `${prefix}${nsLabel} Pod: ${podStats.total} (Ready ${podStats.ready}${alert})`

    return {
      source: 'base' as const,
      summary,
      data: {
        filters: {
          namespace: selectedNamespaces.length > 1 ? selectedNamespaces.join(',') : selectedNamespace,
          search: searchQuery || undefined,
          state: stateFilter ?? undefined,
          label_selector: labelSelector || undefined,
        },
        ...bulk.chat,
        stats: {
          total: podStats.total,
          ready: podStats.ready,
          not_ready: podStats.notReady,
          pending: podStats.pending,
          terminating: podStats.terminating,
          error: podStats.error,
          restarted: podStats.restarted,
          completed: podStats.completed,
          top_reasons: podStats.topReasons.map(([reason, count]) => ({ reason, count })),
        },
        ...summarizeList(pagedPods as unknown as Record<string, unknown>[], {
          total: shownTotal,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'namespace', 'phase', 'status', 'ready', 'restart_count', 'node_name'],
          filterProblematic: (p) => podNeedsALook(p as unknown as PodListRow),
          interpret: (items) => {
            const out: string[] = []
            const podsArr = items as unknown as PodListRow[]
            const crashLoop = podsArr.filter((p) => /crashloop/i.test(p.status)).length
            if (crashLoop > 0) out.push(`⚠️ ${crashLoop} Pod(s) in CrashLoopBackOff`)
            const oom = podsArr.filter((p) => /oomkilled/i.test(p.status)).length
            if (oom > 0) out.push(`⚠️ ${oom} Pod(s) OOMKilled`)
            const highRestart = podsArr.filter((p) => (p.restart_count ?? 0) > 5).length
            if (highRestart > 0) out.push(`⚠️ ${highRestart} Pod(s) with more than 5 restarts`)
            return out
          },
          linkBuilder: (p) => {
            const pod = p as unknown as PodListRow
            return buildResourceLink('Pod', pod.namespace, pod.name)
          },
        }),
      },
    }
  }, [page, pagedPods, shownTotal, currentPage, rowsPerPage, selectedNamespace, selectedNamespaces, searchQuery, podStats, stateFilter, labelSelector, bulk.chat])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(async () => {
    // no revision: the page comes whole whatever changed
    await refreshList(queryClient, pageKey, () => api.getPodPage(pageParams))
  })

  const showNamespaceColumn = selectedNamespace === 'all'
  // a label selector the API server refuses: its words under the box (a 400 is the selector's; other failures have their own places)
  const labelError = labelSelector ? labelSelectorError(pageError) : null

  return (
    <div className="flex flex-col h-[calc(100vh-4rem-var(--app-bar-h,0px))] gap-4">
      <div className="page-head items-center shrink-0">
        <div>
          <h1 className="text-3xl font-semibold text-ink">{tr('pods.title', 'Pods')}</h1>
          <p className="mt-2 text-slate-400">
            {tr('pods.subtitle', 'Inspect pod health and placement across namespaces.')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canCreate && (
            <button
              type="button"
              onClick={() => setCreateDialogOpen(true)}
              className="btn btn-primary flex items-center gap-2"
            >
              <Plus className="w-4 h-4" />
              {tr('pods.create', 'Create Pod')}
            </button>
          )}
          <button
            onClick={handleRefresh}
            disabled={isRefreshing}
            title={tr('pods.forceRefreshTitle', 'Force refresh')}
            className="btn btn-primary flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
            {tr('pods.refresh', 'Refresh')}
          </button>
        </div>
      </div>

      <RefreshFailure failure={refreshFailure} />

      <PodFilters
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        selectedNamespace={selectedNamespace}
        setSelectedNamespace={setSelectedNamespace}
        selectedNamespaces={selectedNamespaces}
        namespaces={namespaces}
        searchPlaceholder={tr('pods.searchPlaceholder', 'Search pods by name, namespace, node or IP...')}
        allNamespacesLabel={tr('pods.allNamespaces', 'All namespaces')}
      />

      {selectedNamespaces.length > 1 && page && !page.unchanged && !page.filters?.namespaces?.length && (
        <p role="status" className="text-sm text-amber-300 shrink-0">
          {tr('pods.noSeveralNamespaces', 'This server does not filter by several namespaces')}
        </p>
      )}

      {search && page && (
        <p className="text-sm text-slate-400 shrink-0">
          {tr('pods.matchCount', '{{count}} pod{{suffix}} match.', {
            count: shownTotal,
            suffix: shownTotal === 1 ? '' : 's',
          })}
        </p>
      )}

      <div className="shrink-0">
        <label className="flex items-center gap-2 text-sm text-slate-400">
          <span className="shrink-0">{tr('pods.labelSelector', 'Label selector')}</span>
          <input
            value={labelText}
            onChange={(e) => setLabelText(e.target.value)}
            placeholder="app=web,tier!=db"
            spellCheck={false}
            aria-invalid={labelError ? true : undefined}
            data-testid="pods-label-selector"
            className="h-9 w-72 max-w-full rounded-lg bg-slate-900 border border-control px-3 text-sm text-ink font-mono focus:outline-hidden focus:ring-1 focus:ring-primary-500"
          />
        </label>
        {labelError && <p role="alert" className="mt-1 text-sm text-red-300" data-testid="pods-label-selector-error">{labelError}</p>}
      </div>

      <StatCards
        cards={summaryCards}
        active={stateFilter}
        onPick={setStateFilter}
        className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-y-1 rounded-lg border border-slate-700/70 bg-slate-800 shrink-0"
        testId="pods-stat-cards"
      />

      {podStats.topReasons.length > 0 && (
        <div className="border-b border-slate-700/70 pb-3 shrink-0">
          <div className="text-xs text-slate-400 mb-2">{tr('pods.topStatusReasons', 'Top status reasons')}</div>
          <div className="flex flex-wrap gap-2">
            {podStats.topReasons.map(([reason, count]) => (
              <span key={reason} className="badge badge-neutral font-mono">
                {reason}: {count}
              </span>
            ))}
          </div>
        </div>
      )}

      {bulk.bar}

      <PodTable
        bulk={bulk.column}
        pagedPods={pagedPods}
        sortedPodsLength={shownTotal}
        isLoadingPods={isLoadingPods}
        showNamespaceColumn={showNamespaceColumn}
        sortKey={sortKey}
        setSortKey={setSortKey}
        sortDir={sortDir}
        setSortDir={setSortDir}
        currentPage={currentPage}
        setCurrentPage={setCurrentPage}
        searching={!!search}
        counted={page !== undefined}
        totalPages={totalPages}
        rowsPerPage={rowsPerPage}
        tableContainerRef={tableContainerRef}
        tableBodyRef={tableBodyRef}
        theadRef={theadRef}
        firstRowRef={firstRowRef}
        openDetail={openDetail}
        tr={tr}
      />

      {bulk.dialog}

      {createDialogOpen && (
        <ResourceYamlCreateDialog
          title={tr('pods.createTitle', 'Create Pod from YAML')}
          initialYaml={createPodYamlTemplate}
          namespace={selectedNamespace !== 'all' ? selectedNamespace : undefined}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => {
            queryClient.invalidateQueries({ queryKey: ['workloads', 'pods-page'] })
          }}
        />
      )}
    </div>
  )
}
