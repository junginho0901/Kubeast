import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type ResourceClaimItem } from '@/services/api'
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
import { claimCards, parseAgeSeconds, type SortKey } from './resourceclaims/resourceClaimsHelpers'
import { applyResourceClaimWatchEvent } from './resourceclaims/resourceClaimsWatchNormalize'
import { ResourceClaimsFilters } from './resourceclaims/ResourceClaimsFilters'
import { ResourceClaimsTable } from './resourceclaims/ResourceClaimsTable'
import { namespaceSelect, useNamespaceParam } from '@/hooks/useNamespaceParam'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { useAppFilter } from '@/hooks/useAppFilter'
import { RefreshFailure } from '@/components/RefreshFailure'
import { PageHead } from '@/components/ui/PageHead'
import { ActionButton } from '@/components/ui/ActionButton'
import { Stat } from '@/components/ui/Stat'

export default function ResourceClaims() {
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

  const { data: listedResourceClaims, isLoading } = useQuery({
    select: namespaceSelect(selectedNamespaces),
    queryKey: ['gpu', 'resourceclaims', selectedNamespace],
    queryFn: () => (
      selectedNamespace === 'all'
        ? api.getAllResourceClaims(false)
        : api.getResourceClaims(selectedNamespace, false)
    ),
  })
  const appFilter = useAppFilter('resourceclaims', { namespace: selectedNamespace, rows: listedResourceClaims, listKey: ['gpu', 'resourceclaims', selectedNamespace] })
  const resourceClaims = appFilter.rows
  const { has } = usePermission()
  // a list the cluster refused counts nothing: the cards say "-"
  const forbidden = useForbidden('resourceclaims')
  const served = useKindServed('resourceclaims')
  const writesRefused = useWritesRefusedIn()
  const canCreate = has('resource.resourceclaim.create') && served && !writesRefused(selectedNamespace)

  useKubeWatchList({
    enabled: !forbidden,
    queryKey: ['gpu', 'resourceclaims', selectedNamespace],
    path: selectedNamespace === 'all'
      ? '/api/v1/resourceclaims'
      : `/api/v1/namespaces/${selectedNamespace}/resourceclaims`,
    query: 'watch=1',
    applyEvent: (prev, event) => applyResourceClaimWatchEvent(prev as ResourceClaimItem[] | undefined, event),
    gatherEveryMs: LIST_GATHER_MS,
    onEvent: (event) => {
      if (event?.type === 'DELETED') return
      const name = event?.object?.name || event?.object?.metadata?.name
      const ns = event?.object?.namespace || event?.object?.metadata?.namespace
      if (name && ns) {
        describes.changed(['resourceclaim-describe', ns, name])
      }
    },
  })

  const filteredResourceClaims = useMemo(() => {
    if (!Array.isArray(resourceClaims)) return [] as ResourceClaimItem[]
    if (!searchQuery.trim()) return resourceClaims
    const q = searchQuery.toLowerCase()
    return resourceClaims.filter((item) => (
      item.name.toLowerCase().includes(q)
      || item.namespace.toLowerCase().includes(q)
      || String(item.state ?? '').toLowerCase().includes(q)
    ))
  }, [resourceClaims, searchQuery])

  const summary = useMemo(() => {
    const cards = claimCards(filteredResourceClaims)
    return countsOf(forbidden ? undefined : resourceClaims, cards)
  }, [resourceClaims, filteredResourceClaims, forbidden])

  const sortedResourceClaims = useMemo(() => {
    if (!sortKey) return filteredResourceClaims
    const list = [...filteredResourceClaims]

    const getValue = (item: ResourceClaimItem): string | number => {
      switch (sortKey) {
        case 'name':
          return item.name
        case 'namespace':
          return item.namespace
        case 'state':
          return item.state ?? ''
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
  }, [filteredResourceClaims, sortDir, sortKey])

  const { containerRef: tableContainerRef, bodyRef: tableBodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({
    recalculationKey: sortedResourceClaims.length,
  })
  const totalPages = Math.max(1, Math.ceil(sortedResourceClaims.length / rowsPerPage))

  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery, selectedNamespace, selectedNamespaces, appFilter.app])

  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages)
  }, [currentPage, totalPages])

  const pagedResourceClaims = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sortedResourceClaims.slice(start, start + rowsPerPage)
  }, [sortedResourceClaims, currentPage, rowsPerPage])

  // 플로팅 AI 위젯용 스냅샷 (DRA)
  const aiSnapshot = useMemo(() => {
    if (!Array.isArray(resourceClaims)) return null
    const nsLabel = selectedNamespaces.length > 1 ? selectedNamespaces.join(', ') : selectedNamespace === 'all' ? 'all namespaces' : selectedNamespace
    const total = resourceClaims.length
    return {
      source: 'base' as const,
      summary: `${nsLabel} ResourceClaim: ${total} (DRA)`,
      data: {
        filters: { namespace: selectedNamespaces.length > 1 ? selectedNamespaces.join(',') : selectedNamespace, search: searchQuery || undefined, ...appFilter.ai.filters },
        ...appFilter.ai.data,
        stats: { total },
        ...summarizeList(pagedResourceClaims as unknown as Record<string, unknown>[], {
          total: sortedResourceClaims.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'namespace', 'state'],
          linkBuilder: (r) => {
            const rc = r as unknown as ResourceClaimItem
            return buildResourceLink('ResourceClaim', rc.namespace, rc.name)
          },
        }),
      },
    }
  }, [resourceClaims, pagedResourceClaims, sortedResourceClaims.length, currentPage, rowsPerPage, selectedNamespace, selectedNamespaces, searchQuery, appFilter.ai])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    appFilter.refresh(() => refreshList(queryClient, ['gpu', 'resourceclaims', selectedNamespace], () => selectedNamespace === 'all'
      ? api.getAllResourceClaims(true)
      : api.getResourceClaims(selectedNamespace, true))))

  const createResourceClaimYamlTemplate = useMemo(() => {
    const ns = selectedNamespace !== 'all' ? selectedNamespace : 'default'
    return `apiVersion: resource.k8s.io/v1
kind: ResourceClaim
metadata:
  name: example-gpu-claim
  namespace: ${ns}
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
        title={tr('resourceClaimsPage.title', 'ResourceClaims')}
        description={tr('resourceClaimsPage.subtitle', 'Manage DRA ResourceClaim resources.')}
        actions={<>
          {canCreate && (
            <ActionButton variant="brandSolid"
              onClick={() => setCreateDialogOpen(true)}>
              <Plus className="w-4 h-4" />
              {tr('resourceClaimsPage.create', 'Create ResourceClaim')}
            </ActionButton>
          )}
          <ActionButton
            onClick={handleRefresh}
            disabled={isRefreshing}
            loading={isRefreshing}
            title={tr('resourceClaimsPage.refreshTitle', 'Force refresh')}>
            <RefreshCw className="w-4 h-4" />
            {tr('resourceClaimsPage.refresh', 'Refresh')}
          </ActionButton>
        </>}
      />

      <RefreshFailure failure={refreshFailure} />

      <ResourceClaimsFilters
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        selectedNamespace={selectedNamespace}
        setSelectedNamespace={setSelectedNamespace}
        selectedNamespaces={selectedNamespaces}
        namespaces={namespaces}
        searchPlaceholder={tr('resourceClaimsPage.searchPlaceholder', 'Search by ResourceClaim name, namespace or state…')}
        allNamespacesLabel={tr('resourceClaimsPage.allNamespaces', 'All namespaces')}
        app={appFilter.picker}
      />

      {appFilter.notes}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 shrink-0">
        <Stat data-list-summary-card="" label={tr('resourceClaimsPage.stats.total', 'Total')} value={summary.total} />
        <Stat data-list-summary-card="" tone="positive" label={tr('resourceClaimsPage.stats.allocated', 'Allocated')} value={summary.allocated} />
        <Stat data-list-summary-card="" label={tr('resourceClaimsPage.stats.reserved', 'Reserved')} value={summary.reserved} />
        <Stat data-list-summary-card="" tone="warning" label={tr('resourceClaimsPage.stats.pending', 'Pending')} value={summary.pending} />
      </div>

      {searchQuery && (
        <p className="text-sm text-fg-neutral-muted shrink-0">
          {tr('resourceClaimsPage.matchCount', '{{count}} ResourceClaims matched.', {
            count: filteredResourceClaims.length,
            suffix: filteredResourceClaims.length === 1 ? '' : 's',
          })}
        </p>
      )}

      {!appFilter.failed && (
        <ResourceClaimsTable
          pagedResourceClaims={pagedResourceClaims}
          sortedResourceClaimsLength={sortedResourceClaims.length}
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
          title={tr('resourceClaimsPage.createTitle', 'Create ResourceClaim from YAML')}
          initialYaml={createResourceClaimYamlTemplate}
          namespace={selectedNamespace !== 'all' ? selectedNamespace : undefined}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => {
            queryClient.invalidateQueries({ queryKey: ['gpu', 'resourceclaims'] })
          }}
        />
      )}
    </div>
  )
}
