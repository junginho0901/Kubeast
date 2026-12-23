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
import { Plus, RefreshCw } from 'lucide-react'
import { claimCards, parseAgeSeconds, type SortKey } from './resourceclaims/resourceClaimsHelpers'
import { applyResourceClaimWatchEvent } from './resourceclaims/resourceClaimsWatchNormalize'
import { ResourceClaimsFilters } from './resourceclaims/ResourceClaimsFilters'
import { ResourceClaimsTable } from './resourceclaims/ResourceClaimsTable'
import { namespaceSelect, useNamespaceParam } from '@/hooks/useNamespaceParam'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { RefreshFailure } from '@/components/RefreshFailure'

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

  const { data: resourceClaims, isLoading } = useQuery({
    select: namespaceSelect(selectedNamespaces),
    queryKey: ['gpu', 'resourceclaims', selectedNamespace],
    queryFn: () => (
      selectedNamespace === 'all'
        ? api.getAllResourceClaims(false)
        : api.getResourceClaims(selectedNamespace, false)
    ),
  })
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
  }, [searchQuery, selectedNamespace, selectedNamespaces])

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
        filters: { namespace: selectedNamespaces.length > 1 ? selectedNamespaces.join(',') : selectedNamespace, search: searchQuery || undefined },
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
  }, [resourceClaims, pagedResourceClaims, sortedResourceClaims.length, currentPage, rowsPerPage, selectedNamespace, selectedNamespaces, searchQuery])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    refreshList(queryClient, ['gpu', 'resourceclaims', selectedNamespace], () => selectedNamespace === 'all'
      ? api.getAllResourceClaims(true)
      : api.getResourceClaims(selectedNamespace, true)))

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
    <div className="flex flex-col h-[calc(100vh-4rem-var(--app-bar-h,0px))] gap-4">
      <div className="page-head items-center shrink-0">
        <div>
          <h1 className="text-3xl font-semibold text-ink">{tr('resourceClaimsPage.title', 'ResourceClaims')}</h1>
          <p className="mt-1 text-sm text-slate-400">{tr('resourceClaimsPage.subtitle', 'Manage DRA ResourceClaim resources.')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canCreate && (
            <button
              type="button"
              onClick={() => setCreateDialogOpen(true)}
              className="btn btn-primary flex items-center gap-2"
            >
              <Plus className="w-4 h-4" />
              {tr('resourceClaimsPage.create', 'Create ResourceClaim')}
            </button>
          )}
          <button
            type="button"
            onClick={handleRefresh}
            disabled={isRefreshing}
            title={tr('resourceClaimsPage.refreshTitle', 'Force refresh')}
            className="btn btn-primary flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
            {tr('resourceClaimsPage.refresh', 'Refresh')}
          </button>
        </div>
      </div>

      <RefreshFailure failure={refreshFailure} />

      <ResourceClaimsFilters
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        selectedNamespace={selectedNamespace}
        setSelectedNamespace={setSelectedNamespace}
        selectedNamespaces={selectedNamespaces}
        namespaces={namespaces}
        searchPlaceholder={tr('resourceClaimsPage.searchPlaceholder', 'Search by ResourceClaim name, namespace or state...')}
        allNamespacesLabel={tr('resourceClaimsPage.allNamespaces', 'All namespaces')}
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 shrink-0">
        <div data-list-summary-card="" className="rounded-lg border border-slate-700 bg-slate-900/50 px-4 py-3">
          <p className="text-xs leading-4 break-words text-slate-400">{tr('resourceClaimsPage.stats.total', 'Total')}</p>
          <p className="text-lg text-ink font-semibold mt-1">{summary.total}</p>
        </div>
        <div data-list-summary-card="" className="rounded-lg border border-slate-700 bg-slate-900/50 px-4 py-3">
          <p className="text-xs leading-4 break-words text-emerald-300">{tr('resourceClaimsPage.stats.allocated', 'Allocated')}</p>
          <p className="text-lg text-ink font-semibold mt-1">{summary.allocated}</p>
        </div>
        <div data-list-summary-card="" className="rounded-lg border border-slate-700 bg-slate-900/50 px-4 py-3">
          <p className="text-xs leading-4 break-words text-slate-400">{tr('resourceClaimsPage.stats.reserved', 'Reserved')}</p>
          <p className="text-lg text-ink font-semibold mt-1">{summary.reserved}</p>
        </div>
        <div data-list-summary-card="" className="rounded-lg border border-slate-700 bg-slate-900/50 px-4 py-3">
          <p className="text-xs leading-4 break-words text-amber-300">{tr('resourceClaimsPage.stats.pending', 'Pending')}</p>
          <p className="text-lg text-ink font-semibold mt-1">{summary.pending}</p>
        </div>
      </div>

      {searchQuery && (
        <p className="text-sm text-slate-400 shrink-0">
          {tr('resourceClaimsPage.matchCount', '{{count}} ResourceClaim{{suffix}} match.', {
            count: filteredResourceClaims.length,
            suffix: filteredResourceClaims.length === 1 ? '' : 's',
          })}
        </p>
      )}

      <ResourceClaimsTable
        pagedResourceClaims={pagedResourceClaims}
        sortedResourceClaimsLength={sortedResourceClaims.length}
        isLoading={isLoading}
        showNamespaceColumn={showNamespaceColumn}
        sortKey={sortKey}
        setSortKey={setSortKey}
        sortDir={sortDir}
        setSortDir={setSortDir}
        currentPage={currentPage}
        setCurrentPage={setCurrentPage}
        searching={!!searchQuery.trim()}
        totalPages={totalPages}
        rowsPerPage={rowsPerPage}
        tableContainerRef={tableContainerRef}
        tableBodyRef={tableBodyRef}
        theadRef={theadRef}
        firstRowRef={firstRowRef}
        openDetail={openDetail}
        tr={tr}
      />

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
