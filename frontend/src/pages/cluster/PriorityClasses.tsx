import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type PriorityClassInfo } from '@/services/api'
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
import { applyPriorityClassWatchEvent } from './priorityclasses/priorityClassWatchNormalize'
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

type SortKey = null | 'name' | 'value' | 'globalDefault' | 'preemptionPolicy' | 'age'

function priorityClassToRawJson(pc: PriorityClassInfo): Record<string, unknown> {
  return {
    apiVersion: 'scheduling.k8s.io/v1',
    kind: 'PriorityClass',
    metadata: {
      name: pc.name,
      labels: pc.labels || {},
      creationTimestamp: pc.created_at,
    },
    value: pc.value,
    globalDefault: pc.global_default,
    preemptionPolicy: pc.preemption_policy,
    description: pc.description,
  }
}

export default function PriorityClasses() {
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

  const { data: listedPriorityClasses, isLoading } = useQuery({
    queryKey: ['cluster', 'priorityclasses'],
    queryFn: rowsFirst(() => api.getPriorityClasses(false)),
  })
  const appFilter = useAppFilter('priorityclasses', { namespace: 'all', rows: listedPriorityClasses, listKey: ['cluster', 'priorityclasses'] })
  const priorityClasses = appFilter.rows
  const canCreate = useCanCreate('resource.priorityclass.create', { group: 'scheduling.k8s.io', resource: 'priorityclasses' })

  useKubeWatchList({
    enabled: true,
    queryKey: ['cluster', 'priorityclasses'],
    path: '/apis/scheduling.k8s.io/v1/priorityclasses',
    query: 'watch=1',
    applyEvent: (prev, event) => applyPriorityClassWatchEvent(prev as PriorityClassInfo[] | undefined, event),
    gatherEveryMs: LIST_GATHER_MS,
  })

  const filteredPCs = useMemo(() => {
    if (!Array.isArray(priorityClasses)) return [] as PriorityClassInfo[]
    if (!searchQuery.trim()) return priorityClasses
    const q = searchQuery.toLowerCase()
    return priorityClasses.filter((pc) =>
      pc.name.toLowerCase().includes(q) ||
      (pc.description || '').toLowerCase().includes(q) ||
      (pc.preemption_policy || '').toLowerCase().includes(q),
    )
  }, [priorityClasses, searchQuery])

  const summary = useMemo(() => {
    const total = filteredPCs.length
    let globalDefault = 0
    let preempting = 0

    for (const pc of filteredPCs) {
      if (pc.global_default) globalDefault += 1
      if (pc.preemption_policy === 'PreemptLowerPriority') preempting += 1
    }

    return { total, globalDefault, preempting }
  }, [filteredPCs])
  const cards = countsOf(priorityClasses, summary)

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

  const sortedPCs = useMemo(() => {
    if (!sortKey) return filteredPCs
    const list = [...filteredPCs]

    const getValue = (pc: PriorityClassInfo): string | number => {
      switch (sortKey) {
        case 'name': return pc.name
        case 'value': return pc.value
        case 'globalDefault': return pc.global_default ? 1 : 0
        case 'preemptionPolicy': return pc.preemption_policy
        case 'age': return parseAgeSeconds(pc.created_at)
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
  }, [filteredPCs, sortDir, sortKey])

  const { containerRef: tableContainerRef, bodyRef: tableBodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({
    recalculationKey: sortedPCs.length,
  })
  const totalPages = Math.max(1, Math.ceil(sortedPCs.length / rowsPerPage))

  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery, appFilter.app])

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages)
    }
  }, [currentPage, totalPages])

  const pagedPCs = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sortedPCs.slice(start, start + rowsPerPage)
  }, [sortedPCs, currentPage, rowsPerPage])

  // 플로팅 AI 위젯용 스냅샷 (cluster-scoped)
  const aiSnapshot = useMemo(() => {
    if (!Array.isArray(priorityClasses)) return null
    const total = priorityClasses.length
    const defaults = priorityClasses.filter((p) => p.global_default).length
    return {
      source: 'base' as const,
      summary: `PriorityClass: ${total} (default: ${defaults})`,
      data: {
        filters: { search: searchQuery || undefined, ...appFilter.ai.filters },
        ...appFilter.ai.data,
        stats: { total, defaults },
        ...summarizeList(pagedPCs as unknown as Record<string, unknown>[], {
          total: sortedPCs.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'value', 'global_default', 'preemption_policy', 'description'],
          linkBuilder: (p) => {
            const pc = p as unknown as PriorityClassInfo
            return buildResourceLink('PriorityClass', undefined, pc.name)
          },
        }),
      },
    }
  }, [priorityClasses, pagedPCs, sortedPCs.length, currentPage, rowsPerPage, searchQuery, appFilter.ai])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    appFilter.refresh(() => refreshList(queryClient, ['cluster', 'priorityclasses'], () => api.getPriorityClasses(true))))

  const createPCYamlTemplate = `apiVersion: scheduling.k8s.io/v1
kind: PriorityClass
metadata:
  name: sample-priority-class
value: 1000
globalDefault: false
preemptionPolicy: PreemptLowerPriority
description: "Sample priority class"
`

  return (
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))]">
      <PageHead
        className="items-center shrink-0"
        title={tr('priorityClasses.title', 'PriorityClasses')}
        description={tr('priorityClasses.subtitle', 'Manage pod scheduling priority across the cluster.')}
        actions={<>
          {canCreate && (
            <ActionButton
              variant="brandSolid"
              onClick={() => setCreateDialogOpen(true)}
              prefixIcon={<Plus className="w-4 h-4" />}
            >
              {tr('priorityClasses.create', 'Create PriorityClass')}
            </ActionButton>
          )}
          <ActionButton
            onClick={handleRefresh}
            title={tr('priorityClasses.refreshTitle', 'Force refresh')}
            loading={isRefreshing}
            prefixIcon={<RefreshCw className="w-4 h-4" />}
          >
            {tr('priorityClasses.refresh', 'Refresh')}
          </ActionButton>
        </>}
      />

      <RefreshFailure failure={refreshFailure} />

      <ListFilterRow
        search={
          <SearchInput size="small"
            aria-label={tr('priorityClasses.searchPlaceholder', 'Search priority classes by name, description or preemption policy…')}
            placeholder={tr('priorityClasses.searchPlaceholder', 'Search priority classes by name, description or preemption policy…')}
            value={searchQuery}
            onValueChange={setSearchQuery}
            className="w-full"
          />
        }
        app={appFilter.picker}
      />

      {appFilter.notes}

      <div className="grid grid-cols-2 md:grid-cols-3 gap-3 shrink-0">
        <Stat label={tr('priorityClasses.stats.total', 'Total')} value={cards.total} />
        <Stat label={tr('priorityClasses.stats.globalDefault', 'Global default')} value={cards.globalDefault} />
        <Stat label={tr('priorityClasses.stats.preempting', 'Preempting')} value={cards.preempting} />
      </div>

      {searchQuery && (
        <p className="text-sm text-fg-neutral-muted shrink-0">
          {tr('priorityClasses.matchCount', '{{count}} priority class{{suffix}} match.', {
            count: filteredPCs.length,
            suffix: filteredPCs.length === 1 ? '' : 'es',
          })}
        </p>
      )}

      {!appFilter.failed && (
        <Card ref={tableContainerRef} fill>
          <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
            <Table fixed minWidth={800}>
              <TableHead ref={theadRef}>
                <tr>
                  <Th width={250} sort={sortKey === 'name' && sortDir} onSort={() => handleSort('name')} data-col="name">{tr('priorityClasses.table.name', 'Name')}</Th>
                  <Th width={120} sort={sortKey === 'value' && sortDir} onSort={() => handleSort('value')} data-col="value">{tr('priorityClasses.table.value', 'Value')}</Th>
                  <Th width={130} sort={sortKey === 'globalDefault' && sortDir} onSort={() => handleSort('globalDefault')} data-col="globalDefault">{tr('priorityClasses.table.globalDefault', 'Global default')}</Th>
                  <Th width={180} className="col-optional" sort={sortKey === 'preemptionPolicy' && sortDir} onSort={() => handleSort('preemptionPolicy')} data-col="preemptionPolicy">{tr('priorityClasses.table.preemptionPolicy', 'Preemption policy')}</Th>
                  <Th low width={100} sort={sortKey === 'age' && sortDir} onSort={() => handleSort('age')} data-col="age">{tr('priorityClasses.table.age', 'Age')}</Th>
                </tr>
              </TableHead>
              <TableBody>
                {pagedPCs.map((pc, idx) => (
                  <tr
                        ref={idx === 0 ? firstRowRef : undefined}
                    key={pc.name}
                    className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                    {...openOnPress(() => openDetail({
                      kind: 'PriorityClass',
                      name: pc.name,
                      rawJson: priorityClassToRawJson(pc),
                    }))}
                  >
                    <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{pc.name}</span></td>
                    <td className="py-3 px-4 text-xs font-mono">{pc.value}</td>
                    <td className="py-3 px-4 text-xs">{pc.global_default ? tr('common.yes', 'Yes') : tr('common.no', 'No')}</td>
                    <td className="col-optional py-3 px-4 text-xs font-mono">{pc.preemption_policy}</td>
                    <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(pc.created_at)}</td>
                  </tr>
                ))}
                {(isLoading || appFilter.reading) && <TableSkeletonRows columns={5} label={t('common.loading')} />}

                {sortedPCs.length === 0 && !isLoading && !appFilter.reading && (
                  <TableEmptyRow colSpan={5} resource="priorityclasses" searching={!!searchQuery.trim() || !!appFilter.app} />
                )}
              </TableBody>
                <TableFillerRows count={rowsPerPage - pagedPCs.length} columnCount={5} />
            </Table>
          </div>
          <ListPager columnsId="cluster/priority-classes" currentPage={currentPage} totalPages={totalPages} total={sortedPCs.length} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
        </Card>
      )}

      {createDialogOpen && (
        <ResourceYamlCreateDialog
          title={tr('priorityClasses.createTitle', 'Create PriorityClass from YAML')}
          initialYaml={createPCYamlTemplate}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => {
            queryClient.invalidateQueries({ queryKey: ['cluster', 'priorityclasses'] })
          }}
        />
      )}
    </PageShell>
  )
}
