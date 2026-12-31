import { useEffect, useMemo, useState, useCallback } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type CRDInfo } from '@/services/api'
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
import { useForbidden } from '@/services/forbiddenStore'
import { useAIContext } from '@/hooks/useAIContext'
import { useCanCreate } from '@/hooks/useCanCreate'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { useAppFilter } from '@/hooks/useAppFilter'
import { RefreshFailure } from '@/components/RefreshFailure'
import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { Card } from '@/components/ui/Card'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import { SearchInput } from '@/components/ui/SearchInput'
import { Stat } from '@/components/ui/Stat'
import { summarizeList } from '@/utils/aiContext/summarizeList'
import { buildResourceLink } from '@/utils/resourceLink'
import { Plus, RefreshCw } from '@/components/ui/icons'
import { crdVersionsText } from './crdVersions'
import { applyCRDWatchEvent } from './crdWatchNormalize'
import { countsOf } from '@/utils/listCounts'
import { openOnPress } from '@/components/openOnPress'
import { sortHeaderProps } from '@/components/sortHeaderProps'

type SortKey = null | 'name' | 'group' | 'version' | 'scope' | 'kind' | 'age'
type SummaryCard = [label: string, value: number | string]

export default function CustomResourceDefinitions() {
  const queryClient = useQueryClient()
  const { t } = useTranslation()
  const tr = useCallback((key: string, fallback: string, options?: Record<string, any>) => t(key, { defaultValue: fallback, ...options }), [t])
  const { open: openDetail } = useResourceDetail()

  const [searchQuery, setSearchQuery] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>(null)
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [currentPage, setCurrentPage] = useState(1)
  const [createDialogOpen, setCreateDialogOpen] = useState(false)

  const { data: listedCrds, isLoading, error: crdsError, refetch: readAgain } = useQuery({
    queryKey: ['custom-resources', 'crds'],
    queryFn: rowsFirst(() => api.getCRDs(false)),
  })
  const appFilter = useAppFilter('customresourcedefinitions', { namespace: 'all', rows: listedCrds, listKey: ['custom-resources', 'crds'] })
  const crds = appFilter.rows
  const crdsRefused = useForbidden('crds')
  const canCreate = useCanCreate('resource.crd.create', { group: 'apiextensions.k8s.io', resource: 'customresourcedefinitions' })

  useKubeWatchList({
    enabled: true,
    queryKey: ['custom-resources', 'crds'],
    path: '/apis/apiextensions.k8s.io/v1/customresourcedefinitions',
    query: 'watch=1',
    applyEvent: (prev, event) => applyCRDWatchEvent(prev as CRDInfo[] | undefined, event),
    gatherEveryMs: LIST_GATHER_MS,
  })

  const filteredItems = useMemo(() => {
    if (!Array.isArray(crds)) return [] as CRDInfo[]
    if (!searchQuery.trim()) return crds
    const q = searchQuery.toLowerCase()
    return crds.filter(
      (crd) =>
        crd.name.toLowerCase().includes(q) ||
        crd.group.toLowerCase().includes(q) ||
        crd.kind.toLowerCase().includes(q),
    )
  }, [crds, searchQuery])

  const summary = useMemo(() => {
    const total = filteredItems.length
    let namespaced = 0
    let cluster = 0
    for (const crd of filteredItems) {
      if (crd.scope === 'Namespaced') namespaced++
      else cluster++
    }
    return { total, namespaced, cluster }
  }, [filteredItems])
  const cards = countsOf(crds, summary)

  const summaryCards = useMemo<SummaryCard[]>(
    () => [
      [tr('crdPage.stats.total', 'Total'), cards.total],
      [tr('crdPage.stats.namespaced', 'Namespaced'), cards.namespaced],
      [tr('crdPage.stats.cluster', 'Cluster-scoped'), cards.cluster],
    ],
    [cards.total, cards.namespaced, cards.cluster, tr],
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
    const getValue = (crd: CRDInfo): string | number => {
      switch (sortKey) {
        case 'name': return crd.name
        case 'group': return crd.group
        case 'version': return crdVersionsText(crd)
        case 'scope': return crd.scope
        case 'kind': return crd.kind
        case 'age': return parseAgeSeconds(crd.created_at)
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

  useEffect(() => { setCurrentPage(1) }, [searchQuery, appFilter.app])
  useEffect(() => { if (currentPage > totalPages) setCurrentPage(totalPages) }, [currentPage, totalPages])

  const pagedItems = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sortedItems.slice(start, start + rowsPerPage)
  }, [sortedItems, currentPage, rowsPerPage])

  // 플로팅 AI 위젯용 스냅샷 (cluster-scoped)
  const aiSnapshot = useMemo(() => {
    if (!Array.isArray(crds)) return null
    const total = crds.length
    return {
      source: 'base' as const,
      summary: `CustomResourceDefinition: ${total}`,
      data: {
        filters: { search: searchQuery || undefined, ...appFilter.ai.filters },
        ...appFilter.ai.data,
        stats: { total },
        ...summarizeList(pagedItems as unknown as Record<string, unknown>[], {
          total: sortedItems.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'group', 'kind', 'scope', 'version', 'served_versions'],
          linkBuilder: (c) => {
            const crd = c as unknown as CRDInfo
            return buildResourceLink('CustomResourceDefinition', undefined, crd.name)
          },
        }),
      },
    }
  }, [crds, pagedItems, sortedItems.length, currentPage, rowsPerPage, searchQuery, appFilter.ai])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    appFilter.refresh(() => refreshList(queryClient, ['custom-resources', 'crds'], () => api.getCRDs(true))))

  const createYamlTemplate = `apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata:
  name: samples.example.com
spec:
  group: example.com
  names:
    kind: Sample
    listKind: SampleList
    plural: samples
    singular: sample
  scope: Namespaced
  versions:
    - name: v1
      served: true
      storage: true
      schema:
        openAPIV3Schema:
          type: object
          properties:
            spec:
              type: object
              properties:
                replicas:
                  type: integer
`

  return (
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))]">
      <PageHead
        className="items-center shrink-0"
        title={tr('crdPage.title', 'CustomResourceDefinitions')}
        description={tr('crdPage.subtitle', 'Manage CustomResourceDefinitions registered in the cluster.')}
        actions={
          <>
            {canCreate && (
              <ActionButton variant="brandSolid" onClick={() => setCreateDialogOpen(true)} prefixIcon={<Plus className="w-4 h-4" />}>
                {tr('crdPage.create', 'Create CRD')}
              </ActionButton>
            )}
            <ActionButton onClick={handleRefresh} loading={isRefreshing} disabled={isRefreshing} title={tr('crdPage.refreshTitle', 'Force refresh')} prefixIcon={<RefreshCw className="w-4 h-4" />}>
              {tr('crdPage.refresh', 'Refresh')}
            </ActionButton>
          </>
        }
      />

      <RefreshFailure failure={refreshFailure} />

      <ListFilterRow
        search={
          <SearchInput size="small" className="w-full" placeholder={tr('crdPage.searchPlaceholder', 'Search by name, group, or kind…')} aria-label={tr('crdPage.searchPlaceholder', 'Search by name, group, or kind…')} value={searchQuery} onValueChange={setSearchQuery} />
        }
        app={appFilter.picker}
      />

      {appFilter.notes}

      <div className="grid grid-cols-3 gap-3 shrink-0">
        {summaryCards.map(([label, value]) => (
          <Stat key={label} label={label} value={value} />
        ))}
      </div>

      {searchQuery && (
        <p className="text-sm text-fg-neutral-muted shrink-0">
          {tr('crdPage.matchCount', '{{count}} results match.', { count: filteredItems.length })}
        </p>
      )}

      {!appFilter.failed && (
        <Card ref={tableContainerRef} fill>
          <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
            <Table fixed minWidth={900}>
              <TableHead ref={theadRef}>
                <tr>
                  <Th {...sortHead('name')} sort={sortKey === 'name' && sortDir}>{tr('crdPage.table.name', 'Name')}</Th>
                  <Th width={180} {...sortHead('group')} sort={sortKey === 'group' && sortDir}>{tr('crdPage.table.group', 'Group')}</Th>
                  <Th width={160} className="col-optional" {...sortHead('version')} sort={sortKey === 'version' && sortDir}>{tr('crdPage.table.versions', 'Versions')}</Th>
                  <Th width={120} {...sortHead('scope')} sort={sortKey === 'scope' && sortDir}>{tr('crdPage.table.scope', 'Scope')}</Th>
                  <Th width={150} {...sortHead('kind')} sort={sortKey === 'kind' && sortDir}>{tr('crdPage.table.kind', 'Kind')}</Th>
                  <Th low width={100} {...sortHead('age')} sort={sortKey === 'age' && sortDir}>{tr('crdPage.table.age', 'Age')}</Th>
                </tr>
              </TableHead>
              <TableBody>
                {pagedItems.map((crd, idx) => (
                  <tr
                        ref={idx === 0 ? firstRowRef : undefined} key={crd.name} className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer" {...openOnPress(() => openDetail({ kind: 'CustomResourceDefinition', name: crd.name }))}>
                    <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{crd.name}</span></td>
                    <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{crd.group}</span></td>
                    <td className="col-optional py-3 px-4 text-xs font-mono"><span className="block truncate" title={crdVersionsText(crd)}>{crdVersionsText(crd)}</span></td>
                    <td className="py-3 px-4 text-xs">
                      <Badge>{crd.scope}</Badge>
                    </td>
                    <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{crd.kind}</span></td>
                    <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(crd.created_at)}</td>
                  </tr>
                ))}
                {(isLoading || appFilter.reading) && <TableSkeletonRows columns={6} label={t('common.loading')} />}

                {sortedItems.length === 0 && !isLoading && !appFilter.reading && (
                  <TableEmptyRow colSpan={6} resource="crds" searching={!!searchQuery.trim() || !!appFilter.app} error={Array.isArray(crds) || crdsRefused ? undefined : crdsError} onRetry={() => void readAgain()} />
                )}
              </TableBody>
                <TableFillerRows count={rowsPerPage - pagedItems.length} columnCount={6} />
            </Table>
          </div>

          <ListPager columnsId="custom-resources/definitions" currentPage={currentPage} totalPages={totalPages} total={sortedItems.length} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
        </Card>
      )}

      {createDialogOpen && (
        <ResourceYamlCreateDialog
          title={tr('crdPage.createTitle', 'Create CRD from YAML')}
          initialYaml={createYamlTemplate}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => {
            queryClient.invalidateQueries({ queryKey: ['custom-resources', 'crds'] })
          }}
        />
      )}
    </PageShell>
  )
}
