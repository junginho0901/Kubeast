import { useEffect, useMemo, useState, useCallback } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api } from '@/services/api'
import { useDescribeReads } from '@/services/pacedReads'
import { LIST_GATHER_MS, useKubeWatchList } from '@/services/useKubeWatchList'
import { RefreshCw, Plus } from '@/components/ui/icons'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { useCanCreate } from '@/hooks/useCanCreate'
import { useRefresh } from '@/hooks/useRefresh'
import { RefreshFailure } from '@/components/RefreshFailure'
import { namespaceCardCounts } from './namespaces/namespaceHelpers'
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
import { ActionButton } from '@/components/ui/ActionButton'
import { PageHead } from '@/components/ui/PageHead'
import type { Tone } from '@/components/ui/badgeTone'
import PageShell from '@/components/ui/PageShell'
import { SearchInput } from '@/components/ui/SearchInput'
import { Stat } from '@/components/ui/Stat'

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
    queryKey: ['namespaces', 'rows'],
    queryFn: () => api.getNamespaceRows(),
    staleTime: 30000,
  })

  useKubeWatchList({
    enabled: true,
    queryKey: ['namespaces', 'rows'],
    path: '/api/v1/namespaces',
    query: 'watch=1',
    gatherEveryMs: LIST_GATHER_MS,
    onEvent: (event) => {
      const name = event?.object?.name || event?.object?.metadata?.name
      if (name) {
        describes.changedFollowed(['namespace-describe', name])
      }
      // the pickers keep their names apart: one that went leaves them too, with no read
      if (event.type === 'DELETED') {
        queryClient.setQueryData(['namespaces'], (prev: { name: string }[] | undefined) =>
          prev?.some((n) => n.name === name) ? prev.filter((n) => n.name !== name) : undefined)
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

  const namespaceStats = useMemo(() => namespaceCardCounts(filteredNamespaces), [filteredNamespaces])
  const cards = countsOf(namespaces, namespaceStats)

  const summaryCards = useMemo<SummaryCard[]>(
    () => [
      [tr('namespaces.stats.total', 'Total'), cards.total, 'border-stroke-neutral-subtle/70', 'neutral'],
      [tr('namespaces.stats.active', 'Active'), cards.active, 'border-stroke-neutral-subtle/70', 'positive'],
      [tr('namespaces.stats.terminating', 'Terminating'), cards.terminating, 'border-stroke-neutral-subtle/70', 'warning'],
      // shown only when some state was not read, so that the cards add up to Total
      ...(typeof cards.unreadable === 'number' && cards.unreadable > 0
        ? [[tr('namespaces.stats.unreadable', 'Unreadable'), cards.unreadable, 'border-stroke-neutral-subtle/70', 'warning'] satisfies SummaryCard]
        : []),
      // no "With labels": every Namespace carries kubernetes.io/metadata.name, so it always equalled Total
    ],
    [cards.active, cards.terminating, cards.total, cards.unreadable, tr],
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
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))]">
      <PageHead
        className="items-center shrink-0"
        title={tr('namespaces.title', 'Namespaces')}
        description={tr('namespaces.subtitle', 'Review all namespaces in the cluster and manage resources')}
        actions={
          <>
            {isWriteRole && (
              <ActionButton
                variant="brandSolid"
                data-testid="namespace-create"
                onClick={() => setCreateDialogOpen(true)}
                prefixIcon={<Plus className="w-4 h-4" />}
              >
                {tr('namespaces.create.button', 'Create Namespace')}
              </ActionButton>
            )}
            <ActionButton
              onClick={handleRefresh}
              disabled={isRefreshing}
              loading={isRefreshing}
              title={tr('namespaces.refresh', 'Refresh')}
              prefixIcon={<RefreshCw className="w-4 h-4" />}
            >
              {tr('namespaces.refresh', 'Refresh')}
            </ActionButton>
          </>
        }
      />

      <RefreshFailure failure={refreshFailure} />

      <SearchInput size="small"
        className="shrink-0"
        value={searchQuery}
        onValueChange={setSearchQuery}
        placeholder={tr('namespaces.searchPlaceholder', 'Search namespaces…')}
        aria-label={tr('namespaces.searchPlaceholder', 'Search namespaces…')}
      />

      <div className={`grid gap-3 shrink-0 ${summaryCards.length > 3 ? 'grid-cols-4' : 'grid-cols-3'}`}>
        {summaryCards.map(([label, value, , tone]) => (
          <Stat key={label} label={label} value={value} tone={typeof value === 'number' && value > 0 ? (tone as Tone) : undefined} />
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
    </PageShell>
  )
}
