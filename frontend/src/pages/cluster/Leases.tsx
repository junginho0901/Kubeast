import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type LeaseInfo } from '@/services/api'
import { useKubeWatchList } from '@/services/useKubeWatchList'
import { rowsFirst } from '@/services/firstRows'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import ResourceYamlCreateDialog from '@/components/ResourceYamlCreateDialog'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { useAIContext } from '@/hooks/useAIContext'
import { usePermission } from '@/hooks/usePermission'
import { useWritesRefusedIn } from '@/hooks/useCanCreate'
import { summarizeList } from '@/utils/aiContext/summarizeList'
import { buildResourceLink } from '@/utils/resourceLink'
import { Plus, RefreshCw } from '@/components/ui/icons'
import {
  parseAgeSeconds,
  leaseToRawJson,
  type SortKey,
} from './leases/leaseHelpers'
import { applyLeaseWatchEvent } from './leases/leaseWatchNormalize'
import { LeaseFilters } from './leases/LeaseFilters'
import { LeaseTable } from './leases/LeaseTable'
import { namespaceSelect, useNamespaceParam } from '@/hooks/useNamespaceParam'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { useAppFilter } from '@/hooks/useAppFilter'
import { RefreshFailure } from '@/components/RefreshFailure'
import { countsOf } from '@/utils/listCounts'
import { ActionButton } from '@/components/ui/ActionButton'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import { Stat } from '@/components/ui/Stat'

