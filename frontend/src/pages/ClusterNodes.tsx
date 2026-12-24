import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, isMetricsUnavailableError } from '@/services/api'
import { retryUnlessRefused } from '@/services/queryDefaults'
import { useDescribeReads } from '@/services/pacedReads'
import { LIST_GATHER_MS, useKubeWatchList } from '@/services/useKubeWatchList'
import { Plus, RefreshCw, Search } from 'lucide-react'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { useCanCreate } from '@/hooks/useCanCreate'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { useHeldRead } from '@/hooks/useHeldRead'
import { useMetricsNotReadForChat } from '@/hooks/useMetricsNotRead'
import { nodeMetricsNotRead } from '@/utils/aiContext/metricsNotRead'
import { nodeUsageOf } from './cluster-nodes/usageRead'
import { RefreshFailure } from '@/components/RefreshFailure'
import ResourceYamlCreateDialog from '@/components/ResourceYamlCreateDialog'
import {
  nodeYamlTemplate,
  sortNodes,
  type NodeInfo,
  type NodeMetric,
  type SortKey,
  type SortDir,
} from './cluster-nodes/clusterNodeHelpers'
import { useClusterNodesAISnapshot } from './cluster-nodes/useClusterNodesAISnapshot'
import NodeTopUsageCard from './cluster-nodes/NodeTopUsageCard'
import NodeTable from './cluster-nodes/NodeTable'

const METRICS_KEY = ['cluster', 'node-metrics']

