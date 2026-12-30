import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type IngressClassInfo } from '@/services/api'
import { useDescribeReads } from '@/services/pacedReads'
import { LIST_GATHER_MS, useKubeWatchList } from '@/services/useKubeWatchList'
import { rowsFirst } from '@/services/firstRows'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import ResourceYamlCreateDialog from '@/components/ResourceYamlCreateDialog'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { useAIContext } from '@/hooks/useAIContext'
import { useCanCreate } from '@/hooks/useCanCreate'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { useAppFilter } from '@/hooks/useAppFilter'
import { RefreshFailure } from '@/components/RefreshFailure'
import { summarizeList } from '@/utils/aiContext/summarizeList'
import { buildResourceLink } from '@/utils/resourceLink'
import { Plus, RefreshCw } from '@/components/ui/icons'
import {
  parseAgeSeconds,
  formatParameters,
  type SortKey,
} from './ingressclasses/ingressClassHelpers'
import { applyIngressClassWatchEvent } from './ingressclasses/ingressClassWatchNormalize'
import { IngressClassFilters } from './ingressclasses/IngressClassFilters'
import { IngressClassTable } from './ingressclasses/IngressClassTable'
import { countsOf } from '@/utils/listCounts'
import { ActionButton } from '@/components/ui/ActionButton'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import { Stat } from '@/components/ui/Stat'

