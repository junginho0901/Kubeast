import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type PVInfo } from '@/services/api'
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
  parseQuantityToBytes,
  claimToText,
  type SortKey,
} from './pvs/pvHelpers'
import { applyPvWatchEvent } from './pvs/pvWatchNormalize'
import { PVFilters } from './pvs/PVFilters'
import { PVTable } from './pvs/PVTable'
import { countsOf } from '@/utils/listCounts'
import { PageHead } from '@/components/ui/PageHead'
import { ActionButton } from '@/components/ui/ActionButton'
import { Stat } from '@/components/ui/Stat'

export default function PersistentVolumes() {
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

  const { data: listedPvs, isLoading } = useQuery({
    queryKey: ['storage', 'pvs'],
    queryFn: rowsFirst(() => api.getPVs()),
  })
  const appFilter = useAppFilter('persistentvolumes', { namespace: 'all', rows: listedPvs, listKey: ['storage', 'pvs'] })
  const pvs = appFilter.rows
  const canCreate = useCanCreate('resource.pv.create', { group: '', resource: 'persistentvolumes' })

  useKubeWatchList({
    enabled: true,
    queryKey: ['storage', 'pvs'],
    path: '/api/v1/pvs',
    query: 'watch=1',
    applyEvent: (prev, event) => applyPvWatchEvent(prev as PVInfo[] | undefined, event),
    gatherEveryMs: LIST_GATHER_MS,
    onEvent: (event) => {
      if (event?.type === 'DELETED') return
      const name = event?.object?.name || event?.object?.metadata?.name
      if (name) {
        describes.changed(['pv-describe', name])
      }
    },
  })

  const filteredPVs = useMemo(() => {
    if (!Array.isArray(pvs)) return [] as PVInfo[]
    if (!searchQuery.trim()) return pvs
    const q = searchQuery.toLowerCase()
    return pvs.filter((pv) => {
      return pv.name.toLowerCase().includes(q)
        || String(pv.status || '').toLowerCase().includes(q)
        || String(pv.storage_class || '').toLowerCase().includes(q)
        || String(pv.reclaim_policy || '').toLowerCase().includes(q)
        || String(pv.capacity || '').toLowerCase().includes(q)
        || String(pv.volume_mode || '').toLowerCase().includes(q)
        || String(pv.source || '').toLowerCase().includes(q)
        || String(pv.driver || '').toLowerCase().includes(q)
        || String(pv.node_affinity || '').toLowerCase().includes(q)
        || claimToText(pv.claim_ref).toLowerCase().includes(q)
        || (pv.access_modes || []).join(',').toLowerCase().includes(q)
    })
  }, [pvs, searchQuery])

  const summary = useMemo(() => {
    const total = filteredPVs.length
    let bound = 0
    let available = 0
    let released = 0
    let failed = 0

    for (const pv of filteredPVs) {
      const status = String(pv.status || '').toLowerCase()
      if (status === 'bound') bound += 1
      else if (status === 'available') available += 1
      else if (status === 'released') released += 1
      else if (status === 'failed') failed += 1
    }

    return { total, bound, available, released, failed }
  }, [filteredPVs])
  const cards = countsOf(pvs, summary)

  const sortedPVs = useMemo(() => {
    if (!sortKey) return filteredPVs
    const list = [...filteredPVs]

    const getValue = (pv: PVInfo): string | number => {
      switch (sortKey) {
        case 'name':
          return pv.name
        case 'status':
          return pv.status || ''
        case 'storageClass':
          return pv.storage_class || ''
        case 'capacity':
          return parseQuantityToBytes(pv.capacity) ?? -1
        case 'accessModes':
          return (pv.access_modes || []).join(',')
        case 'reclaimPolicy':
          return pv.reclaim_policy || ''
        case 'claim':
          return claimToText(pv.claim_ref)
        case 'volumeMode':
          return pv.volume_mode || ''
        case 'source':
          return pv.source || pv.driver || ''
        case 'reason':
          return pv.reason || ''
        case 'age':
          return parseAgeSeconds(pv.created_at)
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
  }, [filteredPVs, sortDir, sortKey])

  const { containerRef: tableContainerRef, bodyRef: tableBodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({
    recalculationKey: sortedPVs.length,
  })
  const totalPages = Math.max(1, Math.ceil(sortedPVs.length / rowsPerPage))

  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery, appFilter.app])

  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages)
  }, [currentPage, totalPages])

  const pagedPVs = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sortedPVs.slice(start, start + rowsPerPage)
  }, [sortedPVs, currentPage, rowsPerPage])

  // 플로팅 AI 위젯용 스냅샷 (cluster-scoped)
  const aiSnapshot = useMemo(() => {
    if (!Array.isArray(pvs)) return null
    const total = pvs.length
    const released = pvs.filter((p) => /released/i.test(p.status)).length
    const failed = pvs.filter((p) => /fail/i.test(p.status)).length
    const prefix = released > 0 || failed > 0 ? '⚠️ ' : ''
    return {
      source: 'base' as const,
      summary: `${prefix}PV: ${total}${released ? `, Released ${released}` : ''}${failed ? `, Failed ${failed}` : ''}`,
      data: {
        filters: { search: searchQuery || undefined, ...appFilter.ai.filters },
        ...appFilter.ai.data,
        stats: { total, released, failed },
        ...summarizeList(pagedPVs as unknown as Record<string, unknown>[], {
          total: sortedPVs.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'capacity', 'access_modes', 'reclaim_policy', 'status', 'reason', 'message', 'claim', 'storage_class'],
          filterProblematic: (p) => {
            const pv = p as unknown as PVInfo
            return /released|fail/i.test(pv.status)
          },
          linkBuilder: (p) => {
            const pv = p as unknown as PVInfo
            return buildResourceLink('PersistentVolume', undefined, pv.name)
          },
        }),
      },
    }
  }, [pvs, pagedPVs, sortedPVs.length, currentPage, rowsPerPage, searchQuery, appFilter.ai])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    appFilter.refresh(() => refreshList(queryClient, ['storage', 'pvs'], () => api.getPVs())))

  const createPvYamlTemplate = useMemo(() => {
    return `apiVersion: v1
kind: PersistentVolume
metadata:
  name: sample-pv
spec:
  capacity:
    storage: 10Gi
  accessModes:
    - ReadWriteOnce
  persistentVolumeReclaimPolicy: Retain
  storageClassName: manual
  hostPath:
    path: /tmp/sample-pv
`
  }, [])

  return (
    <div className="flex flex-col h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))] gap-4">
      <PageHead className="items-center shrink-0"
        title={tr('pvs.title', 'PersistentVolumes')}
        description={tr('pvs.subtitle', 'Inspect and manage persistent volumes across the cluster.')}
        actions={<>
          {canCreate && (
            <ActionButton variant="brandSolid"
              onClick={() => setCreateDialogOpen(true)}>
              <Plus className="w-4 h-4" />
              {tr('pvs.create', 'Create PV')}
            </ActionButton>
          )}
          <ActionButton
            onClick={handleRefresh}
            disabled={isRefreshing}
            loading={isRefreshing}
            title={tr('pvs.refreshTitle', 'Force refresh')}>
            <RefreshCw className="w-4 h-4" />
            {tr('pvs.refresh', 'Refresh')}
          </ActionButton>
        </>}
      />

      <RefreshFailure failure={refreshFailure} />

      <PVFilters
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        searchPlaceholder={tr('pvs.searchPlaceholder', 'Search PVs by name, status, StorageClass, reclaim policy, capacity, volume mode, source, driver, node affinity, claim or access mode…')}
        app={appFilter.picker}
      />

      {appFilter.notes}

      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 shrink-0">
        <Stat className="whitespace-nowrap" label={tr('pvs.stats.total', 'Total')} value={cards.total} />
        <Stat className="whitespace-nowrap" tone="positive" label={tr('pvs.stats.bound', 'Bound')} value={cards.bound} />
        <Stat className="whitespace-nowrap" label={tr('pvs.stats.available', 'Available')} value={cards.available} />
        <Stat className="whitespace-nowrap" tone="warning" label={tr('pvs.stats.released', 'Released')} value={cards.released} />
        <Stat className="whitespace-nowrap" tone="critical" label={tr('pvs.stats.failed', 'Failed')} value={cards.failed} />
      </div>

      {searchQuery && (
        <p className="text-sm text-fg-neutral-muted shrink-0">
          {tr('pvs.matchCount', '{{count}} pv{{suffix}} match.', {
            count: filteredPVs.length,
            suffix: filteredPVs.length === 1 ? '' : 's',
          })}
        </p>
      )}

      {!appFilter.failed && (
        <PVTable
          pagedPVs={pagedPVs}
          sortedPVsLength={sortedPVs.length}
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
          title={tr('pvs.createTitle', 'Create PersistentVolume from YAML')}
          initialYaml={createPvYamlTemplate}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => {
            queryClient.invalidateQueries({ queryKey: ['storage', 'pvs'] })
          }}
        />
      )}
    </div>
  )
}
