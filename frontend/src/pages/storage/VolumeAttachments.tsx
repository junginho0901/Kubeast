import { useEffect, useMemo, useState, useCallback } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, isForbiddenError, type VolumeAttachmentInfo } from '@/services/api'
import { useDescribeReads } from '@/services/pacedReads'
import { LIST_GATHER_MS, useKubeWatchList } from '@/services/useKubeWatchList'
import { rowsFirst } from '@/services/firstRows'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import ResourceYamlCreateDialog from '@/components/ResourceYamlCreateDialog'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { useAIContext } from '@/hooks/useAIContext'
import { useCanCreate } from '@/hooks/useCanCreate'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { RefreshFailure } from '@/components/RefreshFailure'
import { summarizeList } from '@/utils/aiContext/summarizeList'
import { buildResourceLink } from '@/utils/resourceLink'
import { Plus, RefreshCw } from 'lucide-react'
import {
  hasAttachmentError,
  parseAgeSeconds,
  statusLabel,
  type SortKey,
  type SummaryCard,
} from './volumeattachments/volumeAttachmentHelpers'
import { applyVolumeAttachmentWatchEvent } from './volumeattachments/volumeAttachmentWatchNormalize'
import { VolumeAttachmentFilters } from './volumeattachments/VolumeAttachmentFilters'
import { VolumeAttachmentTable } from './volumeattachments/VolumeAttachmentTable'
import { failureText } from '@/utils/failureText'
import { countsOf } from '@/utils/listCounts'