export default function IngressClasses() {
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

  const { data: listedIngressClasses, isLoading } = useQuery({
    queryKey: ['network', 'ingressclasses'],
    queryFn: rowsFirst(() => api.getIngressClasses(false)),
  })
  const appFilter = useAppFilter('ingressclasses', { namespace: 'all', rows: listedIngressClasses, listKey: ['network', 'ingressclasses'] })
  const ingressClasses = appFilter.rows
  const canCreate = useCanCreate('resource.ingressclass.create', { group: 'networking.k8s.io', resource: 'ingressclasses' })

  useKubeWatchList({
    enabled: true,
    queryKey: ['network', 'ingressclasses'],
    path: '/api/v1/ingressclasses',
    query: 'watch=1',
    applyEvent: (prev, event) => applyIngressClassWatchEvent(prev as IngressClassInfo[] | undefined, event),
    gatherEveryMs: LIST_GATHER_MS,
    onEvent: (event) => {
      if (event?.type === 'DELETED') return
      const name = event?.object?.name || event?.object?.metadata?.name
      if (name) {
        describes.changed(['ingressclass-describe', name])
      }
    },
  })

  const filteredIngressClasses = useMemo(() => {
    if (!Array.isArray(ingressClasses)) return [] as IngressClassInfo[]
    if (!searchQuery.trim()) return ingressClasses
    const q = searchQuery.toLowerCase()
    return ingressClasses.filter((item) => (
      item.name.toLowerCase().includes(q)
      || String(item.controller || '').toLowerCase().includes(q)
      || formatParameters(item).toLowerCase().includes(q)
    ))
  }, [ingressClasses, searchQuery])

  const summary = useMemo(() => {
    const total = filteredIngressClasses.length
    let defaults = 0
    let withParameters = 0
    let withAnnotations = 0

    for (const item of filteredIngressClasses) {
      if (item.is_default) defaults += 1
      if (item.parameters) withParameters += 1
      if (Object.keys(item.annotations || {}).length > 0) withAnnotations += 1
    }

    return { total, defaults, withParameters, withAnnotations }
  }, [filteredIngressClasses])
  const cards = countsOf(ingressClasses, summary)

  const sortedIngressClasses = useMemo(() => {
    if (!sortKey) return filteredIngressClasses
    const list = [...filteredIngressClasses]

    const getValue = (item: IngressClassInfo): string | number => {
      switch (sortKey) {
        case 'name':
          return item.name
        case 'controller':
          return item.controller || ''
        case 'default':
          return item.is_default ? 1 : 0
        case 'parameters':
          return formatParameters(item)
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
  }, [filteredIngressClasses, sortDir, sortKey])

  const { containerRef: tableContainerRef, bodyRef: tableBodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({
    recalculationKey: sortedIngressClasses.length,
  })
  const totalPages = Math.max(1, Math.ceil(sortedIngressClasses.length / rowsPerPage))

  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery, appFilter.app])

  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages)
  }, [currentPage, totalPages])

  const pagedIngressClasses = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sortedIngressClasses.slice(start, start + rowsPerPage)
  }, [sortedIngressClasses, currentPage, rowsPerPage])

  // 플로팅 AI 위젯용 스냅샷 (cluster-scoped)
  const aiSnapshot = useMemo(() => {
    if (!Array.isArray(ingressClasses)) return null
    const total = ingressClasses.length
    const defaults = ingressClasses.filter((c) => c.is_default).length
    return {
      source: 'base' as const,
      summary: `IngressClass: ${total} (default: ${defaults})`,
      data: {
        filters: { search: searchQuery || undefined, ...appFilter.ai.filters },
        ...appFilter.ai.data,
        stats: { total, defaults },
        ...summarizeList(pagedIngressClasses as unknown as Record<string, unknown>[], {
          total: sortedIngressClasses.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'controller', 'is_default'],
          linkBuilder: (c) => {
            const ic = c as unknown as IngressClassInfo
            return buildResourceLink('IngressClass', undefined, ic.name)
          },
        }),
      },
    }
  }, [ingressClasses, pagedIngressClasses, sortedIngressClasses.length, currentPage, rowsPerPage, searchQuery, appFilter.ai])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    appFilter.refresh(() => refreshList(queryClient, ['network', 'ingressclasses'], () => api.getIngressClasses(true))))

  const createIngressClassYamlTemplate = useMemo(() => {
    return `apiVersion: networking.k8s.io/v1
kind: IngressClass
metadata:
  name: sample-ingressclass
spec:
  controller: k8s.io/ingress-nginx
`
  }, [])

  return (
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))] gap-4">
      <PageHead
        className="items-center shrink-0"
        title={tr('ingressClassesPage.title', 'IngressClasses')}
        description={tr('ingressClassesPage.subtitle', 'Inspect and manage cluster-scoped IngressClass resources.')}
        actions={<>
          {canCreate && (
            <ActionButton
              variant="brandSolid"
              onClick={() => setCreateDialogOpen(true)}
              prefixIcon={<Plus className="w-4 h-4" />}
            >
              {tr('ingressClassesPage.create', 'Create IngressClass')}
            </ActionButton>
          )}
          <ActionButton
            onClick={handleRefresh}
            disabled={isRefreshing}
            title={tr('ingressClassesPage.refreshTitle', 'Force refresh')}
            loading={isRefreshing}
            prefixIcon={<RefreshCw className="w-4 h-4" />}
          >
            {tr('ingressClassesPage.refresh', 'Refresh')}
          </ActionButton>
        </>}
      />

      <RefreshFailure failure={refreshFailure} />

      <IngressClassFilters
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        searchPlaceholder={tr('ingressClassesPage.searchPlaceholder', 'Search ingress classes by name, controller or parameters…')}
        app={appFilter.picker}
      />

      {appFilter.notes}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 shrink-0">
        <Stat label={tr('ingressClassesPage.stats.total', 'Total')} value={cards.total} />
        <Stat label={tr('ingressClassesPage.stats.default', 'Default')} value={cards.defaults} />
        <Stat label={tr('ingressClassesPage.stats.withParameters', 'With parameters')} value={cards.withParameters} />
        <Stat label={tr('ingressClassesPage.stats.withAnnotations', 'With annotations')} value={cards.withAnnotations} />
      </div>

      {searchQuery && (
        <p className="text-sm text-fg-neutral-muted shrink-0">
          {tr('ingressClassesPage.matchCount', '{{count}} ingress class{{suffix}} match.', {
            count: filteredIngressClasses.length,
            suffix: filteredIngressClasses.length === 1 ? '' : 'es',
          })}
        </p>
      )}

      {!appFilter.failed && (
        <IngressClassTable
          pagedIngressClasses={pagedIngressClasses}
          sortedIngressClassesLength={sortedIngressClasses.length}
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
          title={tr('ingressClassesPage.createTitle', 'Create IngressClass from YAML')}
          initialYaml={createIngressClassYamlTemplate}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => {
            queryClient.invalidateQueries({ queryKey: ['network', 'ingressclasses'] })
          }}
        />
      )}
    </PageShell>
  )
}
