import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type RuntimeClassInfo } from '@/services/api'
import { LIST_GATHER_MS, useKubeWatchList } from '@/services/useKubeWatchList'
import { rowsFirst } from '@/services/firstRows'
import { ListFilterRow } from '@/components/ListFilterRow'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import ResourceYamlCreateDialog from '@/components/ResourceYamlCreateDialog'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { ageSeconds as parseAgeSeconds, formatAge } from '@/utils/time'
import { ListPager } from '@/components/ui/TablePagination'
import { useAIContext } from '@/hooks/useAIContext'
import { useCanCreate } from '@/hooks/useCanCreate'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { useAppFilter } from '@/hooks/useAppFilter'
import { RefreshFailure } from '@/components/RefreshFailure'
import { summarizeList } from '@/utils/aiContext/summarizeList'
import { buildResourceLink } from '@/utils/resourceLink'
import { Plus, RefreshCw } from '@/components/ui/icons'
import { applyRuntimeClassWatchEvent } from './runtimeclasses/runtimeClassWatchNormalize'
import { countsOf } from '@/utils/listCounts'
import { openOnPress } from '@/components/openOnPress'
import { Table, TableBody, TableHead, Th, TableFillerRows, TableSkeletonRows } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { ActionButton } from '@/components/ui/ActionButton'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import { SearchInput } from '@/components/ui/SearchInput'
import { Stat } from '@/components/ui/Stat'
import { Card } from '@/components/ui/Card'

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

  const { data: listedRuntimeClasses, isLoading } = useQuery({
    queryKey: ['cluster', 'runtimeclasses'],
    queryFn: rowsFirst(() => api.getRuntimeClasses(false)),
  })
  const appFilter = useAppFilter('runtimeclasses', { namespace: 'all', rows: listedRuntimeClasses, listKey: ['cluster', 'runtimeclasses'] })
  const runtimeClasses = appFilter.rows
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
  }, [searchQuery, appFilter.app])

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
        filters: { search: searchQuery || undefined, ...appFilter.ai.filters },
        ...appFilter.ai.data,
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
  }, [runtimeClasses, pagedRCs, sortedRCs.length, currentPage, rowsPerPage, searchQuery, appFilter.ai])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    appFilter.refresh(() => refreshList(queryClient, ['cluster', 'runtimeclasses'], () => api.getRuntimeClasses(true))))

  const createRCYamlTemplate = `apiVersion: node.k8s.io/v1
kind: RuntimeClass
metadata:
  name: sample-runtime-class
handler: runc
`

  return (
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))]">
      <PageHead
        className="items-center shrink-0"
        title={tr('runtimeClasses.title', 'RuntimeClasses')}
        description={tr('runtimeClasses.subtitle', 'Manage container runtime configurations for the cluster.')}
        actions={<>
          {canCreate && (
            <ActionButton
              variant="brandSolid"
              onClick={() => setCreateDialogOpen(true)}
              prefixIcon={<Plus className="w-4 h-4" />}
            >
              {tr('runtimeClasses.create', 'Create RuntimeClass')}
            </ActionButton>
          )}
          <ActionButton
            onClick={handleRefresh}
            title={tr('runtimeClasses.refreshTitle', 'Force refresh')}
            loading={isRefreshing}
            prefixIcon={<RefreshCw className="w-4 h-4" />}
          >
            {tr('runtimeClasses.refresh', 'Refresh')}
          </ActionButton>
        </>}
      />

      <RefreshFailure failure={refreshFailure} />

      <ListFilterRow
        search={
          <SearchInput size="small"
            aria-label={tr('runtimeClasses.searchPlaceholder', 'Search runtime classes by name or handler…')}
            placeholder={tr('runtimeClasses.searchPlaceholder', 'Search runtime classes by name or handler…')}
            value={searchQuery}
            onValueChange={setSearchQuery}
            className="w-full"
          />
        }
        app={appFilter.picker}
      />

      {appFilter.notes}

      <div className="grid grid-cols-2 gap-3 shrink-0">
        <Stat label={tr('runtimeClasses.stats.total', 'Total')} value={cards.total} />
        <Stat label={tr('runtimeClasses.stats.uniqueHandlers', 'Unique handlers')} value={cards.uniqueHandlers} />
      </div>

      {searchQuery && (
        <p className="text-sm text-fg-neutral-muted shrink-0">
          {tr('runtimeClasses.matchCount', '{{count}} runtime class{{suffix}} match.', {
            count: filteredRCs.length,
            suffix: filteredRCs.length === 1 ? '' : 'es',
          })}
        </p>
      )}

      {!appFilter.failed && (
        <Card ref={tableContainerRef} fill>
          <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
            <Table fixed minWidth={600}>
              <TableHead ref={theadRef}>
                <tr>
                  <Th width={300} sort={sortKey === 'name' && sortDir} onSort={() => handleSort('name')} data-col="name">{tr('runtimeClasses.table.name', 'Name')}</Th>
                  <Th width={250} sort={sortKey === 'handler' && sortDir} onSort={() => handleSort('handler')} data-col="handler">{tr('runtimeClasses.table.handler', 'Handler')}</Th>
                  <Th low width={100} sort={sortKey === 'age' && sortDir} onSort={() => handleSort('age')} data-col="age">{tr('runtimeClasses.table.age', 'Age')}</Th>
                </tr>
              </TableHead>
              <TableBody>
                {pagedRCs.map((rc, idx) => (
                  <tr
                        ref={idx === 0 ? firstRowRef : undefined}
                    key={rc.name}
                    className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                    {...openOnPress(() => openDetail({
                      kind: 'RuntimeClass',
                      name: rc.name,
                      rawJson: runtimeClassToRawJson(rc),
                    }))}
                  >
                    <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{rc.name}</span></td>
                    <td className="py-3 px-4 text-xs font-mono">{rc.handler}</td>
                    <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(rc.created_at)}</td>
                  </tr>
                ))}
                {(isLoading || appFilter.reading) && <TableSkeletonRows columns={3} label={t('common.loading')} />}

                {sortedRCs.length === 0 && !isLoading && !appFilter.reading && (
                  <TableEmptyRow colSpan={3} resource="runtimeclasses" searching={!!searchQuery.trim() || !!appFilter.app} />
                )}
              </TableBody>
                <TableFillerRows count={rowsPerPage - pagedRCs.length} columnCount={3} />
            </Table>
          </div>
          <ListPager columnsId="cluster/runtime-classes" currentPage={currentPage} totalPages={totalPages} total={sortedRCs.length} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
        </Card>
      )}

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
    </PageShell>
  )
}
