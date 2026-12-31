import { useEffect, useMemo, useState, useCallback } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type RoleBindingInfo } from '@/services/api'
import { LIST_GATHER_MS, useKubeWatchList } from '@/services/useKubeWatchList'
import { rowsFirst } from '@/services/firstRows'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import ResourceYamlCreateDialog from '@/components/ResourceYamlCreateDialog'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { ageSeconds as parseAgeSeconds, formatAge } from '@/utils/time'
import { ListPager } from '@/components/ui/TablePagination'
import { useAIContext } from '@/hooks/useAIContext'
import { CreateNeedsNamespace } from '@/components/CreateNeedsNamespace'
import { ListFilterRow } from '@/components/ListFilterRow'
import { useCanCreate } from '@/hooks/useCanCreate'
import { summarizeList } from '@/utils/aiContext/summarizeList'
import { buildResourceLink } from '@/utils/resourceLink'
import { Plus, RefreshCw } from '@/components/ui/icons'
import { namespaceSelect, useNamespaceParam } from '@/hooks/useNamespaceParam'
import { NamespacePicker } from '@/components/NamespacePicker'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { useAppFilter } from '@/hooks/useAppFilter'
import { RefreshFailure } from '@/components/RefreshFailure'
import { applyRoleBindingWatchEvent } from './rolebindings/roleBindingWatchNormalize'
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

type SortKey = null | 'name' | 'namespace' | 'roleRef' | 'subjects' | 'age'
type SummaryCard = [label: string, value: number | string]

