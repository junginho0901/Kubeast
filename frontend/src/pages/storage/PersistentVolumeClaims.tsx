import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type PVCInfo } from '@/services/api'
import { LIST_GATHER_MS, useKubeWatchList } from '@/services/useKubeWatchList'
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
  parseQuantityToBytes,
  type SortKey,
} from './pvcs/pvcHelpers'
import { applyPvcWatchEvent } from './pvcs/pvcWatchNormalize'
import { PVCFilters } from './pvcs/PVCFilters'
import { PVCTable } from './pvcs/PVCTable'
import { namespaceSelect, useNamespaceParam } from '@/hooks/useNamespaceParam'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { useAppFilter } from '@/hooks/useAppFilter'
import { RefreshFailure } from '@/components/RefreshFailure'
import { countsOf } from '@/utils/listCounts'
import { PageHead } from '@/components/ui/PageHead'
import { ActionButton } from '@/components/ui/ActionButton'
import { Stat } from '@/components/ui/Stat'

export default function PersistentVolumeClaims() {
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

  const { data: listedPvcs, isLoading } = useQuery({
    select: namespaceSelect(selectedNamespaces),
    queryKey: ['storage', 'pvcs', selectedNamespace],
    queryFn: rowsFirst(() => api.getPVCs(selectedNamespace === 'all' ? undefined : selectedNamespace, false)),
  })
  const appFilter = useAppFilter('persistentvolumeclaims', { namespace: selectedNamespace, rows: listedPvcs, listKey: ['storage', 'pvcs', selectedNamespace] })
  const pvcs = appFilter.rows
  const { has } = usePermission()
  const writesRefused = useWritesRefusedIn()
  const canCreate = has('resource.pvc.create') && !writesRefused(selectedNamespace)

  useKubeWatchList({
    enabled: true,
    queryKey: ['storage', 'pvcs', selectedNamespace],
    path: selectedNamespace === 'all'
      ? '/api/v1/pvcs'
      : `/api/v1/namespaces/${selectedNamespace}/pvcs`,
    query: 'watch=1',
    applyEvent: (prev, event) => applyPvcWatchEvent(prev as PVCInfo[] | undefined, event),
    gatherEveryMs: LIST_GATHER_MS,
  })

  const filteredPVCs = useMemo(() => {
    if (!Array.isArray(pvcs)) return [] as PVCInfo[]
    if (!searchQuery.trim()) return pvcs
    const q = searchQuery.toLowerCase()
    return pvcs.filter((pvc) => {
      return pvc.name.toLowerCase().includes(q)
        || pvc.namespace.toLowerCase().includes(q)
        || String(pvc.status || '').toLowerCase().includes(q)
        || String(pvc.storage_class || '').toLowerCase().includes(q)
        || String(pvc.volume_name || '').toLowerCase().includes(q)
        || String(pvc.requested || '').toLowerCase().includes(q)
        || String(pvc.capacity || '').toLowerCase().includes(q)
        || (pvc.access_modes || []).join(',').toLowerCase().includes(q)
    })
  }, [pvcs, searchQuery])

  const summary = useMemo(() => {
    const total = filteredPVCs.length
    let bound = 0
    let pending = 0
    let lost = 0

    for (const pvc of filteredPVCs) {
      const status = String(pvc.status || '').toLowerCase()
      if (status === 'bound') bound += 1
      else if (status === 'pending') pending += 1
      else if (status === 'lost') lost += 1
    }

    return { total, bound, pending, lost }
  }, [filteredPVCs])
  const cards = countsOf(pvcs, summary)

  const sortedPVCs = useMemo(() => {
    if (!sortKey) return filteredPVCs
    const list = [...filteredPVCs]

    const getValue = (pvc: PVCInfo): string | number => {
      switch (sortKey) {
        case 'namespace':
          return pvc.namespace
        case 'name':
          return pvc.name
        case 'status':
          return pvc.status || ''
        case 'storageClass':
          return pvc.storage_class || ''
        case 'volume':
          return pvc.volume_name || ''
        case 'requested':
          return parseQuantityToBytes(pvc.requested) ?? -1
        case 'capacity':
          return parseQuantityToBytes(pvc.capacity) ?? -1
        case 'accessModes':
          return (pvc.access_modes || []).join(',')
        case 'age':
          return parseAgeSeconds(pvc.created_at)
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
  }, [filteredPVCs, sortDir, sortKey])

  const { containerRef: tableContainerRef, bodyRef: tableBodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({
    recalculationKey: sortedPVCs.length,
  })
  const totalPages = Math.max(1, Math.ceil(sortedPVCs.length / rowsPerPage))

  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery, selectedNamespace, selectedNamespaces, appFilter.app])

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages)
    }
  }, [currentPage, totalPages])

  const pagedPVCs = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sortedPVCs.slice(start, start + rowsPerPage)
  }, [sortedPVCs, currentPage, rowsPerPage])

  // 플로팅 AI 위젯용 스냅샷
  const aiSnapshot = useMemo(() => {
    if (!Array.isArray(pvcs)) return null
    const nsLabel = selectedNamespaces.length > 1 ? selectedNamespaces.join(', ') : selectedNamespace === 'all' ? 'all namespaces' : selectedNamespace
    const total = pvcs.length
    const pending = pvcs.filter((p) => /pending/i.test(p.status)).length
    const lost = pvcs.filter((p) => /lost/i.test(p.status)).length
    const prefix = pending > 0 || lost > 0 ? '⚠️ ' : ''
    return {
      source: 'base' as const,
      summary: `${prefix}${nsLabel} PVC: ${total}${pending ? `, Pending ${pending}` : ''}${lost ? `, Lost ${lost}` : ''}`,
      data: {
        filters: { namespace: selectedNamespaces.length > 1 ? selectedNamespaces.join(',') : selectedNamespace, search: searchQuery || undefined, ...appFilter.ai.filters },
        ...appFilter.ai.data,
        stats: { total, pending, lost },
        ...summarizeList(pagedPVCs as unknown as Record<string, unknown>[], {
          total: sortedPVCs.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'namespace', 'status', 'volume', 'capacity', 'access_modes', 'storage_class'],
          filterProblematic: (p) => {
            const pvc = p as unknown as PVCInfo
            return /pending|lost/i.test(pvc.status)
          },
          linkBuilder: (p) => {
            const pvc = p as unknown as PVCInfo
            return buildResourceLink('PersistentVolumeClaim', pvc.namespace, pvc.name)
          },
        }),
      },
    }
  }, [pvcs, pagedPVCs, sortedPVCs.length, currentPage, rowsPerPage, selectedNamespace, selectedNamespaces, searchQuery, appFilter.ai])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    appFilter.refresh(() => refreshList(queryClient, ['storage', 'pvcs', selectedNamespace], () => api.getPVCs(selectedNamespace === 'all' ? undefined : selectedNamespace, true))))

  const createPvcYamlTemplate = useMemo(() => {
    const ns = selectedNamespace !== 'all' ? selectedNamespace : 'default'
    return `apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: sample-pvc
  namespace: ${ns}
spec:
  accessModes:
    - ReadWriteOnce
  resources:
    requests:
      storage: 5Gi
`
  }, [selectedNamespace])

  const showNamespaceColumn = selectedNamespace === 'all'

  return (
    <div className="flex flex-col h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))] gap-4">
      <PageHead className="items-center shrink-0"
        title={tr('pvcs.title', 'PersistentVolumeClaims')}
        description={tr('pvcs.subtitle', 'Inspect and manage PVCs across namespaces.')}
        actions={<>
          {canCreate && (
            <ActionButton variant="brandSolid"
              onClick={() => setCreateDialogOpen(true)}>
              <Plus className="w-4 h-4" />
              {tr('pvcs.create', 'Create PVC')}
            </ActionButton>
          )}
          <ActionButton
            onClick={handleRefresh}
            disabled={isRefreshing}
            loading={isRefreshing}
            title={tr('pvcs.refreshTitle', 'Force refresh')}>
            <RefreshCw className="w-4 h-4" />
            {tr('pvcs.refresh', 'Refresh')}
          </ActionButton>
        </>}
      />

      <RefreshFailure failure={refreshFailure} />

      <PVCFilters
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        selectedNamespace={selectedNamespace}
        setSelectedNamespace={setSelectedNamespace}
        selectedNamespaces={selectedNamespaces}
        namespaces={namespaces}
        searchPlaceholder={tr('pvcs.searchPlaceholder', 'Search PVCs by name, namespace, status, StorageClass, volume, size or access mode…')}
        allNamespacesLabel={tr('pvcs.allNamespaces', 'All namespaces')}
        app={appFilter.picker}
      />

      {appFilter.notes}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 shrink-0">
        <Stat className="whitespace-nowrap" label={tr('pvcs.stats.total', 'Total')} value={cards.total} />
        <Stat className="whitespace-nowrap" tone="positive" label={tr('pvcs.stats.bound', 'Bound')} value={cards.bound} />
        <Stat className="whitespace-nowrap" tone="warning" label={tr('pvcs.stats.pending', 'Pending')} value={cards.pending} />
        <Stat className="whitespace-nowrap" tone="critical" label={tr('pvcs.stats.lost', 'Lost')} value={cards.lost} />
      </div>

      {searchQuery && (
        <p className="text-sm text-fg-neutral-muted shrink-0">
          {tr('pvcs.matchCount', '{{count}} pvc{{suffix}} match.', {
            count: filteredPVCs.length,
            suffix: filteredPVCs.length === 1 ? '' : 's',
          })}
        </p>
      )}

      {!appFilter.failed && (
        <PVCTable
          pagedPVCs={pagedPVCs}
          sortedPVCsLength={sortedPVCs.length}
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
          title={tr('pvcs.createTitle', 'Create PersistentVolumeClaim from YAML')}
          initialYaml={createPvcYamlTemplate}
          namespace={selectedNamespace !== 'all' ? selectedNamespace : undefined}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => {
            queryClient.invalidateQueries({ queryKey: ['storage', 'pvcs'] })
          }}
        />
      )}
    </div>
  )
}
