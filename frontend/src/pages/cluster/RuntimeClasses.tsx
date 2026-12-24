import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation, Trans } from 'react-i18next'
import { api, type RuntimeClassInfo } from '@/services/api'
import { LIST_GATHER_MS, useKubeWatchList } from '@/services/useKubeWatchList'
import { rowsFirst } from '@/services/firstRows'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import ResourceYamlCreateDialog from '@/components/ResourceYamlCreateDialog'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { ageSeconds as parseAgeSeconds, formatAge } from '@/utils/time'
import { AdaptiveTableFillerRows } from '@/components/AdaptiveTableFillerRows'
import { ListPager } from '@/components/ListPager'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { useAIContext } from '@/hooks/useAIContext'
import { useCanCreate } from '@/hooks/useCanCreate'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { RefreshFailure } from '@/components/RefreshFailure'
import { summarizeList } from '@/utils/aiContext/summarizeList'
import { buildResourceLink } from '@/utils/resourceLink'
import { Loader2, ChevronDown, ChevronUp, Plus, RefreshCw, Search } from 'lucide-react'
import { applyRuntimeClassWatchEvent } from './runtimeclasses/runtimeClassWatchNormalize'
import { countsOf } from '@/utils/listCounts'
import { openOnPress } from '@/components/openOnPress'
import { SortButton } from '@/components/SortButton'
import { sortHeaderProps } from '@/components/sortHeaderProps'

type SortKey = null | 'name' | 'handler' | 'age'

function runtimeClassToRawJson(rc: RuntimeClassInfo): Record<string, unknown> {
  return {
    apiVersion: 'node.k8s.io/v1',
    kind: 'RuntimeClass',
    metadata: {
      name: rc.name,
      labels: rc.labels || {},
      creationTimestamp: rc.created_at,
    },
    handler: rc.handler,
    overhead: rc.overhead,
    scheduling: rc.scheduling,
  }
}

