import { useEffect, useMemo, useState, useCallback } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type ClusterRoleInfo } from '@/services/api'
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
import { applyClusterRoleWatchEvent } from './clusterroles/clusterRoleWatchNormalize'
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

type SortKey = null | 'name' | 'rules' | 'age'
type SummaryCard = [label: string, value: number | string]

export default function ClusterRoles() {
  const queryClient = useQueryClient()
  const { t } = useTranslation()
  const tr = useCallback((key: string, fallback: string, options?: Record<string, any>) => t(key, { defaultValue: fallback, ...options }), [t])
  const { open: openDetail } = useResourceDetail()

  const [searchQuery, setSearchQuery] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>(null)
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [currentPage, setCurrentPage] = useState(1)
  const [createDialogOpen, setCreateDialogOpen] = useState(false)

  const { data: listedClusterRoles, isLoading } = useQuery({
    queryKey: ['security', 'clusterroles'],
    queryFn: rowsFirst(() => api.getClusterRoles(false)),
  })
  const appFilter = useAppFilter('clusterroles', { namespace: 'all', rows: listedClusterRoles, listKey: ['security', 'clusterroles'] })
  const clusterRoles = appFilter.rows
  const canCreate = useCanCreate('resource.clusterrole.create', { group: 'rbac.authorization.k8s.io', resource: 'clusterroles' })

  useKubeWatchList({
    enabled: true,
    queryKey: ['security', 'clusterroles'],
    path: '/apis/rbac.authorization.k8s.io/v1/clusterroles',
    query: 'watch=1',
    applyEvent: (prev, event) => applyClusterRoleWatchEvent(prev as ClusterRoleInfo[] | undefined, event),
    gatherEveryMs: LIST_GATHER_MS,
  })

  const filteredItems = useMemo(() => {
    if (!Array.isArray(clusterRoles)) return [] as ClusterRoleInfo[]
    if (!searchQuery.trim()) return clusterRoles
    const q = searchQuery.toLowerCase()
    return clusterRoles.filter(
      (cr) => cr.name.toLowerCase().includes(q),
    )
  }, [clusterRoles, searchQuery])

  const summary = useMemo(() => {
    const total = filteredItems.length
    let totalRules = 0
    for (const cr of filteredItems) totalRules += cr.rules_count
    return { total, totalRules }
  }, [filteredItems])
  const cards = countsOf(clusterRoles, summary)

  const summaryCards = useMemo<SummaryCard[]>(
    () => [
      [tr('clusterRolesPage.stats.total', 'Total'), cards.total],
      [tr('clusterRolesPage.stats.totalRules', 'Total rules'), cards.totalRules],
    ],
    [cards.total, cards.totalRules, tr],
  )

  const handleSort = (key: NonNullable<SortKey>) => {
    if (sortKey !== key) { setSortKey(key); setSortDir('asc'); return }
    if (sortDir === 'asc') { setSortDir('desc'); return }
    setSortKey(null)
  }

  const sortedItems = useMemo(() => {
    if (!sortKey) return filteredItems
    const list = [...filteredItems]
    const getValue = (cr: ClusterRoleInfo): string | number => {
      switch (sortKey) {
        case 'name': return cr.name
        case 'rules': return cr.rules_count
        case 'age': return parseAgeSeconds(cr.created_at)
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
    if (!Array.isArray(clusterRoles)) return null
    const total = clusterRoles.length
    return {
      source: 'base' as const,
      summary: `ClusterRole: ${total}`,
      data: {
        filters: { search: searchQuery || undefined, ...appFilter.ai.filters },
        ...appFilter.ai.data,
        stats: { total },
        ...summarizeList(pagedItems as unknown as Record<string, unknown>[], {
          total: sortedItems.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'rules_count'],
          linkBuilder: (r) => {
            const ri = r as unknown as ClusterRoleInfo
            return buildResourceLink('ClusterRole', undefined, ri.name)
          },
        }),
      },
    }
  }, [clusterRoles, pagedItems, sortedItems.length, currentPage, rowsPerPage, searchQuery, appFilter.ai])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    appFilter.refresh(() => refreshList(queryClient, ['security', 'clusterroles'], () => api.getClusterRoles(true))))

  const createYamlTemplate = `apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: sample-clusterrole
rules:
  - apiGroups: [""]
    resources: ["pods"]
    verbs: ["get", "list", "watch"]
`

  return (
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))]">
      <PageHead
        className="items-center shrink-0"
        title={tr('clusterRolesPage.title', 'ClusterRoles')}
        description={tr('clusterRolesPage.subtitle', 'Manage ClusterRoles across the cluster.')}
        actions={<>
          {canCreate && (
            <ActionButton
              variant="brandSolid"
              onClick={() => setCreateDialogOpen(true)}
              prefixIcon={<Plus className="w-4 h-4" />}
            >
              {tr('clusterRolesPage.create', 'Create ClusterRole')}
            </ActionButton>
          )}
          <ActionButton
            onClick={handleRefresh}
            title={tr('clusterRolesPage.refreshTitle', 'Force refresh')}
            loading={isRefreshing}
            prefixIcon={<RefreshCw className="w-4 h-4" />}
          >
            {tr('clusterRolesPage.refresh', 'Refresh')}
          </ActionButton>
        </>}
      />

      <RefreshFailure failure={refreshFailure} />

      <ListFilterRow
        search={
          <SearchInput size="small"
            aria-label={tr('clusterRolesPage.searchPlaceholder', 'Search by name…')}
            placeholder={tr('clusterRolesPage.searchPlaceholder', 'Search by name…')}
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
          {tr('clusterRolesPage.matchCount', '{{count}} results match.', { count: filteredItems.length })}
        </p>
      )}

      {!appFilter.failed && (
        <Card ref={tableContainerRef} fill>
          <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
            <Table fixed minWidth={700}>
              <TableHead ref={theadRef}>
                <tr>
                  <Th sort={sortKey === 'name' && sortDir} onSort={() => handleSort('name')} data-col="name">{tr('clusterRolesPage.table.name', 'Name')}</Th>
                  <Th width={120} sort={sortKey === 'rules' && sortDir} onSort={() => handleSort('rules')} data-col="rules">{tr('clusterRolesPage.table.rules', 'Rules')}</Th>
                  <Th low width={120} sort={sortKey === 'age' && sortDir} onSort={() => handleSort('age')} data-col="age">{tr('clusterRolesPage.table.age', 'Age')}</Th>
                </tr>
              </TableHead>
              <TableBody>
                {pagedItems.map((cr, idx) => (
                  <tr
                        ref={idx === 0 ? firstRowRef : undefined} key={cr.name} className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer" {...openOnPress(() => openDetail({ kind: 'ClusterRole', name: cr.name }))}>
                    <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{cr.name}</span></td>
                    <td className="py-3 px-4 text-xs font-mono">{cr.rules_count}</td>
                    <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(cr.created_at)}</td>
                  </tr>
                ))}
                {(isLoading || appFilter.reading) && <TableSkeletonRows columns={3} label={t('common.loading')} />}

                {sortedItems.length === 0 && !isLoading && !appFilter.reading && (
                  <TableEmptyRow colSpan={3} resource="clusterroles" searching={!!searchQuery.trim() || !!appFilter.app} />
                )}
              </TableBody>
                <TableFillerRows count={rowsPerPage - pagedItems.length} columnCount={3} />
            </Table>
          </div>

          <ListPager columnsId="security/clusterroles" currentPage={currentPage} totalPages={totalPages} total={sortedItems.length} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
        </Card>
      )}

      {createDialogOpen && (
        <ResourceYamlCreateDialog
          title={tr('clusterRolesPage.createTitle', 'Create ClusterRole from YAML')}
          initialYaml={createYamlTemplate}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => {
            queryClient.invalidateQueries({ queryKey: ['security', 'clusterroles'] })
          }}
        />
      )}
    </PageShell>
  )
}
