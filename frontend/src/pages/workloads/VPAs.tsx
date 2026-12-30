import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type VPAInfo } from '@/services/api'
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
import { parseAgeSeconds, type SortKey } from './vpas/vpaHelpers'
import { applyVPAWatchEvent } from './vpas/vpaWatchNormalize'
import { VPAFilters } from './vpas/VPAFilters'
import { VPATable } from './vpas/VPATable'
import { namespaceSelect, useNamespaceParam } from '@/hooks/useNamespaceParam'
import { useAppFilter } from '@/hooks/useAppFilter'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { RefreshFailure } from '@/components/RefreshFailure'
import { countsOf } from '@/utils/listCounts'
import { PageHead } from '@/components/ui/PageHead'
import { ActionButton } from '@/components/ui/ActionButton'
import { Stat } from '@/components/ui/Stat'

export default function VPAs() {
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

  const { data: listed, isLoading } = useQuery({
    select: namespaceSelect(selectedNamespaces),
    queryKey: ['workloads', 'vpas', selectedNamespace],
    queryFn: () => (
      selectedNamespace === 'all'
        ? api.getAllVPAs(false)
        : api.getVPAs(selectedNamespace, false)
    ),
  })
  const appFilter = useAppFilter('verticalpodautoscalers', { namespace: selectedNamespace, rows: listed, listKey: ['workloads', 'vpas', selectedNamespace] })
  const vpas = appFilter.rows
  const served = useKindServed('vpas')
  const canCreate = useCanCreate('resource.vpa.create', { group: 'autoscaling.k8s.io', resource: 'verticalpodautoscalers', namespace: selectedNamespace }) && served

  useKubeWatchList({
    enabled: true,
    queryKey: ['workloads', 'vpas', selectedNamespace],
    path: selectedNamespace === 'all'
      ? '/apis/autoscaling.k8s.io/v1/verticalpodautoscalers'
      : `/apis/autoscaling.k8s.io/v1/namespaces/${selectedNamespace}/verticalpodautoscalers`,
    query: 'watch=1',
    applyEvent: (prev, event) => applyVPAWatchEvent(prev as VPAInfo[] | undefined, event),
    gatherEveryMs: LIST_GATHER_MS,
  })

  const filteredVPAs = useMemo(() => {
    if (!Array.isArray(vpas)) return [] as VPAInfo[]
    if (!searchQuery.trim()) return vpas
    const q = searchQuery.toLowerCase()
    return vpas.filter((v) =>
      v.name.toLowerCase().includes(q) ||
      v.namespace.toLowerCase().includes(q) ||
      (v.target_ref || '').toLowerCase().includes(q),
    )
  }, [vpas, searchQuery])

  const summary = useMemo(() => {
    const total = filteredVPAs.length
    let provided = 0
    let notProvided = 0

    for (const v of filteredVPAs) {
      if (v.provided === 'True') provided += 1
      else notProvided += 1
    }

    return { total, provided, notProvided }
  }, [filteredVPAs])
  const cards = countsOf(vpas, summary)

  const sortedVPAs = useMemo(() => {
    if (!sortKey) return filteredVPAs
    const list = [...filteredVPAs]

    const getValue = (v: VPAInfo): string | number => {
      switch (sortKey) {
        case 'name': return v.name
        case 'target': return v.target_ref || ''
        case 'updateMode': return v.update_mode || ''
        case 'cpu': return v.cpu_target || ''
        case 'memory': return v.memory_target || ''
        case 'provided': return v.provided || ''
        // a VPA that leaves it out sorts before every number
        case 'minReplicas': return v.min_replicas ?? -1
        case 'oomSeconds': return v.evict_after_oom_seconds ?? -1
        case 'age': return parseAgeSeconds(v.created_at)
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
  }, [filteredVPAs, sortDir, sortKey])

  const { containerRef: tableContainerRef, bodyRef: tableBodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({
    recalculationKey: sortedVPAs.length,
  })
  const totalPages = Math.max(1, Math.ceil(sortedVPAs.length / rowsPerPage))

  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery, selectedNamespace, selectedNamespaces, appFilter.app])

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages)
    }
  }, [currentPage, totalPages])

  const pagedVPAs = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sortedVPAs.slice(start, start + rowsPerPage)
  }, [sortedVPAs, currentPage, rowsPerPage])

  // 플로팅 AI 위젯용 스냅샷
  const aiSnapshot = useMemo(() => {
    if (!Array.isArray(vpas)) return null
    const nsLabel = selectedNamespaces.length > 1 ? selectedNamespaces.join(', ') : selectedNamespace === 'all' ? 'all namespaces' : selectedNamespace
    const total = vpas.length
    return {
      source: 'base' as const,
      summary: `${nsLabel} VPA: ${total}`,
      data: {
        filters: { namespace: selectedNamespaces.length > 1 ? selectedNamespaces.join(',') : selectedNamespace, search: searchQuery || undefined, ...appFilter.ai.filters },
        ...appFilter.ai.data,
        stats: { total },
        ...summarizeList(pagedVPAs as unknown as Record<string, unknown>[], {
          total: sortedVPAs.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'namespace', 'target_ref_kind', 'target_ref_name', 'update_mode', 'cpu_target', 'memory_target', 'provided', 'min_replicas', 'evict_after_oom_seconds'],
          linkBuilder: (v) => {
            const vpa = v as unknown as VPAInfo
            return buildResourceLink('VerticalPodAutoscaler', vpa.namespace, vpa.name)
          },
        }),
      },
    }
  }, [vpas, pagedVPAs, sortedVPAs.length, currentPage, rowsPerPage, selectedNamespace, selectedNamespaces, searchQuery, appFilter.ai])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    appFilter.refresh(() => refreshList(queryClient, ['workloads', 'vpas', selectedNamespace], () => selectedNamespace === 'all'
      ? api.getAllVPAs(true)
      : api.getVPAs(selectedNamespace, true))))

  const createVPAYamlTemplate = useMemo(() => {
    const ns = selectedNamespace !== 'all' ? selectedNamespace : 'default'
    return `apiVersion: autoscaling.k8s.io/v1
kind: VerticalPodAutoscaler
metadata:
  name: sample-vpa
  namespace: ${ns}
spec:
  targetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: sample-deployment
  updatePolicy:
    updateMode: "Auto"
  resourcePolicy:
    containerPolicies:
      - containerName: "*"
        controlledResources:
          - cpu
          - memory
`
  }, [selectedNamespace])

  const showNamespaceColumn = selectedNamespace === 'all'

  return (
    <div className="flex flex-col h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))] gap-4">
      <PageHead className="items-center shrink-0"
        title={tr('vpas.title', 'VerticalPodAutoscalers')}
        description={tr('vpas.subtitle', 'Manage vertical pod autoscaling recommendations across namespaces.')}
        actions={<>
          {served && <CreateNeedsNamespace permission="resource.vpa.create" group="autoscaling.k8s.io" resource="verticalpodautoscalers" namespace={selectedNamespace} />}
          {canCreate && (
            <ActionButton variant="brandSolid"
              onClick={() => setCreateDialogOpen(true)}>
              <Plus className="w-4 h-4" />
              {tr('vpas.create', 'Create VPA')}
            </ActionButton>
          )}
          <ActionButton
            onClick={handleRefresh}
            disabled={isRefreshing}
            loading={isRefreshing}
            title={tr('vpas.refreshTitle', 'Force refresh')}>
            <RefreshCw className="w-4 h-4" />
            {tr('vpas.refresh', 'Refresh')}
          </ActionButton>
        </>}
      />

      <RefreshFailure failure={refreshFailure} />

      <VPAFilters
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        selectedNamespace={selectedNamespace}
        setSelectedNamespace={setSelectedNamespace}
        selectedNamespaces={selectedNamespaces}
        namespaces={namespaces}
        searchPlaceholder={tr('vpas.searchPlaceholder', 'Search VPAs by name, namespace or target…')}
        allNamespacesLabel={tr('vpas.allNamespaces', 'All namespaces')}
        app={appFilter.picker}
      />

      {appFilter.notes}

      <div className="grid grid-cols-2 md:grid-cols-3 gap-3 shrink-0">
        <Stat className="whitespace-nowrap" label={tr('vpas.stats.total', 'Total')} value={cards.total} />
        <Stat className="whitespace-nowrap" tone="positive" label={tr('vpas.stats.provided', 'Provided')} value={cards.provided} />
        <Stat className="whitespace-nowrap" tone="warning" label={tr('vpas.stats.notProvided', 'Not provided')} value={cards.notProvided} />
      </div>

      {searchQuery && (
        <p className="text-sm text-fg-neutral-muted shrink-0">
          {tr('vpas.matchCount', '{{count}} VPA{{suffix}} match.', {
            count: filteredVPAs.length,
            suffix: filteredVPAs.length === 1 ? '' : 's',
          })}
        </p>
      )}

      {!appFilter.failed && (
        <VPATable
          pagedVPAs={pagedVPAs}
          sortedVPAsLength={sortedVPAs.length}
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
          title={tr('vpas.createTitle', 'Create VPA from YAML')}
          initialYaml={createVPAYamlTemplate}
          namespace={selectedNamespace !== 'all' ? selectedNamespace : undefined}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => {
            queryClient.invalidateQueries({ queryKey: ['workloads', 'vpas'] })
          }}
        />
      )}
    </div>
  )
}
