import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type StorageClassInfo } from '@/services/api'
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
  markEffectiveDefault,
  parseAgeSeconds,
  type SortKey,
} from './storageclasses/storageClassHelpers'
import { applyStorageClassWatchEvent } from './storageclasses/storageClassWatchNormalize'
import { StorageClassFilters } from './storageclasses/StorageClassFilters'
import { StorageClassTable } from './storageclasses/StorageClassTable'
import { countsOf } from '@/utils/listCounts'
import { PageHead } from '@/components/ui/PageHead'
import { ActionButton } from '@/components/ui/ActionButton'
import { Stat } from '@/components/ui/Stat'

export default function StorageClasses() {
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

  const { data: listed, isLoading } = useQuery({
    queryKey: ['storage', 'storageclasses'],
    queryFn: rowsFirst(() => api.getStorageClasses(false)),
  })
  const marked = useMemo(() => markEffectiveDefault(listed), [listed])
  const appFilter = useAppFilter('storageclasses', { namespace: 'all', rows: marked, listKey: ['storage', 'storageclasses'] })
  const storageClasses = appFilter.rows
  const canCreate = useCanCreate('resource.storageclass.create', { group: 'storage.k8s.io', resource: 'storageclasses' })

  useKubeWatchList({
    enabled: true,
    queryKey: ['storage', 'storageclasses'],
    path: '/api/v1/storageclasses',
    query: 'watch=1',
    applyEvent: (prev, event) => applyStorageClassWatchEvent(prev as StorageClassInfo[] | undefined, event),
    gatherEveryMs: LIST_GATHER_MS,
    onEvent: (event) => {
      if (event?.type === 'DELETED') return
      const name = event?.object?.name || event?.object?.metadata?.name
      if (name) {
        describes.changed(['storageclass-describe', name])
      }
    },
  })

  const filteredStorageClasses = useMemo(() => {
    if (!Array.isArray(storageClasses)) return [] as StorageClassInfo[]
    if (!searchQuery.trim()) return storageClasses
    const q = searchQuery.toLowerCase()

    return storageClasses.filter((sc) => {
      return sc.name.toLowerCase().includes(q)
        || String(sc.provisioner || '').toLowerCase().includes(q)
        || String(sc.reclaim_policy || '').toLowerCase().includes(q)
        || String(sc.volume_binding_mode || '').toLowerCase().includes(q)
        || Object.entries(sc.parameters || {}).map(([k, v]) => `${k}=${v}`).join(',').toLowerCase().includes(q)
        || (sc.mount_options || []).join(',').toLowerCase().includes(q)
    })
  }, [storageClasses, searchQuery])

  const summary = useMemo(() => {
    const total = filteredStorageClasses.length
    let defaults = 0
    let expandable = 0
    let waitForFirstConsumer = 0

    for (const sc of filteredStorageClasses) {
      if (sc.is_default) defaults += 1
      if (sc.allow_volume_expansion) expandable += 1
      if (String(sc.volume_binding_mode || '').toLowerCase() === 'waitforfirstconsumer') {
        waitForFirstConsumer += 1
      }
    }

    return { total, defaults, expandable, waitForFirstConsumer }
  }, [filteredStorageClasses])
  const cards = countsOf(storageClasses, summary)

  const sortedStorageClasses = useMemo(() => {
    if (!sortKey) return filteredStorageClasses
    const list = [...filteredStorageClasses]

    const getValue = (sc: StorageClassInfo): string | number => {
      switch (sortKey) {
        case 'name':
          return sc.name
        case 'provisioner':
          return sc.provisioner || ''
        case 'default':
          return sc.is_default ? 1 : 0
        case 'reclaimPolicy':
          return sc.reclaim_policy || ''
        case 'bindingMode':
          return sc.volume_binding_mode || ''
        case 'allowExpansion':
          return sc.allow_volume_expansion ? 1 : 0
        case 'age':
          return parseAgeSeconds(sc.created_at)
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
  }, [filteredStorageClasses, sortDir, sortKey])

  const { containerRef: tableContainerRef, bodyRef: tableBodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({
    recalculationKey: sortedStorageClasses.length,
  })
  const totalPages = Math.max(1, Math.ceil(sortedStorageClasses.length / rowsPerPage))

  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery, appFilter.app])

  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages)
  }, [currentPage, totalPages])

  const pagedStorageClasses = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sortedStorageClasses.slice(start, start + rowsPerPage)
  }, [sortedStorageClasses, currentPage, rowsPerPage])

  // 플로팅 AI 위젯용 스냅샷 (cluster-scoped)
  const aiSnapshot = useMemo(() => {
    if (!Array.isArray(storageClasses)) return null
    const total = storageClasses.length
    return {
      source: 'base' as const,
      summary: `StorageClass: ${total}`,
      data: {
        filters: { search: searchQuery || undefined, ...appFilter.ai.filters },
        ...appFilter.ai.data,
        stats: { total },
        ...summarizeList(pagedStorageClasses as unknown as Record<string, unknown>[], {
          total: sortedStorageClasses.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'provisioner', 'reclaim_policy', 'volume_binding_mode', 'allow_volume_expansion'],
          linkBuilder: (s) => {
            const sc = s as unknown as StorageClassInfo
            return buildResourceLink('StorageClass', undefined, sc.name)
          },
        }),
      },
    }
  }, [storageClasses, pagedStorageClasses, sortedStorageClasses.length, currentPage, rowsPerPage, searchQuery, appFilter.ai])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    appFilter.refresh(() => refreshList(queryClient, ['storage', 'storageclasses'], () => api.getStorageClasses(true))))

  const createStorageClassYamlTemplate = useMemo(() => {
    return `apiVersion: storage.k8s.io/v1
kind: StorageClass
metadata:
  name: sample-storageclass
provisioner: kubernetes.io/no-provisioner
reclaimPolicy: Delete
volumeBindingMode: WaitForFirstConsumer
allowVolumeExpansion: true
`
  }, [])

  return (
    <div className="flex flex-col h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))] gap-4">
      <PageHead className="items-center shrink-0"
        title={tr('storageclasses.title', 'StorageClasses')}
        description={tr('storageclasses.subtitle', 'Inspect and manage StorageClasses across the cluster.')}
        actions={<>
          {canCreate && (
            <ActionButton variant="brandSolid"
              onClick={() => setCreateDialogOpen(true)}>
              <Plus className="w-4 h-4" />
              {tr('storageclasses.create', 'Create StorageClass')}
            </ActionButton>
          )}
          <ActionButton
            onClick={handleRefresh}
            disabled={isRefreshing}
            loading={isRefreshing}
            title={tr('storageclasses.refreshTitle', 'Force refresh')}>
            <RefreshCw className="w-4 h-4" />
            {tr('storageclasses.refresh', 'Refresh')}
          </ActionButton>
        </>}
      />

      <RefreshFailure failure={refreshFailure} />

      <StorageClassFilters
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        searchPlaceholder={tr('storageclasses.searchPlaceholder', 'Search StorageClasses by name, provisioner, reclaim policy, binding mode, parameter or mount option…')}
        app={appFilter.picker}
      />

      {appFilter.notes}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 shrink-0">
        <Stat className="whitespace-nowrap" label={tr('storageclasses.stats.total', 'Total')} value={cards.total} />
        <Stat className="whitespace-nowrap" label={tr('storageclasses.stats.default', 'Default')} value={cards.defaults} />
        <Stat className="whitespace-nowrap" label={tr('storageclasses.stats.expandable', 'Expandable')} value={cards.expandable} />
        {/* the longest label of the four: it takes a second line on a narrow screen instead of running past its card */}
        <Stat className="break-words" label={tr('storageclasses.stats.waitForFirstConsumer', 'Binding mode: WaitForFirstConsumer')} value={cards.waitForFirstConsumer} />
      </div>

      {searchQuery && (
        <p className="text-sm text-fg-neutral-muted shrink-0">
          {tr('storageclasses.matchCount', '{{count}} storage class{{suffix}} match.', {
            count: filteredStorageClasses.length,
            suffix: filteredStorageClasses.length === 1 ? '' : 'es',
          })}
        </p>
      )}

      {!appFilter.failed && (
        <StorageClassTable
          pagedStorageClasses={pagedStorageClasses}
          sortedStorageClassesLength={sortedStorageClasses.length}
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
          title={tr('storageclasses.createTitle', 'Create StorageClass from YAML')}
          initialYaml={createStorageClassYamlTemplate}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => {
            queryClient.invalidateQueries({ queryKey: ['storage', 'storageclasses'] })
          }}
        />
      )}
    </div>
  )
}
