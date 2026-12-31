import { useEffect, useMemo, useState, useCallback } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type SecretInfo } from '@/services/api'
import { useDescribeReads } from '@/services/pacedReads'
import { LIST_GATHER_MS, useKubeWatchList } from '@/services/useKubeWatchList'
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
import { ResultSection } from '@/components/ui/ResultSection'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import { SearchInput } from '@/components/ui/SearchInput'
import { Stat } from '@/components/ui/Stat'
import { isProtectedNamespaceError } from '@/utils/protectedNamespace'
import { applySecretWatchEvent } from './secrets/secretWatchNormalize'
import { countsOf } from '@/utils/listCounts'
import { openOnPress } from '@/components/openOnPress'
import { sortHeaderProps } from '@/components/sortHeaderProps'

type SortKey = null | 'name' | 'namespace' | 'type' | 'data' | 'age'
type SummaryCard = [label: string, value: number | string]

export default function Secrets() {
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

  const { data: listedSecrets, isLoading, error: secretsError } = useQuery({
    select: namespaceSelect(selectedNamespaces),
    queryKey: ['configuration', 'secrets', selectedNamespace],
    queryFn: () =>
      selectedNamespace === 'all'
        ? api.getAllSecrets(false)
        : api.getSecrets(selectedNamespace, false),
  })
  const appFilter = useAppFilter('secrets', { namespace: selectedNamespace, rows: listedSecrets, listKey: ['configuration', 'secrets', selectedNamespace] })
  const secrets = appFilter.rows
  const { has } = usePermission()
  const writesRefused = useWritesRefusedIn()
  const canCreate = has('resource.secret.create') && !writesRefused(selectedNamespace)
  // The cluster's RBAC decides: a viewer (kubeast:viewer) may list most kinds
  // but not Secrets, which the list endpoint reports as 403.
  const secretsForbidden =
    (secretsError as { response?: { status?: number } } | null)?.response?.status === 403

  useKubeWatchList({
    enabled: true,
    queryKey: ['configuration', 'secrets', selectedNamespace],
    path:
      selectedNamespace === 'all'
        ? '/api/v1/secrets'
        : `/api/v1/namespaces/${selectedNamespace}/secrets`,
    query: 'watch=1',
    applyEvent: (prev, event) => applySecretWatchEvent(prev as SecretInfo[] | undefined, event),
    gatherEveryMs: LIST_GATHER_MS,
    onEvent: (event) => {
      if (event?.type === 'DELETED') return
      const name = event?.object?.name || event?.object?.metadata?.name
      const ns = event?.object?.namespace || event?.object?.metadata?.namespace
      if (name && ns) {
        describes.changedFollowed(['secret-describe', ns, name])
      }
    },
  })

  const filteredItems = useMemo(() => {
    if (!Array.isArray(secrets)) return [] as SecretInfo[]
    if (!searchQuery.trim()) return secrets
    const q = searchQuery.toLowerCase()
    return secrets.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.namespace.toLowerCase().includes(q) ||
        s.type.toLowerCase().includes(q),
    )
  }, [secrets, searchQuery])

  const typeDistribution = useMemo(() => {
    const map = new Map<string, number>()
    for (const s of filteredItems) {
      map.set(s.type, (map.get(s.type) || 0) + 1)
    }
    return map
  }, [filteredItems])

  const summary = useMemo(() => {
    const total = filteredItems.length
    const opaque = typeDistribution.get('Opaque') ?? 0
    return { total, opaque }
  }, [filteredItems, typeDistribution])
  const cards = countsOf(secrets, summary)

  const summaryCards = useMemo<SummaryCard[]>(
    () => [
      [tr('secretsPage.stats.total', 'Total'), cards.total],
      [tr('secretsPage.stats.opaque', 'Opaque'), cards.opaque],
    ],
    [cards.total, cards.opaque, tr],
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
    const getValue = (s: SecretInfo): string | number => {
      switch (sortKey) {
        case 'name': return s.name
        case 'namespace': return s.namespace
        case 'type': return s.type
        case 'data': return s.data_count
        case 'age': return parseAgeSeconds(s.created_at)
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
    if (!Array.isArray(secrets)) return null
    const nsLabel = selectedNamespaces.length > 1 ? selectedNamespaces.join(', ') : selectedNamespace === 'all' ? 'all namespaces' : selectedNamespace
    const total = secrets.length
    const byType: Record<string, number> = {}
    for (const s of secrets) {
      byType[s.type] = (byType[s.type] ?? 0) + 1
    }
    return {
      source: 'base' as const,
      summary: `${nsLabel} Secret: ${total}`,
      data: {
        filters: { namespace: selectedNamespaces.length > 1 ? selectedNamespaces.join(',') : selectedNamespace, search: searchQuery || undefined, ...appFilter.ai.filters },
        ...appFilter.ai.data,
        stats: { total, by_type: byType },
        ...summarizeList(pagedItems as unknown as Record<string, unknown>[], {
          total: sortedItems.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'namespace', 'type', 'data_count'],
          linkBuilder: (s) => {
            const sec = s as unknown as SecretInfo
            return buildResourceLink('Secret', sec.namespace, sec.name)
          },
        }),
      },
    }
  }, [secrets, pagedItems, sortedItems.length, currentPage, rowsPerPage, selectedNamespace, selectedNamespaces, searchQuery, appFilter.ai])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    appFilter.refresh(() => refreshList(queryClient, ['configuration', 'secrets', selectedNamespace], () => selectedNamespace === 'all'
      ? api.getAllSecrets(true)
      : api.getSecrets(selectedNamespace, true))))

  const createYamlTemplate = useMemo(() => {
    const ns = selectedNamespace !== 'all' ? selectedNamespace : 'default'
    return `apiVersion: v1
kind: Secret
metadata:
  name: sample-secret
  namespace: ${ns}
type: Opaque
stringData:
  key1: value1
  key2: value2
`
  }, [selectedNamespace])

  const showNamespaceColumn = selectedNamespace === 'all'

  return (
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))]">
      <PageHead
        className="items-center shrink-0"
        title={tr('secretsPage.title', 'Secrets')}
        description={tr('secretsPage.subtitle', 'Manage Secrets across namespaces.')}
        actions={
          <>
            {canCreate && (
              <ActionButton variant="brandSolid" onClick={() => setCreateDialogOpen(true)} prefixIcon={<Plus className="w-4 h-4" />}>
                {tr('secretsPage.create', 'Create Secret')}
              </ActionButton>
            )}
            <ActionButton onClick={handleRefresh} loading={isRefreshing} disabled={isRefreshing} title={tr('secretsPage.refreshTitle', 'Force refresh')} prefixIcon={<RefreshCw className="w-4 h-4" />}>
              {tr('secretsPage.refresh', 'Refresh')}
            </ActionButton>
          </>
        }
      />

      <RefreshFailure failure={refreshFailure} />

      <ListFilterRow
        search={
          <SearchInput size="small" className="w-full" placeholder={tr('secretsPage.searchPlaceholder', 'Search by name, namespace, or type…')} aria-label={tr('secretsPage.searchPlaceholder', 'Search by name, namespace, or type…')} value={searchQuery} onValueChange={setSearchQuery} />
        }
        namespace={
          <NamespacePicker
            namespaces={namespaces}
            selected={selectedNamespaces}
            onChange={setSelectedNamespace}
            allLabel={tr('secretsPage.allNamespaces', 'All namespaces')}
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
          {tr('secretsPage.matchCount', '{{count}} results match.', { count: filteredItems.length })}
        </p>
      )}

      {/* a refused list says why in the table */}
      {(!appFilter.failed || secretsForbidden) && (
        <Card ref={tableContainerRef} fill>
          <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
            <Table fixed minWidth={700}>
              <TableHead ref={theadRef}>
                <tr>
                  {showNamespaceColumn && (
                    <Th low width={180} {...sortHead('namespace')} sort={sortKey === 'namespace' && sortDir}>{tr('secretsPage.table.namespace', 'Namespace')}</Th>
                  )}
                  <Th {...sortHead('name')} sort={sortKey === 'name' && sortDir}>{tr('secretsPage.table.name', 'Name')}</Th>
                  <Th width={220} {...sortHead('type')} sort={sortKey === 'type' && sortDir}>{tr('secretsPage.table.type', 'Type')}</Th>
                  <Th width={80} {...sortHead('data')} sort={sortKey === 'data' && sortDir}>{tr('secretsPage.table.data', 'Data')}</Th>
                  <Th low width={120} {...sortHead('age')} sort={sortKey === 'age' && sortDir}>{tr('secretsPage.table.age', 'Age')}</Th>
                </tr>
              </TableHead>
              <TableBody>
                {pagedItems.map((secret, idx) => (
                  <tr
                        ref={idx === 0 ? firstRowRef : undefined} key={`${secret.namespace}/${secret.name}`} className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer" {...openOnPress(() => openDetail({ kind: 'Secret', name: secret.name, namespace: secret.namespace }))}>
                    {showNamespaceColumn && <td className="col-low py-3 px-4 text-xs font-mono" title={secret.namespace}>{secret.namespace}</td>}
                    <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{secret.name}</span></td>
                    <td className="py-3 px-4 text-xs font-mono truncate">{secret.type}</td>
                    <td className="py-3 px-4 text-xs font-mono">{secret.data_count}</td>
                    <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(secret.created_at)}</td>
                  </tr>
                ))}
                {(isLoading || appFilter.reading) && <TableSkeletonRows columns={showNamespaceColumn ? 5 : 4} label={t('common.loading')} />}

                {sortedItems.length === 0 && !isLoading && !appFilter.reading && (
                  secretsForbidden ? (
                    <tr>
                      <td colSpan={showNamespaceColumn ? 5 : 4}>
                        <ResultSection size="small"
                          data-testid="secrets-forbidden"
                          title={isProtectedNamespaceError(secretsError)
                            ? tr('secretsPage.protected', "This namespace holds Kubeast's own credentials, so only a global admin can read its Secrets.")
                            : tr('secretsPage.forbidden', 'You do not have permission to view Secrets in this cluster. Ask an administrator for access.')}
                        />
                      </td>
                    </tr>
                  ) : (
                    <TableEmptyRow colSpan={showNamespaceColumn ? 5 : 4} resource="secrets" searching={!!searchQuery.trim() || !!appFilter.app} />
                  )
                )}
              </TableBody>
                <TableFillerRows count={rowsPerPage - pagedItems.length} columnCount={4 + (showNamespaceColumn ? 1 : 0)} />
            </Table>
          </div>

          <ListPager columnsId="configuration/secrets" currentPage={currentPage} totalPages={totalPages} total={sortedItems.length} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
        </Card>
      )}

      {createDialogOpen && (
        <ResourceYamlCreateDialog
          title={tr('secretsPage.createTitle', 'Create Secret from YAML')}
          initialYaml={createYamlTemplate}
          namespace={selectedNamespace !== 'all' ? selectedNamespace : undefined}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => {
            queryClient.invalidateQueries({ queryKey: ['configuration', 'secrets'] })
          }}
        />
      )}
    </PageShell>
  )
}
