import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type ReferenceGrantInfo } from '@/services/api'
import { useDescribeReads } from '@/services/pacedReads'
import { LIST_GATHER_MS, useKubeWatchList } from '@/services/useKubeWatchList'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import ResourceYamlCreateDialog from '@/components/ResourceYamlCreateDialog'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { useAIContext } from '@/hooks/useAIContext'
import { useCanCreate } from '@/hooks/useCanCreate'
import { useKindServed } from '@/services/listStatusStore'
import { summarizeList } from '@/utils/aiContext/summarizeList'
import { buildResourceLink } from '@/utils/resourceLink'
import { Plus, RefreshCw } from 'lucide-react'
import {
  parseAgeSeconds,
  formatFrom,
  formatTo,
  type SortKey,
} from './referencegrants/referenceGrantHelpers'
import { applyReferenceGrantWatchEvent } from './referencegrants/referenceGrantWatchNormalize'
import { ReferenceGrantFilters } from './referencegrants/ReferenceGrantFilters'
import { ReferenceGrantTable } from './referencegrants/ReferenceGrantTable'
import { namespaceSelect, useNamespaceParam } from '@/hooks/useNamespaceParam'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { RefreshFailure } from '@/components/RefreshFailure'
import { countsOf } from '@/utils/listCounts'

