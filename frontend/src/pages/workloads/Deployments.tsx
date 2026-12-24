import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type DeploymentInfo } from '@/services/api'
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
import { Plus, RefreshCw } from 'lucide-react'
import {
  parseAgeSeconds,
  computeDeploymentStatus,
  classifyDeploymentStatus,
  type SortKey,
} from './deployments/deploymentHelpers'
import { applyDeploymentWatchEvent } from './deployments/deploymentWatchNormalize'
import { DeploymentFilters } from './deployments/DeploymentFilters'
import { DeploymentTable } from './deployments/DeploymentTable'
import { workloadStatusText } from '@/utils/workloadStatus'
import { namespaceSelect, useNamespaceParam } from '@/hooks/useNamespaceParam'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { RefreshFailure } from '@/components/RefreshFailure'
import { countsOf } from '@/utils/listCounts'
import { bulkScope, noReread, useBulkList, workloadTarget } from '../useBulkList'
import { StatCards } from '@/components/StatCards'
import { useStateParam } from '@/hooks/useStateParam'
import { DEPLOYMENT_STATES, rowsInState, stateCounts, stateIds } from './stateCards'

export default function Deployments() {
  const queryClient = useQueryClient()
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })
  const { open: openDetail } = useResourceDetail()

  const [searchQuery, setSearchQuery] = useState('')
  const [selectedNamespace, setSelectedNamespace, selectedNamespaces] = useNamespaceParam()
  const [stateFilter, setStateFilter] = useStateParam(stateIds(DEPLOYMENT_STATES))
  const [sortKey, setSortKey] = useState<SortKey>(null)
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [currentPage, setCurrentPage] = useState(1)
  const [createDialogOpen, setCreateDialogOpen] = useState(false)

  const { data: namespaces } = useQuery({
    queryKey: ['namespaces'],
    queryFn: () => api.getNamespaces(),
    staleTime: 30000,
  })

  const { data: deployments, isLoading } = useQuery({
    select: namespaceSelect(selectedNamespaces),
    queryKey: ['workloads', 'deployments', selectedNamespace],
    queryFn: rowsFirst(() => (
      selectedNamespace === 'all'
        ? api.getAllDeployments(false)
        : api.getDeployments(selectedNamespace, false)
    )),
  })
  const { has } = usePermission()
  const writesRefused = useWritesRefusedIn()
  const canCreate = has('resource.deployment.create') && !writesRefused(selectedNamespace)

  useKubeWatchList({
    enabled: true,
    queryKey: ['workloads', 'deployments', selectedNamespace],
    path: selectedNamespace === 'all'
      ? '/apis/apps/v1/deployments'
      : `/apis/apps/v1/namespaces/${selectedNamespace}/deployments`,
    query: 'watch=1',
    applyEvent: (prev, event) => applyDeploymentWatchEvent(prev as DeploymentInfo[] | undefined, event),
    gatherEveryMs: LIST_GATHER_MS,
  })

  const filteredDeployments = useMemo(() => {
    if (!Array.isArray(deployments)) return [] as DeploymentInfo[]
    if (!searchQuery.trim()) return deployments
    const q = searchQuery.toLowerCase()
    const label = (k: string, f: string) => t(k, { defaultValue: f })
    return deployments.filter((dep) =>
      dep.name.toLowerCase().includes(q) ||
      dep.namespace.toLowerCase().includes(q) ||
      (dep.images?.length ? dep.images : [dep.image || '']).join(' ').toLowerCase().includes(q) ||
      workloadStatusText(label, dep.status).includes(q),
    )
  }, [deployments, searchQuery, t])

  // the cards count the searched rows before a state is applied; the filter a pressed card makes is the same function
  const summary = useMemo(() => {
    const counts = stateCounts(filteredDeployments, DEPLOYMENT_STATES)
    return { total: filteredDeployments.length, healthy: counts.healthy, degraded: counts.degraded, unavailable: counts.unavailable }
  }, [filteredDeployments])
  const cards = countsOf(deployments, summary)
  const stateDeployments = useMemo(() => rowsInState(filteredDeployments, DEPLOYMENT_STATES, stateFilter), [filteredDeployments, stateFilter])

  const sortedDeployments = useMemo(() => {
    if (!sortKey) return stateDeployments
    const list = [...stateDeployments]

    const getValue = (dep: DeploymentInfo): string | number => {
      switch (sortKey) {
        case 'name':
          return dep.name
        case 'ready':
          return dep.replicas === 0 ? 0 : (dep.ready_replicas || 0) / dep.replicas
        case 'updated':
          return dep.updated_replicas || 0
        case 'available':
          return dep.available_replicas || 0
        case 'status':
          return dep.status || ''
        case 'image':
          return dep.image || ''
        case 'age':
          return parseAgeSeconds(dep.created_at)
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
  }, [stateDeployments, sortDir, sortKey])

  const { containerRef: tableContainerRef, bodyRef: tableBodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({
    recalculationKey: sortedDeployments.length,
  })
  const totalPages = Math.max(1, Math.ceil(sortedDeployments.length / rowsPerPage))

  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery, selectedNamespace, selectedNamespaces, stateFilter])

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages)
    }
  }, [currentPage, totalPages])

  const pagedDeployments = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sortedDeployments.slice(start, start + rowsPerPage)
  }, [sortedDeployments, currentPage, rowsPerPage])

  const bulk = useBulkList<DeploymentInfo>({
    kind: 'Deployment',
    scope: bulkScope(searchQuery.trim(), selectedNamespaces, stateFilter),
    rows: sortedDeployments,
    complete: Array.isArray(deployments),
    pageRows: pagedDeployments,
    target: workloadTarget,
    reread: noReread,
  })

  // 플로팅 AI 위젯용 스냅샷
  const aiSnapshot = useMemo(() => {
    if (!Array.isArray(deployments)) return null
    const nsLabel = selectedNamespaces.length > 1 ? selectedNamespaces.join(', ') : selectedNamespace === 'all' ? 'all namespaces' : selectedNamespace
    const unhealthy = summary.degraded + summary.unavailable
    const prefix = summary.unavailable > 0 ? '⚠️ ' : ''
    const summaryText = `${prefix}${nsLabel} Deployment: ${summary.total} (Healthy ${summary.healthy}${unhealthy ? `, problem ${unhealthy}` : ''})`

    const problematic = (d: DeploymentInfo) => {
      const status = d.status || computeDeploymentStatus(d.replicas || 0, d.ready_replicas || 0)
      return classifyDeploymentStatus(status, d) !== 'healthy'
    }

    return {
      source: 'base' as const,
      summary: summaryText,
      data: {
        filters: {
          namespace: selectedNamespaces.length > 1 ? selectedNamespaces.join(',') : selectedNamespace,
          search: searchQuery || undefined,
          state: stateFilter ?? undefined,
        },
        ...bulk.chat,
        stats: {
          total: summary.total,
          healthy: summary.healthy,
          degraded: summary.degraded,
          unavailable: summary.unavailable,
        },
        ...summarizeList(pagedDeployments as unknown as Record<string, unknown>[], {
          total: sortedDeployments.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'namespace', 'replicas', 'ready_replicas', 'updated_replicas', 'available_replicas', 'status', 'image'],
          filterProblematic: (d) => problematic(d as unknown as DeploymentInfo),
          interpret: (items) => {
            const out: string[] = []
            const arr = items as unknown as DeploymentInfo[]
            const unavail = arr.filter((d) => classifyDeploymentStatus(d.status || '', d) === 'unavailable').length
            if (unavail > 0) out.push(`⚠️ ${unavail} Deployment(s) Unavailable`)
            const partial = arr.filter((d) => {
              const ready = d.ready_replicas ?? 0
              const total = d.replicas ?? 0
              return total > 0 && ready < total
            }).length
            if (partial > 0) out.push(`⚠️ ${partial} Deployment(s) with only some replicas ready`)
            return out
          },
          linkBuilder: (d) => {
            const dep = d as unknown as DeploymentInfo
            return buildResourceLink('Deployment', dep.namespace, dep.name)
          },
        }),
      },
    }
  }, [deployments, pagedDeployments, sortedDeployments.length, currentPage, rowsPerPage, selectedNamespace, selectedNamespaces, searchQuery, summary, stateFilter, bulk.chat])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    refreshList(queryClient, ['workloads', 'deployments', selectedNamespace], () => selectedNamespace === 'all'
      ? api.getAllDeployments(true)
      : api.getDeployments(selectedNamespace, true)))

  const createDeploymentYamlTemplate = useMemo(() => {
    const ns = selectedNamespace !== 'all' ? selectedNamespace : 'default'
    return `apiVersion: apps/v1
kind: Deployment
metadata:
  name: sample-deployment
  namespace: ${ns}
  labels:
    app: sample
spec:
  replicas: 1
  selector:
    matchLabels:
      app: sample
  template:
    metadata:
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

  const showNamespaceColumn = selectedNamespace === 'all'

  return (
    <div className="flex flex-col h-[calc(100vh-4rem-var(--app-bar-h,0px))] gap-4">
      <div className="page-head items-center shrink-0">
        <div>
          <h1 className="text-3xl font-semibold text-ink">{tr('deployments.title', 'Deployments')}</h1>
          <p className="mt-2 text-slate-400">
            {tr('deployments.subtitle', 'Inspect rollout health across namespaces.')}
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
              {tr('deployments.create', 'Create Deployment')}
            </button>
          )}
          <button
            type="button"
            onClick={handleRefresh}
            disabled={isRefreshing}
            title={tr('deployments.refreshTitle', 'Force refresh')}
            className="btn btn-primary flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
            {tr('deployments.refresh', 'Refresh')}
          </button>
        </div>
      </div>

      <RefreshFailure failure={refreshFailure} />

      <DeploymentFilters
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        selectedNamespace={selectedNamespace}
        setSelectedNamespace={setSelectedNamespace}
        selectedNamespaces={selectedNamespaces}
        namespaces={namespaces}
        searchPlaceholder={tr('deployments.searchPlaceholder', 'Search deployments by name, namespace, image or status...')}
        allNamespacesLabel={tr('deployments.allNamespaces', 'All namespaces')}
      />

      <StatCards
        cards={[
          { state: null, label: tr('deployments.stats.total', 'Total'), value: cards.total, labelClass: 'text-slate-400' },
          { state: 'healthy', label: tr('deployments.stats.healthy', 'Healthy'), value: cards.healthy, labelClass: 'text-emerald-300' },
          { state: 'degraded', label: tr('deployments.stats.degraded', 'Degraded'), value: cards.degraded, labelClass: 'text-amber-300' },
          { state: 'unavailable', label: tr('deployments.stats.unavailable', 'Unavailable'), value: cards.unavailable, labelClass: 'text-red-300' },
        ]}
        active={stateFilter}
        onPick={setStateFilter}
        className="grid grid-cols-2 lg:grid-cols-4 gap-x-0 gap-y-1 rounded-lg border border-slate-700/70 bg-slate-800 shrink-0"
        testId="deployments-stat-cards"
      />

      {searchQuery && (
        <p className="text-sm text-slate-400 shrink-0">
          {tr('deployments.matchCount', '{{count}} deployment{{suffix}} match.', {
            count: filteredDeployments.length,
            suffix: filteredDeployments.length === 1 ? '' : 's',
          })}
        </p>
      )}

      {bulk.bar}

      <DeploymentTable
        bulk={bulk.column}
        pagedDeployments={pagedDeployments}
        sortedDeploymentsLength={sortedDeployments.length}
        isLoading={isLoading}
        showNamespaceColumn={showNamespaceColumn}
        sortKey={sortKey}
        setSortKey={setSortKey}
        sortDir={sortDir}
        setSortDir={setSortDir}
        currentPage={currentPage}
        setCurrentPage={setCurrentPage}
        searching={!!searchQuery.trim()}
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
          title={tr('deployments.createTitle', 'Create Deployment from YAML')}
          initialYaml={createDeploymentYamlTemplate}
          namespace={selectedNamespace !== 'all' ? selectedNamespace : undefined}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => {
            queryClient.invalidateQueries({ queryKey: ['workloads', 'deployments'] })
          }}
        />
      )}
    </div>
  )
}
