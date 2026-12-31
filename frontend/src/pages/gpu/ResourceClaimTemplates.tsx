import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type ResourceClaimTemplateItem } from '@/services/api'
import { useDescribeReads } from '@/services/pacedReads'
import { LIST_GATHER_MS, useKubeWatchList } from '@/services/useKubeWatchList'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import ResourceYamlCreateDialog from '@/components/ResourceYamlCreateDialog'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { useAIContext } from '@/hooks/useAIContext'
import { usePermission } from '@/hooks/usePermission'
import { useWritesRefusedIn } from '@/hooks/useCanCreate'
import { useForbidden } from '@/services/forbiddenStore'
import { countsOf } from '@/utils/listCounts'
import { useKindServed } from '@/services/listStatusStore'
import { summarizeList } from '@/utils/aiContext/summarizeList'
import { buildResourceLink } from '@/utils/resourceLink'
import { Plus, RefreshCw } from '@/components/ui/icons'
import { parseAgeSeconds, type SortKey } from './resourceclaimtemplates/resourceClaimTemplatesHelpers'
import { applyResourceClaimTemplateWatchEvent } from './resourceclaimtemplates/resourceClaimTemplatesWatchNormalize'
import { ResourceClaimTemplatesFilters } from './resourceclaimtemplates/ResourceClaimTemplatesFilters'
import { ResourceClaimTemplatesTable } from './resourceclaimtemplates/ResourceClaimTemplatesTable'
import { namespaceSelect, useNamespaceParam } from '@/hooks/useNamespaceParam'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { useAppFilter } from '@/hooks/useAppFilter'
import { RefreshFailure } from '@/components/RefreshFailure'
import { PageHead } from '@/components/ui/PageHead'
import { ActionButton } from '@/components/ui/ActionButton'
import { Stat } from '@/components/ui/Stat'

