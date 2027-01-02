import { useEffect, useMemo, useRef, useState, useCallback } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type PodLabelNames, type PodLabelValues, type PodListRow, type PodPage, type PodPageParams } from '@/services/api'
import { Callout } from '@/components/ui/Callout'
import { LinkButton } from '@/components/ui/LinkButton'
import { untilRead } from '@/services/appReading'
import { podPagePollEvery, podRowChanged, readPodPageSince, stillReading } from '@/services/podPageRead'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import ResourceYamlCreateDialog from '@/components/ResourceYamlCreateDialog'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { useAIContext } from '@/hooks/useAIContext'
import { absoluteTitle, formatTime } from '@/utils/time'
import { usePermission } from '@/hooks/usePermission'
import { useWritesRefusedIn } from '@/hooks/useCanCreate'
import { podChatNotes, podNeedsALook } from '@/utils/aiContext/podCounts'
import { summarizeList } from '@/utils/aiContext/summarizeList'
import { buildResourceLink } from '@/utils/resourceLink'
import { Plus, RefreshCw } from '@/components/ui/icons'
import { labelSelectorRefused, type SortKey } from './pods/podHelpers'
import { PodFilters } from './pods/PodFilters'
import { PodTable } from './pods/PodTable'
import { useNamespaceParam } from '@/hooks/useNamespaceParam'
import { isFilterFailure, useAppFilter } from '@/hooks/useAppFilter'
import { useSearchParams } from 'react-router-dom'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { useHeldRead } from '@/hooks/useHeldRead'
import { RefreshFailure } from '@/components/RefreshFailure'
import { NOT_COUNTED } from '@/utils/listCounts'
import { keepSameRead } from '@/utils/keepSameRead'
import { queryDefaults, unlessRefused } from '@/services/queryDefaults'
import { StatCards, type StatCardDef } from '@/components/ui/Stat'
import { useStateParam } from '@/hooks/useStateParam'
import { useBulkList } from '../useBulkList'
import type { BulkTarget } from '@/components/bulk/bulkSelection'
import { PageHead } from '@/components/ui/PageHead'
import { ActionButton } from '@/components/ui/ActionButton'
import { Chip, ChipGroup } from '@/components/ui/Chip'
import { LabelPicker } from '@/components/LabelPicker'
import { useLabelConditions } from '@/hooks/useLabelConditions'
import { refocusIfDropped } from '@/utils/focusDrop'
import { writeCondition } from '@/utils/labelSelector'
import { Badge } from '@/components/ui/Badge'
import { useFailedHold } from '@/pages/alerts/useFailedHold'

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
  const { conditions, selector: labelSelector, problem: badLabels, setConditions } = useLabelConditions()
  const labelsButton = useRef<HTMLButtonElement>(null)
  const tookOff = useRef(false)
  useEffect(() => {
    if (!tookOff.current) return
    tookOff.current = false
    refocusIfDropped(document, labelsButton.current)
  }, [labelSelector, badLabels])
  const [sortKey, setSortKey] = useState<SortKey>(null)
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [currentPage, setCurrentPage] = useState(1)
  const [totalRows, setTotalRows] = useState(0)
  const [createDialogOpen, setCreateDialogOpen] = useState(false)

  // the server filters this list: the picker's applications are read by the hook, the filter goes with the page
  const app = useSearchParams()[0].get('app') ?? ''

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

  const { containerRef: tableContainerRef, bodyRef: tableBodyRef, theadRef, firstRowRef, rowsPerPage: fitted } = useAdaptiveTable({
    recalculationKey: totalRows,
  })
  const { perPage: rowsPerPage, settle } = useFailedHold(fitted)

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
    app: app || undefined,
    state: stateFilter ?? undefined,
    label_selector: labelSelector || undefined,
    sort: sortKey ?? undefined,
    dir: sortKey ? sortDir : undefined,
    offset: blockStart,
    limit: blockLimit,
  }), [selectedNamespace, selectedNamespaces, search, app, stateFilter, labelSelector, sortKey, sortDir, blockStart, blockLimit])
  const pageKey = useMemo(() => ['workloads', 'pods-page', pageParams], [pageParams])

  // A poll sends the revision it has; while nothing a row shows changed the server
  // answers "unchanged" and the page keeps what it has. The rows stay while another page or order of them loads;
  // another namespace or search waits for its own answer.
  const { data: answer, isLoading: isLoadingPods, isFetching, error: pageError, errorUpdatedAt: pageErrorAt } = useQuery({
    queryKey: pageKey,
    // a label condition that cannot be read is not the same as none: nothing is asked for it
    enabled: !badLabels,
    queryFn: ({ signal }) => readPodPageSince(queryClient, pageKey, pageParams, false, signal),
    // the filter's own failures end here: tried again, a lasting 202 would be waited out twice
    retry: (count, error) => !isFilterFailure(error) && !labelSelectorRefused(error) && queryDefaults.retry(count, error),
    placeholderData: keepSameRead(pageKey, ['offset', 'limit', 'sort', 'dir']),
    refetchInterval: (query) => unlessRefused(query.state.error, podPagePollEvery(query.state.data)),
  })
  settle(!!pageError, isFetching)
  // the failure line keeps the time the reads began to fail
  const pageRead = useHeldRead({ data: answer, error: pageError, isError: !!pageError, errorUpdatedAt: pageErrorAt }, pageKey)
  // A server from before app= answers every pod: not one of its rows is the application's, so none is shown or chosen
  const unfiltered = !!app && !!answer?.items && answer.unchanged !== true && answer.filters?.app !== app
  const page = answer?.items && !unfiltered && !badLabels ? answer : undefined
  const appFilter = useAppFilter('pods', { namespace: selectedNamespace, namespaces: selectedNamespaces, reading: !!app && isLoadingPods, failure: pageError, holding: !!page, total: page?.total })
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
        labelClass: countsTheChoice && v > 0 ? color : 'text-fg-neutral-muted',
        boxClass: 'border-l first:border-l-0 border-stroke-neutral-subtle/70',
      })
      return [
        card(null, tr('pods.stats.total', 'Total'), podStats.total, 'text-fg-neutral-muted'),
        card('ready', tr('pods.stats.ready', 'Ready'), podStats.ready, 'text-fg-positive-contrast'),
        card('not_ready', tr('pods.stats.notReady', 'Not ready'), podStats.notReady, 'text-fg-warning-contrast'),
        card('pending', tr('pods.stats.pending', 'Pending'), podStats.pending, 'text-fg-warning-contrast'),
        card('terminating', tr('pods.stats.terminating', 'Terminating'), podStats.terminating, 'text-fg-warning-contrast'),
        card('error', tr('pods.stats.error', 'Error'), podStats.error, 'text-summary-text-error'),
        card('restarted', tr('pods.stats.restarted', 'Restarted'), podStats.restarted, 'text-fg-neutral-muted'),
        card('completed', tr('pods.stats.completed', 'Completed'), podStats.completed, 'text-fg-neutral-muted'),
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
  }, [searchQuery, selectedNamespace, selectedNamespaces, stateFilter, labelSelector, app])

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
    scope: [search, [...selectedNamespaces].sort().join(','), app, unfiltered ? 'unfiltered' : '', stateFilter ?? '', labelSelector].join('|'),
    rows: page?.items ?? [],
    complete: !!page && blockStart === 0 && page.items.length >= page.total,
    pageRows: pagedPods,
    target: podTarget,
    reread: () => { void queryClient.invalidateQueries({ queryKey: ['workloads', 'pods-page'] }) },
  })

  // the server's watch has stopped keeping the rows up: said on the page and to the floating chat
  const readAt = page?.read_at
  const stoppedText = readAt ? tr('pods.readAtStopped', 'Read up to {{time}}. Updates from the cluster have stopped, so what happened after that may not be here.', { time: formatTime(readAt) }) : undefined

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
    // what the cards do not say ("-") is not told either
    const summary = countsTheChoice ? `${prefix}${nsLabel} Pod: ${podStats.total} (Ready ${podStats.ready}${alert})` : `${nsLabel} Pods`

    return {
      source: 'base' as const,
      summary: stoppedText ? `${summary}. ${stoppedText}` : summary,
      data: {
        ...(readAt ? { rows_read_at: readAt, rows_stale: stoppedText } : {}),
        filters: {
          namespace: selectedNamespaces.length > 1 ? selectedNamespaces.join(',') : selectedNamespace,
          search: searchQuery || undefined,
          ...appFilter.ai.filters,
          state: stateFilter ?? undefined,
          label_selector: labelSelector || undefined,
        },
        ...appFilter.ai.data,
        ...bulk.chat,
        stats_not_counted: countsTheChoice ? undefined : 'this server does not filter by several namespaces: the rows and total_count are of more than the choice, and the screen shows "-" for the counts',
        stats: !countsTheChoice ? undefined : {
          total: podStats.total,
          ready: podStats.ready,
          not_ready: podStats.notReady,
          pending: podStats.pending,
          terminating: podStats.terminating,
          error: podStats.error,
          restarted: podStats.restarted,
          completed: podStats.completed,
          top_reasons: podStats.topReasons.map(([reason, count]) => ({ reason, count })),
          top_reasons_are: podStats.topReasons.length < 4 ? undefined : 'the four most frequent statuses only',
        },
        ...summarizeList(pagedPods as unknown as Record<string, unknown>[], {
          total: shownTotal,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'namespace', 'phase', 'status', 'ready', 'restart_count', 'node_name'],
          filterProblematic: (p) => podNeedsALook(p as unknown as PodListRow),
          interpretsWholeList: true,
          // the server's reasons are counted before the state filter, and an older server counts other namespaces too
          interpret: (items) => podChatNotes(items as unknown as PodListRow[], stateFilter || !countsTheChoice ? [] : podStats.topReasons, pagedPods.length >= shownTotal),
          linkBuilder: (p) => {
            const pod = p as unknown as PodListRow
            return buildResourceLink('Pod', pod.namespace, pod.name)
          },
        }),
      },
    }
  }, [page, pagedPods, shownTotal, currentPage, rowsPerPage, selectedNamespace, selectedNamespaces, searchQuery, podStats, stateFilter, labelSelector, bulk.chat, countsTheChoice, appFilter.ai, readAt, stoppedText])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() => appFilter.refresh(async () => {
    if (badLabels) return
    // no revision: the page comes whole whatever changed
    try {
      await refreshList(queryClient, pageKey, () => untilRead((again) => api.getPodPage({ ...pageParams, refresh: app && !again ? '1' : undefined }), stillReading))
    } catch (error) {
      // the filter says its own failure, once
      if (!isFilterFailure(error)) throw error
    }
  }))

  const showNamespaceColumn = selectedNamespace === 'all'
  // the chip or the link pressed is gone with the conditions it took off: the focus goes to the choice's button
  const takeOff = (next: typeof conditions) => { tookOff.current = true; setConditions(next) }
  // the screen read the conditions and the server did not
  const refusedLabels = !!labelSelector && labelSelectorRefused(pageError)
  // rows kept from before a read that failed say so, unless the application filter or the label line above them does
  const readFailed = page && !isFilterFailure(pageError) && !refusedLabels ? pageRead.failure : null
  const labelScope = [...selectedNamespaces].sort().join(',')
  const labelParams = selectedNamespaces.length > 1 ? { namespaces: labelScope } : { namespace: labelScope || undefined }

  return (
    <div className="flex flex-col h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))] gap-4">
      <PageHead className="items-center shrink-0"
        title={tr('pods.title', 'Pods')}
        description={tr('pods.subtitle', 'Inspect pod health and placement across namespaces.')}
        actions={<>
          {canCreate && (
            <ActionButton variant="brandSolid"
              onClick={() => setCreateDialogOpen(true)}>
              <Plus className="w-4 h-4" />
              {tr('pods.create', 'Create Pod')}
            </ActionButton>
          )}
          <ActionButton
            onClick={handleRefresh}
            disabled={isRefreshing}
            loading={isRefreshing}
            title={tr('pods.forceRefreshTitle', 'Force refresh')}>
            <RefreshCw className="w-4 h-4" />
            {tr('pods.refresh', 'Refresh')}
          </ActionButton>
        </>}
      />

      <RefreshFailure failure={refreshFailure ?? readFailed} />
      {readAt && (
        <p className="shrink-0 text-xs text-fg-warning" data-testid="pods-read-at" title={absoluteTitle(readAt)}>{stoppedText}</p>
      )}

      <PodFilters
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        selectedNamespace={selectedNamespace}
        setSelectedNamespace={setSelectedNamespace}
        selectedNamespaces={selectedNamespaces}
        namespaces={namespaces}
        searchPlaceholder={tr('pods.searchPlaceholder', 'Search name, namespace, node or IP…')}
        allNamespacesLabel={tr('pods.allNamespaces', 'All namespaces')}
        app={appFilter.picker}
        besideSearch={
          <LabelPicker
            buttonRef={labelsButton}
            conditions={conditions}
            onChange={setConditions}
            scope={labelScope}
            readNames={(q, signal) => api.getPodLabels<PodLabelNames>({ ...labelParams, q }, signal)}
            readValues={(key, q, signal) => api.getPodLabels<PodLabelValues>({ ...labelParams, key, q }, signal)}
          />
        }
      />

      {conditions.length > 0 && (
        <ChipGroup aria-label={tr('pods.labels.panel', 'Labels')} className="shrink-0" data-testid="pods-label-chips">
          {conditions.map((condition, i) => {
            const text = writeCondition(condition)
            return (
              <Chip key={text} title={text} className="max-w-full min-w-0" removeLabel={t('ui.removeItem', { item: text })}
                onRemove={() => takeOff(conditions.filter((_, at) => at !== i))}>
                <span className="min-w-0 truncate font-mono">{text}</span>
              </Chip>
            )
          })}
          <LinkButton size="sm" className="mr-1" onClick={() => takeOff([])} data-testid="pods-labels-clear">{t('pods.labels.clear')}</LinkButton>
          {conditions.length > 1 && <span className="text-xs text-fg-neutral-muted">{t('pods.labels.all')}</span>}
        </ChipGroup>
      )}

      {refusedLabels && <p role="alert" className="text-sm text-fg-critical-contrast shrink-0" data-testid="pods-labels-refused">{t('pods.labels.badForm')}</p>}

      {badLabels && (
        <Callout tone="warning" role="status" data-testid="pods-labels-bad" className="shrink-0">
          <p className="break-all">{t('pods.labels.badAddress', { text: badLabels })}</p>
          <LinkButton onClick={() => takeOff([])} data-testid="pods-labels-clear">{t('pods.labels.clear')}</LinkButton>
        </Callout>
      )}

      {selectedNamespaces.length > 1 && page && !page.unchanged && !page.filters?.namespaces?.length && (
        <p role="status" className="text-sm text-fg-warning-contrast shrink-0">
          {tr('pods.noSeveralNamespaces', 'This server does not filter by several namespaces.')}
        </p>
      )}

      {appFilter.notes}

      {unfiltered && (
        <Callout tone="warning" role="status" data-testid="pods-no-app-filter" className="shrink-0">
          <p>{tr('pods.noAppFilter', 'This server does not filter by application.')}</p>
          <LinkButton onClick={appFilter.clear} data-testid="app-filter-clear">{tr('applications.filter.clear', 'Clear the application filter')}</LinkButton>
        </Callout>
      )}

      {search && page && (
        <p className="text-sm text-fg-neutral-muted shrink-0">
          {tr('pods.matchCount', '{{count}} pod{{suffix}} match.', {
            count: shownTotal,
            suffix: shownTotal === 1 ? '' : 's',
          })}
        </p>
      )}

      {!badLabels && (
        <StatCards
          cards={summaryCards}
          active={stateFilter}
          onPick={setStateFilter}
          className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-8 shrink-0"
          testId="pods-stat-cards"
        />
      )}

      {countsTheChoice && podStats.topReasons.length > 0 && (
        <div className="shrink-0">
          <div className="text-xs text-fg-neutral-muted mb-2">{tr('pods.topStatusReasons', 'Top status reasons')}</div>
          <div className="flex flex-wrap gap-2">
            {podStats.topReasons.map(([reason, count]) => (
              <Badge key={reason} className="font-mono">
                {reason}: {count}
              </Badge>
            ))}
          </div>
        </div>
      )}

      {!appFilter.failed && bulk.bar}

      {!appFilter.failed && !unfiltered && !badLabels && (
        <PodTable
          bulk={bulk.column}
          pagedPods={pagedPods}
          sortedPodsLength={shownTotal}
          isLoadingPods={isLoadingPods || appFilter.reading}
          showNamespaceColumn={showNamespaceColumn}
          sortKey={sortKey}
          setSortKey={setSortKey}
          sortDir={sortDir}
          setSortDir={setSortDir}
          currentPage={currentPage}
          setCurrentPage={setCurrentPage}
          searching={!!search || !!app || !!labelSelector}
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
      )}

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
