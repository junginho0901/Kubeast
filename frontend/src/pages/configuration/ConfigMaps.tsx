import { useEffect, useMemo, useState, useCallback } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type ConfigMapInfo } from '@/services/api'
import { useDescribeReads } from '@/services/pacedReads'
import { LIST_GATHER_MS, useKubeWatchList } from '@/services/useKubeWatchList'
import { rowsFirst } from '@/services/firstRows'
import { ListFilterRow } from '@/components/ListFilterRow'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import ResourceYamlCreateDialog from '@/components/ResourceYamlCreateDialog'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { ageSeconds as parseAgeSeconds, formatAge } from '@/utils/time'
import { Table, TableHead, TableBody, Th, TableFillerRows, TableSkeletonRows } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { ListPager } from '@/components/ui/TablePagination'
import { useAIContext } from '@/hooks/useAIContext'
import { usePermission } from '@/hooks/usePermission'
import { useWritesRefusedIn } from '@/hooks/useCanCreate'
import { summarizeList } from '@/utils/aiContext/summarizeList'
import { buildResourceLink } from '@/utils/resourceLink'
import { Plus, RefreshCw } from '@/components/ui/icons'
import { namespaceSelect, useNamespaceParam } from '@/hooks/useNamespaceParam'
import { NamespacePicker } from '@/components/NamespacePicker'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { useAppFilter } from '@/hooks/useAppFilter'
import { RefreshFailure } from '@/components/RefreshFailure'
import { ActionButton } from '@/components/ui/ActionButton'
import { Card } from '@/components/ui/Card'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import { SearchInput } from '@/components/ui/SearchInput'
import { Stat } from '@/components/ui/Stat'
import { applyConfigMapWatchEvent } from './configmaps/configMapWatchNormalize'
import { countsOf } from '@/utils/listCounts'
import { openOnPress } from '@/components/openOnPress'
import { sortHeaderProps } from '@/components/sortHeaderProps'

type SortKey = null | 'name' | 'namespace' | 'dataCount' | 'age'
type SummaryCard = [label: string, value: number | string]

