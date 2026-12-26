import { useEffect, useMemo, useState, useCallback } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type CustomResourceInstanceInfo, type CustomResourceInstanceList } from '@/services/api'
import { LIVE_ROWS_MAX, useWatchChanges } from '@/services/useWatchChanges'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { ageSeconds as parseAgeSeconds, formatAge } from '@/utils/time'
import { Table, TableHead, TableBody, Th, TableFillerRows, TableSkeletonRows } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { ListPager } from '@/components/ui/TablePagination'
import { useAIContext } from '@/hooks/useAIContext'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { RefreshFailure } from '@/components/RefreshFailure'
import { ActionButton } from '@/components/ui/ActionButton'
import { Callout } from '@/components/ui/Callout'
import { Card } from '@/components/ui/Card'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import { SearchInput } from '@/components/ui/SearchInput'
import { Stat } from '@/components/ui/Stat'
import { summarizeList } from '@/utils/aiContext/summarizeList'
import { buildResourceLink } from '@/utils/resourceLink'
import { printerCellText, type PrinterCell, type PrinterColumn } from './printerCells'
import { crReadNotice } from './readNotice'
import { withRowsOfKind } from './rowsOfKind'
import { RefreshCw, ShieldAlert, AlertTriangle } from '@/components/ui/icons'
import Select from '@/components/ui/Select'
import { countsOf } from '@/utils/listCounts'
import { openOnPress } from '@/components/openOnPress'
import { sortHeaderProps } from '@/components/sortHeaderProps'

type SortKey = null | 'name' | 'namespace' | 'kind' | 'group' | 'age' | string
type SummaryCard = [label: string, value: number | string]


