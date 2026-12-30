import { useEffect, useMemo, useState, useCallback } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type ClusterRoleBindingInfo } from '@/services/api'
import { LIST_GATHER_MS, useKubeWatchList } from '@/services/useKubeWatchList'
import { rowsFirst } from '@/services/firstRows'
import { ListFilterRow } from '@/components/ListFilterRow'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import ResourceYamlCreateDialog from '@/components/ResourceYamlCreateDialog'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { ageSeconds as parseAgeSeconds, formatAge } from '@/utils/time'
import { ListPager } from '@/components/ui/TablePagination'
import { useAIContext } from '@/hooks/useAIContext'
import { useCanCreate } from '@/hooks/useCanCreate'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { useAppFilter } from '@/hooks/useAppFilter'
import { RefreshFailure } from '@/components/RefreshFailure'
import { summarizeList } from '@/utils/aiContext/summarizeList'
import { buildResourceLink } from '@/utils/resourceLink'
import { Plus, RefreshCw } from '@/components/ui/icons'
import { applyClusterRoleBindingWatchEvent } from './rolebindings/roleBindingWatchNormalize'
import { countsOf } from '@/utils/listCounts'
import { openOnPress } from '@/components/openOnPress'
import { Table, TableBody, TableHead, Th, TableFillerRows, TableSkeletonRows } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { ActionButton } from '@/components/ui/ActionButton'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import { Stat } from '@/components/ui/Stat'
import { SearchInput } from '@/components/ui/SearchInput'
import { Card } from '@/components/ui/Card'

type SortKey = null | 'name' | 'roleRef' | 'subjects' | 'age'
type SummaryCard = [label: string, value: number | string]

