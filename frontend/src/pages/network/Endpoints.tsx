import { useEffect, useMemo, useState, useCallback } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type EndpointInfo } from '@/services/api'
import { LIST_GATHER_MS, useKubeWatchList } from '@/services/useKubeWatchList'
import { rowsFirst } from '@/services/firstRows'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import ResourceYamlCreateDialog from '@/components/ResourceYamlCreateDialog'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { useAIContext } from '@/hooks/useAIContext'
import { CreateNeedsNamespace } from '@/components/CreateNeedsNamespace'
import { useCanCreate } from '@/hooks/useCanCreate'
import { summarizeList } from '@/utils/aiContext/summarizeList'
import { buildResourceLink } from '@/utils/resourceLink'
import { Plus, RefreshCw } from '@/components/ui/icons'
import {
  formatAddresses,
  formatPorts,
  getEndpointAddressCount,
  parseAgeSeconds,
  type SortKey,
} from './endpoints/endpointHelpers'
import { applyEndpointWatchEvent } from './endpoints/endpointWatchNormalize'
import { EndpointFilters } from './endpoints/EndpointFilters'
import { EndpointTable } from './endpoints/EndpointTable'
import { namespaceSelect, useNamespaceParam } from '@/hooks/useNamespaceParam'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { useAppFilter } from '@/hooks/useAppFilter'
import { RefreshFailure } from '@/components/RefreshFailure'
import { countsOf } from '@/utils/listCounts'
import { ActionButton } from '@/components/ui/ActionButton'
import PageShell from '@/components/ui/PageShell'
import { Stat } from '@/components/ui/Stat'
import type { Tone } from '@/components/ui/badgeTone'
import { Badge } from '@/components/ui/Badge'
import { PageHead } from '@/components/ui/PageHead'

type SummaryCard = [label: string, value: number | string, tone?: Tone]

