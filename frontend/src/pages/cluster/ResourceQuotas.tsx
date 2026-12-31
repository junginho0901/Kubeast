import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type ResourceQuotaInfo } from '@/services/api'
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
  parseAgeSeconds,
  resourceQuotaToRawJson,
  type SortKey,
} from './resourcequotas/resourceQuotaHelpers'
import { applyResourceQuotaWatchEvent } from './resourcequotas/resourceQuotaWatchNormalize'
import { ResourceQuotaFilters } from './resourcequotas/ResourceQuotaFilters'
import { ResourceQuotaTable } from './resourcequotas/ResourceQuotaTable'
import { namespaceSelect, useNamespaceParam } from '@/hooks/useNamespaceParam'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { useAppFilter } from '@/hooks/useAppFilter'
import { RefreshFailure } from '@/components/RefreshFailure'
import { countsOf } from '@/utils/listCounts'
import { ActionButton } from '@/components/ui/ActionButton'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import { Stat } from '@/components/ui/Stat'

export default function ResourceQuotas() {
  const queryClient = useQueryClient()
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

  const { data: listedResourceQuotas, isLoading } = useQuery({
    select: namespaceSelect(selectedNamespaces),
    queryKey: ['cluster', 'resourcequotas', selectedNamespace],
    queryFn: rowsFirst(() => (
      selectedNamespace === 'all'
        ? api.getAllResourceQuotas(false)
        : api.getResourceQuotas(selectedNamespace, false)
    )),
  })
  const appFilter = useAppFilter('resourcequotas', { namespace: selectedNamespace, rows: listedResourceQuotas, listKey: ['cluster', 'resourcequotas', selectedNamespace] })
  const resourceQuotas = appFilter.rows
  const canCreate = useCanCreate('resource.resourcequota.create', { group: '', resource: 'resourcequotas', namespace: selectedNamespace })

  useKubeWatchList({
    enabled: true,
    queryKey: ['cluster', 'resourcequotas', selectedNamespace],
    path: selectedNamespace === 'all'
      ? '/api/v1/resourcequotas'
      : `/api/v1/namespaces/${selectedNamespace}/resourcequotas`,
    query: 'watch=1',
    applyEvent: (prev, event) => applyResourceQuotaWatchEvent(prev as ResourceQuotaInfo[] | undefined, event),
    gatherEveryMs: LIST_GATHER_MS,
  })

  const filteredResourceQuotas = useMemo(() => {
    if (!Array.isArray(resourceQuotas)) return [] as ResourceQuotaInfo[]
    if (!searchQuery.trim()) return resourceQuotas
    const q = searchQuery.toLowerCase()
    return resourceQuotas.filter((rq) =>
      rq.name.toLowerCase().includes(q) ||
      rq.namespace.toLowerCase().includes(q),
    )
  }, [resourceQuotas, searchQuery])

  const summary = useMemo(() => {
    const total = filteredResourceQuotas.length
    let withCpu = 0
    let withMemory = 0
    for (const rq of filteredResourceQuotas) {
      const keys = Object.keys(rq.status_hard || {})
      if (keys.includes('cpu') || keys.includes('requests.cpu')) withCpu += 1
      if (keys.includes('memory') || keys.includes('requests.memory')) withMemory += 1
    }
    return { total, withCpu, withMemory }
  }, [filteredResourceQuotas])
  const cards = countsOf(resourceQuotas, summary)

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

  const sortedResourceQuotas = useMemo(() => {
    if (!sortKey) return filteredResourceQuotas
    const list = [...filteredResourceQuotas]

    const getValue = (rq: ResourceQuotaInfo): string | number => {
      switch (sortKey) {
        case 'name': return rq.name
        case 'namespace': return rq.namespace
        case 'requests': return Object.keys(rq.status_hard || {}).length
        case 'age': return parseAgeSeconds(rq.created_at)
        default: return ''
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
  }, [filteredResourceQuotas, sortDir, sortKey])

  const { containerRef: tableContainerRef, bodyRef: tableBodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({
    recalculationKey: sortedResourceQuotas.length,
  })
  const totalPages = Math.max(1, Math.ceil(sortedResourceQuotas.length / rowsPerPage))

  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery, selectedNamespace, selectedNamespaces, appFilter.app])

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages)
    }
  }, [currentPage, totalPages])

  const pagedResourceQuotas = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sortedResourceQuotas.slice(start, start + rowsPerPage)
  }, [sortedResourceQuotas, currentPage, rowsPerPage])

  // 플로팅 AI 위젯용 스냅샷
  const aiSnapshot = useMemo(() => {
    if (!Array.isArray(resourceQuotas)) return null
    const nsLabel = selectedNamespaces.length > 1 ? selectedNamespaces.join(', ') : selectedNamespace === 'all' ? 'all namespaces' : selectedNamespace
    const total = resourceQuotas.length
    return {
      source: 'base' as const,
      summary: `${nsLabel} ResourceQuota: ${total}`,
      data: {
        filters: { namespace: selectedNamespaces.length > 1 ? selectedNamespaces.join(',') : selectedNamespace, search: searchQuery || undefined, ...appFilter.ai.filters },
        ...appFilter.ai.data,
        stats: { total },
        ...summarizeList(pagedResourceQuotas as unknown as Record<string, unknown>[], {
          total: sortedResourceQuotas.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'namespace'],
          linkBuilder: (q) => {
            const rq = q as unknown as ResourceQuotaInfo
            return buildResourceLink('ResourceQuota', rq.namespace, rq.name)
          },
        }),
      },
    }
  }, [resourceQuotas, pagedResourceQuotas, sortedResourceQuotas.length, currentPage, rowsPerPage, selectedNamespace, selectedNamespaces, searchQuery, appFilter.ai])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    appFilter.refresh(() => refreshList(queryClient, ['cluster', 'resourcequotas', selectedNamespace], () => selectedNamespace === 'all'
      ? api.getAllResourceQuotas(true)
      : api.getResourceQuotas(selectedNamespace, true))))

  const createResourceQuotaYamlTemplate = useMemo(() => {
    const ns = selectedNamespace !== 'all' ? selectedNamespace : 'default'
    return `apiVersion: v1
kind: ResourceQuota
metadata:
  name: sample-quota
  namespace: ${ns}
spec:
  hard:
    pods: "10"
    requests.cpu: "4"
    requests.memory: 8Gi
    limits.cpu: "8"
    limits.memory: 16Gi
`
  }, [selectedNamespace])

  const showNamespaceColumn = selectedNamespace === 'all'

  return (
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))]">
      <PageHead
        className="items-center shrink-0"
        title={tr('resourceQuotas.title', 'ResourceQuotas')}
        description={tr('resourceQuotas.subtitle', 'Manage resource quotas across namespaces.')}
        actions={<>
          <CreateNeedsNamespace permission="resource.resourcequota.create" group="" resource="resourcequotas" namespace={selectedNamespace} />
          {canCreate && (
            <ActionButton
              variant="brandSolid"
              onClick={() => setCreateDialogOpen(true)}
              prefixIcon={<Plus className="w-4 h-4" />}
            >
              {tr('resourceQuotas.create', 'Create ResourceQuota')}
            </ActionButton>
          )}
          <ActionButton
            onClick={handleRefresh}
            title={tr('resourceQuotas.refreshTitle', 'Force refresh')}
            loading={isRefreshing}
            prefixIcon={<RefreshCw className="w-4 h-4" />}
          >
            {tr('resourceQuotas.refresh', 'Refresh')}
          </ActionButton>
        </>}
      />

      <RefreshFailure failure={refreshFailure} />

      <ResourceQuotaFilters
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        selectedNamespace={selectedNamespace}
        onNamespaceChange={setSelectedNamespace}
        selectedNamespaces={selectedNamespaces}
        namespaces={namespaces}
        app={appFilter.picker}
      />

      {appFilter.notes}

      <div className="grid grid-cols-2 md:grid-cols-3 gap-3 shrink-0">
        <Stat label={tr('resourceQuotas.stats.total', 'Total')} value={cards.total} />
        <Stat label={tr('resourceQuotas.stats.withCpu', 'With CPU quota')} value={cards.withCpu} />
        <Stat label={tr('resourceQuotas.stats.withMemory', 'With memory quota')} value={cards.withMemory} />
      </div>

      {searchQuery && (
        <p className="text-sm text-fg-neutral-muted shrink-0">
          {tr('resourceQuotas.matchCount', '{{count}} resource quota{{suffix}} match.', {
            count: filteredResourceQuotas.length,
            suffix: filteredResourceQuotas.length === 1 ? '' : 's',
          })}
        </p>
      )}

      {!appFilter.failed && (
        <ResourceQuotaTable
          pagedResourceQuotas={pagedResourceQuotas}
          sortedResourceQuotasLength={sortedResourceQuotas.length}
          isLoading={isLoading || appFilter.reading}
          showNamespaceColumn={showNamespaceColumn}
          sortKey={sortKey}
          sortDir={sortDir}
          onSort={handleSort}
          currentPage={currentPage}
          totalPages={totalPages}
          rowsPerPage={rowsPerPage}
          onPageChange={setCurrentPage}
          searching={!!searchQuery.trim() || !!appFilter.app}
          onOpenDetail={(rq) => openDetail({
            kind: 'ResourceQuota',
            name: rq.name,
            namespace: rq.namespace,
            rawJson: resourceQuotaToRawJson(rq),
          })}
          containerRef={tableContainerRef}
          bodyRef={tableBodyRef}
          theadRef={theadRef}
          firstRowRef={firstRowRef}
        />
      )}

      {createDialogOpen && (
        <ResourceYamlCreateDialog
          title={tr('resourceQuotas.createTitle', 'Create ResourceQuota from YAML')}
          initialYaml={createResourceQuotaYamlTemplate}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => {
            queryClient.invalidateQueries({ queryKey: ['cluster', 'resourcequotas'] })
          }}
        />
      )}
    </PageShell>
  )
}
