import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Plus, RefreshCw } from '@/components/ui/icons'
import { api, type StatefulSetInfo } from '@/services/api'
import { LIST_GATHER_MS, useKubeWatchList } from '@/services/useKubeWatchList'
import { rowsFirst } from '@/services/firstRows'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import ResourceYamlCreateDialog from '@/components/ResourceYamlCreateDialog'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { useAIContext } from '@/hooks/useAIContext'
import { usePermission } from '@/hooks/usePermission'
import { useWritesRefusedIn } from '@/hooks/useCanCreate'
import { summarizeList } from '@/utils/aiContext/summarizeList'
import { buildResourceLink } from '@/utils/resourceLink'
import { parseAgeSeconds, type SortKey } from './statefulsets/statefulSetHelpers'
import { StatefulSetFilters } from './statefulsets/StatefulSetFilters'
import { StatefulSetTable } from './statefulsets/StatefulSetTable'
import { namespaceSelect, useNamespaceParam } from '@/hooks/useNamespaceParam'
import { useAppFilter } from '@/hooks/useAppFilter'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { RefreshFailure } from '@/components/RefreshFailure'
import { countsOf } from '@/utils/listCounts'
import { bulkScope, noReread, useBulkList, workloadTarget } from '../useBulkList'
import { StatCards } from '@/components/ui/Stat'
import { useStateParam } from '@/hooks/useStateParam'
import { WORKLOAD_STATES, rowsInState, stateCounts, stateIds } from './stateCards'
import { PageHead } from '@/components/ui/PageHead'
import { ActionButton } from '@/components/ui/ActionButton'