export default function ReferenceGrants() {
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

  const { data: referenceGrants, isLoading } = useQuery({
    select: namespaceSelect(selectedNamespaces),
    queryKey: ['gateway', 'referencegrants', selectedNamespace],
    queryFn: () => (
      selectedNamespace === 'all'
        ? api.getAllReferenceGrants(false)
        : api.getReferenceGrants(selectedNamespace, false)
    ),
  })
  const served = useKindServed('referencegrants')
  const canCreate = useCanCreate('resource.referencegrant.create', { group: 'gateway.networking.k8s.io', resource: 'referencegrants', namespace: selectedNamespace }) && served

  useKubeWatchList({
    enabled: true,
    queryKey: ['gateway', 'referencegrants', selectedNamespace],
    path: selectedNamespace === 'all'
      ? '/api/v1/referencegrants'
      : `/api/v1/namespaces/${selectedNamespace}/referencegrants`,
    query: 'watch=1',
    applyEvent: (prev, event) => applyReferenceGrantWatchEvent(prev as ReferenceGrantInfo[] | undefined, event),
    gatherEveryMs: LIST_GATHER_MS,
    onEvent: (event) => {
      if (event?.type === 'DELETED') return
      const name = event?.object?.name || event?.object?.metadata?.name
      const ns = event?.object?.namespace || event?.object?.metadata?.namespace
      if (name && ns) {
        describes.changed(['referencegrant-describe', ns, name])
      }
    },
  })

  const filteredReferenceGrants = useMemo(() => {
    if (!Array.isArray(referenceGrants)) return [] as ReferenceGrantInfo[]
    if (!searchQuery.trim()) return referenceGrants
    const q = searchQuery.toLowerCase()
    return referenceGrants.filter((item) => (
      item.name.toLowerCase().includes(q)
      || item.namespace.toLowerCase().includes(q)
      || formatFrom(item).toLowerCase().includes(q)
      || formatTo(item).toLowerCase().includes(q)
    ))
  }, [referenceGrants, searchQuery])

  const summary = useMemo(() => {
    const total = filteredReferenceGrants.length
    let withFrom = 0
    let withTo = 0
    let withLabels = 0

    for (const item of filteredReferenceGrants) {
      if ((item.from || []).length > 0) withFrom += 1
      if ((item.to || []).length > 0) withTo += 1
      if (Object.keys(item.labels || {}).length > 0) withLabels += 1
    }

    return { total, withFrom, withTo, withLabels }
  }, [filteredReferenceGrants])
  const cards = countsOf(referenceGrants, summary)

  const sortedReferenceGrants = useMemo(() => {
    if (!sortKey) return filteredReferenceGrants
    const list = [...filteredReferenceGrants]

    const getValue = (item: ReferenceGrantInfo): string | number => {
      switch (sortKey) {
        case 'name':
          return item.name
        case 'namespace':
          return item.namespace
        case 'from':
          return (item.from || []).length
        case 'to':
          return (item.to || []).length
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
  }, [filteredReferenceGrants, sortDir, sortKey])

  const { containerRef: tableContainerRef, bodyRef: tableBodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({
    recalculationKey: sortedReferenceGrants.length,
  })
  const totalPages = Math.max(1, Math.ceil(sortedReferenceGrants.length / rowsPerPage))

  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery, selectedNamespace, selectedNamespaces])

  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages)
  }, [currentPage, totalPages])

  const pagedReferenceGrants = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sortedReferenceGrants.slice(start, start + rowsPerPage)
  }, [sortedReferenceGrants, currentPage, rowsPerPage])

  // 플로팅 AI 위젯용 스냅샷
  const aiSnapshot = useMemo(() => {
    if (!Array.isArray(referenceGrants)) return null
    const nsLabel = selectedNamespaces.length > 1 ? selectedNamespaces.join(', ') : selectedNamespace === 'all' ? 'all namespaces' : selectedNamespace
    const total = referenceGrants.length
    return {
      source: 'base' as const,
      summary: `${nsLabel} ReferenceGrant: ${total}`,
      data: {
        filters: { namespace: selectedNamespaces.length > 1 ? selectedNamespaces.join(',') : selectedNamespace, search: searchQuery || undefined },
        stats: { total },
        ...summarizeList(pagedReferenceGrants as unknown as Record<string, unknown>[], {
          total: sortedReferenceGrants.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'namespace', 'from', 'to'],
          linkBuilder: (r) => {
            const rg = r as unknown as ReferenceGrantInfo
            return buildResourceLink('ReferenceGrant', rg.namespace, rg.name)
          },
        }),
      },
    }
  }, [referenceGrants, pagedReferenceGrants, sortedReferenceGrants.length, currentPage, rowsPerPage, selectedNamespace, selectedNamespaces, searchQuery])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    refreshList(queryClient, ['gateway', 'referencegrants', selectedNamespace], () => selectedNamespace === 'all'
      ? api.getAllReferenceGrants(true)
      : api.getReferenceGrants(selectedNamespace, true)))

  const createReferenceGrantYamlTemplate = useMemo(() => {
    const ns = selectedNamespace !== 'all' ? selectedNamespace : 'default'
    return `apiVersion: gateway.networking.k8s.io/v1beta1
kind: ReferenceGrant
metadata:
  name: sample-referencegrant
  namespace: ${ns}
spec:
  from:
    - group: gateway.networking.k8s.io
      kind: HTTPRoute
      namespace: ${ns}
  to:
    - group: ""
      kind: Service
`
  }, [selectedNamespace])

  const showNamespaceColumn = selectedNamespace === 'all'

  return (
    <div className="flex flex-col h-[calc(100vh-4rem-var(--app-bar-h,0px))] gap-4">
      <div className="page-head items-center shrink-0">
        <div>
          <h1 className="text-3xl font-semibold text-ink">{tr('referenceGrantsPage.title', 'ReferenceGrants')}</h1>
          <p className="mt-1 text-sm text-slate-400">{tr('referenceGrantsPage.subtitle', 'Inspect and manage Gateway API ReferenceGrant resources across namespaces.')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canCreate && (
            <button
              type="button"
              onClick={() => setCreateDialogOpen(true)}
              className="btn btn-primary flex items-center gap-2"
            >
              <Plus className="w-4 h-4" />
              {tr('referenceGrantsPage.create', 'Create ReferenceGrant')}
            </button>
          )}
          <button
            type="button"
            onClick={handleRefresh}
            disabled={isRefreshing}
            title={tr('referenceGrantsPage.refreshTitle', 'Force refresh')}
            className="btn btn-primary flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
            {tr('referenceGrantsPage.refresh', 'Refresh')}
          </button>
        </div>
      </div>

      <RefreshFailure failure={refreshFailure} />

      <ReferenceGrantFilters
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        selectedNamespace={selectedNamespace}
        setSelectedNamespace={setSelectedNamespace}
        selectedNamespaces={selectedNamespaces}
        namespaces={namespaces}
        searchPlaceholder={tr('referenceGrantsPage.searchPlaceholder', 'Search ReferenceGrants by name, namespace, from or to...')}
        allNamespacesLabel={tr('referenceGrantsPage.allNamespaces', 'All namespaces')}
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 shrink-0">
        <div className="rounded-lg border border-slate-700 bg-slate-900/50 px-4 py-3">
          <p className="text-xs leading-4 break-words text-slate-400">{tr('referenceGrantsPage.stats.total', 'Total')}</p>
          <p className="text-lg text-ink font-semibold mt-1">{cards.total}</p>
        </div>
        <div className="rounded-lg border border-slate-700 bg-slate-900/50 px-4 py-3">
          <p className="text-xs leading-4 break-words text-slate-400">{tr('referenceGrantsPage.stats.withFrom', 'With from')}</p>
          <p className="text-lg text-ink font-semibold mt-1">{cards.withFrom}</p>
        </div>
        <div className="rounded-lg border border-slate-700 bg-slate-900/50 px-4 py-3">
          <p className="text-xs leading-4 break-words text-slate-400">{tr('referenceGrantsPage.stats.withTo', 'With to')}</p>
          <p className="text-lg text-ink font-semibold mt-1">{cards.withTo}</p>
        </div>
        <div className="rounded-lg border border-slate-700 bg-slate-900/50 px-4 py-3">
          <p className="text-xs leading-4 break-words text-slate-300">{tr('referenceGrantsPage.stats.withLabels', 'With labels')}</p>
          <p className="text-lg text-ink font-semibold mt-1">{cards.withLabels}</p>
        </div>
      </div>

      {searchQuery && (
        <p className="text-sm text-slate-400 shrink-0">
          {tr('referenceGrantsPage.matchCount', '{{count}} ReferenceGrant{{suffix}} match.', {
            count: filteredReferenceGrants.length,
            suffix: filteredReferenceGrants.length === 1 ? '' : 's',
          })}
        </p>
      )}

      <ReferenceGrantTable
        pagedReferenceGrants={pagedReferenceGrants}
        sortedReferenceGrantsLength={sortedReferenceGrants.length}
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
          title={tr('referenceGrantsPage.createTitle', 'Create ReferenceGrant from YAML')}
          initialYaml={createReferenceGrantYamlTemplate}
          namespace={selectedNamespace !== 'all' ? selectedNamespace : undefined}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => {
            queryClient.invalidateQueries({ queryKey: ['gateway', 'referencegrants'] })
          }}
        />
      )}
    </div>
  )
}
