import { useEffect, useMemo, useState, useCallback } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type RoleInfo } from '@/services/api'
import { useDescribeReads } from '@/services/pacedReads'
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
import { applyRoleWatchEvent } from './roles/roleWatchNormalize'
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

type SortKey = null | 'name' | 'namespace' | 'rules' | 'age'
type SummaryCard = [label: string, value: number | string]

export default function Roles() {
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

  const { data: listedRoles, isLoading } = useQuery({
    select: namespaceSelect(selectedNamespaces),
    queryKey: ['security', 'roles', selectedNamespace],
    queryFn: rowsFirst(() =>
      selectedNamespace === 'all'
        ? api.getAllRoles(false)
        : api.getRoles(selectedNamespace, false)),
  })
  const appFilter = useAppFilter('roles', { namespace: selectedNamespace, rows: listedRoles, listKey: ['security', 'roles', selectedNamespace] })
  const roles = appFilter.rows
  const canCreate = useCanCreate('resource.role.create', { group: 'rbac.authorization.k8s.io', resource: 'roles', namespace: selectedNamespace })

  useKubeWatchList({
    enabled: true,
    queryKey: ['security', 'roles', selectedNamespace],
    path:
      selectedNamespace === 'all'
        ? '/api/v1/roles'
        : `/api/v1/namespaces/${selectedNamespace}/roles`,
    query: 'watch=1',
    applyEvent: (prev, event) => applyRoleWatchEvent(prev as RoleInfo[] | undefined, event),
    gatherEveryMs: LIST_GATHER_MS,
    onEvent: (event) => {
      if (event?.type === 'DELETED') return
      const name = event?.object?.name || event?.object?.metadata?.name
      const ns = event?.object?.namespace || event?.object?.metadata?.namespace
      if (name && ns) {
        describes.changed(['role-describe', ns, name])
      }
    },
  })

  const filteredItems = useMemo(() => {
    if (!Array.isArray(roles)) return [] as RoleInfo[]
    if (!searchQuery.trim()) return roles
    const q = searchQuery.toLowerCase()
    return roles.filter(
      (role) =>
        role.name.toLowerCase().includes(q) ||
        role.namespace.toLowerCase().includes(q),
    )
  }, [roles, searchQuery])

  const summary = useMemo(() => {
    const total = filteredItems.length
    let totalRules = 0
    for (const role of filteredItems) totalRules += role.rules_count
    return { total, totalRules }
  }, [filteredItems])
  const cards = countsOf(roles, summary)

  const summaryCards = useMemo<SummaryCard[]>(
    () => [
      [tr('rolesPage.stats.total', 'Total'), cards.total],
      [tr('rolesPage.stats.totalRules', 'Total rules'), cards.totalRules],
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
    const getValue = (role: RoleInfo): string | number => {
      switch (sortKey) {
        case 'name': return role.name
        case 'namespace': return role.namespace
        case 'rules': return role.rules_count
        case 'age': return parseAgeSeconds(role.created_at)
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
    if (!Array.isArray(roles)) return null
    const nsLabel = selectedNamespaces.length > 1 ? selectedNamespaces.join(', ') : selectedNamespace === 'all' ? 'all namespaces' : selectedNamespace
    const total = roles.length
    return {
      source: 'base' as const,
      summary: `${nsLabel} Role: ${total}`,
      data: {
        filters: { namespace: selectedNamespaces.length > 1 ? selectedNamespaces.join(',') : selectedNamespace, search: searchQuery || undefined, ...appFilter.ai.filters },
        ...appFilter.ai.data,
        stats: { total },
        ...summarizeList(pagedItems as unknown as Record<string, unknown>[], {
          total: sortedItems.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'namespace', 'rules_count'],
          linkBuilder: (r) => {
            const ri = r as unknown as RoleInfo
            return buildResourceLink('Role', ri.namespace, ri.name)
          },
        }),
      },
    }
  }, [roles, pagedItems, sortedItems.length, currentPage, rowsPerPage, selectedNamespace, selectedNamespaces, searchQuery, appFilter.ai])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    appFilter.refresh(() => refreshList(queryClient, ['security', 'roles', selectedNamespace], () => selectedNamespace === 'all'
      ? api.getAllRoles(true)
      : api.getRoles(selectedNamespace, true))))

  const createYamlTemplate = useMemo(() => {
    const ns = selectedNamespace !== 'all' ? selectedNamespace : 'default'
    return `apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: sample-role
  namespace: ${ns}
rules:
  - apiGroups: [""]
    resources: ["pods"]
    verbs: ["get", "list", "watch"]
`
  }, [selectedNamespace])

  const showNamespaceColumn = selectedNamespace === 'all'

  return (
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))]">
      <PageHead
        className="items-center shrink-0"
        title={tr('rolesPage.title', 'Roles')}
        description={tr('rolesPage.subtitle', 'Manage Roles across namespaces.')}
        actions={<>
          <CreateNeedsNamespace permission="resource.role.create" group="rbac.authorization.k8s.io" resource="roles" namespace={selectedNamespace} />
          {canCreate && (
            <ActionButton
              variant="brandSolid"
              onClick={() => setCreateDialogOpen(true)}
              prefixIcon={<Plus className="w-4 h-4" />}
            >
              {tr('rolesPage.create', 'Create Role')}
            </ActionButton>
          )}
          <ActionButton
            onClick={handleRefresh}
            title={tr('rolesPage.refreshTitle', 'Force refresh')}
            loading={isRefreshing}
            prefixIcon={<RefreshCw className="w-4 h-4" />}
          >
            {tr('rolesPage.refresh', 'Refresh')}
          </ActionButton>
        </>}
      />

      <RefreshFailure failure={refreshFailure} />

      <ListFilterRow
        search={
          <SearchInput size="small"
            aria-label={tr('rolesPage.searchPlaceholder', 'Search by name or namespace…')}
            placeholder={tr('rolesPage.searchPlaceholder', 'Search by name or namespace…')}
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
            allLabel={tr('rolesPage.allNamespaces', 'All namespaces')}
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
          {tr('rolesPage.matchCount', '{{count}} results match.', { count: filteredItems.length })}
        </p>
      )}

      {!appFilter.failed && (
        <Card ref={tableContainerRef} fill>
          <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
            <Table fixed minWidth={700}>
              <TableHead ref={theadRef}>
                <tr>
                  {showNamespaceColumn && (
                    <Th low width={200} sort={sortKey === 'namespace' && sortDir} onSort={() => handleSort('namespace')} data-col="namespace">{tr('rolesPage.table.namespace', 'Namespace')}</Th>
                  )}
                  <Th sort={sortKey === 'name' && sortDir} onSort={() => handleSort('name')} data-col="name">{tr('rolesPage.table.name', 'Name')}</Th>
                  <Th width={120} sort={sortKey === 'rules' && sortDir} onSort={() => handleSort('rules')} data-col="rules">{tr('rolesPage.table.rules', 'Rules')}</Th>
                  <Th low width={120} sort={sortKey === 'age' && sortDir} onSort={() => handleSort('age')} data-col="age">{tr('rolesPage.table.age', 'Age')}</Th>
                </tr>
              </TableHead>
              <TableBody>
                {pagedItems.map((role, idx) => (
                  <tr
                        ref={idx === 0 ? firstRowRef : undefined} key={`${role.namespace}/${role.name}`} className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer" {...openOnPress(() => openDetail({ kind: 'Role', name: role.name, namespace: role.namespace }))}>
                    {showNamespaceColumn && <td className="col-low py-3 px-4 text-xs font-mono" title={role.namespace}>{role.namespace}</td>}
                    <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{role.name}</span></td>
                    <td className="py-3 px-4 text-xs font-mono">{role.rules_count}</td>
                    <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(role.created_at)}</td>
                  </tr>
                ))}
                {(isLoading || appFilter.reading) && <TableSkeletonRows columns={showNamespaceColumn ? 4 : 3} label={t('common.loading')} />}

                {sortedItems.length === 0 && !isLoading && !appFilter.reading && (
                  <TableEmptyRow colSpan={showNamespaceColumn ? 4 : 3} resource="roles" searching={!!searchQuery.trim() || !!appFilter.app} />
                )}
              </TableBody>
                <TableFillerRows count={rowsPerPage - pagedItems.length} columnCount={3 + (showNamespaceColumn ? 1 : 0)} />
            </Table>
          </div>

          <ListPager columnsId="security/roles" currentPage={currentPage} totalPages={totalPages} total={sortedItems.length} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
        </Card>
      )}

      {createDialogOpen && (
        <ResourceYamlCreateDialog
          title={tr('rolesPage.createTitle', 'Create Role from YAML')}
          initialYaml={createYamlTemplate}
          namespace={selectedNamespace !== 'all' ? selectedNamespace : undefined}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => {
            queryClient.invalidateQueries({ queryKey: ['security', 'roles'] })
          }}
        />
      )}
    </PageShell>
  )
}