export default function ClusterNodes() {
  const queryClient = useQueryClient()
  const describes = useDescribeReads()
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })
  const { open: openDetail } = useResourceDetail()

  const [searchQuery, setSearchQuery] = useState('')
  const [metricsAvailable] = useState(true)
  const [sortKey, setSortKey] = useState<SortKey>(null)
  const [sortDir, setSortDir] = useState<SortDir>('asc')
  const [currentPage, setCurrentPage] = useState(1)
  const [createDialogOpen, setCreateDialogOpen] = useState(false)

  const { data: nodes, isLoading: isLoadingNodes } = useQuery({
    queryKey: ['cluster', 'nodes'],
    queryFn: () => api.getNodes(false),
  })
  const canCreate = useCanCreate('resource.node.create', { group: '', resource: 'nodes' })

  useKubeWatchList({
    enabled: true,
    queryKey: ['cluster', 'nodes'],
    path: '/api/v1/nodes',
    query: 'watch=1',
    gatherEveryMs: LIST_GATHER_MS,
    onEvent: (event) => {
      const name = event?.object?.name
      if (name) {
        describes.changedFollowed(['cluster', 'nodes', 'describe', name])
      }
    },
  })

  const metricsQuery = useQuery({
    queryKey: METRICS_KEY,
    queryFn: () => api.getNodeMetrics(),
    enabled: metricsAvailable,
    // the answer that the cluster serves no metrics.k8s.io is not tried again, nor a refusal
    retry: (failureCount, error) => !isMetricsUnavailableError(error) && retryUnlessRefused(1)(failureCount, error),
  })

  const { isLoading: isLoadingMetrics, isError: isMetricsError, error: metricsError } = metricsQuery
  // a refusal after the usage was read takes it down and says refused; another failure keeps it with a failure line (heldRead)
  const metricsRead = useHeldRead(metricsQuery, METRICS_KEY)
  const metricsUnavailable = isMetricsUnavailableError(metricsError)
  const { metrics, hasUsage, notRead: metricsNotRead } = nodeUsageOf({ data: metricsRead.data, refused: !!metricsRead.refused, notServed: metricsUnavailable })
  useMetricsNotReadForChat(nodeMetricsNotRead(t, { refused: metricsRead.refused, failure: metricsRead.failure, error: metricsError, hasData: hasUsage, unavailable: metricsUnavailable }))

  const metricsMap = useMemo(() => {
    const map = new Map<string, NodeMetric>()
    if (Array.isArray(metrics)) {
      for (const metric of metrics) {
        map.set(metric.name, metric)
      }
    }
    return map
  }, [metrics])

  const filteredNodes = useMemo(() => {
    if (!Array.isArray(nodes)) return [] as NodeInfo[]
    if (!searchQuery.trim()) return nodes as NodeInfo[]
    const q = searchQuery.toLowerCase()
    return (nodes as NodeInfo[]).filter((node) => node.name.toLowerCase().includes(q))
  }, [nodes, searchQuery])

  const handleSort = (key: NonNullable<SortKey>) => {
    if (key !== sortKey) {
      setSortKey(key)
      setSortDir('asc')
      return
    }
    if (sortDir === 'asc') {
      setSortDir('desc')
      return
    }
    setSortKey(null)
  }

  const sortedNodes = useMemo(
    () => sortNodes(filteredNodes, metricsMap, sortKey, sortDir),
    [filteredNodes, metricsMap, sortDir, sortKey],
  )

  const { containerRef: tableContainerRef, bodyRef: tableBodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({
    recalculationKey: sortedNodes.length,
  })
  const totalPages = Math.max(1, Math.ceil(sortedNodes.length / rowsPerPage))

  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery])

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages)
    }
  }, [currentPage, totalPages])

  const pagedNodes = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sortedNodes.slice(start, start + rowsPerPage)
  }, [sortedNodes, currentPage, rowsPerPage])

  useClusterNodesAISnapshot({
    nodes: nodes as NodeInfo[] | undefined,
    pagedNodes,
    sortedNodesCount: sortedNodes.length,
    currentPage,
    rowsPerPage,
    searchQuery,
    metricsMap,
    metricsNotRead,
  })

  // the nodes are the list: their read failing is the Refresh failing. The usage columns come from metrics-server,
  // which a cluster may not run: that read is the usage query's own (refreshList), so a refusal takes the usage down and
  // another failure keeps it with a line on the card; neither is the list's failure
  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(async () => {
    await Promise.all([
      refreshList(queryClient, ['cluster', 'nodes'], () => api.getNodes(true)),
      metricsAvailable ? refreshList(queryClient, METRICS_KEY, () => api.getNodeMetrics()).catch(() => null) : null,
    ])
  })

  return (
    <div className="flex flex-col h-[calc(100vh-4rem-var(--app-bar-h,0px))] gap-4">
      <div className="page-head items-center shrink-0">
        <div>
          <h1 className="text-3xl font-semibold text-ink">{tr('nodes.title', 'Nodes')}</h1>
          <p className="mt-2 text-slate-400">{tr('nodes.subtitle', 'Inspect cluster node status and capacity.')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canCreate && (
            <button
              type="button"
              onClick={() => setCreateDialogOpen(true)}
              className="btn btn-primary flex items-center gap-2"
              title={tr('common.controllerManaged', 'Kubernetes usually creates this object itself')}
            >
              <Plus className="w-4 h-4" />
              {tr('nodes.create', 'Create Node')}
            </button>
          )}
          <button
            onClick={handleRefresh}
            disabled={isRefreshing}
            title={tr('nodes.refreshTitle', 'Force refresh')}
            className="btn btn-primary flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
            {tr('nodes.refresh', 'Refresh')}
          </button>
        </div>
      </div>

      <RefreshFailure failure={refreshFailure} />

      <div className="relative shrink-0">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
        <input
          type="text"
          placeholder={tr('nodes.searchPlaceholder', 'Search nodes by name...')}
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="h-10 w-full pl-10 pr-4 bg-slate-700 border border-control rounded-lg text-sm text-ink placeholder-slate-400 focus:outline-hidden focus:ring-2 focus:ring-primary-500 focus:border-transparent"
        />
      </div>

      <NodeTopUsageCard
        metrics={metrics}
        metricsAvailable={metricsAvailable && !isMetricsUnavailableError(metricsError)}
        isLoadingMetrics={isLoadingMetrics}
        isMetricsError={isMetricsError}
        refused={metricsRead.refused}
        failure={metricsRead.failure}
        tr={tr}
      />

      <NodeTable
        pagedNodes={pagedNodes}
        sortedNodesCount={sortedNodes.length}
        metricsMap={metricsMap}
        isLoadingNodes={isLoadingNodes}
        sortKey={sortKey}
        sortDir={sortDir}
        onSort={handleSort}
        currentPage={currentPage}
        totalPages={totalPages}
        rowsPerPage={rowsPerPage}
        onPageChange={setCurrentPage}
        searching={!!searchQuery.trim()}
        tableContainerRef={tableContainerRef}
        tableBodyRef={tableBodyRef}
        theadRef={theadRef}
        firstRowRef={firstRowRef}
        onRowClick={(name) => openDetail({ kind: 'Node', name })}
        tr={tr}
      />

      {createDialogOpen && (
        <ResourceYamlCreateDialog
          title={tr('nodes.createTitle', 'Create Node from YAML')}
          initialYaml={nodeYamlTemplate}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => {
            queryClient.invalidateQueries({ queryKey: ['cluster', 'nodes'] })
          }}
        />
      )}
    </div>
  )
}
