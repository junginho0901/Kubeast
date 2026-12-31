import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type GatewayClassInfo } from '@/services/api'
import { useDescribeReads } from '@/services/pacedReads'
import { LIST_GATHER_MS, useKubeWatchList } from '@/services/useKubeWatchList'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import ResourceYamlCreateDialog from '@/components/ResourceYamlCreateDialog'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { useAIContext } from '@/hooks/useAIContext'
import { useCanCreate } from '@/hooks/useCanCreate'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { useAppFilter } from '@/hooks/useAppFilter'
import { RefreshFailure } from '@/components/RefreshFailure'
import { useKindServed } from '@/services/listStatusStore'
import { summarizeList } from '@/utils/aiContext/summarizeList'
import { buildResourceLink } from '@/utils/resourceLink'
import { Plus, RefreshCw } from '@/components/ui/icons'
import {
  parseAgeSeconds,
  formatParametersRef,
  type SortKey,
} from './gatewayclasses/gatewayClassHelpers'
import { applyGatewayClassWatchEvent } from './gatewayclasses/gatewayClassWatchNormalize'
import { GatewayClassFilters } from './gatewayclasses/GatewayClassFilters'
import { GatewayClassTable } from './gatewayclasses/GatewayClassTable'
import { countsOf } from '@/utils/listCounts'
import { brokenRows, statusBroken } from '@/components/resource-detail/gatewayDetail'
import { ActionButton } from '@/components/ui/ActionButton'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import { Stat } from '@/components/ui/Stat'

