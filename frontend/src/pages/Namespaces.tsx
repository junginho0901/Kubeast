import { useEffect, useMemo, useState, useCallback } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api } from '@/services/api'
import { useDescribeReads } from '@/services/pacedReads'
import { LIST_GATHER_MS, useKubeWatchList } from '@/services/useKubeWatchList'
import { RefreshCw, Search, Plus } from 'lucide-react'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { useCanCreate } from '@/hooks/useCanCreate'
import { useRefresh } from '@/hooks/useRefresh'
import { RefreshFailure } from '@/components/RefreshFailure'
import {
  sortNamespaces,
  type NamespaceInfo,
  type SummaryCard,
  type SortKey,
  type SortDir,
} from './namespaces/namespaceHelpers'
import { useNamespacesAISnapshot } from './namespaces/useNamespacesAISnapshot'
import NamespaceCreateDialog from './namespaces/NamespaceCreateDialog'
import NamespaceTable from './namespaces/NamespaceTable'
import { countsOf } from '@/utils/listCounts'

export default function Namespaces() {
  const queryClient = useQueryClient()
  const describes = useDescribeReads()
  const { t } = useTranslation()
  const { open: openDetail } = useResourceDetail()
  const tr = useCallback((key: string, fallback: string, options?: Record<string, any>) => t(key, { defaultValue: fallback, ...options }), [t])

  const [searchQuery, setSearchQuery] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>(null)
  const [sortDir, setSortDir] = useState<SortDir>('asc')
  const [currentPage, setCurrentPage] = useState(1)
  const [createDialogOpen, setCreateDialogOpen] = useState(false)

  const { data: namespaces, isLoading: isLoadingNs } = useQuery({
    queryKey: ['namespaces'],
    queryFn: () => api.getNamespaces(),
    staleTime: 30000,
  })

  useKubeWatchList({
    enabled: true,
    queryKey: ['namespaces'],
    path: '/api/v1/namespaces',
    query: 'watch=1',
    gatherEveryMs: LIST_GATHER_MS,
    onEvent: (event) => {
      const name = event?.object?.name || event?.object?.metadata?.name
      if (name) {
        describes.changedFollowed(['namespace-describe', name])
      }
    },
  })

  const isWriteRole = useCanCreate('resource.namespace.create', { group: '', resource: 'namespaces' })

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

  const filteredNamespaces = useMemo(() => {
    if (!Array.isArray(namespaces)) return [] as NamespaceInfo[]
    if (!searchQuery.trim()) return namespaces as NamespaceInfo[]
    const q = searchQuery.toLowerCase()
    return (namespaces as NamespaceInfo[]).filter((ns) => ns.name.toLowerCase().includes(q))
  }, [namespaces, searchQuery])

  const namespaceStats = useMemo(() => {
    const total = filteredNamespaces.length
    let active = 0
    let terminating = 0

    for (const ns of filteredNamespaces) {
      const status = String(ns.status || '').toLowerCase()
      if (status === 'active') active += 1
      if (status.includes('terminating')) terminating += 1
    }

    return { total, active, terminating }
  }, [filteredNamespaces])
  const cards = countsOf(namespaces, namespaceStats)

  const summaryCards = useMemo<SummaryCard[]>(
    () => [
      [tr('namespaces.stats.total', 'Total'), cards.total, 'border-slate-700/70', 'text-slate-400'],
      [tr('namespaces.stats.active', 'Active'), cards.active, 'border-slate-700/70', 'text-emerald-300'],
      [tr('namespaces.stats.terminating', 'Terminating'), cards.terminating, 'border-slate-700/70', 'text-amber-300'],
      // no "With labels": every Namespace carries kubernetes.io/metadata.name, so it always equalled Total
    ],
    [cards.active, cards.terminating, cards.total, tr],
  )

  const sortedNamespaces = useMemo(
    () => sortNamespaces(filteredNamespaces, sortKey, sortDir),
    [filteredNamespaces, sortKey, sortDir],
  )

  const { containerRef: tableContainerRef, bodyRef: tableBodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({
    recalculationKey: sortedNamespaces.length,
  })
  const totalPages = Math.max(1, Math.ceil(sortedNamespaces.length / rowsPerPage))

  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery])

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages)
    }
  }, [currentPage, totalPages])

  const pagedNamespaces = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sortedNamespaces.slice(start, start + rowsPerPage)
  }, [sortedNamespaces, currentPage, rowsPerPage])

  useNamespacesAISnapshot({
    namespaces: namespaces as NamespaceInfo[] | undefined,
    pagedNamespaces,
    sortedNamespacesCount: sortedNamespaces.length,
    currentPage,
    rowsPerPage,
    searchQuery,
  })

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(async () => {
    await queryClient.invalidateQueries({ queryKey: ['namespaces'] }, { throwOnError: true })
  })

  return (
    <div className="flex flex-col h-[calc(100vh-4rem-var(--app-bar-h,0px))] gap-4">
      <div className="page-head items-center shrink-0">
        <div>
          <h1 className="text-3xl font-semibold text-ink">{tr('namespaces.title', 'Namespaces')}</h1>
          <p className="mt-2 text-slate-400">
            {tr('namespaces.subtitle', 'Review all namespaces in the cluster and manage resources')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isWriteRole && (
            <button
              data-testid="namespace-create"
              onClick={() => setCreateDialogOpen(true)}
              className="btn btn-primary flex items-center gap-2"
            >
              <Plus className="w-4 h-4" />
              {tr('namespaces.create.button', 'Create Namespace')}
            </button>
          )}
          <button
            onClick={handleRefresh}
            disabled={isRefreshing}
            title={tr('namespaces.refresh', 'Refresh')}
            className="btn btn-primary flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
            {tr('namespaces.refresh', 'Refresh')}
          </button>
        </div>
      </div>

      <RefreshFailure failure={refreshFailure} />

      <div className="relative shrink-0">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
        <input
          type="text"
          placeholder={tr('namespaces.searchPlaceholder', 'Search namespaces...')}
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="h-10 w-full pl-10 pr-4 bg-slate-700 border border-control rounded-lg text-sm text-ink placeholder-slate-400 focus:outline-hidden focus:ring-2 focus:ring-primary-500 focus:border-transparent"
        />
      </div>

      <div className="grid grid-cols-3 rounded-lg border border-slate-700/70 bg-slate-800 shrink-0">
        {summaryCards.map(([label, value, boxClass, labelClass]) => (
          <div key={label} className={`border-l first:border-l-0 px-4 py-2.5 ${boxClass}`}>
            <p className={`text-xs leading-4 whitespace-nowrap ${typeof value === 'number' && value > 0 ? labelClass : 'text-slate-400'}`}>{label}</p>
            <p className="mt-1 text-lg font-medium tabular-nums text-ink">{value}</p>
          </div>
        ))}
      </div>

      <NamespaceTable
        pagedNamespaces={pagedNamespaces}
        sortedNamespacesCount={sortedNamespaces.length}
        isLoadingNs={isLoadingNs}
        searchQuery={searchQuery}
        sortKey={sortKey}
        sortDir={sortDir}
        onSort={handleSort}
        currentPage={currentPage}
        totalPages={totalPages}
        rowsPerPage={rowsPerPage}
        onPageChange={setCurrentPage}
        tableContainerRef={tableContainerRef}
        tableBodyRef={tableBodyRef}
        theadRef={theadRef}
        firstRowRef={firstRowRef}
        onRowClick={(name) => openDetail({ kind: 'Namespace', name })}
        tr={tr}
      />

      {createDialogOpen && (
        <NamespaceCreateDialog
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => queryClient.invalidateQueries({ queryKey: ['namespaces'] })}
          tr={tr}
        />
      )}
    </div>
  )
}