export default function ConfigMaps() {
  const queryClient = useQueryClient()
  const describes = useDescribeReads()
  const { t } = useTranslation()
  const tr = useCallback((key: string, fallback: string, options?: Record<string, any>) => t(key, { defaultValue: fallback, ...options }), [t])
  const { open: openDetail } = useResourceDetail()

  const [searchQuery, setSearchQuery] = useState('')
  const [selectedNamespace, setSelectedNamespace, selectedNamespaces] = useNamespaceParam()
  const [sortKey, setSortKey] = useState<SortKey>(null)
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [currentPage, setCurrentPage] = useState(1)
  const [createDialogOpen, setCreateDialogOpen] = useState(false)

  const { data: namespaces } = useQuery({
    queryKey: ['namespaces'],
    queryFn: () => api.getNamespaces(),
    staleTime: 30000,
  })

  const { data: listedConfigMaps, isLoading } = useQuery({
    select: namespaceSelect(selectedNamespaces),
    queryKey: ['configuration', 'configmaps', selectedNamespace],
    queryFn: rowsFirst(() =>
      selectedNamespace === 'all'
        ? api.getAllConfigMaps(false)
        : api.getConfigMaps(selectedNamespace, false)),
  })
  const appFilter = useAppFilter('configmaps', { namespace: selectedNamespace, rows: listedConfigMaps, listKey: ['configuration', 'configmaps', selectedNamespace] })
  const configMaps = appFilter.rows
  const { has } = usePermission()
  const writesRefused = useWritesRefusedIn()
  const canCreate = has('resource.configmap.create') && !writesRefused(selectedNamespace)

  useKubeWatchList({
    enabled: true,
    queryKey: ['configuration', 'configmaps', selectedNamespace],
    path:
      selectedNamespace === 'all'
        ? '/api/v1/configmaps'
        : `/api/v1/namespaces/${selectedNamespace}/configmaps`,
    query: 'watch=1',
    applyEvent: (prev, event) => applyConfigMapWatchEvent(prev as ConfigMapInfo[] | undefined, event),
    gatherEveryMs: LIST_GATHER_MS,
    onEvent: (event) => {
      if (event?.type === 'DELETED') return
      const name = event?.object?.name || event?.object?.metadata?.name
      const ns = event?.object?.namespace || event?.object?.metadata?.namespace
      if (name && ns) {
        describes.changed(['configmap-describe', ns, name])
      }
    },
  })

  const filteredItems = useMemo(() => {
    if (!Array.isArray(configMaps)) return [] as ConfigMapInfo[]
    if (!searchQuery.trim()) return configMaps
    const q = searchQuery.toLowerCase()
    return configMaps.filter(
      (cm) =>
        cm.name.toLowerCase().includes(q) ||
        cm.namespace.toLowerCase().includes(q),
    )
  }, [configMaps, searchQuery])

  const summary = useMemo(() => {
    const total = filteredItems.length
    let totalKeys = 0
    for (const cm of filteredItems) totalKeys += cm.data_count
    return { total, totalKeys }
  }, [filteredItems])
  const cards = countsOf(configMaps, summary)

  const summaryCards = useMemo<SummaryCard[]>(
    () => [
      [tr('configMapsPage.stats.total', 'Total'), cards.total],
      [tr('configMapsPage.stats.totalKeys', 'Total data keys'), cards.totalKeys],
    ],
    [cards.total, cards.totalKeys, tr],
  )

  const handleSort = (key: NonNullable<SortKey>) => {
    if (sortKey !== key) { setSortKey(key); setSortDir('asc'); return }
    if (sortDir === 'asc') { setSortDir('desc'); return }
    setSortKey(null)
  }

  const sortHead = sortHeaderProps(sortKey, sortDir, handleSort)

  const sortedItems = useMemo(() => {
    if (!sortKey) return filteredItems
    const list = [...filteredItems]
    const getValue = (cm: ConfigMapInfo): string | number => {
      switch (sortKey) {
        case 'name': return cm.name
        case 'namespace': return cm.namespace
        case 'dataCount': return cm.data_count
        case 'age': return parseAgeSeconds(cm.created_at)
        default: return ''
      }
    }
    list.sort((a, b) => {
      const av = getValue(a)
      const bv = getValue(b)
      if (typeof av === 'number' && typeof bv === 'number') return sortDir === 'asc' ? av - bv : bv - av
      return sortDir === 'asc' ? String(av).localeCompare(String(bv)) : String(bv).localeCompare(String(av))
    })
    return list
  }, [filteredItems, sortDir, sortKey])

  const { containerRef: tableContainerRef, bodyRef: tableBodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({ recalculationKey: sortedItems.length })
  const totalPages = Math.max(1, Math.ceil(sortedItems.length / rowsPerPage))

  useEffect(() => { setCurrentPage(1) }, [searchQuery, selectedNamespace, selectedNamespaces, appFilter.app])
  useEffect(() => { if (currentPage > totalPages) setCurrentPage(totalPages) }, [currentPage, totalPages])

  const pagedItems = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sortedItems.slice(start, start + rowsPerPage)
  }, [sortedItems, currentPage, rowsPerPage])

  // 플로팅 AI 위젯용 스냅샷
  const aiSnapshot = useMemo(() => {
    if (!Array.isArray(configMaps)) return null
    const nsLabel = selectedNamespaces.length > 1 ? selectedNamespaces.join(', ') : selectedNamespace === 'all' ? 'all namespaces' : selectedNamespace
    const total = configMaps.length
    return {
      source: 'base' as const,
      summary: `${nsLabel} ConfigMap: ${total}`,
      data: {
        filters: { namespace: selectedNamespaces.length > 1 ? selectedNamespaces.join(',') : selectedNamespace, search: searchQuery || undefined, ...appFilter.ai.filters },
        ...appFilter.ai.data,
        stats: { total },
        ...summarizeList(pagedItems as unknown as Record<string, unknown>[], {
          total: sortedItems.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'namespace', 'data_count'],
          linkBuilder: (c) => {
            const cm = c as unknown as ConfigMapInfo
            return buildResourceLink('ConfigMap', cm.namespace, cm.name)
          },
        }),
      },
    }
  }, [configMaps, pagedItems, sortedItems.length, currentPage, rowsPerPage, selectedNamespace, selectedNamespaces, searchQuery, appFilter.ai])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    appFilter.refresh(() => refreshList(queryClient, ['configuration', 'configmaps', selectedNamespace], () => selectedNamespace === 'all'
      ? api.getAllConfigMaps(true)
      : api.getConfigMaps(selectedNamespace, true))))

  const createYamlTemplate = useMemo(() => {
    const ns = selectedNamespace !== 'all' ? selectedNamespace : 'default'
    return `apiVersion: v1
kind: ConfigMap
metadata:
  name: sample-configmap
  namespace: ${ns}
data:
  key1: value1
  key2: value2
`
  }, [selectedNamespace])

  const showNamespaceColumn = selectedNamespace === 'all'

  return (
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))]">
      <PageHead
        className="items-center shrink-0"
        title={tr('configMapsPage.title', 'ConfigMaps')}
        description={tr('configMapsPage.subtitle', 'Manage ConfigMaps across namespaces.')}
        actions={
          <>
            {canCreate && (
              <ActionButton variant="brandSolid" onClick={() => setCreateDialogOpen(true)} prefixIcon={<Plus className="w-4 h-4" />}>
                {tr('configMapsPage.create', 'Create ConfigMap')}
              </ActionButton>
            )}
            <ActionButton onClick={handleRefresh} loading={isRefreshing} disabled={isRefreshing} title={tr('configMapsPage.refreshTitle', 'Force refresh')} prefixIcon={<RefreshCw className="w-4 h-4" />}>
              {tr('configMapsPage.refresh', 'Refresh')}
            </ActionButton>
          </>
        }
      />

      <RefreshFailure failure={refreshFailure} />

      <ListFilterRow
        search={
          <SearchInput size="small" className="w-full" placeholder={tr('configMapsPage.searchPlaceholder', 'Search by name or namespace…')} aria-label={tr('configMapsPage.searchPlaceholder', 'Search by name or namespace…')} value={searchQuery} onValueChange={setSearchQuery} />
        }
        namespace={
          <NamespacePicker
            namespaces={namespaces}
            selected={selectedNamespaces}
            onChange={setSelectedNamespace}
            allLabel={tr('configMapsPage.allNamespaces', 'All namespaces')}
          />
        }
        app={appFilter.picker}
      />

      {appFilter.notes}

      <div className="grid grid-cols-2 gap-3 shrink-0">
        {summaryCards.map(([label, value]) => (
          <Stat key={label} label={label} value={value} />
        ))}
      </div>

      {searchQuery && (
        <p className="text-sm text-fg-neutral-muted shrink-0">
          {tr('configMapsPage.matchCount', '{{count}} results match.', { count: filteredItems.length })}
        </p>
      )}

      {!appFilter.failed && (
        <Card ref={tableContainerRef} fill>
          <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
            <Table fixed minWidth={700}>
              <TableHead ref={theadRef}>
                <tr>
                  {showNamespaceColumn && (
                    <Th low width={200} {...sortHead('namespace')} sort={sortKey === 'namespace' && sortDir}>{tr('configMapsPage.table.namespace', 'Namespace')}</Th>
                  )}
                  <Th {...sortHead('name')} sort={sortKey === 'name' && sortDir}>{tr('configMapsPage.table.name', 'Name')}</Th>
                  <Th width={120} {...sortHead('dataCount')} sort={sortKey === 'dataCount' && sortDir}>{tr('configMapsPage.table.data', 'Data')}</Th>
                  <Th low width={120} {...sortHead('age')} sort={sortKey === 'age' && sortDir}>{tr('configMapsPage.table.age', 'Age')}</Th>
                </tr>
              </TableHead>
              <TableBody>
                {pagedItems.map((cm, idx) => (
                  <tr
                        ref={idx === 0 ? firstRowRef : undefined} key={`${cm.namespace}/${cm.name}`} className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer" {...openOnPress(() => openDetail({ kind: 'ConfigMap', name: cm.name, namespace: cm.namespace }))}>
                    {showNamespaceColumn && <td className="col-low py-3 px-4 text-xs font-mono" title={cm.namespace}>{cm.namespace}</td>}
                    <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{cm.name}</span></td>
                    <td className="py-3 px-4 text-xs font-mono">{cm.data_count}</td>
                    <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(cm.created_at)}</td>
                  </tr>
                ))}
                {(isLoading || appFilter.reading) && <TableSkeletonRows columns={showNamespaceColumn ? 4 : 3} label={t('common.loading')} />}

                {sortedItems.length === 0 && !isLoading && !appFilter.reading && (
                  <TableEmptyRow colSpan={showNamespaceColumn ? 4 : 3} resource="configmaps" searching={!!searchQuery.trim() || !!appFilter.app} />
                )}
              </TableBody>
                <TableFillerRows count={rowsPerPage - pagedItems.length} columnCount={3 + (showNamespaceColumn ? 1 : 0)} />
            </Table>
          </div>

          <ListPager columnsId="configuration/configmaps" currentPage={currentPage} totalPages={totalPages} total={sortedItems.length} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
        </Card>
      )}

      {createDialogOpen && (
        <ResourceYamlCreateDialog
          title={tr('configMapsPage.createTitle', 'Create ConfigMap from YAML')}
          initialYaml={createYamlTemplate}
          namespace={selectedNamespace !== 'all' ? selectedNamespace : undefined}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => {
            queryClient.invalidateQueries({ queryKey: ['configuration', 'configmaps'] })
          }}
        />
      )}
    </PageShell>
  )
}
