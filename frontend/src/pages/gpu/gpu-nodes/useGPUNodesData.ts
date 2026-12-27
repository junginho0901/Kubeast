import { useMemo, useCallback } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, isForbiddenError } from '@/services/api'
import { prometheusNotAnswering } from '@/hooks/usePrometheusQuery'
import { useAIContext } from '@/hooks/useAIContext'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { useRefresh } from '@/hooks/useRefresh'
import { summarizeList } from '@/utils/aiContext/summarizeList'
import { buildResourceLink } from '@/utils/resourceLink'
import type { GPUDashboardData, GPUMetricsData, GPUDeviceMetric, GPUNodeInfo } from '@/services/api'
import { sortGPUNodes, type SortKey, type SummaryCard } from './gpuNodesHelpers'
import { NOT_COUNTED } from '@/utils/listCounts'
import { gpuModels, gpuNodeCounts, gpuVendorCounts, vendorNames } from '../gpuNumbers'
import { nodeReadiness } from '@/utils/nodeStatus'
import { everyUntilRefused, retryUnlessRefused } from '@/services/queryDefaults'

interface UseGPUNodesDataParams {
  searchQuery: string
  sortKey: SortKey
  sortDir: 'asc' | 'desc'
  currentPage: number
}

export function useGPUNodesData({ searchQuery, sortKey, sortDir, currentPage }: UseGPUNodesDataParams) {
  const { t } = useTranslation()
  const tr = useCallback((key: string, fallback: string, options?: Record<string, any>) => t(key, { defaultValue: fallback, ...options }), [t])

  const { data, isLoading, error, refetch } = useQuery<GPUDashboardData>({
    queryKey: ['gpu', 'dashboard'],
    queryFn: () => api.getGPUDashboard(),
    refetchInterval: everyUntilRefused(30000),
    retry: retryUnlessRefused(2),
    retryDelay: 1000,
  })

  const { data: metrics, error: metricsError } = useQuery<GPUMetricsData>({
    queryKey: ['gpu', 'metrics'],
    queryFn: () => api.getGPUMetrics(),
    refetchInterval: everyUntilRefused(15000),
    retry: retryUnlessRefused(1),
  })

  const metricsAvailable = metrics?.available ?? false
  // the cluster's Prometheus is set but did not answer: the real-time panel says so in its place, as the dashboard's does
  const metricsFailure = metricsAvailable ? null : prometheusNotAnswering(metricsError)

  const gpusByHost = useMemo(() => {
    if (!metrics?.gpus) return new Map<string, GPUDeviceMetric[]>()
    const map = new Map<string, GPUDeviceMetric[]>()
    for (const gpu of metrics.gpus) {
      const host = gpu.hostname || 'Unknown'
      const list = map.get(host) ?? []
      list.push(gpu)
      map.set(host, list)
    }
    return map
  }, [metrics])

  const nodes = useMemo(() => data?.gpu_nodes ?? [], [data?.gpu_nodes])

  const filteredNodes = useMemo(() => {
    if (!searchQuery.trim()) return nodes
    const q = searchQuery.toLowerCase()
    return nodes.filter(
      (node) =>
        node.name.toLowerCase().includes(q) ||
        vendorNames(node.gpu_vendors).toLowerCase().includes(q) ||
        (node.gpu_model ?? '').toLowerCase().includes(q) ||
        (node.driver_version ?? '').toLowerCase().includes(q),
    )
  }, [nodes, searchQuery])

  // the cluster refused the list (a grant limited to namespaces): the cards count nothing
  const forbidden = isForbiddenError(error)

  const stats = useMemo(() => {
    // Ready as kubectl's STATUS starts (a cordoned node is Ready,SchedulingDisabled); Not Ready is every other node
    const { total, ready, notReady } = gpuNodeCounts(nodes)
    const totalCapacity = nodes.reduce((sum, n) => sum + n.gpu_capacity, 0)
    const totalAllocatable = nodes.reduce((sum, n) => sum + n.gpu_allocatable, 0)
    const totalUsed = data?.total_gpu_used ?? 0
    return { total, ready, notReady, totalCapacity, totalAllocatable, totalUsed }
  }, [nodes, data])

  const summaryCards = useMemo<SummaryCard[]>(
    () => {
      const n = (v: number) => (forbidden || !data ? NOT_COUNTED : v)
      return [
        [tr('gpuNodes.stats.total', 'Total Nodes'), n(stats.total), 'border-stroke-neutral-subtle bg-bg-layer-basement/50', 'text-fg-neutral-muted'],
        [tr('gpuNodes.stats.ready', 'Ready'), n(stats.ready), 'border-stroke-neutral-subtle bg-bg-layer-basement/50', 'text-fg-positive-contrast'],
        [tr('gpuNodes.stats.notReady', 'Not ready'), n(stats.notReady), 'border-stroke-neutral-subtle bg-bg-layer-basement/50', 'text-summary-text-unready'],
        [tr('gpuNodes.stats.capacity', 'GPU capacity'), n(stats.totalCapacity), 'border-stroke-neutral-subtle bg-bg-layer-basement/50', 'text-fg-neutral-muted'],
        [tr('gpuNodes.stats.allocatable', 'Allocatable'), n(stats.totalAllocatable), 'border-stroke-neutral-subtle bg-bg-layer-basement/50', 'text-fg-neutral-muted'],
        [tr('gpuNodes.stats.used', 'In use'), n(stats.totalUsed), 'border-stroke-neutral-subtle bg-bg-layer-basement/50', 'text-fg-neutral-muted'],
      ]
    },
    [stats, tr, forbidden, data],
  )

  // every model, its nodes' capacity, allocatable and GPUs in use (kubectl describe node's Allocated resources), each
  // company's GPUs of a node under its own model
  const modelDistribution = useMemo(() => gpuModels(nodes), [nodes])

  const sortedNodes = useMemo(() => sortGPUNodes(filteredNodes, sortKey, sortDir), [filteredNodes, sortDir, sortKey])

  const adaptive = useAdaptiveTable({
    recalculationKey: sortedNodes.length,
  })
  const { rowsPerPage } = adaptive

  const totalPages = Math.max(1, Math.ceil(sortedNodes.length / Math.max(rowsPerPage, 1)))

  const pagedNodes = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sortedNodes.slice(start, start + rowsPerPage)
  }, [sortedNodes, currentPage, rowsPerPage])

  const aiSnapshot = useMemo(() => {
    if (!data) return null
    const total = nodes.length
    const totalCapacity = nodes.reduce((s, n) => s + (n.gpu_capacity ?? 0), 0)
    const totalAlloc = nodes.reduce((s, n) => s + (n.gpu_allocatable ?? 0), 0)
    const { ready, notReady } = gpuNodeCounts(nodes)
    const prefix = notReady > 0 ? '⚠️ ' : ''
    return {
      source: 'base' as const,
      summary: `${prefix}GPU nodes: ${total} (capacity ${totalCapacity}, allocatable ${totalAlloc}${notReady ? `, NotReady ${notReady}` : ''})`,
      data: {
        filters: { search: searchQuery || undefined },
        stats: {
          total, ready, not_ready: notReady, total_capacity: totalCapacity, total_allocatable: totalAlloc, total_used: data.total_gpu_used,
          // each company's nodes and GPUs
          by_vendor: gpuVendorCounts(nodes),
        },
        ...summarizeList(pagedNodes as unknown as Record<string, unknown>[], {
          total: sortedNodes.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'gpu_vendors', 'gpu_model', 'gpu_capacity', 'gpu_allocatable', 'gpu_used', 'status', 'mig_strategy'],
          filterProblematic: (n) => nodeReadiness((n as unknown as GPUNodeInfo).status) !== 'Ready',
          linkBuilder: (n) => {
            const node = n as unknown as GPUNodeInfo
            return buildResourceLink('Node', undefined, node.name)
          },
        }),
      },
    }
  }, [data, nodes, pagedNodes, sortedNodes.length, currentPage, rowsPerPage, searchQuery])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(async () => {
    const r = await refetch()
    if (r.error) throw r.error
  })

  return {
    isLoading,
    isRefreshing,
    handleRefresh,
    refreshFailure,
    metricsAvailable,
    metricsFailure,
    metricsWarnings: metrics?.warnings,
    gpusByHost,
    summaryCards,
    modelDistribution,
    sortedNodes,
    pagedNodes,
    rowsPerPage,
    totalPages,
    tableContainerRef: adaptive.containerRef,
    tableBodyRef: adaptive.bodyRef,
    theadRef: adaptive.theadRef,
    firstRowRef: adaptive.firstRowRef,
  }
}