export default function ClusterRoleBindings() {
  const queryClient = useQueryClient()
  const { t } = useTranslation()
  const tr = useCallback((key: string, fallback: string, options?: Record<string, any>) => t(key, { defaultValue: fallback, ...options }), [t])
  const { open: openDetail } = useResourceDetail()

  const [searchQuery, setSearchQuery] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>(null)
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [currentPage, setCurrentPage] = useState(1)
  const [createDialogOpen, setCreateDialogOpen] = useState(false)

  const { data: listedClusterRoleBindings, isLoading } = useQuery({
    queryKey: ['security', 'clusterrolebindings'],
    queryFn: rowsFirst(() => api.getClusterRoleBindings(false)),
  })
  const appFilter = useAppFilter('clusterrolebindings', { namespace: 'all', rows: listedClusterRoleBindings, listKey: ['security', 'clusterrolebindings'] })
  const clusterRoleBindings = appFilter.rows
  const canCreate = useCanCreate('resource.clusterrolebinding.create', { group: 'rbac.authorization.k8s.io', resource: 'clusterrolebindings' })

  useKubeWatchList({
    enabled: true,
    queryKey: ['security', 'clusterrolebindings'],
    path: '/apis/rbac.authorization.k8s.io/v1/clusterrolebindings',
    query: 'watch=1',
    applyEvent: (prev, event) => applyClusterRoleBindingWatchEvent(prev as ClusterRoleBindingInfo[] | undefined, event),
    gatherEveryMs: LIST_GATHER_MS,
  })

  const filteredItems = useMemo(() => {
    if (!Array.isArray(clusterRoleBindings)) return [] as ClusterRoleBindingInfo[]
    if (!searchQuery.trim()) return clusterRoleBindings
    const q = searchQuery.toLowerCase()
    return clusterRoleBindings.filter(
      (crb) =>
        crb.name.toLowerCase().includes(q) ||
        crb.role_ref_name.toLowerCase().includes(q),
    )
  }, [clusterRoleBindings, searchQuery])

  const summary = useMemo(() => {
    const total = filteredItems.length
    let totalSubjects = 0
    for (const crb of filteredItems) totalSubjects += crb.subjects_count
    return { total, totalSubjects }
  }, [filteredItems])
  const cards = countsOf(clusterRoleBindings, summary)

  const summaryCards = useMemo<SummaryCard[]>(
    () => [
      [tr('clusterRoleBindingsPage.stats.total', 'Total'), cards.total],
      [tr('clusterRoleBindingsPage.stats.totalSubjects', 'Total subjects'), cards.totalSubjects],
    ],
    [cards.total, cards.totalSubjects, tr],
  )

  const handleSort = (key: NonNullable<SortKey>) => {
    if (sortKey !== key) { setSortKey(key); setSortDir('asc'); return }
    if (sortDir === 'asc') { setSortDir('desc'); return }
    setSortKey(null)
  }

  const sortedItems = useMemo(() => {
    if (!sortKey) return filteredItems
    const list = [...filteredItems]
    const getValue = (crb: ClusterRoleBindingInfo): string | number => {
      switch (sortKey) {
        case 'name': return crb.name
        case 'roleRef': return `${crb.role_ref_kind}/${crb.role_ref_name}`
        case 'subjects': return crb.subjects_count
        case 'age': return parseAgeSeconds(crb.created_at)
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
    if (!Array.isArray(clusterRoleBindings)) return null
    const total = clusterRoleBindings.length
    return {
      source: 'base' as const,
      summary: `ClusterRoleBinding: ${total}`,
      data: {
        filters: { search: searchQuery || undefined, ...appFilter.ai.filters },
        ...appFilter.ai.data,
        stats: { total },
        ...summarizeList(pagedItems as unknown as Record<string, unknown>[], {
          total: sortedItems.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'role_ref_kind', 'role_ref_name', 'subjects_count'],
          linkBuilder: (r) => {
            const rb = r as unknown as ClusterRoleBindingInfo
            return buildResourceLink('ClusterRoleBinding', undefined, rb.name)
          },
        }),
      },
    }
  }, [clusterRoleBindings, pagedItems, sortedItems.length, currentPage, rowsPerPage, searchQuery, appFilter.ai])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    appFilter.refresh(() => refreshList(queryClient, ['security', 'clusterrolebindings'], () => api.getClusterRoleBindings(true))))

  const createYamlTemplate = `apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: sample-clusterrolebinding
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: ClusterRole
  name: sample-clusterrole
subjects:
  - kind: ServiceAccount
    name: default
    namespace: default
`

  return (
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))]">
      <PageHead
        className="items-center shrink-0"
        title={tr('clusterRoleBindingsPage.title', 'ClusterRoleBindings')}
        description={tr('clusterRoleBindingsPage.subtitle', 'Manage ClusterRoleBindings across the cluster.')}
        actions={<>
          {canCreate && (
            <ActionButton
              variant="brandSolid"
              onClick={() => setCreateDialogOpen(true)}
              prefixIcon={<Plus className="w-4 h-4" />}
            >
              {tr('clusterRoleBindingsPage.create', 'Create ClusterRoleBinding')}
            </ActionButton>
          )}
          <ActionButton
            onClick={handleRefresh}
            title={tr('clusterRoleBindingsPage.refreshTitle', 'Force refresh')}
            loading={isRefreshing}
            prefixIcon={<RefreshCw className="w-4 h-4" />}
          >
            {tr('clusterRoleBindingsPage.refresh', 'Refresh')}
          </ActionButton>
        </>}
      />

      <RefreshFailure failure={refreshFailure} />

      <ListFilterRow
        search={
          <SearchInput size="small"
            aria-label={tr('clusterRoleBindingsPage.searchPlaceholder', 'Search by name or role ref…')}
            placeholder={tr('clusterRoleBindingsPage.searchPlaceholder', 'Search by name or role ref…')}
            value={searchQuery}
            onValueChange={setSearchQuery}
            className="w-full"
          />
        }
        app={appFilter.picker}
      />

      {appFilter.notes}

      <div className="grid grid-cols-2 gap-3 shrink-0">
        {summaryCards.map(([label, value]) => <Stat key={label} label={label} value={value} />)}
      </div>

      {searchQuery && (
        <p className="text-sm text-fg-neutral-muted shrink-0">
          {tr('clusterRoleBindingsPage.matchCount', '{{count}} results match.', { count: filteredItems.length })}
        </p>
      )}

      {!appFilter.failed && (
        <Card ref={tableContainerRef} fill>
          <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
            <Table fixed minWidth={700}>
              <TableHead ref={theadRef}>
                <tr>
                  <Th sort={sortKey === 'name' && sortDir} onSort={() => handleSort('name')} data-col="name">{tr('clusterRoleBindingsPage.table.name', 'Name')}</Th>
                  <Th sort={sortKey === 'roleRef' && sortDir} onSort={() => handleSort('roleRef')} data-col="roleRef">{tr('clusterRoleBindingsPage.table.roleRef', 'Role ref')}</Th>
                  <Th width={90} sort={sortKey === 'subjects' && sortDir} onSort={() => handleSort('subjects')} data-col="subjects">{tr('clusterRoleBindingsPage.table.subjects', 'Subjects')}</Th>
                  <Th low width={90} sort={sortKey === 'age' && sortDir} onSort={() => handleSort('age')} data-col="age">{tr('clusterRoleBindingsPage.table.age', 'Age')}</Th>
                </tr>
              </TableHead>
              <TableBody>
                {pagedItems.map((crb, idx) => (
                  <tr
                        ref={idx === 0 ? firstRowRef : undefined} key={crb.name} className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer" {...openOnPress(() => openDetail({ kind: 'ClusterRoleBinding', name: crb.name }))}>
                    <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{crb.name}</span></td>
                    <td className="py-3 px-4 text-xs font-mono truncate" title={`${crb.role_ref_kind}/${crb.role_ref_name}`}>
                      <span className="text-fg-neutral-muted">{crb.role_ref_kind}/</span>{crb.role_ref_name}
                    </td>
                    <td className="py-3 px-4 text-xs font-mono">{crb.subjects_count}</td>
                    <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(crb.created_at)}</td>
                  </tr>
                ))}
                {(isLoading || appFilter.reading) && <TableSkeletonRows columns={4} label={t('common.loading')} />}

                {sortedItems.length === 0 && !isLoading && !appFilter.reading && (
                  <TableEmptyRow colSpan={4} resource="clusterrolebindings" searching={!!searchQuery.trim() || !!appFilter.app} />
                )}
              </TableBody>
                <TableFillerRows count={rowsPerPage - pagedItems.length} columnCount={4} />
            </Table>
          </div>

          <ListPager columnsId="security/clusterrolebindings" currentPage={currentPage} totalPages={totalPages} total={sortedItems.length} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
        </Card>
      )}

      {createDialogOpen && (
        <ResourceYamlCreateDialog
          title={tr('clusterRoleBindingsPage.createTitle', 'Create ClusterRoleBinding from YAML')}
          initialYaml={createYamlTemplate}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => {
            queryClient.invalidateQueries({ queryKey: ['security', 'clusterrolebindings'] })
          }}
        />
      )}
    </PageShell>
  )
}
