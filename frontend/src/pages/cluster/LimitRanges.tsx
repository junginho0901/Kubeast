import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type LimitRangeInfo } from '@/services/api'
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
  getLimitTypes,
  limitRangeToRawJson,
  type SortKey,
} from './limitranges/limitRangeHelpers'
import { applyLimitRangeWatchEvent } from './limitranges/limitRangeWatchNormalize'
import { LimitRangeFilters } from './limitranges/LimitRangeFilters'
import { LimitRangeTable } from './limitranges/LimitRangeTable'
import { namespaceSelect, useNamespaceParam } from '@/hooks/useNamespaceParam'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { useAppFilter } from '@/hooks/useAppFilter'
import { RefreshFailure } from '@/components/RefreshFailure'
import { countsOf } from '@/utils/listCounts'
import { ActionButton } from '@/components/ui/ActionButton'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import { Stat } from '@/components/ui/Stat'

export default function LimitRanges() {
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

  const { data: listedLimitRanges, isLoading } = useQuery({
    select: namespaceSelect(selectedNamespaces),
    queryKey: ['cluster', 'limitranges', selectedNamespace],
    queryFn: rowsFirst(() => (
      selectedNamespace === 'all'
        ? api.getAllLimitRanges()
        : api.getLimitRanges(selectedNamespace)
    )),
  })
  const appFilter = useAppFilter('limitranges', { namespace: selectedNamespace, rows: listedLimitRanges, listKey: ['cluster', 'limitranges', selectedNamespace] })
  const limitRanges = appFilter.rows
  const canCreate = useCanCreate('resource.limitrange.create', { group: '', resource: 'limitranges', namespace: selectedNamespace })

  useKubeWatchList({
    enabled: true,
    queryKey: ['cluster', 'limitranges', selectedNamespace],
    path: selectedNamespace === 'all'
      ? '/api/v1/limitranges'
      : `/api/v1/namespaces/${selectedNamespace}/limitranges`,
    query: 'watch=1',
    applyEvent: (prev, event) => applyLimitRangeWatchEvent(prev as LimitRangeInfo[] | undefined, event),
    gatherEveryMs: LIST_GATHER_MS,
  })

  const filteredLimitRanges = useMemo(() => {
    if (!Array.isArray(limitRanges)) return [] as LimitRangeInfo[]
    if (!searchQuery.trim()) return limitRanges
    const q = searchQuery.toLowerCase()
    return limitRanges.filter((lr) =>
      lr.name.toLowerCase().includes(q) ||
      lr.namespace.toLowerCase().includes(q),
    )
  }, [limitRanges, searchQuery])

  const summary = useMemo(() => {
    const total = filteredLimitRanges.length
    let containerLimits = 0
    let podLimits = 0
    for (const lr of filteredLimitRanges) {
      if (Array.isArray(lr.limits)) {
        if (lr.limits.some((l) => l.type === 'Container')) containerLimits += 1
        if (lr.limits.some((l) => l.type === 'Pod')) podLimits += 1
      }
    }
    return { total, containerLimits, podLimits }
  }, [filteredLimitRanges])
  const cards = countsOf(limitRanges, summary)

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

  const sortedLimitRanges = useMemo(() => {
    if (!sortKey) return filteredLimitRanges
    const list = [...filteredLimitRanges]

    const getValue = (lr: LimitRangeInfo): string | number => {
      switch (sortKey) {
        case 'name': return lr.name
        case 'namespace': return lr.namespace
        case 'types': return getLimitTypes(lr)
        case 'age': return parseAgeSeconds(lr.created_at)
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
  }, [filteredLimitRanges, sortDir, sortKey])

  const { containerRef: tableContainerRef, bodyRef: tableBodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({
    recalculationKey: sortedLimitRanges.length,
  })
  const totalPages = Math.max(1, Math.ceil(sortedLimitRanges.length / rowsPerPage))

  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery, selectedNamespace, selectedNamespaces, appFilter.app])

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages)
    }
  }, [currentPage, totalPages])

  const pagedLimitRanges = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sortedLimitRanges.slice(start, start + rowsPerPage)
  }, [sortedLimitRanges, currentPage, rowsPerPage])

  // 플로팅 AI 위젯용 스냅샷
  const aiSnapshot = useMemo(() => {
    if (!Array.isArray(limitRanges)) return null
    const nsLabel = selectedNamespaces.length > 1 ? selectedNamespaces.join(', ') : selectedNamespace === 'all' ? 'all namespaces' : selectedNamespace
    const total = limitRanges.length
    return {
      source: 'base' as const,
      summary: `${nsLabel} LimitRange: ${total}`,
      data: {
        filters: { namespace: selectedNamespaces.length > 1 ? selectedNamespaces.join(',') : selectedNamespace, search: searchQuery || undefined, ...appFilter.ai.filters },
        ...appFilter.ai.data,
        stats: { total },
        ...summarizeList(pagedLimitRanges as unknown as Record<string, unknown>[], {
          total: sortedLimitRanges.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'namespace'],
          linkBuilder: (l) => {
            const lr = l as unknown as LimitRangeInfo
            return buildResourceLink('LimitRange', lr.namespace, lr.name)
          },
        }),
      },
    }
  }, [limitRanges, pagedLimitRanges, sortedLimitRanges.length, currentPage, rowsPerPage, selectedNamespace, selectedNamespaces, searchQuery, appFilter.ai])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    appFilter.refresh(() => refreshList(queryClient, ['cluster', 'limitranges', selectedNamespace], () => selectedNamespace === 'all'
      ? api.getAllLimitRanges(true)
      : api.getLimitRanges(selectedNamespace, true))))

  const createLimitRangeYamlTemplate = useMemo(() => {
    const ns = selectedNamespace !== 'all' ? selectedNamespace : 'default'
    return `apiVersion: v1
kind: LimitRange
metadata:
  name: sample-limitrange
  namespace: ${ns}
spec:
  limits:
  - type: Container
    default:
      cpu: 500m
      memory: 512Mi
    defaultRequest:
      cpu: 100m
      memory: 128Mi
    max:
      cpu: "2"
      memory: 2Gi
    min:
      cpu: 50m
      memory: 64Mi
`
  }, [selectedNamespace])

  const showNamespaceColumn = selectedNamespace === 'all'

  return (
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))]">
      <PageHead
        className="items-center shrink-0"
        title={tr('limitRanges.title', 'LimitRanges')}
        description={tr('limitRanges.subtitle', 'Manage limit ranges across namespaces.')}
        actions={<>
          <CreateNeedsNamespace permission="resource.limitrange.create" group="" resource="limitranges" namespace={selectedNamespace} />
          {canCreate && (
            <ActionButton
              variant="brandSolid"
              onClick={() => setCreateDialogOpen(true)}
              prefixIcon={<Plus className="w-4 h-4" />}
            >
              {tr('limitRanges.create', 'Create LimitRange')}
            </ActionButton>
          )}
          <ActionButton
            onClick={handleRefresh}
            title={tr('limitRanges.refreshTitle', 'Force refresh')}
            loading={isRefreshing}
            prefixIcon={<RefreshCw className="w-4 h-4" />}
          >
            {tr('limitRanges.refresh', 'Refresh')}
          </ActionButton>
        </>}
      />

      <RefreshFailure failure={refreshFailure} />

      <LimitRangeFilters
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
        <Stat label={tr('limitRanges.stats.total', 'Total')} value={cards.total} />
        <Stat label={tr('limitRanges.stats.containerLimits', 'Container limits')} value={cards.containerLimits} />
        <Stat label={tr('limitRanges.stats.podLimits', 'Pod limits')} value={cards.podLimits} />
      </div>

      {searchQuery && (
        <p className="text-sm text-fg-neutral-muted shrink-0">
          {tr('limitRanges.matchCount', '{{count}} limit range{{suffix}} match.', {
            count: filteredLimitRanges.length,
            suffix: filteredLimitRanges.length === 1 ? '' : 's',
          })}
        </p>
      )}

      {!appFilter.failed && (
        <LimitRangeTable
          pagedLimitRanges={pagedLimitRanges}
          sortedLimitRangesLength={sortedLimitRanges.length}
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
          onOpenDetail={(lr) => openDetail({
            kind: 'LimitRange',
            name: lr.name,
            namespace: lr.namespace,
            rawJson: limitRangeToRawJson(lr),
          })}
          containerRef={tableContainerRef}
          bodyRef={tableBodyRef}
          theadRef={theadRef}
          firstRowRef={firstRowRef}
        />
      )}

      {createDialogOpen && (
        <ResourceYamlCreateDialog
          title={tr('limitRanges.createTitle', 'Create LimitRange from YAML')}
          initialYaml={createLimitRangeYamlTemplate}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => {
            queryClient.invalidateQueries({ queryKey: ['cluster', 'limitranges'] })
          }}
        />
      )}
    </PageShell>
  )
}
