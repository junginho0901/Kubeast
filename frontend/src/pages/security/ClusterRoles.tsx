import { useEffect, useMemo, useState, useCallback } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation, Trans } from 'react-i18next'
import { api, type ClusterRoleInfo } from '@/services/api'
import { LIST_GATHER_MS, useKubeWatchList } from '@/services/useKubeWatchList'
import { rowsFirst } from '@/services/firstRows'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import ResourceYamlCreateDialog from '@/components/ResourceYamlCreateDialog'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { ageSeconds as parseAgeSeconds, formatAge } from '@/utils/time'
import { AdaptiveTableFillerRows } from '@/components/AdaptiveTableFillerRows'
import { ListPager } from '@/components/ListPager'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { useAIContext } from '@/hooks/useAIContext'
import { useCanCreate } from '@/hooks/useCanCreate'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { RefreshFailure } from '@/components/RefreshFailure'
import { summarizeList } from '@/utils/aiContext/summarizeList'
import { buildResourceLink } from '@/utils/resourceLink'
import { Loader2, ChevronDown, ChevronUp, Plus, RefreshCw, Search } from 'lucide-react'
import { applyClusterRoleWatchEvent } from './clusterroles/clusterRoleWatchNormalize'
import { countsOf } from '@/utils/listCounts'
import { openOnPress } from '@/components/openOnPress'
import { SortButton } from '@/components/SortButton'
import { sortHeaderProps } from '@/components/sortHeaderProps'

type SortKey = null | 'name' | 'rules' | 'age'
type SummaryCard = [label: string, value: number | string, boxClass: string, labelClass: string]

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

  const { data: clusterRoles, isLoading } = useQuery({
    queryKey: ['security', 'clusterroles'],
    queryFn: rowsFirst(() => api.getClusterRoles(false)),
  })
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
      [tr('clusterRolesPage.stats.total', 'Total'), cards.total, 'border-slate-700 bg-slate-900/50', 'text-slate-400'],
      [tr('clusterRolesPage.stats.totalRules', 'Total rules'), cards.totalRules, 'border-slate-700 bg-slate-900/50', 'text-slate-400'],
    ],
    [cards.total, cards.totalRules, tr],
  )

  const handleSort = (key: NonNullable<SortKey>) => {
    if (sortKey !== key) { setSortKey(key); setSortDir('asc'); return }
    if (sortDir === 'asc') { setSortDir('desc'); return }
    setSortKey(null)
  }

  const sortHead = sortHeaderProps(sortKey, sortDir, handleSort)
  const renderSortIcon = (key: NonNullable<SortKey>) => {
    if (sortKey !== key) return null
    return sortDir === 'asc'
      ? <ChevronUp className="w-3.5 h-3.5 text-slate-300" />
      : <ChevronDown className="w-3.5 h-3.5 text-slate-300" />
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

  useEffect(() => { setCurrentPage(1) }, [searchQuery])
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
        filters: { search: searchQuery || undefined },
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
  }, [clusterRoles, pagedItems, sortedItems.length, currentPage, rowsPerPage, searchQuery])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    refreshList(queryClient, ['security', 'clusterroles'], () => api.getClusterRoles(true)))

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
    <div className="flex flex-col h-[calc(100vh-4rem-var(--app-bar-h,0px))] gap-4">
      <div className="page-head items-center shrink-0">
        <div>
          <h1 className="text-3xl font-semibold text-ink">{tr('clusterRolesPage.title', 'Cluster Roles')}</h1>
          <p className="mt-1 text-sm text-slate-400">{tr('clusterRolesPage.subtitle', 'Manage ClusterRoles across the cluster.')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canCreate && (
            <button type="button" onClick={() => setCreateDialogOpen(true)} className="btn btn-primary flex items-center gap-2">
              <Plus className="w-4 h-4" />
              {tr('clusterRolesPage.create', 'Create ClusterRole')}
            </button>
          )}
          <button type="button" onClick={handleRefresh} disabled={isRefreshing} title={tr('clusterRolesPage.refreshTitle', 'Force refresh')} className="btn btn-primary flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed">
            <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
            {tr('clusterRolesPage.refresh', 'Refresh')}
          </button>
        </div>
      </div>

      <RefreshFailure failure={refreshFailure} />

      <div className="shrink-0">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
          <input type="text" placeholder={tr('clusterRolesPage.searchPlaceholder', 'Search by name...')} value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} className="h-12 w-full pl-10 pr-4 bg-slate-700 border border-control rounded-lg text-sm text-ink placeholder-slate-400 focus:outline-hidden focus:ring-2 focus:ring-primary-500 focus:border-transparent" />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 shrink-0">
        {summaryCards.map(([label, value, boxClass, labelClass]) => (
          <div key={label} className={`rounded-lg border px-4 py-3 ${boxClass}`}>
            <p className={`text-xs leading-4 break-words ${labelClass}`}>{label}</p>
            <p className="text-lg text-ink font-semibold mt-1">{value}</p>
          </div>
        ))}
      </div>

      {searchQuery && (
        <p className="text-sm text-slate-400 shrink-0">
          {tr('clusterRolesPage.matchCount', '{{count}} result(s) match.', { count: filteredItems.length })}
        </p>
      )}

      <div ref={tableContainerRef} className="card flex-1 min-h-0 flex flex-col">
        <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
          <table className="w-full text-sm min-w-[700px] table-fixed">
            <thead ref={theadRef} className="text-slate-400">
              <tr>
                <th className="text-left py-3 px-4 cursor-pointer" {...sortHead('name')}>
                  <SortButton>{tr('clusterRolesPage.table.name', 'Name')}{renderSortIcon('name')}</SortButton>
                </th>
                <th className="text-left py-3 px-4 w-[120px] cursor-pointer" {...sortHead('rules')}>
                  <SortButton>{tr('clusterRolesPage.table.rules', 'Rules')}{renderSortIcon('rules')}</SortButton>
                </th>
                <th className="col-low text-left py-3 px-4 w-[120px] cursor-pointer" {...sortHead('age')}>
                  <SortButton>{tr('clusterRolesPage.table.age', 'Age')}{renderSortIcon('age')}</SortButton>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-700">
              {pagedItems.map((cr, idx) => (
                <tr
                      ref={idx === 0 ? firstRowRef : undefined} key={cr.name} className="text-slate-200 hover:bg-slate-800/60 cursor-pointer" {...openOnPress(() => openDetail({ kind: 'ClusterRole', name: cr.name }))}>
                  <td className="py-3 px-4 font-medium text-ink"><span className="block truncate">{cr.name}</span></td>
                  <td className="py-3 px-4 text-xs font-mono">{cr.rules_count}</td>
                  <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(cr.created_at)}</td>
                </tr>
              ))}
              {isLoading && (
                <tr>
                  <td colSpan={3} className="py-10 px-4 text-center text-slate-400">
                    <div className="inline-flex items-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      
                      <Trans i18nKey="common.loading" />
                    </div>
                  </td>
                </tr>
              )}

              {sortedItems.length === 0 && !isLoading && (
                <TableEmptyRow colSpan={3} resource="clusterroles" searching={!!searchQuery.trim()} />
              )}
            </tbody>
              <AdaptiveTableFillerRows count={rowsPerPage - pagedItems.length} columnCount={3} />
          </table>
        </div>

        <ListPager columnsId="security/clusterroles" currentPage={currentPage} totalPages={totalPages} total={sortedItems.length} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
      </div>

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
    </div>
  )
}