export default function Endpoints() {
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

  const { data: listedEndpoints, isLoading } = useQuery({
    select: namespaceSelect(selectedNamespaces),
    queryKey: ['network', 'endpoints', selectedNamespace],
    queryFn: rowsFirst(() => (
      selectedNamespace === 'all'
        ? api.getAllEndpoints(false)
        : api.getEndpoints(selectedNamespace, false)
    )),
  })
  const appFilter = useAppFilter('endpoints', { namespace: selectedNamespace, rows: listedEndpoints, listKey: ['network', 'endpoints', selectedNamespace] })
  const endpoints = appFilter.rows
  const canCreate = useCanCreate('resource.endpoints.create', { group: '', resource: 'endpoints', namespace: selectedNamespace })

  useKubeWatchList({
    enabled: true,
    queryKey: ['network', 'endpoints', selectedNamespace],
    path: selectedNamespace === 'all'
      ? '/api/v1/endpoints'
      : `/api/v1/namespaces/${selectedNamespace}/endpoints`,
    query: 'watch=1',
    applyEvent: (prev, event) => applyEndpointWatchEvent(prev as EndpointInfo[] | undefined, event),
    gatherEveryMs: LIST_GATHER_MS,
  })

  const filteredEndpoints = useMemo(() => {
    if (!Array.isArray(endpoints)) return [] as EndpointInfo[]
    if (!searchQuery.trim()) return endpoints
    const q = searchQuery.toLowerCase()
    return endpoints.filter((ep) => (
      ep.name.toLowerCase().includes(q)
      || ep.namespace.toLowerCase().includes(q)
      || formatAddresses(ep).toLowerCase().includes(q)
      || formatPorts(ep.ports).toLowerCase().includes(q)
      || String(ep.ready_count).includes(q)
      || String(ep.not_ready_count).includes(q)
    ))
  }, [endpoints, searchQuery])

  const summary = useMemo(() => {
    const total = filteredEndpoints.length
    let withReady = 0
    let withNotReady = 0
    let totalAddresses = 0

    for (const ep of filteredEndpoints) {
      if ((ep.ready_count || 0) > 0) withReady += 1
      if ((ep.not_ready_count || 0) > 0) withNotReady += 1
      totalAddresses += getEndpointAddressCount(ep)
    }

    return { total, withReady, withNotReady, totalAddresses }
  }, [filteredEndpoints])
  const cards = countsOf(endpoints, summary)

  const summaryCards = useMemo<SummaryCard[]>(
    () => [
      [tr('endpointsPage.stats.total', 'Total'), cards.total],
      [tr('endpointsPage.stats.withReady', 'With ready'), cards.withReady, 'positive'],
      [tr('endpointsPage.stats.withNotReady', 'With NotReady'), cards.withNotReady, 'warning'],
      [tr('endpointsPage.stats.totalAddresses', 'Total addresses'), cards.totalAddresses],
    ],
    [cards.total, cards.totalAddresses, cards.withNotReady, cards.withReady, tr],
  )

  const sortedEndpoints = useMemo(() => {
    if (!sortKey) return filteredEndpoints
    const list = [...filteredEndpoints]

    const getValue = (ep: EndpointInfo): string | number => {
      switch (sortKey) {
        case 'name':
          return ep.name
        case 'namespace':
          return ep.namespace
        case 'ready':
          return ep.ready_count || 0
        case 'notReady':
          return ep.not_ready_count || 0
        case 'addresses':
          return getEndpointAddressCount(ep)
        case 'ports':
          return formatPorts(ep.ports)
        case 'age':
          return parseAgeSeconds(ep.created_at)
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
  }, [filteredEndpoints, sortDir, sortKey])

  const { containerRef: tableContainerRef, bodyRef: tableBodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({
    recalculationKey: sortedEndpoints.length,
  })
  const totalPages = Math.max(1, Math.ceil(sortedEndpoints.length / rowsPerPage))

  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery, selectedNamespace, selectedNamespaces, appFilter.app])

  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages)
  }, [currentPage, totalPages])

  const pagedEndpoints = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sortedEndpoints.slice(start, start + rowsPerPage)
  }, [sortedEndpoints, currentPage, rowsPerPage])

  // 플로팅 AI 위젯용 스냅샷
  const aiSnapshot = useMemo(() => {
    if (!Array.isArray(endpoints)) return null
    const nsLabel = selectedNamespaces.length > 1 ? selectedNamespaces.join(', ') : selectedNamespace === 'all' ? 'all namespaces' : selectedNamespace
    const total = endpoints.length
    const notReady = endpoints.filter((e) => e.not_ready_count > 0).length
    const prefix = notReady > 0 ? '⚠️ ' : ''
    return {
      source: 'base' as const,
      summary: `${prefix}${nsLabel} Endpoints: ${total}${notReady ? ` (NotReady ${notReady})` : ''}`,
      data: {
        filters: { namespace: selectedNamespaces.length > 1 ? selectedNamespaces.join(',') : selectedNamespace, search: searchQuery || undefined, ...appFilter.ai.filters },
        ...appFilter.ai.data,
        stats: { total, with_not_ready: notReady },
        ...summarizeList(pagedEndpoints as unknown as Record<string, unknown>[], {
          total: sortedEndpoints.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'namespace', 'ready_count', 'not_ready_count', 'ports'],
          filterProblematic: (e) => (e as unknown as EndpointInfo).not_ready_count > 0,
          linkBuilder: (e) => {
            const ep = e as unknown as EndpointInfo
            return buildResourceLink('Endpoints', ep.namespace, ep.name)
          },
        }),
      },
    }
  }, [endpoints, pagedEndpoints, sortedEndpoints.length, currentPage, rowsPerPage, selectedNamespace, selectedNamespaces, searchQuery, appFilter.ai])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    appFilter.refresh(() => refreshList(queryClient, ['network', 'endpoints', selectedNamespace], () => selectedNamespace === 'all'
      ? api.getAllEndpoints(true)
      : api.getEndpoints(selectedNamespace, true))))

  const createEndpointYamlTemplate = useMemo(() => {
    const ns = selectedNamespace !== 'all' ? selectedNamespace : 'default'
    return `apiVersion: v1
kind: Endpoints
metadata:
  name: sample-endpoints
  namespace: ${ns}
subsets:
  - addresses:
      - ip: 10.0.0.10
    ports:
      - name: http
        port: 80
        protocol: TCP
`
  }, [selectedNamespace])

  const showNamespaceColumn = selectedNamespace === 'all'

  return (
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))] gap-4">
      <PageHead
        className="items-center shrink-0"
        title={tr('endpointsPage.title', 'Endpoints')}
        badge={<Badge variant="outline" data-testid="endpoints-deprecated">{tr('endpointsPage.deprecated', 'API deprecated since Kubernetes 1.33')}</Badge>}
        description={tr('endpointsPage.subtitle', 'Inspect and manage Endpoints across namespaces. Service details and the resource graph read EndpointSlices.')}
        actions={<>
          <CreateNeedsNamespace permission="resource.endpoints.create" group="" resource="endpoints" namespace={selectedNamespace} />
          {canCreate && (
            <ActionButton
              variant="brandSolid"
              onClick={() => setCreateDialogOpen(true)}
              title={tr('common.controllerManaged', 'Kubernetes usually creates this object itself.')}
              prefixIcon={<Plus className="w-4 h-4" />}
            >
              {tr('endpointsPage.create', 'Create Endpoints')}
            </ActionButton>
          )}
          <ActionButton
            onClick={handleRefresh}
            disabled={isRefreshing}
            title={tr('endpointsPage.refreshTitle', 'Force refresh')}
            loading={isRefreshing}
            prefixIcon={<RefreshCw className="w-4 h-4" />}
          >
            {tr('endpointsPage.refresh', 'Refresh')}
          </ActionButton>
        </>}
      />

      <RefreshFailure failure={refreshFailure} />

      <EndpointFilters
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        selectedNamespace={selectedNamespace}
        setSelectedNamespace={setSelectedNamespace}
        selectedNamespaces={selectedNamespaces}
        namespaces={namespaces}
        searchPlaceholder={tr('endpointsPage.searchPlaceholder', 'Search endpoints by name, namespace, address, port or ready or not-ready count…')}
        allNamespacesLabel={tr('endpointsPage.allNamespaces', 'All namespaces')}
        app={appFilter.picker}
      />

      {appFilter.notes}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 shrink-0">
        {summaryCards.map(([label, value, tone]) => (
          <Stat key={label} label={label} value={value} tone={tone} />
        ))}
      </div>

      {searchQuery && (
        <p className="text-sm text-fg-neutral-muted shrink-0">
          {tr('endpointsPage.matchCount', '{{count}} endpoint{{suffix}} match.', {
            count: filteredEndpoints.length,
            suffix: filteredEndpoints.length === 1 ? '' : 's',
          })}
        </p>
      )}

      {!appFilter.failed && (
        <EndpointTable
          pagedEndpoints={pagedEndpoints}
          sortedEndpointsLength={sortedEndpoints.length}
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
          title={tr('endpointsPage.createTitle', 'Create Endpoints from YAML')}
          initialYaml={createEndpointYamlTemplate}
          namespace={selectedNamespace !== 'all' ? selectedNamespace : undefined}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => {
            queryClient.invalidateQueries({ queryKey: ['network', 'endpoints'] })
          }}
        />
      )}
    </PageShell>
  )
}
