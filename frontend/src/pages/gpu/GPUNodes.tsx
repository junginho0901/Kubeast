import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { RefreshCw, BarChart3, ChevronDown, ChevronUp } from '@/components/ui/icons'
import { RefreshFailure } from '@/components/RefreshFailure'
import { useGPUNodesData } from './gpu-nodes/useGPUNodesData'
import type { SortKey } from './gpu-nodes/gpuNodesHelpers'
import GPUNodesModelDistribution from './gpu-nodes/GPUNodesModelDistribution'
import GPUNodesRealtimeMetrics from './gpu-nodes/GPUNodesRealtimeMetrics'
import GPUNodesTable from './gpu-nodes/GPUNodesTable'
import { PageHead } from '@/components/ui/PageHead'
import { ActionButton } from '@/components/ui/ActionButton'
import { SearchInput } from '@/components/ui/SearchInput'
import { Stat } from '@/components/ui/Stat'
import { summaryTone } from '@/pages/workloads/summaryTone'

export default function GPUNodes() {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })

  const [searchQuery, setSearchQuery] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>(null)
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [currentPage, setCurrentPage] = useState(1)
  const [showCharts, setShowCharts] = useState(false)

  const {
    isLoading,
    isRefreshing,
    handleRefresh,
    refreshFailure,
    metricsAvailable,
    metricsFailure,
    metricsWarnings,
    gpusByHost,
    summaryCards,
    modelDistribution,
    sortedNodes,
    pagedNodes,
    rowsPerPage,
    totalPages,
    tableContainerRef,
    tableBodyRef,
    theadRef,
    firstRowRef,
  } = useGPUNodesData({ searchQuery, sortKey, sortDir, currentPage })

  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery])

  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages)
  }, [currentPage, totalPages])

  const handleSort = (key: NonNullable<SortKey>) => {
    if (sortKey !== key) {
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

  return (
    <div className={`flex flex-col gap-4 ${showCharts ? 'min-h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))] overflow-y-auto' : 'h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))]'}`}>
      {/* Header */}
      <PageHead className="items-center shrink-0"
        title={tr('gpuNodes.title', 'GPU Nodes')}
        description={tr('gpuNodes.subtitle', 'GPU node status, capacity, and model information.')}
        actions={<>
          <ActionButton
            onClick={() => setShowCharts((prev) => !prev)}
            aria-pressed={showCharts}>
            <BarChart3 className="w-4 h-4" />
            {tr('gpuNodes.metrics', 'Metrics')}
            {showCharts ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </ActionButton>
          <ActionButton
            onClick={handleRefresh}
            disabled={isRefreshing}
            loading={isRefreshing}>
            <RefreshCw className="w-4 h-4" />
            {tr('gpuNodes.refresh', 'Refresh')}
          </ActionButton>
        </>}
      />

      <RefreshFailure failure={refreshFailure} />

      {/* Search */}
      <SearchInput size="small" className="shrink-0"
        aria-label={tr('gpuNodes.searchPlaceholder', 'Search by node name, vendor, GPU model, or driver version…')}
        placeholder={tr('gpuNodes.searchPlaceholder', 'Search by node name, vendor, GPU model, or driver version…')}
        value={searchQuery}
        onValueChange={setSearchQuery}
      />

      {/* Summary Cards */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3 shrink-0">
        {summaryCards.map(([label, value, , labelClass]) => (
          <Stat key={label} data-list-summary-card="" label={label} value={value} tone={summaryTone(labelClass)} />
        ))}
      </div>

      {showCharts && (
        <GPUNodesModelDistribution modelDistribution={modelDistribution} />
      )}

      {showCharts && (metricsAvailable || !!metricsFailure) && (
        <GPUNodesRealtimeMetrics gpusByHost={gpusByHost} metricsFailure={metricsFailure} warnings={metricsWarnings} />
      )}

      <GPUNodesTable
        sortedNodes={sortedNodes}
        pagedNodes={pagedNodes}
        isLoading={isLoading}
        sortKey={sortKey}
        sortDir={sortDir}
        onSort={handleSort}
        currentPage={currentPage}
        totalPages={totalPages}
        rowsPerPage={rowsPerPage}
        setCurrentPage={setCurrentPage}
        searching={!!searchQuery.trim()}
        tableContainerRef={tableContainerRef}
        tableBodyRef={tableBodyRef}
        theadRef={theadRef}
        firstRowRef={firstRowRef}
        showCharts={showCharts}
      />
    </div>
  )
}
