import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type ReplicaSetInfo } from '@/services/api'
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
import {
  parseAgeSeconds,
  replicaSetOwner,
  type SortKey,
} from './replicasets/replicaSetHelpers'
import { applyReplicaSetWatchEvent } from './replicasets/replicaSetWatchNormalize'
import { ReplicaSetFilters } from './replicasets/ReplicaSetFilters'
import { ReplicaSetTable } from './replicasets/ReplicaSetTable'
import { workloadStatusText } from '@/utils/workloadStatus'
import { namespaceSelect, useNamespaceParam } from '@/hooks/useNamespaceParam'
import { useAppFilter } from '@/hooks/useAppFilter'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { RefreshFailure } from '@/components/RefreshFailure'
import { countsOf } from '@/utils/listCounts'
import { StatCards } from '@/components/ui/Stat'
import { useStateParam } from '@/hooks/useStateParam'
import { WORKLOAD_STATES, rowsInState, stateCounts, stateIds } from './stateCards'
import { PageHead } from '@/components/ui/PageHead'
import { ActionButton } from '@/components/ui/ActionButton'

export default function ReplicaSets() {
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
    queryKey: ['workloads', 'replicasets', selectedNamespace],
    queryFn: rowsFirst(() => (
      selectedNamespace === 'all'
        ? api.getAllReplicaSets(false)
        : api.getReplicaSets(selectedNamespace, false)
    )),
  })
  const appFilter = useAppFilter('replicasets', { namespace: selectedNamespace, rows: listed, listKey: ['workloads', 'replicasets', selectedNamespace] })
  const replicasets = appFilter.rows
  const { has } = usePermission()
  const writesRefused = useWritesRefusedIn()
  const canCreate = has('resource.replicaset.create') && !writesRefused(selectedNamespace)

  useKubeWatchList({
    enabled: true,
    queryKey: ['workloads', 'replicasets', selectedNamespace],
    path: selectedNamespace === 'all'
      ? '/apis/apps/v1/replicasets'
      : `/apis/apps/v1/namespaces/${selectedNamespace}/replicasets`,
    query: 'watch=1',
    applyEvent: (prev, event) => applyReplicaSetWatchEvent(prev as ReplicaSetInfo[] | undefined, event),
    gatherEveryMs: LIST_GATHER_MS,
  })

  const filteredReplicaSets = useMemo(() => {
    if (!Array.isArray(replicasets)) return [] as ReplicaSetInfo[]
    if (!searchQuery.trim()) return replicasets
    const q = searchQuery.toLowerCase()
    const label = (k: string, f: string) => t(k, { defaultValue: f })
    return replicasets.filter((rs) => {
      const imagesText = (rs.images || []).join(',')
      const containersText = (rs.containers || []).join(',')
      const selectorText = Object.entries(rs.selector || {}).map(([k, v]) => `${k}=${v}`).join(',')
      return rs.name.toLowerCase().includes(q)
        || rs.namespace.toLowerCase().includes(q)
        || replicaSetOwner(rs).toLowerCase().includes(q)
        || workloadStatusText(label, rs.status).includes(q)
        || imagesText.toLowerCase().includes(q)
        || containersText.toLowerCase().includes(q)
        || selectorText.toLowerCase().includes(q)
    })
  }, [replicasets, searchQuery, t])

  // Idle is its own card: a Deployment's rollouts leave old ReplicaSets at 0 replicas, which would swell Healthy.
  // The cards count the searched rows before a state is applied; the filter a pressed card makes is the same function.
  const summary = useMemo(() => {
    const counts = stateCounts(filteredReplicaSets, WORKLOAD_STATES)
    return { total: filteredReplicaSets.length, healthy: counts.healthy, idle: counts.idle, degraded: counts.degraded, unavailable: counts.unavailable }
  }, [filteredReplicaSets])
  const cards = countsOf(replicasets, summary)
  const stateReplicaSets = useMemo(() => rowsInState(filteredReplicaSets, WORKLOAD_STATES, stateFilter), [filteredReplicaSets, stateFilter])

  const sortedReplicaSets = useMemo(() => {
    if (!sortKey) return stateReplicaSets
    const list = [...stateReplicaSets]

    const getValue = (rs: ReplicaSetInfo): string | number => {
      switch (sortKey) {
        case 'name':
          return rs.name
        case 'current':
          return rs.current_replicas || 0
        case 'desired':
          return rs.replicas || 0
        case 'ready':
          return rs.ready_replicas || 0
        case 'available':
          return rs.available_replicas || 0
        case 'status':
          return rs.status || ''
        case 'containers':
          return (rs.containers || []).join(',')
        case 'images':
          return (rs.images || []).join(',')
        case 'selector':
          return Object.entries(rs.selector || {}).map(([k, v]) => `${k}=${v}`).join(',')
        case 'age':
          return parseAgeSeconds(rs.created_at)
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
  }, [stateReplicaSets, sortDir, sortKey])

  const { containerRef: tableContainerRef, bodyRef: tableBodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({
    recalculationKey: sortedReplicaSets.length,
  })
  const totalPages = Math.max(1, Math.ceil(sortedReplicaSets.length / rowsPerPage))

  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery, selectedNamespace, selectedNamespaces, stateFilter, appFilter.app])

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages)
    }
  }, [currentPage, totalPages])

  const pagedReplicaSets = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sortedReplicaSets.slice(start, start + rowsPerPage)
  }, [sortedReplicaSets, currentPage, rowsPerPage])

  // 플로팅 AI 위젯용 스냅샷
  const aiSnapshot = useMemo(() => {
    if (!Array.isArray(replicasets)) return null
    const nsLabel = selectedNamespaces.length > 1 ? selectedNamespaces.join(', ') : selectedNamespace === 'all' ? 'all namespaces' : selectedNamespace
    const total = replicasets.length
    return {
      source: 'base' as const,
      summary: `${nsLabel} ReplicaSet: ${total}`,
      data: {
        filters: { namespace: selectedNamespaces.length > 1 ? selectedNamespaces.join(',') : selectedNamespace, search: searchQuery || undefined, ...appFilter.ai.filters, state: stateFilter ?? undefined },
        ...appFilter.ai.data,
        stats: { total },
        ...summarizeList(pagedReplicaSets as unknown as Record<string, unknown>[], {
          total: sortedReplicaSets.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'namespace', 'replicas', 'current_replicas', 'ready_replicas', 'available_replicas', 'owner_deployment', 'status'],
          linkBuilder: (r) => {
            const rs = r as unknown as ReplicaSetInfo
            return buildResourceLink('ReplicaSet', rs.namespace, rs.name)
          },
        }),
      },
    }
  }, [replicasets, pagedReplicaSets, sortedReplicaSets.length, currentPage, rowsPerPage, selectedNamespace, selectedNamespaces, searchQuery, stateFilter, appFilter.ai])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    appFilter.refresh(() => refreshList(queryClient, ['workloads', 'replicasets', selectedNamespace], () => selectedNamespace === 'all'
      ? api.getAllReplicaSets(true)
      : api.getReplicaSets(selectedNamespace, true))))

  const createReplicaSetYamlTemplate = useMemo(() => {
    const ns = selectedNamespace !== 'all' ? selectedNamespace : 'default'
    return `apiVersion: apps/v1
kind: ReplicaSet
metadata:
  name: sample-replicaset
  namespace: ${ns}
  labels:
    app: sample-replicaset
spec:
  replicas: 2
  selector:
    matchLabels:
      app: sample-replicaset
  template:
    metadata:
      labels:
        app: sample-replicaset
    spec:
      containers:
        - name: sample
          image: nginx:stable
          ports:
            - containerPort: 80
`
  }, [selectedNamespace])

  const showNamespaceColumn = selectedNamespace === 'all'

  return (
    <div className="flex flex-col h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))] gap-4">
      <PageHead className="items-center shrink-0"
        title={tr('replicasets.title', 'ReplicaSets')}
        description={tr('replicasets.subtitle', 'Inspect and manage ReplicaSets across namespaces.')}
        actions={<>
          {canCreate && (
            <ActionButton variant="brandSolid"
              onClick={() => setCreateDialogOpen(true)}>
              <Plus className="w-4 h-4" />
              {tr('replicasets.create', 'Create ReplicaSet')}
            </ActionButton>
          )}
          <ActionButton
            onClick={handleRefresh}
            disabled={isRefreshing}
            loading={isRefreshing}
            title={tr('replicasets.refreshTitle', 'Force refresh')}>
            <RefreshCw className="w-4 h-4" />
            {tr('replicasets.refresh', 'Refresh')}
          </ActionButton>
        </>}
      />

      <RefreshFailure failure={refreshFailure} />

      <ReplicaSetFilters
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        selectedNamespace={selectedNamespace}
        setSelectedNamespace={setSelectedNamespace}
        selectedNamespaces={selectedNamespaces}
        namespaces={namespaces}
        searchPlaceholder={tr('replicasets.searchPlaceholder', 'Search replicasets by name, namespace, owner, status, image, container or selector…')}
        allNamespacesLabel={tr('replicasets.allNamespaces', 'All namespaces')}
        app={appFilter.picker}
      />

      {appFilter.notes}

      <StatCards
        cards={[
          { state: null, label: tr('replicasets.stats.total', 'Total'), value: cards.total, labelClass: 'text-fg-neutral-muted' },
          { state: 'healthy', label: tr('replicasets.stats.healthy', 'Healthy'), value: cards.healthy, labelClass: 'text-fg-positive-contrast' },
          { state: 'idle', label: tr('replicasets.stats.idle', 'Idle'), value: cards.idle, labelClass: 'text-fg-neutral-muted' },
          { state: 'degraded', label: tr('replicasets.stats.degraded', 'Degraded'), value: cards.degraded, labelClass: 'text-fg-warning-contrast' },
          { state: 'unavailable', label: tr('replicasets.stats.unavailable', 'Unavailable'), value: cards.unavailable, labelClass: 'text-fg-critical-contrast' },
        ]}
        active={stateFilter}
        onPick={setStateFilter}
        className="grid grid-cols-2 md:grid-cols-5 shrink-0"
        testId="replicasets-stat-cards"
      />

      {searchQuery && (
        <p className="text-sm text-fg-neutral-muted shrink-0">
          {tr('replicasets.matchCount', '{{count}} replicaset{{suffix}} match.', {
            count: filteredReplicaSets.length,
            suffix: filteredReplicaSets.length === 1 ? '' : 's',
          })}
        </p>
      )}

      {!appFilter.failed && (
        <ReplicaSetTable
          pagedReplicaSets={pagedReplicaSets}
          sortedReplicaSetsLength={sortedReplicaSets.length}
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

      {createDialogOpen && (
        <ResourceYamlCreateDialog
          title={tr('replicasets.createTitle', 'Create ReplicaSet from YAML')}
          initialYaml={createReplicaSetYamlTemplate}
          namespace={selectedNamespace !== 'all' ? selectedNamespace : undefined}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => {
            queryClient.invalidateQueries({ queryKey: ['workloads', 'replicasets'] })
          }}
        />
      )}
    </div>
  )
}
