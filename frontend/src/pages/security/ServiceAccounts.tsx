import { useEffect, useMemo, useState, useCallback } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type ServiceAccountInfo } from '@/services/api'
import { useDescribeReads } from '@/services/pacedReads'
import { LIST_GATHER_MS, useKubeWatchList } from '@/services/useKubeWatchList'
import { rowsFirst } from '@/services/firstRows'
import { ListFilterRow } from '@/components/ListFilterRow'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import ResourceYamlCreateDialog from '@/components/ResourceYamlCreateDialog'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { ageSeconds as parseAgeSeconds, formatAge } from '@/utils/time'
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
import { applyServiceAccountWatchEvent } from './serviceaccounts/serviceAccountWatchNormalize'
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

type SortKey = null | 'name' | 'namespace' | 'secrets' | 'age'
type SummaryCard = [label: string, value: number | string]

export default function ServiceAccounts() {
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

  const { data: listedServiceAccounts, isLoading } = useQuery({
    select: namespaceSelect(selectedNamespaces),
    queryKey: ['security', 'serviceaccounts', selectedNamespace],
    queryFn: rowsFirst(() =>
      selectedNamespace === 'all'
        ? api.getAllServiceAccounts(false)
        : api.getServiceAccounts(selectedNamespace, false)),
  })
  const appFilter = useAppFilter('serviceaccounts', { namespace: selectedNamespace, rows: listedServiceAccounts, listKey: ['security', 'serviceaccounts', selectedNamespace] })
  const serviceAccounts = appFilter.rows
  const { has } = usePermission()
  const writesRefused = useWritesRefusedIn()
  const canCreate = has('resource.serviceaccount.create') && !writesRefused(selectedNamespace)

  useKubeWatchList({
    enabled: true,
    queryKey: ['security', 'serviceaccounts', selectedNamespace],
    path:
      selectedNamespace === 'all'
        ? '/api/v1/serviceaccounts'
        : `/api/v1/namespaces/${selectedNamespace}/serviceaccounts`,
    query: 'watch=1',
    applyEvent: (prev, event) =>
      applyServiceAccountWatchEvent(prev as ServiceAccountInfo[] | undefined, event),
    gatherEveryMs: LIST_GATHER_MS,
    onEvent: (event) => {
      if (event?.type === 'DELETED') return
      const name = event?.object?.name || event?.object?.metadata?.name
      const ns = event?.object?.namespace || event?.object?.metadata?.namespace
      if (name && ns) {
        describes.changed(['serviceaccount-describe', ns, name])
      }
    },
  })

  const filteredItems = useMemo(() => {
    if (!Array.isArray(serviceAccounts)) return [] as ServiceAccountInfo[]
    if (!searchQuery.trim()) return serviceAccounts
    const q = searchQuery.toLowerCase()
    return serviceAccounts.filter(
      (sa) =>
        sa.name.toLowerCase().includes(q) ||
        sa.namespace.toLowerCase().includes(q),
    )
  }, [serviceAccounts, searchQuery])

  const summary = useMemo(() => {
    // Token Secrets are not created for ServiceAccounts since Kubernetes 1.24, so a count of them read 0 on
    // every current cluster; image pull Secrets are what still differs from one ServiceAccount to the next.
    const total = filteredItems.length
    let withPullSecrets = 0
    for (const sa of filteredItems) {
      if ((sa.image_pull_secrets?.length ?? 0) > 0) withPullSecrets += 1
    }
    return { total, withPullSecrets }
  }, [filteredItems])
  const cards = countsOf(serviceAccounts, summary)

  const summaryCards = useMemo<SummaryCard[]>(
    () => [
      [tr('serviceAccountsPage.stats.total', 'Total'), cards.total],
      [tr('serviceAccountsPage.stats.withPullSecrets', 'With image pull Secrets'), cards.withPullSecrets],
    ],
    [cards.total, cards.withPullSecrets, tr],
  )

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

  const sortedItems = useMemo(() => {
    if (!sortKey) return filteredItems
    const list = [...filteredItems]
    const getValue = (sa: ServiceAccountInfo): string | number => {
      switch (sortKey) {
        case 'name': return sa.name
        case 'namespace': return sa.namespace
        case 'secrets': return sa.secrets
        case 'age': return parseAgeSeconds(sa.created_at)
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
    if (!Array.isArray(serviceAccounts)) return null
    const nsLabel = selectedNamespaces.length > 1 ? selectedNamespaces.join(', ') : selectedNamespace === 'all' ? 'all namespaces' : selectedNamespace
    const total = serviceAccounts.length
    return {
      source: 'base' as const,
      summary: `${nsLabel} ServiceAccount: ${total}`,
      data: {
        filters: { namespace: selectedNamespaces.length > 1 ? selectedNamespaces.join(',') : selectedNamespace, search: searchQuery || undefined, ...appFilter.ai.filters },
        ...appFilter.ai.data,
        stats: { total },
        ...summarizeList(pagedItems as unknown as Record<string, unknown>[], {
          total: sortedItems.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'namespace', 'secrets'],
          linkBuilder: (s) => {
            const sa = s as unknown as ServiceAccountInfo
            return buildResourceLink('ServiceAccount', sa.namespace, sa.name)
          },
        }),
      },
    }
  }, [serviceAccounts, pagedItems, sortedItems.length, currentPage, rowsPerPage, selectedNamespace, selectedNamespaces, searchQuery, appFilter.ai])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    appFilter.refresh(() => refreshList(queryClient, ['security', 'serviceaccounts', selectedNamespace], () => selectedNamespace === 'all'
      ? api.getAllServiceAccounts(true)
      : api.getServiceAccounts(selectedNamespace, true))))

  const createYamlTemplate = useMemo(() => {
    const ns = selectedNamespace !== 'all' ? selectedNamespace : 'default'
    return `apiVersion: v1
kind: ServiceAccount
metadata:
  name: sample-serviceaccount
  namespace: ${ns}
`
  }, [selectedNamespace])

  const showNamespaceColumn = selectedNamespace === 'all'

  return (
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))]">
      <PageHead
        className="items-center shrink-0"
        title={tr('serviceAccountsPage.title', 'ServiceAccounts')}
        description={tr('serviceAccountsPage.subtitle', 'Manage ServiceAccounts across namespaces.')}
        actions={<>
          {canCreate && (
            <ActionButton
              variant="brandSolid"
              onClick={() => setCreateDialogOpen(true)}
              prefixIcon={<Plus className="w-4 h-4" />}
            >
              {tr('serviceAccountsPage.create', 'Create ServiceAccount')}
            </ActionButton>
          )}
          <ActionButton
            onClick={handleRefresh}
            title={tr('serviceAccountsPage.refreshTitle', 'Force refresh')}
            loading={isRefreshing}
            prefixIcon={<RefreshCw className="w-4 h-4" />}
          >
            {tr('serviceAccountsPage.refresh', 'Refresh')}
          </ActionButton>
        </>}
      />

      <RefreshFailure failure={refreshFailure} />

      <ListFilterRow
        search={
          <SearchInput size="small"
            aria-label={tr('serviceAccountsPage.searchPlaceholder', 'Search by name or namespace…')}
            placeholder={tr('serviceAccountsPage.searchPlaceholder', 'Search by name or namespace…')}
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
            allLabel={tr('serviceAccountsPage.allNamespaces', 'All namespaces')}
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
          {tr('serviceAccountsPage.matchCount', '{{count}} results match.', { count: filteredItems.length })}
        </p>
      )}

      {!appFilter.failed && (
        <Card ref={tableContainerRef} fill>
          <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
            <Table fixed minWidth={800}>
              <TableHead ref={theadRef}>
                <tr>
                  {showNamespaceColumn && (
                    <Th low width={200} sort={sortKey === 'namespace' && sortDir} onSort={() => handleSort('namespace')} data-col="namespace">{tr('serviceAccountsPage.table.namespace', 'Namespace')}</Th>
                  )}
                  <Th sort={sortKey === 'name' && sortDir} onSort={() => handleSort('name')} data-col="name">{tr('serviceAccountsPage.table.name', 'Name')}</Th>
                  <Th width={120} sort={sortKey === 'secrets' && sortDir} onSort={() => handleSort('secrets')} data-col="secrets">{tr('serviceAccountsPage.table.secrets', 'Secrets')}</Th>
                  <Th low width={120} sort={sortKey === 'age' && sortDir} onSort={() => handleSort('age')} data-col="age">{tr('serviceAccountsPage.table.age', 'Age')}</Th>
                </tr>
              </TableHead>
              <TableBody>
                {pagedItems.map((sa, idx) => (
                  <tr
                        ref={idx === 0 ? firstRowRef : undefined} key={`${sa.namespace}/${sa.name}`} className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer" {...openOnPress(() => openDetail({ kind: 'ServiceAccount', name: sa.name, namespace: sa.namespace }))}>
                    {showNamespaceColumn && <td className="col-low py-3 px-4 text-xs font-mono" title={sa.namespace}>{sa.namespace}</td>}
                    <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{sa.name}</span></td>
                    <td className="py-3 px-4 text-xs font-mono">{sa.secrets}</td>
                    <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(sa.created_at)}</td>
                  </tr>
                ))}
                {(isLoading || appFilter.reading) && <TableSkeletonRows columns={showNamespaceColumn ? 4 : 3} label={t('common.loading')} />}

                {sortedItems.length === 0 && !isLoading && !appFilter.reading && (
                  <TableEmptyRow colSpan={showNamespaceColumn ? 4 : 3} resource="serviceaccounts" searching={!!searchQuery.trim() || !!appFilter.app} />
                )}
              </TableBody>
                <TableFillerRows count={rowsPerPage - pagedItems.length} columnCount={3 + (showNamespaceColumn ? 1 : 0)} />
            </Table>
          </div>

          <ListPager columnsId="security/serviceaccounts" currentPage={currentPage} totalPages={totalPages} total={sortedItems.length} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
        </Card>
      )}

      {createDialogOpen && (
        <ResourceYamlCreateDialog
          title={tr('serviceAccountsPage.createTitle', 'Create ServiceAccount from YAML')}
          initialYaml={createYamlTemplate}
          namespace={selectedNamespace !== 'all' ? selectedNamespace : undefined}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => {
            queryClient.invalidateQueries({ queryKey: ['security', 'serviceaccounts'] })
          }}
        />
      )}
    </PageShell>
  )
}
