import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Plus, RefreshCw } from '@/components/ui/icons'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import ResourceYamlCreateDialog from '@/components/ResourceYamlCreateDialog'
import { CreateNeedsNamespace } from '@/components/CreateNeedsNamespace'
import { ListFilterRow } from '@/components/ListFilterRow'
import { ListPager } from '@/components/ui/TablePagination'
import { Table, TableBody, TableFillerRows, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { RefreshFailure } from '@/components/RefreshFailure'
import {
  formatAge,
  formatConditionStatus,
  formatTargetRefs,
  toRawJson,
  type BackendPolicyLike,
  type SortKey,
} from './helpers'
import { useBackendPoliciesData, type BackendPolicyConfig } from './useBackendPoliciesData'
import { useNamespaceParam } from '@/hooks/useNamespaceParam'
import { NamespacePicker } from '@/components/NamespacePicker'
import { openOnPress } from '@/components/openOnPress'
import { ActionButton } from '@/components/ui/ActionButton'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import { Stat } from '@/components/ui/Stat'
import { SearchInput } from '@/components/ui/SearchInput'
import { Card } from '@/components/ui/Card'

interface PageStrings {
  title: string
  subtitle: string
  createButton: string
  refreshTitle: string
  searchPlaceholder: string
  allNamespaces: string
  statsTotal: string
  statsAccepted: string
  statsWithTargets: string
  matchCount: (count: number) => string
  tableNamespace: string
  tableName: string
  tableTargetRef: string
  tableStatus: string
  tableAge: string
  createDialogTitle: string
  matchSuffixSingular: string
  matchSuffixPlural: string
}

interface Props<T extends BackendPolicyLike> {
  config: BackendPolicyConfig<T>
  apiVersion: string
  yamlBodyTemplate: string // YAML body after metadata (starts with 'spec:')
  strings: PageStrings
  i18nPrefix: string
}

export default function BackendPoliciesPage<T extends BackendPolicyLike>({
  config,
  apiVersion,
  yamlBodyTemplate,
  strings,
  i18nPrefix,
}: Props<T>) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })
  const { open: openDetail } = useResourceDetail()

  const [searchQuery, setSearchQuery] = useState('')
  const [selectedNamespace, setSelectedNamespace, selectedNamespaces] = useNamespaceParam()
  const [sortKey, setSortKey] = useState<SortKey>(null)
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [currentPage, setCurrentPage] = useState(1)
  const [createDialogOpen, setCreateDialogOpen] = useState(false)

  const {
    namespaces,
    canCreate,
    served,
    appFilter,
    isLoading,
    isRefreshing,
    handleRefresh,
    refreshFailure,
    filteredPolicies,
    sortedPolicies,
    pagedPolicies,
    cards,
    rowsPerPage,
    totalPages,
    tableContainerRef,
    tableBodyRef,
    theadRef,
    firstRowRef,
    queryClient,
  } = useBackendPoliciesData<T>({
    config,
    searchQuery,
    selectedNamespace,
    selectedNamespaces,
    sortKey,
    sortDir,
    currentPage,
  })

  useEffect(() => { setCurrentPage(1) }, [searchQuery, selectedNamespace, selectedNamespaces, appFilter.app])
  useEffect(() => { if (currentPage > totalPages) setCurrentPage(totalPages) }, [currentPage, totalPages])

  const handleSort = (key: NonNullable<SortKey>) => {
    if (sortKey !== key) { setSortKey(key); setSortDir('asc'); return }
    if (sortDir === 'asc') { setSortDir('desc'); return }
    setSortKey(null)
  }

  const createYamlTemplate = useMemo(() => {
    const ns = selectedNamespace !== 'all' ? selectedNamespace : 'default'
    return `apiVersion: ${apiVersion}
kind: ${config.kind}
metadata:
  name: sample-${config.kind.toLowerCase()}
  namespace: ${ns}
${yamlBodyTemplate}`
  }, [selectedNamespace, apiVersion, config.kind, yamlBodyTemplate])

  const showNamespaceColumn = selectedNamespace === 'all'

  return (
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))] gap-4">
      <PageHead
        className="items-center shrink-0"
        title={strings.title}
        description={strings.subtitle}
        actions={<>
          {served && <CreateNeedsNamespace permission={config.permissionCreate} group="gateway.networking.k8s.io" resource={config.queryKeyPrefix[1]} namespace={selectedNamespace} />}
          {canCreate && (
            <ActionButton
              variant="brandSolid"
              onClick={() => setCreateDialogOpen(true)}
              prefixIcon={<Plus className="w-4 h-4" />}
            >
              {strings.createButton}
            </ActionButton>
          )}
          <ActionButton
            onClick={handleRefresh}
            disabled={isRefreshing}
            title={strings.refreshTitle}
            loading={isRefreshing}
            prefixIcon={<RefreshCw className="w-4 h-4" />}
          >
            {tr(`${i18nPrefix}.refresh`, 'Refresh')}
          </ActionButton>
        </>}
      />

      <RefreshFailure failure={refreshFailure} />

      <ListFilterRow
        search={
          <SearchInput
            size="small"
            className="w-full"
            placeholder={strings.searchPlaceholder}
            aria-label={strings.searchPlaceholder}
            value={searchQuery}
            onValueChange={setSearchQuery}
          />
        }
        namespace={
          <NamespacePicker
            namespaces={namespaces}
            selected={selectedNamespaces}
            onChange={setSelectedNamespace}
            allLabel={strings.allNamespaces}
          />
        }
        app={appFilter.picker}
      />

      {appFilter.notes}

      <div className="grid grid-cols-2 md:grid-cols-3 gap-3 shrink-0">
        <Stat label={strings.statsTotal} value={cards.total} />
        <Stat label={strings.statsAccepted} tone="positive" value={cards.accepted} />
        <Stat label={strings.statsWithTargets} value={cards.withTargetRefs} />
      </div>

      {searchQuery && (
        <p className="text-sm text-fg-neutral-muted shrink-0">
          {strings.matchCount(filteredPolicies.length)}
        </p>
      )}

      {!appFilter.failed && (
        <Card ref={tableContainerRef} fill>
          <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
            <Table minWidth={700} fixed>
              <TableHead ref={theadRef}>
                <tr>
                  {showNamespaceColumn && (
                    <Th low className="w-[170px]" data-col="namespace" sort={sortKey === 'namespace' && sortDir} onSort={() => handleSort('namespace')}>
                      {strings.tableNamespace}
                    </Th>
                  )}
                  <Th className="w-[220px]" data-col="name" sort={sortKey === 'name' && sortDir} onSort={() => handleSort('name')}>
                    {strings.tableName}
                  </Th>
                  <Th className="w-[280px]" data-col="targetRef" sort={sortKey === 'targetRef' && sortDir} onSort={() => handleSort('targetRef')}>
                    {strings.tableTargetRef}
                  </Th>
                  <Th className="w-[140px]">
                    {strings.tableStatus}
                  </Th>
                  <Th low className="w-[90px]" data-col="age" sort={sortKey === 'age' && sortDir} onSort={() => handleSort('age')}>
                    {strings.tableAge}
                  </Th>
                </tr>
              </TableHead>
              <TableBody>
                {pagedPolicies.map((item, idx) => (
                  <tr
                    ref={idx === 0 ? firstRowRef : undefined}
                    key={`${item.namespace}/${item.name}`}
                    className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                    {...openOnPress(() => openDetail({
                      kind: config.kind,
                      name: item.name,
                      namespace: item.namespace,
                      rawJson: toRawJson(item, apiVersion, config.kind),
                    }))}
                  >
                    {showNamespaceColumn && <td className="col-low py-3 px-4 text-xs font-mono" title={item.namespace}><span className="block truncate">{item.namespace}</span></td>}
                    <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{item.name}</span></td>
                    <td className="py-3 px-4 text-xs"><span className="block truncate">{formatTargetRefs(item)}</span></td>
                    <td className="py-3 px-4 text-xs"><span className="block truncate">{formatConditionStatus(item)}</span></td>
                    <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(item.created_at)}</td>
                  </tr>
                ))}
                {(isLoading || appFilter.reading) && <TableSkeletonRows columns={showNamespaceColumn ? 5 : 4} label={tr('common.loading', 'Loading…')} />}

                {sortedPolicies.length === 0 && !isLoading && !appFilter.reading && (
                  <TableEmptyRow colSpan={showNamespaceColumn ? 5 : 4} resource="backendtlspolicies" searching={!!searchQuery.trim() || !!appFilter.app} />
                )}
              </TableBody>
              <TableFillerRows count={rowsPerPage - pagedPolicies.length - (isLoading || appFilter.reading ? 5 : 0)} columnCount={4 + (showNamespaceColumn ? 1 : 0)} />
            </Table>
          </div>

          <ListPager columnsId="gateway/backend-policies" currentPage={currentPage} totalPages={totalPages} total={sortedPolicies.length} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
        </Card>
      )}

      {createDialogOpen && (
        <ResourceYamlCreateDialog
          title={strings.createDialogTitle}
          initialYaml={createYamlTemplate}
          namespace={selectedNamespace !== 'all' ? selectedNamespace : undefined}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => { queryClient.invalidateQueries({ queryKey: [...config.queryKeyPrefix] }) }}
        />
      )}
    </PageShell>
  )
}