export default function Leases() {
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

  const { data: listedLeases, isLoading } = useQuery({
    select: namespaceSelect(selectedNamespaces),
    queryKey: ['cluster', 'leases', selectedNamespace],
    queryFn: rowsFirst(() => (
      selectedNamespace === 'all'
        ? api.getAllLeases(false)
        : api.getLeases(selectedNamespace, false)
    )),
  })
  const appFilter = useAppFilter('leases', { namespace: selectedNamespace, rows: listedLeases, listKey: ['cluster', 'leases', selectedNamespace] })
  const leases = appFilter.rows
  const { has } = usePermission()
  const writesRefused = useWritesRefusedIn()
  const canCreate = has('resource.lease.create') && !writesRefused(selectedNamespace)

  useKubeWatchList({
    enabled: true,
    queryKey: ['cluster', 'leases', selectedNamespace],
    path: selectedNamespace === 'all'
      ? '/apis/coordination.k8s.io/v1/leases'
      : `/apis/coordination.k8s.io/v1/namespaces/${selectedNamespace}/leases`,
    query: 'watch=1',
    applyEvent: (prev, event) => applyLeaseWatchEvent(prev as LeaseInfo[] | undefined, event),
    gatherEveryMs: 1000,
  })

  const filteredLeases = useMemo(() => {
    if (!Array.isArray(leases)) return [] as LeaseInfo[]
    if (!searchQuery.trim()) return leases
    const q = searchQuery.toLowerCase()
    return leases.filter((l) =>
      l.name.toLowerCase().includes(q) ||
      l.namespace.toLowerCase().includes(q) ||
      (l.holder_identity || '').toLowerCase().includes(q),
    )
  }, [leases, searchQuery])

  const summary = useMemo(() => {
    const total = filteredLeases.length
    let withHolder = 0
    for (const l of filteredLeases) {
      if (l.holder_identity) withHolder += 1
    }
    return { total, withHolder, withoutHolder: total - withHolder }
  }, [filteredLeases])
  const cards = countsOf(leases, summary)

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

  const sortedLeases = useMemo(() => {
    if (!sortKey) return filteredLeases
    const list = [...filteredLeases]

    const getValue = (l: LeaseInfo): string | number => {
      switch (sortKey) {
        case 'name': return l.name
        case 'namespace': return l.namespace
        case 'holder': return l.holder_identity || ''
        case 'duration': return l.lease_duration_seconds ?? 0
        case 'age': return parseAgeSeconds(l.created_at)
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
  }, [filteredLeases, sortDir, sortKey])

  const { containerRef: tableContainerRef, bodyRef: tableBodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({
    recalculationKey: sortedLeases.length,
  })
  const totalPages = Math.max(1, Math.ceil(sortedLeases.length / rowsPerPage))

  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery, selectedNamespace, selectedNamespaces, appFilter.app])

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages)
    }
  }, [currentPage, totalPages])

  const pagedLeases = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sortedLeases.slice(start, start + rowsPerPage)
  }, [sortedLeases, currentPage, rowsPerPage])

  // 플로팅 AI 위젯용 스냅샷
  const aiSnapshot = useMemo(() => {
    if (!Array.isArray(leases)) return null
    const nsLabel = selectedNamespaces.length > 1 ? selectedNamespaces.join(', ') : selectedNamespace === 'all' ? 'all namespaces' : selectedNamespace
    const total = leases.length
    return {
      source: 'base' as const,
      summary: `${nsLabel} Lease: ${total}`,
      data: {
        filters: { namespace: selectedNamespaces.length > 1 ? selectedNamespaces.join(',') : selectedNamespace, search: searchQuery || undefined, ...appFilter.ai.filters },
        ...appFilter.ai.data,
        stats: { total },
        ...summarizeList(pagedLeases as unknown as Record<string, unknown>[], {
          total: sortedLeases.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'namespace'],
          linkBuilder: (l) => {
            const li = l as unknown as LeaseInfo
            return buildResourceLink('Lease', li.namespace, li.name)
          },
        }),
      },
    }
  }, [leases, pagedLeases, sortedLeases.length, currentPage, rowsPerPage, selectedNamespace, selectedNamespaces, searchQuery, appFilter.ai])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    appFilter.refresh(() => refreshList(queryClient, ['cluster', 'leases', selectedNamespace], () => selectedNamespace === 'all'
      ? api.getAllLeases(true)
      : api.getLeases(selectedNamespace, true))))

  const createLeaseYamlTemplate = useMemo(() => {
    const ns = selectedNamespace !== 'all' ? selectedNamespace : 'default'
    return `apiVersion: coordination.k8s.io/v1
kind: Lease
metadata:
  name: sample-lease
  namespace: ${ns}
spec:
  holderIdentity: "sample-holder"
  leaseDurationSeconds: 40
`
  }, [selectedNamespace])

  const showNamespaceColumn = selectedNamespace === 'all'

  return (
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))]">
      <PageHead
        className="items-center shrink-0"
        title={tr('leases.title', 'Leases')}
        description={tr('leases.subtitle', 'Manage coordination leases across namespaces.')}
        actions={<>
          {canCreate && (
            <ActionButton
              variant="brandSolid"
              onClick={() => setCreateDialogOpen(true)}
              title={tr('common.controllerManaged', 'Kubernetes usually creates this object itself.')}
              prefixIcon={<Plus className="w-4 h-4" />}
            >
              {tr('leases.create', 'Create Lease')}
            </ActionButton>
          )}
          <ActionButton
            onClick={handleRefresh}
            title={tr('leases.refreshTitle', 'Force refresh')}
            loading={isRefreshing}
            prefixIcon={<RefreshCw className="w-4 h-4" />}
          >
            {tr('leases.refresh', 'Refresh')}
          </ActionButton>
        </>}
      />

      <RefreshFailure failure={refreshFailure} />

      <LeaseFilters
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
        <Stat label={tr('leases.stats.total', 'Total')} value={cards.total} />
        <Stat label={tr('leases.stats.withHolder', 'With holder')} value={cards.withHolder} />
        <Stat label={tr('leases.stats.withoutHolder', 'Without holder')} value={cards.withoutHolder} />
      </div>

      {searchQuery && (
        <p className="text-sm text-fg-neutral-muted shrink-0">
          {tr('leases.matchCount', '{{count}} lease{{suffix}} match.', {
            count: filteredLeases.length,
            suffix: filteredLeases.length === 1 ? '' : 's',
          })}
        </p>
      )}

      {!appFilter.failed && (
        <LeaseTable
          pagedLeases={pagedLeases}
          sortedLeasesLength={sortedLeases.length}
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
          onOpenDetail={(l) => openDetail({
            kind: 'Lease',
            name: l.name,
            namespace: l.namespace,
            rawJson: leaseToRawJson(l),
          })}
          containerRef={tableContainerRef}
          bodyRef={tableBodyRef}
          theadRef={theadRef}
          firstRowRef={firstRowRef}
        />
      )}

      {createDialogOpen && (
        <ResourceYamlCreateDialog
          title={tr('leases.createTitle', 'Create Lease from YAML')}
          initialYaml={createLeaseYamlTemplate}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => {
            queryClient.invalidateQueries({ queryKey: ['cluster', 'leases'] })
          }}
        />
      )}
    </PageShell>
  )
}