export default function RoleBindings() {
  const queryClient = useQueryClient()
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

  const { data: listedRoleBindings, isLoading } = useQuery({
    select: namespaceSelect(selectedNamespaces),
    queryKey: ['security', 'rolebindings', selectedNamespace],
    queryFn: rowsFirst(() =>
      selectedNamespace === 'all'
        ? api.getAllRoleBindings(false)
        : api.getRoleBindings(selectedNamespace, false)),
  })
  const appFilter = useAppFilter('rolebindings', { namespace: selectedNamespace, rows: listedRoleBindings, listKey: ['security', 'rolebindings', selectedNamespace] })
  const roleBindings = appFilter.rows
  const canCreate = useCanCreate('resource.rolebinding.create', { group: 'rbac.authorization.k8s.io', resource: 'rolebindings', namespace: selectedNamespace })

  useKubeWatchList({
    enabled: true,
    queryKey: ['security', 'rolebindings', selectedNamespace],
    path:
      selectedNamespace === 'all'
        ? '/apis/rbac.authorization.k8s.io/v1/rolebindings'
        : `/apis/rbac.authorization.k8s.io/v1/namespaces/${selectedNamespace}/rolebindings`,
    query: 'watch=1',
    applyEvent: (prev, event) => applyRoleBindingWatchEvent(prev as RoleBindingInfo[] | undefined, event),
    gatherEveryMs: LIST_GATHER_MS,
  })

  const filteredItems = useMemo(() => {
    if (!Array.isArray(roleBindings)) return [] as RoleBindingInfo[]
    if (!searchQuery.trim()) return roleBindings
    const q = searchQuery.toLowerCase()
    return roleBindings.filter(
      (rb) =>
        rb.name.toLowerCase().includes(q) ||
        rb.namespace.toLowerCase().includes(q) ||
        rb.role_ref_name.toLowerCase().includes(q),
    )
  }, [roleBindings, searchQuery])

  const summary = useMemo(() => {
    const total = filteredItems.length
    let totalSubjects = 0
    for (const rb of filteredItems) totalSubjects += rb.subjects_count
    return { total, totalSubjects }
  }, [filteredItems])
  const cards = countsOf(roleBindings, summary)

  const summaryCards = useMemo<SummaryCard[]>(
    () => [
      [tr('roleBindingsPage.stats.total', 'Total'), cards.total],
      [tr('roleBindingsPage.stats.totalSubjects', 'Total subjects'), cards.totalSubjects],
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
    const getValue = (rb: RoleBindingInfo): string | number => {
      switch (sortKey) {
        case 'name': return rb.name
        case 'namespace': return rb.namespace
        case 'roleRef': return `${rb.role_ref_kind}/${rb.role_ref_name}`
        case 'subjects': return rb.subjects_count
        case 'age': return parseAgeSeconds(rb.created_at)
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
    if (!Array.isArray(roleBindings)) return null
    const nsLabel = selectedNamespaces.length > 1 ? selectedNamespaces.join(', ') : selectedNamespace === 'all' ? 'all namespaces' : selectedNamespace
    const total = roleBindings.length
    return {
      source: 'base' as const,
      summary: `${nsLabel} RoleBinding: ${total}`,
      data: {
        filters: { namespace: selectedNamespaces.length > 1 ? selectedNamespaces.join(',') : selectedNamespace, search: searchQuery || undefined, ...appFilter.ai.filters },
        ...appFilter.ai.data,
        stats: { total },
        ...summarizeList(pagedItems as unknown as Record<string, unknown>[], {
          total: sortedItems.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'namespace', 'role_ref_kind', 'role_ref_name', 'subjects_count'],
          linkBuilder: (r) => {
            const rb = r as unknown as RoleBindingInfo
            return buildResourceLink('RoleBinding', rb.namespace, rb.name)
          },
        }),
      },
    }
  }, [roleBindings, pagedItems, sortedItems.length, currentPage, rowsPerPage, selectedNamespace, selectedNamespaces, searchQuery, appFilter.ai])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    appFilter.refresh(() => refreshList(queryClient, ['security', 'rolebindings', selectedNamespace], () => selectedNamespace === 'all'
      ? api.getAllRoleBindings(true)
      : api.getRoleBindings(selectedNamespace, true))))

  const createYamlTemplate = useMemo(() => {
    const ns = selectedNamespace !== 'all' ? selectedNamespace : 'default'
    return `apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: sample-rolebinding
  namespace: ${ns}
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: Role
  name: sample-role
subjects:
  - kind: ServiceAccount
    name: default
    namespace: ${ns}
`
  }, [selectedNamespace])

  const showNamespaceColumn = selectedNamespace === 'all'

  return (
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))]">
      <PageHead
        className="items-center shrink-0"
        title={tr('roleBindingsPage.title', 'RoleBindings')}
        description={tr('roleBindingsPage.subtitle', 'Manage RoleBindings across namespaces.')}
        actions={<>
          <CreateNeedsNamespace permission="resource.rolebinding.create" group="rbac.authorization.k8s.io" resource="rolebindings" namespace={selectedNamespace} />
          {canCreate && (
            <ActionButton
              variant="brandSolid"
              onClick={() => setCreateDialogOpen(true)}
              prefixIcon={<Plus className="w-4 h-4" />}
            >
              {tr('roleBindingsPage.create', 'Create RoleBinding')}
            </ActionButton>
          )}
          <ActionButton
            onClick={handleRefresh}
            title={tr('roleBindingsPage.refreshTitle', 'Force refresh')}
            loading={isRefreshing}
            prefixIcon={<RefreshCw className="w-4 h-4" />}
          >
            {tr('roleBindingsPage.refresh', 'Refresh')}
          </ActionButton>
        </>}
      />

      <RefreshFailure failure={refreshFailure} />

      <ListFilterRow
        search={
          <SearchInput size="small"
            aria-label={tr('roleBindingsPage.searchPlaceholder', 'Search by name, namespace, or role ref…')}
            placeholder={tr('roleBindingsPage.searchPlaceholder', 'Search by name, namespace, or role ref…')}
            value={searchQuery}
            onValueChange={setSearchQuery}
            className="w-full"
          />
        }
        namespace={
          <NamespacePicker
            namespaces={namespaces}
            selected={selectedNamespaces}
            onChange={setSelectedNamespace}
            allLabel={tr('roleBindingsPage.allNamespaces', 'All namespaces')}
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
          {tr('roleBindingsPage.matchCount', '{{count}} results match.', { count: filteredItems.length })}
        </p>
      )}

      {!appFilter.failed && (
        <Card ref={tableContainerRef} fill>
          <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
            <Table fixed minWidth={700}>
              <TableHead ref={theadRef}>
                <tr>
                  {showNamespaceColumn && (
                    <Th low width={160} sort={sortKey === 'namespace' && sortDir} onSort={() => handleSort('namespace')} data-col="namespace">{tr('roleBindingsPage.table.namespace', 'Namespace')}</Th>
                  )}
                  <Th sort={sortKey === 'name' && sortDir} onSort={() => handleSort('name')} data-col="name">{tr('roleBindingsPage.table.name', 'Name')}</Th>
                  <Th sort={sortKey === 'roleRef' && sortDir} onSort={() => handleSort('roleRef')} data-col="roleRef">{tr('roleBindingsPage.table.roleRef', 'Role ref')}</Th>
                  <Th width={90} sort={sortKey === 'subjects' && sortDir} onSort={() => handleSort('subjects')} data-col="subjects">{tr('roleBindingsPage.table.subjects', 'Subjects')}</Th>
                  <Th low width={90} sort={sortKey === 'age' && sortDir} onSort={() => handleSort('age')} data-col="age">{tr('roleBindingsPage.table.age', 'Age')}</Th>
                </tr>
              </TableHead>
              <TableBody>
                {pagedItems.map((rb, idx) => (
                  <tr
                        ref={idx === 0 ? firstRowRef : undefined} key={`${rb.namespace}/${rb.name}`} className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer" {...openOnPress(() => openDetail({ kind: 'RoleBinding', name: rb.name, namespace: rb.namespace }))}>
                    {showNamespaceColumn && <td className="col-low py-3 px-4 text-xs font-mono" title={rb.namespace}>{rb.namespace}</td>}
                    <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{rb.name}</span></td>
                    <td className="py-3 px-4 text-xs font-mono truncate" title={`${rb.role_ref_kind}/${rb.role_ref_name}`}>
                      <span className="text-fg-neutral-muted">{rb.role_ref_kind}/</span>{rb.role_ref_name}
                    </td>
                    <td className="py-3 px-4 text-xs font-mono">{rb.subjects_count}</td>
                    <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(rb.created_at)}</td>
                  </tr>
                ))}
                {(isLoading || appFilter.reading) && <TableSkeletonRows columns={showNamespaceColumn ? 5 : 4} label={t('common.loading')} />}

                {sortedItems.length === 0 && !isLoading && !appFilter.reading && (
                  <TableEmptyRow colSpan={showNamespaceColumn ? 5 : 4} resource="rolebindings" searching={!!searchQuery.trim() || !!appFilter.app} />
                )}
              </TableBody>
                <TableFillerRows count={rowsPerPage - pagedItems.length} columnCount={4 + (showNamespaceColumn ? 1 : 0)} />
            </Table>
          </div>

          <ListPager columnsId="security/rolebindings" currentPage={currentPage} totalPages={totalPages} total={sortedItems.length} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
        </Card>
      )}

      {createDialogOpen && (
        <ResourceYamlCreateDialog
          title={tr('roleBindingsPage.createTitle', 'Create RoleBinding from YAML')}
          initialYaml={createYamlTemplate}
          namespace={selectedNamespace !== 'all' ? selectedNamespace : undefined}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => {
            queryClient.invalidateQueries({ queryKey: ['security', 'rolebindings'] })
          }}
        />
      )}
    </PageShell>
  )
}