export default function GatewayClasses() {
  const queryClient = useQueryClient()
  const describes = useDescribeReads()
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })
  const { open: openDetail } = useResourceDetail()

  const [searchQuery, setSearchQuery] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>(null)
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [currentPage, setCurrentPage] = useState(1)
  const [createDialogOpen, setCreateDialogOpen] = useState(false)

  const { data: listedGatewayClasses, isLoading } = useQuery({
    queryKey: ['gateway', 'gatewayclasses'],
    queryFn: () => api.getGatewayClasses(false),
  })
  const appFilter = useAppFilter('gatewayclasses', { namespace: 'all', rows: listedGatewayClasses, listKey: ['gateway', 'gatewayclasses'] })
  const gatewayClasses = appFilter.rows
  const served = useKindServed('gatewayclasses')
  const canCreateHere = useCanCreate('resource.gatewayclass.create', { group: 'gateway.networking.k8s.io', resource: 'gatewayclasses' })
  const canCreate = canCreateHere && served

  useKubeWatchList({
    enabled: true,
    queryKey: ['gateway', 'gatewayclasses'],
    path: '/api/v1/gatewayclasses',
    query: 'watch=1',
    applyEvent: (prev, event) => applyGatewayClassWatchEvent(prev as GatewayClassInfo[] | undefined, event),
    gatherEveryMs: LIST_GATHER_MS,
    onEvent: (event) => {
      if (event?.type === 'DELETED') return
      const name = event?.object?.name || event?.object?.metadata?.name
      if (name) {
        describes.changed(['gatewayclass-describe', name])
      }
    },
  })

  const filteredGatewayClasses = useMemo(() => {
    if (!Array.isArray(gatewayClasses)) return [] as GatewayClassInfo[]
    if (!searchQuery.trim()) return gatewayClasses
    const q = searchQuery.toLowerCase()
    return gatewayClasses.filter((item) => (
      item.name.toLowerCase().includes(q)
      || String(item.controller_name || '').toLowerCase().includes(q)
      || String(item.status || '').toLowerCase().includes(q)
      || formatParametersRef(item).toLowerCase().includes(q)
    ))
  }, [gatewayClasses, searchQuery])

  const summary = useMemo(() => {
    const total = filteredGatewayClasses.length
    let accepted = 0
    let withParameters = 0
    let withAnnotations = 0

    for (const item of filteredGatewayClasses) {
      if (item.accepted) accepted += 1
      if (item.parameters_ref) withParameters += 1
      if (Object.keys(item.annotations || {}).length > 0) withAnnotations += 1
    }

    return { total, accepted, withParameters, withAnnotations }
  }, [filteredGatewayClasses])
  const cards = countsOf(gatewayClasses, summary)

  const sortedGatewayClasses = useMemo(() => {
    if (!sortKey) return filteredGatewayClasses
    const list = [...filteredGatewayClasses]

    const getValue = (item: GatewayClassInfo): string | number => {
      switch (sortKey) {
        case 'name':
          return item.name
        case 'controller':
          return item.controller_name || ''
        case 'status':
          return item.status || ''
        case 'parameters':
          return formatParametersRef(item)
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
  }, [filteredGatewayClasses, sortDir, sortKey])

  const { containerRef: tableContainerRef, bodyRef: tableBodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({
    recalculationKey: sortedGatewayClasses.length,
  })
  const totalPages = Math.max(1, Math.ceil(sortedGatewayClasses.length / rowsPerPage))

  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery, appFilter.app])

  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages)
  }, [currentPage, totalPages])

  const pagedGatewayClasses = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sortedGatewayClasses.slice(start, start + rowsPerPage)
  }, [sortedGatewayClasses, currentPage, rowsPerPage])

  // 플로팅 AI 위젯용 스냅샷 (cluster-scoped)
  const aiSnapshot = useMemo(() => {
    if (!Array.isArray(gatewayClasses)) return null
    const total = gatewayClasses.length
    const broken = brokenRows(gatewayClasses)
    return {
      source: 'base' as const,
      summary: `${broken.mark}GatewayClass: ${total}${broken.said ? ` (${broken.said})` : ''}`,
      data: {
        filters: { search: searchQuery || undefined, ...appFilter.ai.filters },
        ...appFilter.ai.data,
        stats: { total, broken: broken.counts, unknown: broken.unknown },
        ...summarizeList(pagedGatewayClasses as unknown as Record<string, unknown>[], {
          total: sortedGatewayClasses.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'controller_name', 'accepted', 'status'],
          filterProblematic: (c) => statusBroken((c as unknown as GatewayClassInfo).status),
          linkBuilder: (c) => {
            const gc = c as unknown as GatewayClassInfo
            return buildResourceLink('GatewayClass', undefined, gc.name)
          },
        }),
      },
    }
  }, [gatewayClasses, pagedGatewayClasses, sortedGatewayClasses.length, currentPage, rowsPerPage, searchQuery, appFilter.ai])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    appFilter.refresh(() => refreshList(queryClient, ['gateway', 'gatewayclasses'], () => api.getGatewayClasses(true))))

  const createGatewayClassYamlTemplate = useMemo(() => {
    return `apiVersion: gateway.networking.k8s.io/v1
kind: GatewayClass
metadata:
  name: sample-gatewayclass
spec:
  controllerName: example.com/gateway-controller
`
  }, [])

  return (
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))] gap-4">
      <PageHead
        className="items-center shrink-0"
        title={tr('gatewayClassesPage.title', 'GatewayClasses')}
        description={tr('gatewayClassesPage.subtitle', 'Inspect and manage cluster-scoped GatewayClass resources.')}
        actions={<>
          {canCreate && (
            <ActionButton
              variant="brandSolid"
              onClick={() => setCreateDialogOpen(true)}
              prefixIcon={<Plus className="w-4 h-4" />}
            >
              {tr('gatewayClassesPage.create', 'Create GatewayClass')}
            </ActionButton>
          )}
          <ActionButton
            onClick={handleRefresh}
            disabled={isRefreshing}
            title={tr('gatewayClassesPage.refreshTitle', 'Force refresh')}
            loading={isRefreshing}
            prefixIcon={<RefreshCw className="w-4 h-4" />}
          >
            {tr('gatewayClassesPage.refresh', 'Refresh')}
          </ActionButton>
        </>}
      />

      <RefreshFailure failure={refreshFailure} />

      <GatewayClassFilters
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        searchPlaceholder={tr('gatewayClassesPage.searchPlaceholder', 'Search gateway classes by name, controller, status or parameters…')}
        app={appFilter.picker}
      />

      {appFilter.notes}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 shrink-0">
        <Stat label={tr('gatewayClassesPage.stats.total', 'Total')} value={cards.total} />
        <Stat label={tr('gatewayClassesPage.stats.accepted', 'Accepted')} tone="positive" value={cards.accepted} />
        <Stat label={tr('gatewayClassesPage.stats.withParameters', 'With parameters')} value={cards.withParameters} />
        <Stat label={tr('gatewayClassesPage.stats.withAnnotations', 'With annotations')} value={cards.withAnnotations} />
      </div>

      {searchQuery && (
        <p className="text-sm text-fg-neutral-muted shrink-0">
          {tr('gatewayClassesPage.matchCount', '{{count}} gateway class{{suffix}} match.', {
            count: filteredGatewayClasses.length,
            suffix: filteredGatewayClasses.length === 1 ? '' : 'es',
          })}
        </p>
      )}

      {!appFilter.failed && (
        <GatewayClassTable
          pagedGatewayClasses={pagedGatewayClasses}
          sortedGatewayClassesLength={sortedGatewayClasses.length}
          isLoading={isLoading || appFilter.reading}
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
          title={tr('gatewayClassesPage.createTitle', 'Create GatewayClass from YAML')}
          initialYaml={createGatewayClassYamlTemplate}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => {
            queryClient.invalidateQueries({ queryKey: ['gateway', 'gatewayclasses'] })
          }}
        />
      )}
    </PageShell>
  )
}