export default function StatefulSets() {
  const queryClient = useQueryClient()
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })
  const { open: openDetail } = useResourceDetail()

  const [searchQuery, setSearchQuery] = useState('')
  const [selectedNamespace, setSelectedNamespace, selectedNamespaces] = useNamespaceParam()
  const [createDialogOpen, setCreateDialogOpen] = useState(false)
  const [currentPage, setCurrentPage] = useState(1)
  const [stateFilter, setStateFilter] = useStateParam(stateIds(WORKLOAD_STATES))
  const [sortKey, setSortKey] = useState<SortKey>(null)
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const { has } = usePermission()
  const writesRefused = useWritesRefusedIn()
  const canWrite = has('resource.statefulset.create') && !writesRefused(selectedNamespace)

  const { data: namespaces } = useQuery({
    queryKey: ['namespaces'],
    queryFn: () => api.getNamespaces(),
  })

  const listQueryKey = ['workloads', 'statefulsets', selectedNamespace]
  const { data: listed, isLoading } = useQuery({
    select: namespaceSelect(selectedNamespaces),
    queryKey: listQueryKey,
    queryFn: rowsFirst(() => {
      if (selectedNamespace === 'all') return api.getAllStatefulSets(false)
      return api.getStatefulSets(selectedNamespace, false)
    }),
  })
  const appFilter = useAppFilter('statefulsets', { namespace: selectedNamespace, rows: listed, listKey: listQueryKey })
  const statefulsets = appFilter.rows

  useKubeWatchList({
    enabled: true,
    queryKey: listQueryKey,
    path: selectedNamespace === 'all'
      ? '/apis/apps/v1/statefulsets'
      : `/apis/apps/v1/namespaces/${selectedNamespace}/statefulsets`,
    query: 'watch=1',
    gatherEveryMs: LIST_GATHER_MS,
  })

  const filtered = useMemo(() => {
    const items = Array.isArray(statefulsets) ? statefulsets : []
    if (!searchQuery.trim()) return items
    const q = searchQuery.toLowerCase()
    return items.filter((sts) => sts.name.toLowerCase().includes(q) || sts.namespace.toLowerCase().includes(q))
  }, [statefulsets, searchQuery])

  // the cards count the searched rows before a state is applied; the filter a pressed card makes is the same function
  const summary = useMemo(() => {
    const counts = stateCounts(filtered, WORKLOAD_STATES)
    return { total: filtered.length, healthy: counts.healthy, idle: counts.idle, degraded: counts.degraded, unavailable: counts.unavailable }
  }, [filtered])
  const cards = countsOf(statefulsets, summary)
  const stateRows = useMemo(() => rowsInState(filtered, WORKLOAD_STATES, stateFilter), [filtered, stateFilter])

  const sorted = useMemo(() => {
    if (!sortKey) return stateRows
    const list = [...stateRows]
    const getValue = (sts: StatefulSetInfo): string | number => {
      switch (sortKey) {
        case 'name':
          return sts.name
        case 'ready':
          return (sts.replicas || 0) === 0 ? 0 : (sts.ready_replicas || 0) / (sts.replicas || 1)
        case 'upToDate':
          return (sts.replicas || 0) === 0 ? 0 : (sts.updated_replicas ?? sts.current_replicas ?? 0) / (sts.replicas || 1)
        case 'available':
          return sts.available_replicas || 0
        case 'status':
          return String(sts.status || '')
        case 'age':
          return parseAgeSeconds(sts.created_at)
        case 'service':
          return String(sts.service_name || '')
        default:
          return ''
      }
    }
    list.sort((a, b) => {
      const av = getValue(a)
      const bv = getValue(b)
      if (typeof av === 'number' && typeof bv === 'number') {
        return sortDir === 'asc' ? av - bv : bv - av
      }
      return sortDir === 'asc'
        ? String(av).localeCompare(String(bv))
        : String(bv).localeCompare(String(av))
    })
    return list
  }, [stateRows, sortKey, sortDir])

  const { containerRef: tableContainerRef, bodyRef: tableBodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({
    recalculationKey: sorted.length,
  })
  const totalPages = Math.max(1, Math.ceil(sorted.length / rowsPerPage))
  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery, selectedNamespace, selectedNamespaces, stateFilter, appFilter.app])
  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages)
  }, [currentPage, totalPages])

  const paged = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sorted.slice(start, start + rowsPerPage)
  }, [sorted, currentPage, rowsPerPage])

  const bulk = useBulkList<StatefulSetInfo>({
    kind: 'StatefulSet',
    scope: bulkScope(searchQuery.trim(), selectedNamespaces, stateFilter, appFilter.app),
    rows: sorted,
    complete: Array.isArray(statefulsets),
    pageRows: paged,
    target: workloadTarget,
    reread: noReread,
  })

  // 플로팅 AI 위젯용 스냅샷
  const aiSnapshot = useMemo(() => {
    if (!Array.isArray(statefulsets)) return null
    const nsLabel = selectedNamespaces.length > 1 ? selectedNamespaces.join(', ') : selectedNamespace === 'all' ? 'all namespaces' : selectedNamespace
    const unhealthy = summary.degraded + summary.unavailable
    const prefix = summary.unavailable > 0 ? '⚠️ ' : ''
    return {
      source: 'base' as const,
      summary: `${prefix}${nsLabel} StatefulSet: ${summary.total} (Healthy ${summary.healthy}${unhealthy ? `, problem ${unhealthy}` : ''})`,
      data: {
        filters: { namespace: selectedNamespaces.length > 1 ? selectedNamespaces.join(',') : selectedNamespace, search: searchQuery || undefined, ...appFilter.ai.filters, state: stateFilter ?? undefined },
        ...appFilter.ai.data,
        stats: summary,
        ...bulk.chat,
        ...summarizeList(paged as unknown as Record<string, unknown>[], {
          total: sorted.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'namespace', 'replicas', 'ready_replicas', 'available_replicas', 'status'],
          filterProblematic: (s) => {
            const st = String((s as unknown as StatefulSetInfo).status || '').toLowerCase()
            return st.includes('unavailable') || st.includes('degraded')
          },
          linkBuilder: (s) => {
            const sts = s as unknown as StatefulSetInfo
            return buildResourceLink('StatefulSet', sts.namespace, sts.name)
          },
        }),
      },
    }
  }, [statefulsets, paged, sorted.length, currentPage, rowsPerPage, selectedNamespace, selectedNamespaces, searchQuery, summary, stateFilter, bulk.chat, appFilter.ai])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    appFilter.refresh(() => refreshList(queryClient, listQueryKey, () => selectedNamespace === 'all'
      ? api.getAllStatefulSets(true)
      : api.getStatefulSets(selectedNamespace, true))))

  const initialYaml = useMemo(() => (
`apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: example-statefulset
  namespace: ${selectedNamespace === 'all' ? 'default' : selectedNamespace}
spec:
  serviceName: example-service
  replicas: 1
  selector:
    matchLabels:
      app: example
  template:
    metadata:
      labels:
        app: example
    spec:
      containers:
        - name: app
          image: nginx:stable
          ports:
            - containerPort: 80
`
  ), [selectedNamespace])

  const showNamespaceColumn = selectedNamespace === 'all'

  return (
    <div className="flex flex-col h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))] gap-4">
      <PageHead className="items-center shrink-0"
        title={tr('statefulsets.title', 'StatefulSets')}
        description={tr('statefulsets.subtitle', 'Inspect and manage StatefulSets across namespaces.')}
        actions={<>
          {canWrite && (
            <ActionButton variant="brandSolid"
              onClick={() => setCreateDialogOpen(true)}>
              <Plus className="w-4 h-4" />
              {tr('statefulsets.create', 'Create StatefulSet')}
            </ActionButton>
          )}
          <ActionButton
            onClick={handleRefresh}
            disabled={isRefreshing}
            loading={isRefreshing}
            title={tr('statefulsets.refreshTitle', 'Force refresh')}>
            <RefreshCw className="w-4 h-4" />
            {tr('statefulsets.refresh', 'Refresh')}
          </ActionButton>
        </>}
      />

      <RefreshFailure failure={refreshFailure} />

      <StatefulSetFilters
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        selectedNamespace={selectedNamespace}
        setSelectedNamespace={setSelectedNamespace}
        selectedNamespaces={selectedNamespaces}
        namespaces={namespaces}
        searchPlaceholder={tr('statefulsets.searchPlaceholder', 'Search StatefulSets by name or namespace…')}
        allNamespacesLabel={tr('statefulsets.allNamespaces', 'All namespaces')}
        app={appFilter.picker}
      />

      {appFilter.notes}

      <StatCards
        cards={[
          { state: null, label: tr('statefulsets.stats.total', 'Total'), value: cards.total, labelClass: 'text-fg-neutral-muted' },
          { state: 'healthy', label: tr('statefulsets.stats.healthy', 'Healthy'), value: cards.healthy, labelClass: 'text-fg-positive-contrast' },
          { state: 'idle', label: tr('statefulsets.stats.idle', 'Idle'), value: cards.idle, labelClass: 'text-fg-neutral-muted' },
          { state: 'degraded', label: tr('statefulsets.stats.degraded', 'Degraded'), value: cards.degraded, labelClass: 'text-fg-warning-contrast' },
          { state: 'unavailable', label: tr('statefulsets.stats.unavailable', 'Unavailable'), value: cards.unavailable, labelClass: 'text-fg-critical-contrast' },
        ]}
        active={stateFilter}
        onPick={setStateFilter}
        className="grid grid-cols-2 md:grid-cols-5 shrink-0"
        testId="statefulsets-stat-cards"
      />

      {!appFilter.failed && bulk.bar}

      {!appFilter.failed && (
        <StatefulSetTable
          bulk={bulk.column}
          paged={paged}
          filteredLength={sorted.length}
          isLoading={isLoading || appFilter.reading}
          showNamespaceColumn={showNamespaceColumn}
          sortKey={sortKey}
          setSortKey={setSortKey}
          sortDir={sortDir}
          setSortDir={setSortDir}
          currentPage={currentPage}
          setCurrentPage={setCurrentPage}
          totalPages={totalPages}
          rowsPerPage={rowsPerPage}
          tableContainerRef={tableContainerRef}
          tableBodyRef={tableBodyRef}
          theadRef={theadRef}
          firstRowRef={firstRowRef}
          searching={!!searchQuery.trim() || !!appFilter.app}
          openDetail={openDetail}
          tr={tr}
        />
      )}

      {bulk.dialog}

      {createDialogOpen && (
        <ResourceYamlCreateDialog
          title={tr('statefulsets.createTitle', 'Create StatefulSet from YAML')}
          initialYaml={initialYaml}
          namespace={selectedNamespace !== 'all' ? selectedNamespace : undefined}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={async () => {
            await queryClient.invalidateQueries({ queryKey: listQueryKey })
          }}
        />
      )}
    </div>
  )
}