export default function ResourceClaimTemplates() {
  const queryClient = useQueryClient()
  const describes = useDescribeReads()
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

  const { data: namespaces } = useQuery({
    queryKey: ['namespaces'],
    queryFn: () => api.getNamespaces(),
    staleTime: 30000,
  })

  const { data: listedResourceClaimTemplates, isLoading } = useQuery({
    select: namespaceSelect(selectedNamespaces),
    queryKey: ['gpu', 'resourceclaimtemplates', selectedNamespace],
    queryFn: () => (
      selectedNamespace === 'all'
        ? api.getAllResourceClaimTemplates(false)
        : api.getResourceClaimTemplates(selectedNamespace, false)
    ),
  })
  const appFilter = useAppFilter('resourceclaimtemplates', { namespace: selectedNamespace, rows: listedResourceClaimTemplates, listKey: ['gpu', 'resourceclaimtemplates', selectedNamespace] })
  const resourceClaimTemplates = appFilter.rows
  const { has } = usePermission()
  // a list the cluster refused counts nothing: the card says "-"
  const forbidden = useForbidden('resourceclaimtemplates')
  const served = useKindServed('resourceclaimtemplates')
  const writesRefused = useWritesRefusedIn()
  const canCreate = has('resource.resourceclaimtemplate.create') && served && !writesRefused(selectedNamespace)

  useKubeWatchList({
    enabled: !forbidden,
    queryKey: ['gpu', 'resourceclaimtemplates', selectedNamespace],
    path: selectedNamespace === 'all'
      ? '/api/v1/resourceclaimtemplates'
      : `/api/v1/namespaces/${selectedNamespace}/resourceclaimtemplates`,
    query: 'watch=1',
    applyEvent: (prev, event) => applyResourceClaimTemplateWatchEvent(prev as ResourceClaimTemplateItem[] | undefined, event),
    gatherEveryMs: LIST_GATHER_MS,
    onEvent: (event) => {
      if (event?.type === 'DELETED') return
      const name = event?.object?.name || event?.object?.metadata?.name
      const ns = event?.object?.namespace || event?.object?.metadata?.namespace
      if (name && ns) {
        describes.changed(['resourceclaimtemplate-describe', ns, name])
      }
    },
  })

  const filteredResourceClaimTemplates = useMemo(() => {
    if (!Array.isArray(resourceClaimTemplates)) return [] as ResourceClaimTemplateItem[]
    if (!searchQuery.trim()) return resourceClaimTemplates
    const q = searchQuery.toLowerCase()
    return resourceClaimTemplates.filter((item) => (
      item.name.toLowerCase().includes(q)
      || item.namespace.toLowerCase().includes(q)
    ))
  }, [resourceClaimTemplates, searchQuery])

  const summary = useMemo(() => {
    return countsOf(forbidden ? undefined : resourceClaimTemplates, { total: filteredResourceClaimTemplates.length })
  }, [resourceClaimTemplates, filteredResourceClaimTemplates, forbidden])

  const sortedResourceClaimTemplates = useMemo(() => {
    if (!sortKey) return filteredResourceClaimTemplates
    const list = [...filteredResourceClaimTemplates]

    const getValue = (item: ResourceClaimTemplateItem): string | number => {
      switch (sortKey) {
        case 'name':
          return item.name
        case 'namespace':
          return item.namespace
        case 'requests':
          return item.request_count || 0
        case 'age':
          return parseAgeSeconds(item.created_at)
        default:
          return ''
      }
    }

    list.sort((a, b) => {
      const av = getValue(a)
      const bv = getValue(b)
      if (typeof av === 'number' && typeof bv === 'number') {
        return sortDir === 'asc' ? av - bv : bv - av
      }
      return sortDir === 'asc'
        ? String(av).localeCompare(String(bv))
        : String(bv).localeCompare(String(av))
    })

    return list
  }, [filteredResourceClaimTemplates, sortDir, sortKey])

  const { containerRef: tableContainerRef, bodyRef: tableBodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({
    recalculationKey: sortedResourceClaimTemplates.length,
  })
  const totalPages = Math.max(1, Math.ceil(sortedResourceClaimTemplates.length / rowsPerPage))

  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery, selectedNamespace, selectedNamespaces, appFilter.app])

  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages)
  }, [currentPage, totalPages])

  const pagedResourceClaimTemplates = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sortedResourceClaimTemplates.slice(start, start + rowsPerPage)
  }, [sortedResourceClaimTemplates, currentPage, rowsPerPage])

  // 플로팅 AI 위젯용 스냅샷 (DRA)
  const aiSnapshot = useMemo(() => {
    if (!Array.isArray(resourceClaimTemplates)) return null
    const nsLabel = selectedNamespaces.length > 1 ? selectedNamespaces.join(', ') : selectedNamespace === 'all' ? 'all namespaces' : selectedNamespace
    const total = resourceClaimTemplates.length
    return {
      source: 'base' as const,
      summary: `${nsLabel} ResourceClaimTemplate: ${total} (DRA)`,
      data: {
        filters: { namespace: selectedNamespaces.length > 1 ? selectedNamespaces.join(',') : selectedNamespace, search: searchQuery || undefined, ...appFilter.ai.filters },
        ...appFilter.ai.data,
        stats: { total },
        ...summarizeList(pagedResourceClaimTemplates as unknown as Record<string, unknown>[], {
          total: sortedResourceClaimTemplates.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'namespace'],
          linkBuilder: (r) => {
            const rct = r as unknown as ResourceClaimTemplateItem
            return buildResourceLink('ResourceClaimTemplate', rct.namespace, rct.name)
          },
        }),
      },
    }
  }, [resourceClaimTemplates, pagedResourceClaimTemplates, sortedResourceClaimTemplates.length, currentPage, rowsPerPage, selectedNamespace, selectedNamespaces, searchQuery, appFilter.ai])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    appFilter.refresh(() => refreshList(queryClient, ['gpu', 'resourceclaimtemplates', selectedNamespace], () => selectedNamespace === 'all'
      ? api.getAllResourceClaimTemplates(true)
      : api.getResourceClaimTemplates(selectedNamespace, true))))

  const createResourceClaimTemplateYamlTemplate = useMemo(() => {
    const ns = selectedNamespace !== 'all' ? selectedNamespace : 'default'
    return `apiVersion: resource.k8s.io/v1
kind: ResourceClaimTemplate
metadata:
  name: example-gpu-claim-template
  namespace: ${ns}
spec:
  spec:
    devices:
      requests:
        - name: gpu
          exactly:
            deviceClassName: example-gpu-class
`
  }, [selectedNamespace])

  const showNamespaceColumn = selectedNamespace === 'all'

  return (
    <div className="flex flex-col h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))] gap-4">
      <PageHead className="items-center shrink-0"
        title={tr('resourceClaimTemplatesPage.title', 'ResourceClaimTemplates')}
        description={tr('resourceClaimTemplatesPage.subtitle', 'Manage DRA ResourceClaimTemplate resources.')}
        actions={<>
          {canCreate && (
            <ActionButton variant="brandSolid"
              onClick={() => setCreateDialogOpen(true)}>
              <Plus className="w-4 h-4" />
              {tr('resourceClaimTemplatesPage.create', 'Create ResourceClaimTemplate')}
            </ActionButton>
          )}
          <ActionButton
            onClick={handleRefresh}
            disabled={isRefreshing}
            loading={isRefreshing}
            title={tr('resourceClaimTemplatesPage.refreshTitle', 'Force refresh')}>
            <RefreshCw className="w-4 h-4" />
            {tr('resourceClaimTemplatesPage.refresh', 'Refresh')}
          </ActionButton>
        </>}
      />

      <RefreshFailure failure={refreshFailure} />

      <ResourceClaimTemplatesFilters
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        selectedNamespace={selectedNamespace}
        setSelectedNamespace={setSelectedNamespace}
        selectedNamespaces={selectedNamespaces}
        namespaces={namespaces}
        searchPlaceholder={tr('resourceClaimTemplatesPage.searchPlaceholder', 'Search by ResourceClaimTemplate name or namespace…')}
        allNamespacesLabel={tr('resourceClaimTemplatesPage.allNamespaces', 'All namespaces')}
        app={appFilter.picker}
      />

      {appFilter.notes}

      <div className="grid grid-cols-1 gap-3 shrink-0">
        <Stat data-list-summary-card="" label={tr('resourceClaimTemplatesPage.stats.total', 'Total')} value={summary.total} />
      </div>

      {searchQuery && (
        <p className="text-sm text-fg-neutral-muted shrink-0">
          {tr('resourceClaimTemplatesPage.matchCount', '{{count}} ResourceClaimTemplates matched.', {
            count: filteredResourceClaimTemplates.length,
            suffix: filteredResourceClaimTemplates.length === 1 ? '' : 's',
          })}
        </p>
      )}

      {!appFilter.failed && (
        <ResourceClaimTemplatesTable
          pagedResourceClaimTemplates={pagedResourceClaimTemplates}
          sortedResourceClaimTemplatesLength={sortedResourceClaimTemplates.length}
          isLoading={isLoading || appFilter.reading}
          showNamespaceColumn={showNamespaceColumn}
          sortKey={sortKey}
          setSortKey={setSortKey}
          sortDir={sortDir}
          setSortDir={setSortDir}
          currentPage={currentPage}
          setCurrentPage={setCurrentPage}
          searching={!!searchQuery.trim() || !!appFilter.app}
          totalPages={totalPages}
          rowsPerPage={rowsPerPage}
          tableContainerRef={tableContainerRef}
          tableBodyRef={tableBodyRef}
          theadRef={theadRef}
          firstRowRef={firstRowRef}
          openDetail={openDetail}
          tr={tr}
        />
      )}

      {createDialogOpen && (
        <ResourceYamlCreateDialog
          title={tr('resourceClaimTemplatesPage.createTitle', 'Create ResourceClaimTemplate from YAML')}
          initialYaml={createResourceClaimTemplateYamlTemplate}
          namespace={selectedNamespace !== 'all' ? selectedNamespace : undefined}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => {
            queryClient.invalidateQueries({ queryKey: ['gpu', 'resourceclaimtemplates'] })
          }}
        />
      )}
    </div>
  )
}