export default function CustomResourceInstances() {
  const queryClient = useQueryClient()
  const { t } = useTranslation()
  const tr = useCallback((key: string, fallback: string, options?: Record<string, any>) => t(key, { defaultValue: fallback, ...options }), [t])
  const { open: openDetail } = useResourceDetail()

  const [searchQuery, setSearchQuery] = useState('')
  const [kindFilter, setKindFilter] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>(null)
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [currentPage, setCurrentPage] = useState(1)

  const { data: instanceList, isLoading } = useQuery({
    queryKey: ['custom-resources', 'instances'],
    queryFn: () => api.getAllCustomResourceInstances(false),
  })
  const instances = instanceList?.items
  // the CRDs the instances could not be listed from, in the same answer as the rows, so it is drawn with them
  const readNotice = useMemo(
    () => crReadNotice(instanceList?.forbidden_kinds, instanceList?.failed_kinds, tr),
    [instanceList, tr],
  )

  // the chosen kind is a CRD (crd_name, plural.group): a Kind of one name in two groups stays apart
  const selected = useMemo(
    () => (kindFilter && Array.isArray(instances) ? instances.find((inst) => inst.crd_name === kindFilter) : undefined),
    [kindFilter, instances],
  )
  const selectedGroup = selected?.group || ''
  const selectedVersion = selected?.version || ''
  const selectedPlural = kindFilter ? kindFilter.split('.')[0] : ''

  // the CRD's rows as the API server prints them for kubectl, each with its printer columns' cells
  const { data: fullInstances } = useQuery({
    queryKey: ['custom-resources', 'full-instances', selectedGroup, selectedVersion, selectedPlural],
    queryFn: () => api.getCustomResourceInstances(selectedGroup, selectedVersion, selectedPlural),
    enabled: !!selectedGroup && !!selectedVersion && !!selectedPlural,
    retry: false,
  })

  // One kind at a time: a tab has room for 50 watches and a cluster often has more CRDs. Its rows are what the CRD's own
  // list answers, so the list of every kind is not read for them.
  const followsKind = Array.isArray(fullInstances) && fullInstances.length <= LIVE_ROWS_MAX
  useWatchChanges({
    enabled: followsKind,
    paths: [`/apis/${selectedGroup}/${selectedVersion}/${selectedPlural}`],
    read: [['custom-resources', 'full-instances', selectedGroup, selectedVersion, selectedPlural]],
    clusterWide: selected?.scope === 'Cluster',
  })
  useEffect(() => {
    if (!kindFilter || !Array.isArray(fullInstances)) return
    queryClient.setQueryData<CustomResourceInstanceList>(['custom-resources', 'instances'], (list) => withRowsOfKind(list, kindFilter, fullInstances))
  }, [kindFilter, fullInstances, queryClient])

  const printerColumns = useMemo<PrinterColumn[]>(() => {
    const first = Array.isArray(fullInstances) ? fullInstances.find((inst: any) => Array.isArray(inst.printer_cells)) : undefined
    return first ? (first.printer_cells as PrinterCell[]).map(({ name, type, priority, description }) => ({ name, type, priority, description })) : []
  }, [fullInstances])

  // one entry per CRD; a Kind whose name another group also uses shows its group
  const kindOptions = useMemo(() => {
    if (!Array.isArray(instances)) return [] as { value: string; label: string }[]
    const byCRD = new Map<string, CustomResourceInstanceInfo>()
    for (const inst of instances) if (inst.crd_name && !byCRD.has(inst.crd_name)) byCRD.set(inst.crd_name, inst)
    const named = new Map<string, number>()
    for (const inst of byCRD.values()) named.set(inst.kind, (named.get(inst.kind) ?? 0) + 1)
    return [...byCRD.entries()]
      .map(([crd, inst]) => ({ value: crd, label: (named.get(inst.kind) ?? 0) > 1 ? `${inst.kind} (${inst.group})` : inst.kind }))
      .sort((a, b) => a.label.localeCompare(b.label))
  }, [instances])

  const filteredItems = useMemo(() => {
    if (!Array.isArray(instances)) return [] as CustomResourceInstanceInfo[]
    let result = instances

    if (kindFilter) {
      result = result.filter((inst) => inst.crd_name === kindFilter)
    }

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase()
      result = result.filter(
        (inst) =>
          inst.name.toLowerCase().includes(q) ||
          inst.namespace?.toLowerCase().includes(q) ||
          inst.kind.toLowerCase().includes(q) ||
          inst.group.toLowerCase().includes(q),
      )
    }

    return result
  }, [instances, searchQuery, kindFilter])

  const summary = useMemo(() => {
    const total = filteredItems.length
    const kinds = new Set<string>()
    const namespaces = new Set<string>()
    for (const inst of filteredItems) {
      if (inst.crd_name) kinds.add(inst.crd_name)
      if (inst.namespace) namespaces.add(inst.namespace)
    }
    return { total, kinds: kinds.size, namespaces: namespaces.size }
  }, [filteredItems])
  const cards = countsOf(instances, summary)

  const summaryCards = useMemo<SummaryCard[]>(
    () => [
      [tr('crInstancesPage.stats.total', 'Total instances'), cards.total],
      [tr('crInstancesPage.stats.kinds', 'Unique kinds'), cards.kinds],
      [tr('crInstancesPage.stats.namespaces', 'Namespaces'), cards.namespaces],
    ],
    [cards.total, cards.kinds, cards.namespaces, tr],
  )

  const handleSort = (key: NonNullable<SortKey>) => {
    if (sortKey !== key) { setSortKey(key); setSortDir('asc'); return }
    if (sortDir === 'asc') { setSortDir('desc'); return }
    setSortKey(null)
  }

  const sortHead = sortHeaderProps(sortKey, sortDir, handleSort)

  const sortedItems = useMemo(() => {
    if (!sortKey) return filteredItems
    const list = [...filteredItems]
    const getValue = (inst: CustomResourceInstanceInfo): string | number => {
      switch (sortKey) {
        case 'name': return inst.name
        case 'namespace': return inst.namespace || ''
        case 'kind': return inst.kind
        case 'group': return inst.group
        case 'age': return parseAgeSeconds(inst.created_at)
        default: return ''
      }
    }
    list.sort((a, b) => {
      const av = getValue(a)
      const bv = getValue(b)
      if (typeof av === 'number' && typeof bv === 'number') return sortDir === 'asc' ? av - bv : bv - av
      return sortDir === 'asc' ? String(av).localeCompare(String(bv)) : String(bv).localeCompare(String(av))
    })
    return list
  }, [filteredItems, sortDir, sortKey])

  const { containerRef: tableContainerRef, bodyRef: tableBodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({ recalculationKey: sortedItems.length })
  const totalPages = Math.max(1, Math.ceil(sortedItems.length / rowsPerPage))

  useEffect(() => { setCurrentPage(1) }, [searchQuery, kindFilter])
  useEffect(() => { if (currentPage > totalPages) setCurrentPage(totalPages) }, [currentPage, totalPages])

  const pagedItems = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sortedItems.slice(start, start + rowsPerPage)
  }, [sortedItems, currentPage, rowsPerPage])

  // 플로팅 AI 위젯용 스냅샷
  const aiSnapshot = useMemo(() => {
    if (!Array.isArray(instances)) return null
    const total = instances.length
    const forbiddenKinds = instanceList?.forbidden_kinds ?? []
    const failedKinds = instanceList?.failed_kinds ?? []
    return {
      source: 'base' as const,
      summary: `CustomResource instances: ${total}${kindFilter ? ` · ${kindFilter}` : ''}${forbiddenKinds.length ? ` · kinds without permission to view: ${forbiddenKinds.join(', ')}` : ''}${failedKinds.length ? ` · kinds that could not be loaded: ${failedKinds.map((f) => f.kind).join(', ')}` : ''}`,
      data: {
        filters: { kind: kindFilter || undefined, search: searchQuery || undefined },
        stats: { total },
        forbidden_kinds: forbiddenKinds.length ? forbiddenKinds : undefined,
        failed_kinds: failedKinds.length ? failedKinds : undefined,
        ...summarizeList(pagedItems as unknown as Record<string, unknown>[], {
          total: sortedItems.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'namespace', 'kind', 'group'],
          linkBuilder: (i) => {
            const inst = i as unknown as CustomResourceInstanceInfo
            return buildResourceLink(inst.kind, inst.namespace, inst.name, `${inst.group}/${inst.version}`)
          },
        }),
      },
    }
  }, [instances, instanceList, pagedItems, sortedItems.length, currentPage, rowsPerPage, kindFilter, searchQuery])

  useAIContext(aiSnapshot, [aiSnapshot])

  // the CRD's rows by namespace/name, for their printer cells
  const fullInstanceMap = useMemo(() => {
    if (!Array.isArray(fullInstances)) return new Map<string, any>()
    const map = new Map<string, any>()
    for (const inst of fullInstances) {
      map.set(`${inst.namespace || '-'}/${inst.name}`, inst)
    }
    return map
  }, [fullInstances])

  const getColumnValue = (inst: CustomResourceInstanceInfo, col: PrinterColumn): string => {
    const full = fullInstanceMap.get(`${inst.namespace || '-'}/${inst.name}`)
    const cell = (full?.printer_cells as PrinterCell[] | undefined)?.find((c) => c.name === col.name)
    return printerCellText(cell, tr('common.yes', 'Yes'), tr('common.no', 'No'))
  }

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    refreshList(queryClient, ['custom-resources', 'instances'], () => api.getAllCustomResourceInstances(true)))

  const showDynamicCols = kindFilter && printerColumns.length > 0
  const baseColCount = kindFilter ? 3 : 5 // name, ns, age when kind filtered; name, ns, kind, group, age otherwise
  const totalColCount = baseColCount + (showDynamicCols ? printerColumns.length : 0)

  return (
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))]">
      <PageHead
        className="items-center shrink-0"
        title={tr('crInstancesPage.title', 'Custom Resource Instances')}
        description={tr('crInstancesPage.subtitle', 'Browse all custom resource instances across CRDs.')}
        actions={
          <>
            <ActionButton onClick={handleRefresh} loading={isRefreshing} disabled={isRefreshing} title={tr('crInstancesPage.refreshTitle', 'Force refresh')} prefixIcon={<RefreshCw className="w-4 h-4" />}>
              {tr('crInstancesPage.refresh', 'Refresh')}
            </ActionButton>
          </>
        }
      />

      <RefreshFailure failure={refreshFailure} />

      <div className="flex flex-wrap gap-3 shrink-0">
        <SearchInput size="small" className="flex-1 min-w-[min(100%,18rem)]" placeholder={tr('crInstancesPage.searchPlaceholder', 'Search by name, namespace, kind, or group…')} aria-label={tr('crInstancesPage.searchPlaceholder', 'Search by name, namespace, kind, or group…')} value={searchQuery} onValueChange={setSearchQuery} />
        <Select
          size="small"
          className="min-w-[180px] flex-1 lg:flex-none"
          testId="cr-instances-kind"
          value={kindFilter}
          onChange={(v) => { setKindFilter(v); setSortKey(null) }}
          options={[
            { value: '', label: tr('crInstancesPage.allKinds', 'All kinds') },
            ...kindOptions,
          ]}
        />
      </div>

      <div className="grid grid-cols-3 gap-3 shrink-0">
        {summaryCards.map(([label, value]) => (
          <Stat key={label} label={label} value={value} />
        ))}
      </div>

      {readNotice.length > 0 && (
        <Callout tone="warning" role="status" data-testid="cr-instances-notice" className="shrink-0 space-y-1">
          {readNotice.map((line) => (
            <p key={line.text} data-testid={line.testId} title={line.title} className="flex items-start gap-3">
              {line.testId === 'cr-instances-forbidden'
                ? <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-fg-warning-contrast" />
                : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-fg-warning-contrast" />}
              <span className="min-w-0 break-words">{line.text}</span>
            </p>
          ))}
        </Callout>
      )}

      {searchQuery && (
        <p className="text-sm text-fg-neutral-muted shrink-0">
          {tr('crInstancesPage.matchCount', '{{count}} results match.', { count: filteredItems.length })}
        </p>
      )}

      {!followsKind && !isLoading && (
        <p data-testid="cr-not-live" className="text-sm text-fg-neutral-muted shrink-0">
          {tr('crInstancesPage.notLive', 'These rows do not update live. Choose a kind of up to {{max}} objects to follow it, or refresh.', { max: LIVE_ROWS_MAX })}
        </p>
      )}

      <Card ref={tableContainerRef} fill>
        <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
          <Table fixed minWidth={900}>
            <TableHead ref={theadRef}>
              <tr>
                <Th low width={160} {...sortHead('namespace')} sort={sortKey === 'namespace' && sortDir}>{tr('crInstancesPage.table.namespace', 'Namespace')}</Th>
                <Th {...sortHead('name')} sort={sortKey === 'name' && sortDir}>{tr('crInstancesPage.table.name', 'Name')}</Th>
                {!kindFilter && (
                  <>
                    <Th width={150} {...sortHead('kind')} sort={sortKey === 'kind' && sortDir}>{tr('crInstancesPage.table.kind', 'Kind')}</Th>
                    <Th width={180} className="col-optional" {...sortHead('group')} sort={sortKey === 'group' && sortDir}>{tr('crInstancesPage.table.group', 'Group')}</Th>
                  </>
                )}
                {showDynamicCols && printerColumns.map((col) => (
                  <Th key={col.name} data-col={`printer:${col.name}`} width={140} title={col.description || ''}>
                    <span className="inline-flex items-center gap-1 truncate">{col.name}</span>
                  </Th>
                ))}
                <Th low width={100} {...sortHead('age')} sort={sortKey === 'age' && sortDir}>{tr('crInstancesPage.table.age', 'Age')}</Th>
              </tr>
            </TableHead>
            <TableBody>
              {pagedItems.map((inst, idx) => (
                <tr
                      ref={idx === 0 ? firstRowRef : undefined}
                  key={`${inst.group}/${inst.kind}/${inst.namespace || '-'}/${inst.name}`}
                  className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                  {...openOnPress(() => openDetail({
                    kind: 'CustomResourceInstance',
                    name: inst.name,
                    namespace: inst.namespace || undefined,
                    rawJson: { kind: inst.kind, group: inst.group, version: inst.version, crd_name: inst.crd_name, scope: inst.scope },
                  }))}
                >
                  <td className="col-low py-3 px-4 text-xs font-mono" title={inst.namespace || undefined}>{inst.namespace || '-'}</td>
                  <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{inst.name}</span></td>
                  {!kindFilter && (
                    <>
                      <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{inst.kind}</span></td>
                      <td className="col-optional py-3 px-4 text-xs font-mono"><span className="block truncate">{inst.group}</span></td>
                    </>
                  )}
                  {showDynamicCols && printerColumns.map((col) => (
                    <td key={col.name} className="py-3 px-4 text-xs font-mono">
                      <span className="block truncate">{getColumnValue(inst, col)}</span>
                    </td>
                  ))}
                  <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(inst.created_at)}</td>
                </tr>
              ))}
              {isLoading && <TableSkeletonRows columns={totalColCount} label={t('common.loading')} />}

              {sortedItems.length === 0 && !isLoading && (
                <TableEmptyRow colSpan={totalColCount} resource="custom-resources" searching={!!searchQuery.trim()} />
              )}
            </TableBody>
              <TableFillerRows count={rowsPerPage - pagedItems.length} columnCount={totalColCount} />
          </Table>
        </div>

        <ListPager columnsId="custom-resources/instances" currentPage={currentPage} totalPages={totalPages} total={sortedItems.length} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
      </Card>
    </PageShell>
  )
}