export default function VolumeAttachments() {
  const queryClient = useQueryClient()
  const describes = useDescribeReads()
  const { t } = useTranslation()
  const tr = useCallback((key: string, fallback: string, options?: Record<string, any>) => t(key, { defaultValue: fallback, ...options }), [t])
  const { open: openDetail } = useResourceDetail()

  const [searchQuery, setSearchQuery] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>(null)
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [currentPage, setCurrentPage] = useState(1)
  const [createDialogOpen, setCreateDialogOpen] = useState(false)

  const {
    data: volumeAttachments,
    isLoading,
    isError,
    error: readError,
  } = useQuery({
    queryKey: ['storage', 'volumeattachments'],
    queryFn: rowsFirst(() => api.getVolumeAttachments(false)),
  })
  const canCreate = useCanCreate('resource.volumeattachment.create', { group: 'storage.k8s.io', resource: 'volumeattachments' })

  useKubeWatchList({
    enabled: true,
    queryKey: ['storage', 'volumeattachments'],
    path: '/api/v1/volumeattachments',
    query: 'watch=1',
    applyEvent: (prev, event) => applyVolumeAttachmentWatchEvent(prev as VolumeAttachmentInfo[] | undefined, event),
    gatherEveryMs: LIST_GATHER_MS,
    onEvent: (event) => {
      if (event?.type === 'DELETED') return
      const name = event?.object?.name || event?.object?.metadata?.name
      if (name) {
        describes.changed(['volumeattachment-describe', name])
      }
    },
  })

  const filteredVolumeAttachments = useMemo(() => {
    if (!Array.isArray(volumeAttachments)) return [] as VolumeAttachmentInfo[]
    if (!searchQuery.trim()) return volumeAttachments
    const q = searchQuery.toLowerCase()

    return volumeAttachments.filter((va) => {
      return va.name.toLowerCase().includes(q)
        || String(va.attacher || '').toLowerCase().includes(q)
        || String(va.persistent_volume_name || '').toLowerCase().includes(q)
        || String(va.node_name || '').toLowerCase().includes(q)
        || String(va.attached).toLowerCase().includes(q)
        || statusLabel(va).toLowerCase().includes(q)
        || String(va.attach_error?.message || '').toLowerCase().includes(q)
        || String(va.detach_error?.message || '').toLowerCase().includes(q)
    })
  }, [volumeAttachments, searchQuery])

  const summary = useMemo(() => {
    const total = filteredVolumeAttachments.length
    let attached = 0
    let detached = 0
    let errors = 0

    for (const va of filteredVolumeAttachments) {
      if (hasAttachmentError(va)) errors += 1
      if (va.attached === true) attached += 1
      if (va.attached === false) detached += 1
    }

    return { total, attached, detached, errors }
  }, [filteredVolumeAttachments])
  const cards = countsOf(volumeAttachments, summary)

  const summaryCards = useMemo<SummaryCard[]>(
    () => [
      [tr('volumeattachments.stats.total', 'Total'), cards.total, 'border-slate-700/70', 'text-slate-400'],
      [tr('volumeattachments.stats.attached', 'Attached'), cards.attached, 'border-slate-700/70', 'text-emerald-300'],
      [tr('volumeattachments.stats.detached', 'Detached'), cards.detached, 'border-slate-700/70', 'text-amber-300'],
      [tr('volumeattachments.stats.errors', 'Errors'), cards.errors, 'border-slate-700/70', 'text-summary-text-error'],
    ],
    [cards.attached, cards.detached, cards.errors, cards.total, tr],
  )

  const sortedVolumeAttachments = useMemo(() => {
    if (!sortKey) return filteredVolumeAttachments
    const list = [...filteredVolumeAttachments]

    const getValue = (va: VolumeAttachmentInfo): string | number => {
      switch (sortKey) {
        case 'name':
          return va.name
        case 'attacher':
          return va.attacher || ''
        case 'pv':
          return va.persistent_volume_name || ''
        case 'node':
          return va.node_name || ''
        case 'attached':
          return va.attached === true ? 1 : va.attached === false ? 0 : -1
        case 'error':
          return (va.attach_error?.message || va.detach_error?.message) ? 1 : 0
        case 'age':
          return parseAgeSeconds(va.created_at)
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
  }, [filteredVolumeAttachments, sortDir, sortKey])

  const { containerRef: tableContainerRef, bodyRef: tableBodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({
    recalculationKey: sortedVolumeAttachments.length,
  })
  const totalPages = Math.max(1, Math.ceil(sortedVolumeAttachments.length / rowsPerPage))

  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery])

  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages)
  }, [currentPage, totalPages])

  const pagedVolumeAttachments = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sortedVolumeAttachments.slice(start, start + rowsPerPage)
  }, [sortedVolumeAttachments, currentPage, rowsPerPage])

  // 플로팅 AI 위젯용 스냅샷 (cluster-scoped)
  const aiSnapshot = useMemo(() => {
    if (!Array.isArray(volumeAttachments)) return null
    const total = volumeAttachments.length
    const withError = volumeAttachments.filter(hasAttachmentError).length
    const prefix = withError > 0 ? '⚠️ ' : ''
    return {
      source: 'base' as const,
      summary: `${prefix}VolumeAttachment: ${total}${withError ? `, errors ${withError}` : ''}`,
      data: {
        filters: { search: searchQuery || undefined },
        stats: { total, with_error: withError },
        ...summarizeList(pagedVolumeAttachments as unknown as Record<string, unknown>[], {
          total: sortedVolumeAttachments.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'attacher', 'persistent_volume_name', 'node_name', 'attached', 'attach_error', 'detach_error'],
          filterProblematic: (v) => hasAttachmentError(v as unknown as VolumeAttachmentInfo),
          linkBuilder: (v) => {
            const va = v as unknown as VolumeAttachmentInfo
            return buildResourceLink('VolumeAttachment', undefined, va.name)
          },
        }),
      },
    }
  }, [volumeAttachments, pagedVolumeAttachments, sortedVolumeAttachments.length, currentPage, rowsPerPage, searchQuery])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    refreshList(queryClient, ['storage', 'volumeattachments'], () => api.getVolumeAttachments(true)))

  const createVolumeAttachmentYamlTemplate = useMemo(() => {
    return `apiVersion: storage.k8s.io/v1
kind: VolumeAttachment
metadata:
  name: sample-volumeattachment
spec:
  attacher: csi.example.com
  nodeName: worker-node-1
  source:
    persistentVolumeName: sample-pv
`
  }, [])

  return (
    <div className="flex flex-col h-[calc(100vh-4rem-var(--app-bar-h,0px))] gap-4">
      <div className="page-head items-center shrink-0">
        <div>
          <h1 className="text-3xl font-semibold text-ink">{tr('volumeattachments.title', 'VolumeAttachments')}</h1>
          <p className="mt-2 text-slate-400">
            {tr('volumeattachments.subtitle', 'Inspect cluster-wide volume attachment state and troubleshooting signals.')}
          </p>
          <p className="mt-1 text-xs text-slate-400">
            {tr('storage.volumeAttachment.infoLine1', 'VolumeAttachments are created for CSI volumes that require attach/detach.')}{' '}
            {tr('storage.volumeAttachment.infoLine2', '(e.g., NFS may not create them)')}
          </p>
        </div>
        <div className="flex max-w-full flex-wrap items-center gap-2 shrink-0">
          {canCreate && (
            <button
              type="button"
              onClick={() => setCreateDialogOpen(true)}
              className="btn btn-primary flex items-center gap-2"
              title={tr('common.controllerManaged', 'Kubernetes usually creates this object itself')}
            >
              <Plus className="w-4 h-4" />
              {tr('volumeattachments.create', 'Create VolumeAttachment')}
            </button>
          )}
          <button
            type="button"
            onClick={handleRefresh}
            disabled={isRefreshing}
            className="btn btn-primary flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
            title={tr('volumeattachments.refreshTitle', 'Force refresh')}
          >
            <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
            {tr('volumeattachments.refresh', 'Refresh')}
          </button>
        </div>
      </div>

      <RefreshFailure failure={refreshFailure} />

      <VolumeAttachmentFilters
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        searchPlaceholder={tr('volumeattachments.searchPlaceholder', 'Search VolumeAttachments by name, PV, node, attacher, status or error...')}
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-y-1 rounded-lg border border-slate-700/70 bg-slate-800 shrink-0">
        {summaryCards.map(([label, value, boxClass, labelClass]) => (
          <div key={label} className={`border-l first:border-l-0 px-4 py-2.5 ${boxClass}`}>
            <p className={`text-xs leading-4 whitespace-nowrap ${typeof value === 'number' && value > 0 ? labelClass : 'text-slate-400'}`}>{label}</p>
            <p className="mt-1 text-lg font-medium tabular-nums text-ink">{value}</p>
          </div>
        ))}
      </div>

      <div className="card flex-1 min-h-0 flex flex-col" ref={tableContainerRef}>
        {/* a list not read says why once, under the header; a refusal is the banner's and the table's to say, not a failure */}
        {isError && volumeAttachments === undefined && !isForbiddenError(readError) && (
          <div className="px-4 py-3 border-b border-hairline">
            <p className="text-xs text-amber-300 break-words" data-testid="volumeattachments-read-failed">
              {tr('common.readFailed', 'Could not read the list: {{reason}}', { reason: failureText(readError) })}
            </p>
          </div>
        )}

        <VolumeAttachmentTable
          pagedVolumeAttachments={pagedVolumeAttachments}
          sortedVolumeAttachmentsLength={sortedVolumeAttachments.length}
          isLoading={isLoading}
          sortKey={sortKey}
          setSortKey={setSortKey}
          sortDir={sortDir}
          setSortDir={setSortDir}
          currentPage={currentPage}
          setCurrentPage={setCurrentPage}
          searching={!!searchQuery.trim()}
          totalPages={totalPages}
          rowsPerPage={rowsPerPage}
          tableBodyRef={tableBodyRef}
          theadRef={theadRef}
          firstRowRef={firstRowRef}
          openDetail={openDetail}
          tr={tr}
        />
      </div>

      {createDialogOpen && (
        <ResourceYamlCreateDialog
          title={tr('volumeattachments.createTitle', 'Create VolumeAttachment from YAML')}
          initialYaml={createVolumeAttachmentYamlTemplate}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => {
            queryClient.invalidateQueries({ queryKey: ['storage', 'volumeattachments'] })
          }}
        />
      )}
    </div>
  )
}
