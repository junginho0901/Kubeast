import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type DaemonSetInfo } from '@/services/api'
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
import { Plus, RefreshCw } from '@/components/ui/icons'
import { parseAgeSeconds, type SortKey } from './daemonsets/daemonSetHelpers'
import { applyDaemonSetWatchEvent } from './daemonsets/daemonSetWatchNormalize'
import { DaemonSetFilters } from './daemonsets/DaemonSetFilters'
import { DaemonSetTable } from './daemonsets/DaemonSetTable'
import { workloadStatusText } from '@/utils/workloadStatus'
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

export default function DaemonSets() {
  const queryClient = useQueryClient()
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })
  const { open: openDetail } = useResourceDetail()

  const [searchQuery, setSearchQuery] = useState('')
  const [selectedNamespace, setSelectedNamespace, selectedNamespaces] = useNamespaceParam()
  const [stateFilter, setStateFilter] = useStateParam(stateIds(WORKLOAD_STATES))
  const [sortKey, setSortKey] = useState<SortKey>(null)
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [currentPage, setCurrentPage] = useState(1)
  const [createDialogOpen, setCreateDialogOpen] = useState(false)

  const { data: namespaces } = useQuery({
    queryKey: ['namespaces'],
    queryFn: () => api.getNamespaces(),
    staleTime: 30000,
  })

  const { data: listed, isLoading } = useQuery({
    select: namespaceSelect(selectedNamespaces),
    queryKey: ['workloads', 'daemonsets', selectedNamespace],
    queryFn: rowsFirst(() => (
      selectedNamespace === 'all'
        ? api.getAllDaemonSets(false)
        : api.getDaemonSets(selectedNamespace, false)
    )),
  })
  const appFilter = useAppFilter('daemonsets', { namespace: selectedNamespace, rows: listed, listKey: ['workloads', 'daemonsets', selectedNamespace] })
  const daemonsets = appFilter.rows
  const { has } = usePermission()
  const writesRefused = useWritesRefusedIn()
  const canCreate = has('resource.daemonset.create') && !writesRefused(selectedNamespace)

  useKubeWatchList({
    enabled: true,
    queryKey: ['workloads', 'daemonsets', selectedNamespace],
    path: selectedNamespace === 'all'
      ? '/apis/apps/v1/daemonsets'
      : `/apis/apps/v1/namespaces/${selectedNamespace}/daemonsets`,
    query: 'watch=1',
    applyEvent: (prev, event) => applyDaemonSetWatchEvent(prev as DaemonSetInfo[] | undefined, event),
    gatherEveryMs: LIST_GATHER_MS,
  })

  const filteredDaemonSets = useMemo(() => {
    if (!Array.isArray(daemonsets)) return [] as DaemonSetInfo[]
    if (!searchQuery.trim()) return daemonsets
    const q = searchQuery.toLowerCase()
    const label = (k: string, f: string) => t(k, { defaultValue: f })
    return daemonsets.filter((daemonset) => {
      const selectorText = Object.entries(daemonset.node_selector || {})
        .map(([key, value]) => `${key}=${value}`)
        .join(',')
      const imagesText = (daemonset.images || []).join(',')
      return daemonset.name.toLowerCase().includes(q)
        || daemonset.namespace.toLowerCase().includes(q)
        || workloadStatusText(label, daemonset.status).includes(q)
        || selectorText.toLowerCase().includes(q)
        || imagesText.toLowerCase().includes(q)
    })
  }, [daemonsets, searchQuery, t])

  // the cards count the searched rows before a state is applied; the filter a pressed card makes is the same function
  const summary = useMemo(() => {
    const counts = stateCounts(filteredDaemonSets, WORKLOAD_STATES)
    return { total: filteredDaemonSets.length, healthy: counts.healthy, idle: counts.idle, degraded: counts.degraded, unavailable: counts.unavailable }
  }, [filteredDaemonSets])
  const cards = countsOf(daemonsets, summary)
  const stateDaemonSets = useMemo(() => rowsInState(filteredDaemonSets, WORKLOAD_STATES, stateFilter), [filteredDaemonSets, stateFilter])

  const sortedDaemonSets = useMemo(() => {
    if (!sortKey) return stateDaemonSets
    const list = [...stateDaemonSets]

    const getValue = (daemonset: DaemonSetInfo): string | number => {
      switch (sortKey) {
        case 'name':
          return daemonset.name
        case 'ready':
          return daemonset.desired === 0 ? 0 : (daemonset.ready || 0) / daemonset.desired
        case 'current':
          return daemonset.current || 0
        case 'desired':
          return daemonset.desired || 0
        case 'updated':
          return daemonset.updated || 0
        case 'available':
          return daemonset.available || 0
        case 'status':
          return daemonset.status || ''
        case 'images':
          return (daemonset.images || []).join(',')
        case 'age':
          return parseAgeSeconds(daemonset.created_at)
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
  }, [stateDaemonSets, sortDir, sortKey])

  const { containerRef: tableContainerRef, bodyRef: tableBodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({
    recalculationKey: sortedDaemonSets.length,
  })
  const totalPages = Math.max(1, Math.ceil(sortedDaemonSets.length / rowsPerPage))

  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery, selectedNamespace, selectedNamespaces, stateFilter, appFilter.app])

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages)
    }
  }, [currentPage, totalPages])

  const pagedDaemonSets = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sortedDaemonSets.slice(start, start + rowsPerPage)
  }, [sortedDaemonSets, currentPage, rowsPerPage])

  const bulk = useBulkList<DaemonSetInfo>({
    kind: 'DaemonSet',
    scope: bulkScope(searchQuery.trim(), selectedNamespaces, stateFilter, appFilter.app),
    rows: sortedDaemonSets,
    complete: Array.isArray(daemonsets),
    pageRows: pagedDaemonSets,
    target: workloadTarget,
    reread: noReread,
  })

  // 플로팅 AI 위젯용 스냅샷
  const aiSnapshot = useMemo(() => {
    if (!Array.isArray(daemonsets)) return null
    const nsLabel = selectedNamespaces.length > 1 ? selectedNamespaces.join(', ') : selectedNamespace === 'all' ? 'all namespaces' : selectedNamespace
    const total = daemonsets.length
    const unavailable = daemonsets.filter((d) => d.unavailable > 0 || d.misscheduled > 0).length
    const prefix = unavailable > 0 ? '⚠️ ' : ''
    return {
      source: 'base' as const,
      summary: `${prefix}${nsLabel} DaemonSet: ${total}${unavailable ? ` (problem ${unavailable})` : ''}`,
      data: {
        filters: { namespace: selectedNamespaces.length > 1 ? selectedNamespaces.join(',') : selectedNamespace, search: searchQuery || undefined, ...appFilter.ai.filters, state: stateFilter ?? undefined },
        ...appFilter.ai.data,
        stats: { total, unavailable },
        ...bulk.chat,
        ...summarizeList(pagedDaemonSets as unknown as Record<string, unknown>[], {
          total: sortedDaemonSets.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'namespace', 'desired', 'current', 'ready', 'updated', 'available', 'unavailable', 'status'],
          filterProblematic: (d) => {
            const ds = d as unknown as DaemonSetInfo
            return ds.unavailable > 0 || ds.misscheduled > 0 || ds.ready < ds.desired
          },
          linkBuilder: (d) => {
            const ds = d as unknown as DaemonSetInfo
            return buildResourceLink('DaemonSet', ds.namespace, ds.name)
          },
        }),
      },
    }
  }, [daemonsets, pagedDaemonSets, sortedDaemonSets.length, currentPage, rowsPerPage, selectedNamespace, selectedNamespaces, searchQuery, stateFilter, bulk.chat, appFilter.ai])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    appFilter.refresh(() => refreshList(queryClient, ['workloads', 'daemonsets', selectedNamespace], () => selectedNamespace === 'all'
      ? api.getAllDaemonSets(true)
      : api.getDaemonSets(selectedNamespace, true))))

  const createDaemonSetYamlTemplate = useMemo(() => {
    const ns = selectedNamespace !== 'all' ? selectedNamespace : 'default'
    return `apiVersion: apps/v1
kind: DaemonSet
metadata:
  name: sample-daemonset
  namespace: ${ns}
  labels:
    app: sample-daemon
spec:
  selector:
    matchLabels:
      app: sample-daemon
  template:
    metadata:
      labels:
        app: sample-daemon
    spec:
      containers:
        - name: sample-daemon
          image: nginx:stable
          ports:
            - containerPort: 80
  updateStrategy:
    type: RollingUpdate
`
  }, [selectedNamespace])

  const showNamespaceColumn = selectedNamespace === 'all'

  return (
    <div className="flex flex-col h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))] gap-4">
      <PageHead className="items-center shrink-0"
        title={tr('daemonsets.title', 'DaemonSets')}
        description={tr('daemonsets.subtitle', 'Inspect scheduling health for DaemonSets across namespaces.')}
        actions={<>
          {canCreate && (
            <ActionButton variant="brandSolid"
              onClick={() => setCreateDialogOpen(true)}>
              <Plus className="w-4 h-4" />
              {tr('daemonsets.create', 'Create DaemonSet')}
            </ActionButton>
          )}
          <ActionButton
            onClick={handleRefresh}
            disabled={isRefreshing}
            loading={isRefreshing}
            title={tr('daemonsets.refreshTitle', 'Force refresh')}>
            <RefreshCw className="w-4 h-4" />
            {tr('daemonsets.refresh', 'Refresh')}
          </ActionButton>
        </>}
      />

      <RefreshFailure failure={refreshFailure} />

      <DaemonSetFilters
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        selectedNamespace={selectedNamespace}
        setSelectedNamespace={setSelectedNamespace}
        selectedNamespaces={selectedNamespaces}
        namespaces={namespaces}
        searchPlaceholder={tr('daemonsets.searchPlaceholder', 'Search daemonsets by name, namespace, status, selector or image…')}
        allNamespacesLabel={tr('daemonsets.allNamespaces', 'All namespaces')}
        app={appFilter.picker}
      />

      {appFilter.notes}

      <StatCards
        cards={[
          { state: null, label: tr('daemonsets.stats.total', 'Total'), value: cards.total, labelClass: 'text-fg-neutral-muted' },
          { state: 'healthy', label: tr('daemonsets.stats.healthy', 'Healthy'), value: cards.healthy, labelClass: 'text-fg-positive-contrast' },
          { state: 'idle', label: tr('daemonsets.stats.idle', 'Idle'), value: cards.idle, labelClass: 'text-fg-neutral-muted' },
          { state: 'degraded', label: tr('daemonsets.stats.degraded', 'Degraded'), value: cards.degraded, labelClass: 'text-fg-warning-contrast' },
          { state: 'unavailable', label: tr('daemonsets.stats.unavailable', 'Unavailable'), value: cards.unavailable, labelClass: 'text-fg-critical-contrast' },
        ]}
        active={stateFilter}
        onPick={setStateFilter}
        className="grid grid-cols-2 md:grid-cols-5 shrink-0"
        testId="daemonsets-stat-cards"
      />

      {searchQuery && (
        <p className="text-sm text-fg-neutral-muted shrink-0">
          {tr('daemonsets.matchCount', '{{count}} daemonset{{suffix}} match.', {
            count: filteredDaemonSets.length,
            suffix: filteredDaemonSets.length === 1 ? '' : 's',
          })}
        </p>
      )}

      {!appFilter.failed && bulk.bar}

      {!appFilter.failed && (
        <DaemonSetTable
          bulk={bulk.column}
          pagedDaemonSets={pagedDaemonSets}
          sortedDaemonSetsLength={sortedDaemonSets.length}
          isLoading={isLoading || appFilter.reading}
          showNamespaceColumn={showNamespaceColumn}
          sortKey={sortKey}
          setSortKey={setSortKey}
          sortDir={sortDir}
          setSortDir={setSortDir}
          currentPage={currentPage}
          setCurrentPage={setCurrentPage}
          searching={!!searchQuery.trim() || !!appFilter.app}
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
          title={tr('daemonsets.createTitle', 'Create DaemonSet from YAML')}
          initialYaml={createDaemonSetYamlTemplate}
          namespace={selectedNamespace !== 'all' ? selectedNamespace : undefined}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => {
            queryClient.invalidateQueries({ queryKey: ['workloads', 'daemonsets'] })
          }}
        />
      )}
    </div>
  )
}
