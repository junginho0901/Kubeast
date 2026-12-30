import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type HTTPRouteInfo } from '@/services/api'
import { useDescribeReads } from '@/services/pacedReads'
import { LIST_GATHER_MS, useKubeWatchList } from '@/services/useKubeWatchList'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import ResourceYamlCreateDialog from '@/components/ResourceYamlCreateDialog'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { useAIContext } from '@/hooks/useAIContext'
import { CreateNeedsNamespace } from '@/components/CreateNeedsNamespace'
import { useCanCreate } from '@/hooks/useCanCreate'
import { useKindServed } from '@/services/listStatusStore'
import { summarizeList } from '@/utils/aiContext/summarizeList'
import { buildResourceLink } from '@/utils/resourceLink'
import { Plus, RefreshCw } from '@/components/ui/icons'
import {
  parseAgeSeconds,
  formatHostnames,
  type SortKey,
} from './httproutes/httpRouteHelpers'
import { applyHTTPRouteWatchEvent } from './httproutes/httpRouteWatchNormalize'
import { HTTPRouteFilters } from './httproutes/HTTPRouteFilters'
import { HTTPRouteTable } from './httproutes/HTTPRouteTable'
import { namespaceSelect, useNamespaceParam } from '@/hooks/useNamespaceParam'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { useAppFilter } from '@/hooks/useAppFilter'
import { RefreshFailure } from '@/components/RefreshFailure'
import { countsOf } from '@/utils/listCounts'
import { brokenRows, statusBroken } from '@/components/resource-detail/gatewayDetail'
import { ActionButton } from '@/components/ui/ActionButton'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import { Stat } from '@/components/ui/Stat'

