import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type ResourceSliceItem } from '@/services/api'
import { useDescribeReads } from '@/services/pacedReads'
import { LIST_GATHER_MS, useKubeWatchList } from '@/services/useKubeWatchList'
import { useForbidden } from '@/services/forbiddenStore'
import { countsOf } from '@/utils/listCounts'
import { applyResourceSliceWatchEvent } from './resourceslices/resourceSlicesWatch'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { ageSeconds as parseAgeSeconds, formatAge } from '@/utils/time'
import { ListPager } from '@/components/ui/TablePagination'
import { useAIContext } from '@/hooks/useAIContext'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { RefreshFailure } from '@/components/RefreshFailure'
import { summarizeList } from '@/utils/aiContext/summarizeList'
import { buildResourceLink } from '@/utils/resourceLink'
import { RefreshCw } from '@/components/ui/icons'
import { openOnPress } from '@/components/openOnPress'
import { sortHeaderProps } from '@/components/sortHeaderProps'
import { PageHead } from '@/components/ui/PageHead'
import { ActionButton } from '@/components/ui/ActionButton'
import { Table, TableBody, TableFillerRows, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { SearchInput } from '@/components/ui/SearchInput'
import { Stat } from '@/components/ui/Stat'
import { Card } from '@/components/ui/Card'

type SortKey = null | 'name' | 'node' | 'driver' | 'pool' | 'devices' | 'age'

export default function ResourceSlices() {
  const queryClient = useQueryClient()
  const describes = useDescribeReads()
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })
  const { open: openDetail } = useResourceDetail()

  const [searchQuery, setSearchQuery] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>(null)
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [currentPage, setCurrentPage] = useState(1)

  const { data: resourceSlices, isLoading } = useQuery({
    queryKey: ['gpu', 'resourceslices'],
    queryFn: () => api.getResourceSlices(false),
  })

  // a list the cluster refused (a grant limited to namespaces) counts nothing: the cards say "-"
  const forbidden = useForbidden('resourceslices')

  useKubeWatchList({
    enabled: !forbidden,
    queryKey: ['gpu', 'resourceslices'],
    path: '/api/v1/resourceslices',
    query: 'watch=1',
    applyEvent: (prev, event) => applyResourceSliceWatchEvent(prev as ResourceSliceItem[] | undefined, event),
    gatherEveryMs: LIST_GATHER_MS,
    onEvent: (event) => {
      if (event?.type === 'DELETED') return
      const name = event?.object?.name || event?.object?.metadata?.name
      if (name) {
        describes.changed(['resourceslice-describe', name])
      }
    },
  })

  const filteredResourceSlices = useMemo(() => {
    if (!Array.isArray(resourceSlices)) return [] as ResourceSliceItem[]
    if (!searchQuery.trim()) return resourceSlices
    const q = searchQuery.toLowerCase()
    return resourceSlices.filter((item) => (
      item.name.toLowerCase().includes(q)
      || (item.node_name && item.node_name.toLowerCase().includes(q))
      || (item.driver_name && item.driver_name.toLowerCase().includes(q))
      || (item.pool_name && item.pool_name.toLowerCase().includes(q))
    ))
  }, [resourceSlices, searchQuery])

  const summary = useMemo(() => {
    const total = filteredResourceSlices.length
    let totalDevices = 0

    for (const item of filteredResourceSlices) {
      totalDevices += item.device_count ?? 0
    }

    return countsOf(forbidden ? undefined : resourceSlices, { total, totalDevices })
  }, [resourceSlices, filteredResourceSlices, forbidden])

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

  const sortHead = sortHeaderProps(sortKey, sortDir, handleSort)
  const sortedResourceSlices = useMemo(() => {
    if (!sortKey) return filteredResourceSlices
    const list = [...filteredResourceSlices]

    const getValue = (item: ResourceSliceItem): string | number => {
      switch (sortKey) {
        case 'name':
          return item.name
        case 'node':
          return item.node_name ?? ''
        case 'driver':
          return item.driver_name ?? ''
        case 'pool':
          return item.pool_name ?? ''
        case 'devices':
          return item.device_count ?? 0
        case 'age':
          return parseAgeSeconds(item.created_at)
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
  }, [filteredResourceSlices, sortDir, sortKey])

  const { containerRef: tableContainerRef, bodyRef: tableBodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({
    recalculationKey: sortedResourceSlices.length,
  })
  const totalPages = Math.max(1, Math.ceil(sortedResourceSlices.length / rowsPerPage))

  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery])

  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages)
  }, [currentPage, totalPages])

  const pagedResourceSlices = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sortedResourceSlices.slice(start, start + rowsPerPage)
  }, [sortedResourceSlices, currentPage, rowsPerPage])

  // 플로팅 AI 위젯용 스냅샷 (cluster-scoped, DRA)
  const aiSnapshot = useMemo(() => {
    if (!Array.isArray(resourceSlices)) return null
    const total = resourceSlices.length
    return {
      source: 'base' as const,
      summary: `ResourceSlice: ${total} (DRA)`,
      data: {
        filters: { search: searchQuery || undefined },
        stats: { total },
        ...summarizeList(pagedResourceSlices as unknown as Record<string, unknown>[], {
          total: sortedResourceSlices.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name'],
          linkBuilder: (r) => {
            const rs = r as unknown as ResourceSliceItem
            return buildResourceLink('ResourceSlice', undefined, rs.name)
          },
        }),
      },
    }
  }, [resourceSlices, pagedResourceSlices, sortedResourceSlices.length, currentPage, rowsPerPage, searchQuery])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    refreshList(queryClient, ['gpu', 'resourceslices'], () => api.getResourceSlices(true)))

  return (
    <div className="flex flex-col h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))] gap-4">
      <PageHead className="items-center shrink-0"
        title={tr('resourceSlicesPage.title', 'ResourceSlices')}
        description={tr('resourceSlicesPage.subtitle', 'View DRA ResourceSlice resources advertised by nodes.')}
        actions={<>
          <ActionButton
            onClick={handleRefresh}
            disabled={isRefreshing}
            loading={isRefreshing}
            title={tr('resourceSlicesPage.refreshTitle', 'Force refresh')}>
            <RefreshCw className="w-4 h-4" />
            {tr('resourceSlicesPage.refresh', 'Refresh')}
          </ActionButton>
        </>}
      />

      <RefreshFailure failure={refreshFailure} />

      <SearchInput size="small" className="shrink-0"
        aria-label={tr('resourceSlicesPage.searchPlaceholder', 'Search by resource slice name, node, driver, or pool…')}
        placeholder={tr('resourceSlicesPage.searchPlaceholder', 'Search by resource slice name, node, driver, or pool…')}
        value={searchQuery}
        onValueChange={setSearchQuery}
      />

      <div className="grid grid-cols-2 gap-3 shrink-0">
        <Stat data-list-summary-card="" label={tr('resourceSlicesPage.stats.total', 'Total')} value={summary.total} />
        <Stat data-list-summary-card="" label={tr('resourceSlicesPage.stats.totalDevices', 'Total devices')} value={summary.totalDevices} />
      </div>

      {searchQuery && (
        <p className="text-sm text-fg-neutral-muted shrink-0">
          {tr('resourceSlicesPage.matchCount', '{{count}} resource slices matched.', {
            count: filteredResourceSlices.length,
            suffix: filteredResourceSlices.length === 1 ? '' : 's',
          })}
        </p>
      )}

      <Card ref={tableContainerRef} fill>
        <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
          <Table minWidth={940} fixed>
            <TableHead ref={theadRef}>
              <tr>
                <Th width={240} {...sortHead('name')} sort={sortKey === 'name' && sortDir}>{tr('resourceSlicesPage.table.name', 'Name')}</Th>
                <Th width={180} {...sortHead('node')} sort={sortKey === 'node' && sortDir}>{tr('resourceSlicesPage.table.node', 'Node')}</Th>
                <Th width={180} className="col-optional" {...sortHead('driver')} sort={sortKey === 'driver' && sortDir}>{tr('resourceSlicesPage.table.driver', 'Driver')}</Th>
                <Th width={150} {...sortHead('pool')} sort={sortKey === 'pool' && sortDir}>{tr('resourceSlicesPage.table.pool', 'Pool')}</Th>
                <Th width={100} {...sortHead('devices')} sort={sortKey === 'devices' && sortDir}>{tr('resourceSlicesPage.table.devices', 'Devices')}</Th>
                <Th low width={90} {...sortHead('age')} sort={sortKey === 'age' && sortDir}>{tr('resourceSlicesPage.table.age', 'Age')}</Th>
              </tr>
            </TableHead>
            <TableBody>
              {pagedResourceSlices.map((item, idx) => (
                <tr
                      ref={idx === 0 ? firstRowRef : undefined}
                  key={item.name}
                  className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                  {...openOnPress(() => openDetail({
                    kind: 'ResourceSlice',
                    name: item.name,
                  }))}
                >
                  <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{item.name}</span></td>
                  <td className="py-3 px-4 text-xs"><span className="block truncate">{item.node_name || '-'}</span></td>
                  <td className="col-optional py-3 px-4 text-xs"><span className="block truncate">{item.driver_name || '-'}</span></td>
                  <td className="py-3 px-4 text-xs"><span className="block truncate">{item.pool_name || '-'}</span></td>
                  <td className="py-3 px-4 text-xs">{item.device_count ?? 0}</td>
                  <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(item.created_at)}</td>
                </tr>
              ))}
              {isLoading && (
                <TableSkeletonRows columns={6} label={tr('common.loading', 'Loading…')} />
              )}

              {sortedResourceSlices.length === 0 && !isLoading && (
                <TableEmptyRow colSpan={6} resource="resourceslices" searching={!!searchQuery.trim()} />
              )}
            </TableBody>
              <TableFillerRows count={rowsPerPage - pagedResourceSlices.length} columnCount={6} />
          </Table>
        </div>

        <ListPager columnsId="gpu/resource-slices" currentPage={currentPage} totalPages={totalPages} total={sortedResourceSlices.length} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
      </Card>
    </div>
  )
}
