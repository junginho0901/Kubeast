import { useEffect, useMemo, useState, useCallback } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation, Trans } from 'react-i18next'
import { api, type ClusterRoleBindingInfo } from '@/services/api'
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
import { applyClusterRoleBindingWatchEvent } from './rolebindings/roleBindingWatchNormalize'
import { countsOf } from '@/utils/listCounts'
import { openOnPress } from '@/components/openOnPress'
import { SortButton } from '@/components/SortButton'
import { sortHeaderProps } from '@/components/sortHeaderProps'

type SortKey = null | 'name' | 'roleRef' | 'subjects' | 'age'
type SummaryCard = [label: string, value: number | string, boxClass: string, labelClass: string]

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

  const { data: clusterRoleBindings, isLoading } = useQuery({
    queryKey: ['security', 'clusterrolebindings'],
    queryFn: rowsFirst(() => api.getClusterRoleBindings(false)),
  })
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
      [tr('clusterRoleBindingsPage.stats.total', 'Total'), cards.total, 'border-slate-700 bg-slate-900/50', 'text-slate-400'],
      [tr('clusterRoleBindingsPage.stats.totalSubjects', 'Total subjects'), cards.totalSubjects, 'border-slate-700 bg-slate-900/50', 'text-slate-400'],
    ],
    [cards.total, cards.totalSubjects, tr],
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

  useEffect(() => { setCurrentPage(1) }, [searchQuery])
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
        filters: { search: searchQuery || undefined },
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
  }, [clusterRoleBindings, pagedItems, sortedItems.length, currentPage, rowsPerPage, searchQuery])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    refreshList(queryClient, ['security', 'clusterrolebindings'], () => api.getClusterRoleBindings(true)))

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
    <div className="flex flex-col h-[calc(100vh-4rem-var(--app-bar-h,0px))] gap-4">
      <div className="page-head items-center shrink-0">
        <div>
          <h1 className="text-3xl font-semibold text-ink">{tr('clusterRoleBindingsPage.title', 'ClusterRoleBindings')}</h1>
          <p className="mt-1 text-sm text-slate-400">{tr('clusterRoleBindingsPage.subtitle', 'Manage ClusterRoleBindings across the cluster.')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canCreate && (
            <button type="button" onClick={() => setCreateDialogOpen(true)} className="btn btn-primary flex items-center gap-2">
              <Plus className="w-4 h-4" />
              {tr('clusterRoleBindingsPage.create', 'Create ClusterRoleBinding')}
            </button>
          )}
          <button type="button" onClick={handleRefresh} disabled={isRefreshing} title={tr('clusterRoleBindingsPage.refreshTitle', 'Force refresh')} className="btn btn-primary flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed">
            <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
            {tr('clusterRoleBindingsPage.refresh', 'Refresh')}
          </button>
        </div>
      </div>

      <RefreshFailure failure={refreshFailure} />

      <div className="shrink-0">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
          <input type="text" placeholder={tr('clusterRoleBindingsPage.searchPlaceholder', 'Search by name or role ref...')} value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} className="h-12 w-full pl-10 pr-4 bg-slate-700 border border-control rounded-lg text-sm text-ink placeholder-slate-400 focus:outline-hidden focus:ring-2 focus:ring-primary-500 focus:border-transparent" />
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
          {tr('clusterRoleBindingsPage.matchCount', '{{count}} result(s) match.', { count: filteredItems.length })}
        </p>
      )}

      <div ref={tableContainerRef} className="card flex-1 min-h-0 flex flex-col">
        <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
          <table className="w-full text-sm min-w-[700px] table-fixed">
            <thead ref={theadRef} className="text-slate-400">
              <tr>
                <th className="text-left py-3 px-4 cursor-pointer" {...sortHead('name')}>
                  <SortButton>{tr('clusterRoleBindingsPage.table.name', 'Name')}{renderSortIcon('name')}</SortButton>
                </th>
                <th className="text-left py-3 px-4 cursor-pointer" {...sortHead('roleRef')}>
                  <SortButton>{tr('clusterRoleBindingsPage.table.roleRef', 'Role ref')}{renderSortIcon('roleRef')}</SortButton>
                </th>
                <th className="text-left py-3 px-4 w-[90px] cursor-pointer" {...sortHead('subjects')}>
                  <SortButton>{tr('clusterRoleBindingsPage.table.subjects', 'Subjects')}{renderSortIcon('subjects')}</SortButton>
                </th>
                <th className="col-low text-left py-3 px-4 w-[90px] cursor-pointer" {...sortHead('age')}>
                  <SortButton>{tr('clusterRoleBindingsPage.table.age', 'Age')}{renderSortIcon('age')}</SortButton>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-700">
              {pagedItems.map((crb, idx) => (
                <tr
                      ref={idx === 0 ? firstRowRef : undefined} key={crb.name} className="text-slate-200 hover:bg-slate-800/60 cursor-pointer" {...openOnPress(() => openDetail({ kind: 'ClusterRoleBinding', name: crb.name }))}>
                  <td className="py-3 px-4 font-medium text-ink"><span className="block truncate">{crb.name}</span></td>
                  <td className="py-3 px-4 text-xs font-mono truncate" title={`${crb.role_ref_kind}/${crb.role_ref_name}`}>
                    <span className="text-slate-400">{crb.role_ref_kind}/</span>{crb.role_ref_name}
                  </td>
                  <td className="py-3 px-4 text-xs font-mono">{crb.subjects_count}</td>
                  <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(crb.created_at)}</td>
                </tr>
              ))}
              {isLoading && (
                <tr>
                  <td colSpan={4} className="py-10 px-4 text-center text-slate-400">
                    <div className="inline-flex items-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      
                      <Trans i18nKey="common.loading" />
                    </div>
                  </td>
                </tr>
              )}

              {sortedItems.length === 0 && !isLoading && (
                <TableEmptyRow colSpan={4} resource="clusterrolebindings" searching={!!searchQuery.trim()} />
              )}
            </tbody>
              <AdaptiveTableFillerRows count={rowsPerPage - pagedItems.length} columnCount={4} />
          </table>
        </div>

        <ListPager columnsId="security/clusterrolebindings" currentPage={currentPage} totalPages={totalPages} total={sortedItems.length} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
      </div>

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
    </div>
  )
}