export default function HTTPRoutes() {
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

  const { data: listedHttpRoutes, isLoading } = useQuery({
    select: namespaceSelect(selectedNamespaces),
    queryKey: ['gateway', 'httproutes', selectedNamespace],
    queryFn: () => (
      selectedNamespace === 'all'
        ? api.getAllHTTPRoutes(false)
        : api.getHTTPRoutes(selectedNamespace, false)
    ),
  })
  const appFilter = useAppFilter('httproutes', { namespace: selectedNamespace, rows: listedHttpRoutes, listKey: ['gateway', 'httproutes', selectedNamespace] })
  const httpRoutes = appFilter.rows
  const served = useKindServed('httproutes')
  const canCreate = useCanCreate('resource.httproute.create', { group: 'gateway.networking.k8s.io', resource: 'httproutes', namespace: selectedNamespace }) && served

  useKubeWatchList({
    enabled: true,
    queryKey: ['gateway', 'httproutes', selectedNamespace],
    path: selectedNamespace === 'all'
      ? '/api/v1/httproutes'
      : `/api/v1/namespaces/${selectedNamespace}/httproutes`,
    query: 'watch=1',
    applyEvent: (prev, event) => applyHTTPRouteWatchEvent(prev as HTTPRouteInfo[] | undefined, event),
    gatherEveryMs: LIST_GATHER_MS,
    onEvent: (event) => {
      if (event?.type === 'DELETED') return
      const name = event?.object?.name || event?.object?.metadata?.name
      const ns = event?.object?.namespace || event?.object?.metadata?.namespace
      if (name && ns) {
        describes.changed(['httproute-describe', ns, name])
      }
    },
  })

  const filteredHTTPRoutes = useMemo(() => {
    if (!Array.isArray(httpRoutes)) return [] as HTTPRouteInfo[]
    if (!searchQuery.trim()) return httpRoutes
    const q = searchQuery.toLowerCase()
    return httpRoutes.filter((item) => (
      item.name.toLowerCase().includes(q)
      || item.namespace.toLowerCase().includes(q)
      || formatHostnames(item).toLowerCase().includes(q)
      || String(item.status || '').toLowerCase().includes(q)
      || String(item.rule_count || 0).includes(q)
      || String(item.parent_refs_count || 0).includes(q)
      || String(item.backend_refs_count || 0).includes(q)
    ))
  }, [httpRoutes, searchQuery])

  const summary = useMemo(() => {
    const total = filteredHTTPRoutes.length
    let accepted = 0
    let resolvedRefs = 0
    let withHostnames = 0

    for (const item of filteredHTTPRoutes) {
      if (item.accepted) accepted += 1
      if (item.resolved_refs) resolvedRefs += 1
      if ((item.hostnames || []).length > 0) withHostnames += 1
    }

    return { total, accepted, resolvedRefs, withHostnames }
  }, [filteredHTTPRoutes])
  const cards = countsOf(httpRoutes, summary)

  const sortedHTTPRoutes = useMemo(() => {
    if (!sortKey) return filteredHTTPRoutes
    const list = [...filteredHTTPRoutes]

    const getValue = (item: HTTPRouteInfo): string | number => {
      switch (sortKey) {
        case 'name':
          return item.name
        case 'namespace':
          return item.namespace
        case 'hostnames':
          return formatHostnames(item)
        case 'parents':
          return item.parent_refs_count || 0
        case 'rules':
          return item.rule_count || 0
        case 'backends':
          return item.backend_refs_count || 0
        case 'status':
          return item.status || ''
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
  }, [filteredHTTPRoutes, sortDir, sortKey])

  const { containerRef: tableContainerRef, bodyRef: tableBodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({
    recalculationKey: sortedHTTPRoutes.length,
  })
  const totalPages = Math.max(1, Math.ceil(sortedHTTPRoutes.length / rowsPerPage))

  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery, selectedNamespace, selectedNamespaces, appFilter.app])

  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages)
  }, [currentPage, totalPages])

  const pagedHTTPRoutes = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sortedHTTPRoutes.slice(start, start + rowsPerPage)
  }, [sortedHTTPRoutes, currentPage, rowsPerPage])

  // 플로팅 AI 위젯용 스냅샷
  const aiSnapshot = useMemo(() => {
    if (!Array.isArray(httpRoutes)) return null
    const nsLabel = selectedNamespaces.length > 1 ? selectedNamespaces.join(', ') : selectedNamespace === 'all' ? 'all namespaces' : selectedNamespace
    const total = httpRoutes.length
    const broken = brokenRows(httpRoutes)
    return {
      source: 'base' as const,
      summary: `${broken.mark}${nsLabel} HTTPRoute: ${total}${broken.said ? ` (${broken.said})` : ''}`,
      data: {
        filters: { namespace: selectedNamespaces.length > 1 ? selectedNamespaces.join(',') : selectedNamespace, search: searchQuery || undefined, ...appFilter.ai.filters },
        ...appFilter.ai.data,
        stats: { total, broken: broken.counts, unknown: broken.unknown },
        ...summarizeList(pagedHTTPRoutes as unknown as Record<string, unknown>[], {
          total: sortedHTTPRoutes.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'namespace', 'hostnames', 'parent_refs_count', 'rule_count', 'backend_refs_count', 'accepted', 'resolved_refs', 'status'],
          filterProblematic: (r) => statusBroken((r as unknown as HTTPRouteInfo).status),
          linkBuilder: (r) => {
            const ht = r as unknown as HTTPRouteInfo
            return buildResourceLink('HTTPRoute', ht.namespace, ht.name)
          },
        }),
      },
    }
  }, [httpRoutes, pagedHTTPRoutes, sortedHTTPRoutes.length, currentPage, rowsPerPage, selectedNamespace, selectedNamespaces, searchQuery, appFilter.ai])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    appFilter.refresh(() => refreshList(queryClient, ['gateway', 'httproutes', selectedNamespace], () => selectedNamespace === 'all'
      ? api.getAllHTTPRoutes(true)
      : api.getHTTPRoutes(selectedNamespace, true))))

  const createHTTPRouteYamlTemplate = useMemo(() => {
    const ns = selectedNamespace !== 'all' ? selectedNamespace : 'default'
    return `apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: sample-httproute
  namespace: ${ns}
spec:
  parentRefs:
    - name: sample-gateway
  hostnames:
    - example.com
  rules:
    - matches:
        - path:
            type: PathPrefix
            value: /
      backendRefs:
        - name: sample-service
          port: 80
`
  }, [selectedNamespace])

  const showNamespaceColumn = selectedNamespace === 'all'

  return (
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))] gap-4">
      <PageHead
        className="items-center shrink-0"
        title={tr('httpRoutesPage.title', 'HTTPRoutes')}
        description={tr('httpRoutesPage.subtitle', 'Inspect and manage Gateway API HTTPRoute resources across namespaces.')}
        actions={<>
          {served && <CreateNeedsNamespace permission="resource.httproute.create" group="gateway.networking.k8s.io" resource="httproutes" namespace={selectedNamespace} />}
          {canCreate && (
            <ActionButton
              variant="brandSolid"
              onClick={() => setCreateDialogOpen(true)}
              prefixIcon={<Plus className="w-4 h-4" />}
            >
              {tr('httpRoutesPage.create', 'Create HTTPRoute')}
            </ActionButton>
          )}
          <ActionButton
            onClick={handleRefresh}
            disabled={isRefreshing}
            title={tr('httpRoutesPage.refreshTitle', 'Force refresh')}
            loading={isRefreshing}
            prefixIcon={<RefreshCw className="w-4 h-4" />}
          >
            {tr('httpRoutesPage.refresh', 'Refresh')}
          </ActionButton>
        </>}
      />

      <RefreshFailure failure={refreshFailure} />

      <HTTPRouteFilters
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        selectedNamespace={selectedNamespace}
        setSelectedNamespace={setSelectedNamespace}
        selectedNamespaces={selectedNamespaces}
        namespaces={namespaces}
        searchPlaceholder={tr('httpRoutesPage.searchPlaceholder', 'Search HTTPRoutes by name, namespace, hostname, status or count…')}
        allNamespacesLabel={tr('httpRoutesPage.allNamespaces', 'All namespaces')}
        app={appFilter.picker}
      />

      {appFilter.notes}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 shrink-0">
        <Stat label={tr('httpRoutesPage.stats.total', 'Total')} value={cards.total} />
        <Stat label={tr('httpRoutesPage.stats.accepted', 'Accepted')} tone="positive" value={cards.accepted} />
        <Stat label={tr('httpRoutesPage.stats.resolvedRefs', 'ResolvedRefs')} value={cards.resolvedRefs} />
        <Stat label={tr('httpRoutesPage.stats.withHostnames', 'With hostnames')} value={cards.withHostnames} />
      </div>

      {searchQuery && (
        <p className="text-sm text-fg-neutral-muted shrink-0">
          {tr('httpRoutesPage.matchCount', '{{count}} HTTPRoute{{suffix}} match.', {
            count: filteredHTTPRoutes.length,
            suffix: filteredHTTPRoutes.length === 1 ? '' : 's',
          })}
        </p>
      )}

      {!appFilter.failed && (
        <HTTPRouteTable
          pagedHTTPRoutes={pagedHTTPRoutes}
          sortedHTTPRoutesLength={sortedHTTPRoutes.length}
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
          title={tr('httpRoutesPage.createTitle', 'Create HTTPRoute from YAML')}
          initialYaml={createHTTPRouteYamlTemplate}
          namespace={selectedNamespace !== 'all' ? selectedNamespace : undefined}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => {
            queryClient.invalidateQueries({ queryKey: ['gateway', 'httproutes'] })
          }}
        />
      )}
    </PageShell>
  )
}