export default function RuntimeClasses() {
  const queryClient = useQueryClient()
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })
  const { open: openDetail } = useResourceDetail()

  const [searchQuery, setSearchQuery] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>(null)
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [currentPage, setCurrentPage] = useState(1)
  const [createDialogOpen, setCreateDialogOpen] = useState(false)

  const { data: runtimeClasses, isLoading } = useQuery({
    queryKey: ['cluster', 'runtimeclasses'],
    queryFn: rowsFirst(() => api.getRuntimeClasses(false)),
  })
  const canCreate = useCanCreate('resource.runtimeclass.create', { group: 'node.k8s.io', resource: 'runtimeclasses' })

  useKubeWatchList({
    enabled: true,
    queryKey: ['cluster', 'runtimeclasses'],
    path: '/apis/node.k8s.io/v1/runtimeclasses',
    query: 'watch=1',
    applyEvent: (prev, event) => applyRuntimeClassWatchEvent(prev as RuntimeClassInfo[] | undefined, event),
    gatherEveryMs: LIST_GATHER_MS,
  })

  const filteredRCs = useMemo(() => {
    if (!Array.isArray(runtimeClasses)) return [] as RuntimeClassInfo[]
    if (!searchQuery.trim()) return runtimeClasses
    const q = searchQuery.toLowerCase()
    return runtimeClasses.filter((rc) =>
      rc.name.toLowerCase().includes(q) ||
      (rc.handler || '').toLowerCase().includes(q),
    )
  }, [runtimeClasses, searchQuery])

  const summary = useMemo(() => {
    const total = filteredRCs.length
    const handlers = new Set(filteredRCs.map((rc) => rc.handler))
    return { total, uniqueHandlers: handlers.size }
  }, [filteredRCs])
  const cards = countsOf(runtimeClasses, summary)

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

  const sortHead = sortHeaderProps(sortKey, sortDir, handleSort)
  const renderSortIcon = (key: NonNullable<SortKey>) => {
    if (sortKey !== key) return null
    return sortDir === 'asc'
      ? <ChevronUp className="w-3.5 h-3.5 text-slate-300" />
      : <ChevronDown className="w-3.5 h-3.5 text-slate-300" />
  }

  const sortedRCs = useMemo(() => {
    if (!sortKey) return filteredRCs
    const list = [...filteredRCs]

    const getValue = (rc: RuntimeClassInfo): string | number => {
      switch (sortKey) {
        case 'name': return rc.name
        case 'handler': return rc.handler
        case 'age': return parseAgeSeconds(rc.created_at)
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
  }, [filteredRCs, sortDir, sortKey])

  const { containerRef: tableContainerRef, bodyRef: tableBodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({
    recalculationKey: sortedRCs.length,
  })
  const totalPages = Math.max(1, Math.ceil(sortedRCs.length / rowsPerPage))

  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery])

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages)
    }
  }, [currentPage, totalPages])

  const pagedRCs = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sortedRCs.slice(start, start + rowsPerPage)
  }, [sortedRCs, currentPage, rowsPerPage])

  // 플로팅 AI 위젯용 스냅샷 (cluster-scoped)
  const aiSnapshot = useMemo(() => {
    if (!Array.isArray(runtimeClasses)) return null
    const total = runtimeClasses.length
    return {
      source: 'base' as const,
      summary: `RuntimeClass: ${total}`,
      data: {
        filters: { search: searchQuery || undefined },
        stats: { total },
        ...summarizeList(pagedRCs as unknown as Record<string, unknown>[], {
          total: sortedRCs.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'handler'],
          linkBuilder: (r) => {
            const rc = r as unknown as RuntimeClassInfo
            return buildResourceLink('RuntimeClass', undefined, rc.name)
          },
        }),
      },
    }
  }, [runtimeClasses, pagedRCs, sortedRCs.length, currentPage, rowsPerPage, searchQuery])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    refreshList(queryClient, ['cluster', 'runtimeclasses'], () => api.getRuntimeClasses(true)))

  const createRCYamlTemplate = `apiVersion: node.k8s.io/v1
kind: RuntimeClass
metadata:
  name: sample-runtime-class
handler: runc
`

  return (
    <div className="flex flex-col h-[calc(100vh-4rem-var(--app-bar-h,0px))] gap-4">
      <div className="page-head items-center shrink-0">
        <div>
          <h1 className="text-3xl font-semibold text-ink">{tr('runtimeClasses.title', 'RuntimeClasses')}</h1>
          <p className="mt-2 text-slate-400">
            {tr('runtimeClasses.subtitle', 'Manage container runtime configurations for the cluster.')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canCreate && (
            <button
              type="button"
              onClick={() => setCreateDialogOpen(true)}
              className="btn btn-primary flex items-center gap-2"
            >
              <Plus className="w-4 h-4" />
              {tr('runtimeClasses.create', 'Create RuntimeClass')}
            </button>
          )}
          <button
            type="button"
            onClick={handleRefresh}
            disabled={isRefreshing}
            title={tr('runtimeClasses.refreshTitle', 'Force refresh')}
            className="btn btn-primary flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
            {tr('runtimeClasses.refresh', 'Refresh')}
          </button>
        </div>
      </div>

      <RefreshFailure failure={refreshFailure} />

      <div className="shrink-0">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
          <input
            type="text"
            placeholder={tr('runtimeClasses.searchPlaceholder', 'Search runtime classes by name or handler...')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="h-10 w-full pl-10 pr-4 bg-slate-700 border border-control rounded-lg text-sm text-ink placeholder-slate-400 focus:outline-hidden focus:ring-2 focus:ring-primary-500 focus:border-transparent"
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-x-0 gap-y-1 rounded-lg border border-slate-700/70 bg-slate-800 shrink-0">
        <div className="px-4 py-2.5">
          <p className="text-xs leading-4 whitespace-nowrap text-slate-400">{tr('runtimeClasses.stats.total', 'Total')}</p>
          <p className="text-lg text-ink font-medium tabular-nums mt-1">{cards.total}</p>
        </div>
        <div className="px-4 py-2.5">
          <p className="text-xs leading-4 whitespace-nowrap text-slate-400">{tr('runtimeClasses.stats.uniqueHandlers', 'Unique handlers')}</p>
          <p className="text-lg text-ink font-medium tabular-nums mt-1">{cards.uniqueHandlers}</p>
        </div>
      </div>

      {searchQuery && (
        <p className="text-sm text-slate-400 shrink-0">
          {tr('runtimeClasses.matchCount', '{{count}} runtime class{{suffix}} match.', {
            count: filteredRCs.length,
            suffix: filteredRCs.length === 1 ? '' : 'es',
          })}
        </p>
      )}

      <div ref={tableContainerRef} className="card flex-1 min-h-0 flex flex-col">
        <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
          <table className="w-full text-sm min-w-[600px] table-fixed">
            <thead ref={theadRef} className="text-slate-400">
              <tr>
                <th className="text-left py-3 px-4 w-[300px] cursor-pointer" {...sortHead('name')}>
                  <SortButton>
                    {tr('runtimeClasses.table.name', 'Name')}{renderSortIcon('name')}
                  </SortButton>
                </th>
                <th className="text-left py-3 px-4 w-[250px] cursor-pointer" {...sortHead('handler')}>
                  <SortButton>
                    {tr('runtimeClasses.table.handler', 'Handler')}{renderSortIcon('handler')}
                  </SortButton>
                </th>
                <th className="col-low text-left py-3 px-4 w-[100px] cursor-pointer" {...sortHead('age')}>
                  <SortButton>
                    {tr('runtimeClasses.table.age', 'Age')}{renderSortIcon('age')}
                  </SortButton>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-700">
              {pagedRCs.map((rc, idx) => (
                <tr
                      ref={idx === 0 ? firstRowRef : undefined}
                  key={rc.name}
                  className="text-slate-200 hover:bg-slate-800/60 cursor-pointer"
                  {...openOnPress(() => openDetail({
                    kind: 'RuntimeClass',
                    name: rc.name,
                    rawJson: runtimeClassToRawJson(rc),
                  }))}
                >
                  <td className="py-3 px-4 font-medium text-ink"><span className="block truncate">{rc.name}</span></td>
                  <td className="py-3 px-4 text-xs font-mono">{rc.handler}</td>
                  <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(rc.created_at)}</td>
                </tr>
              ))}
              {isLoading && (
                <tr>
                  <td colSpan={3} className="py-10 px-4 text-center text-slate-400">
                    <div className="inline-flex items-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      
                      <Trans i18nKey="common.loading" />
                    </div>
                  </td>
                </tr>
              )}

              {sortedRCs.length === 0 && !isLoading && (
                <TableEmptyRow colSpan={3} resource="runtimeclasses" searching={!!searchQuery.trim()} />
              )}
            </tbody>
              <AdaptiveTableFillerRows count={rowsPerPage - pagedRCs.length} columnCount={3} />
          </table>
        </div>
        <ListPager columnsId="cluster/runtime-classes" currentPage={currentPage} totalPages={totalPages} total={sortedRCs.length} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
      </div>

      {createDialogOpen && (
        <ResourceYamlCreateDialog
          title={tr('runtimeClasses.createTitle', 'Create RuntimeClass from YAML')}
          initialYaml={createRCYamlTemplate}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => {
            queryClient.invalidateQueries({ queryKey: ['cluster', 'runtimeclasses'] })
          }}
        />
      )}
    </div>
  )
}
