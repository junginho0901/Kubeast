import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api } from '@/services/api'
import type { AdmissionPolicyInfo } from '@/services/api/types'
import { ListFilterRow } from '@/components/ListFilterRow'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { ageSeconds as parseAgeSeconds, formatAge } from '@/utils/time'
import { ListPager } from '@/components/ui/TablePagination'
import { useAIContext } from '@/hooks/useAIContext'
import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { useAppFilter } from '@/hooks/useAppFilter'
import { RefreshFailure } from '@/components/RefreshFailure'
import { summarizeList } from '@/utils/aiContext/summarizeList'
import { buildResourceLink } from '@/utils/resourceLink'
import { RefreshCw } from '@/components/ui/icons'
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

// Cluster → Validating / Mutating Admission Policies: the admissionregistration.k8s.io/v1
// policies with their bindings, read-only (create and edit go through YAML).
// A cluster without the v1 API lists nothing and says "not installed".

export type AdmissionPolicyKind = 'ValidatingAdmissionPolicy' | 'MutatingAdmissionPolicy'
type SortKey = null | 'name' | 'rules' | 'bindings' | 'age'

const PLURAL: Record<AdmissionPolicyKind, string> = {
  ValidatingAdmissionPolicy: 'validatingadmissionpolicies',
  MutatingAdmissionPolicy: 'mutatingadmissionpolicies',
}

function rulesOf(item: AdmissionPolicyInfo): number {
  return item.validations_count ?? item.mutations_count ?? 0
}

function toRawJson(kind: AdmissionPolicyKind, item: AdmissionPolicyInfo): Record<string, unknown> {
  return {
    apiVersion: 'admissionregistration.k8s.io/v1',
    kind,
    metadata: { name: item.name, labels: item.labels || {}, creationTimestamp: item.created_at },
  }
}

export default function AdmissionPolicies({ kind }: { kind: AdmissionPolicyKind }) {
  const queryClient = useQueryClient()
  const { t } = useTranslation()
  const policiesReadOnly = !!useClusterFeatures().data?.admissionPolicies?.readOnly
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })
  const { open: openDetail } = useResourceDetail()
  const validating = kind === 'ValidatingAdmissionPolicy'
  const plural = PLURAL[kind]
  const ns = validating ? 'admissionPolicies.validating' : 'admissionPolicies.mutating'

  const [searchQuery, setSearchQuery] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>(null)
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [currentPage, setCurrentPage] = useState(1)

  const fetchList = (force: boolean) =>
    validating ? api.getValidatingAdmissionPolicies(force) : api.getMutatingAdmissionPolicies(force)
  const { data: listedItems, isLoading } = useQuery({
    queryKey: ['cluster', plural],
    queryFn: () => fetchList(false),
  })
  const appFilter = useAppFilter(plural, { namespace: 'all', rows: listedItems, listKey: ['cluster', plural] })
  const items = appFilter.rows

  const filtered = useMemo(() => {
    if (!Array.isArray(items)) return [] as AdmissionPolicyInfo[]
    if (!searchQuery.trim()) return items
    const q = searchQuery.toLowerCase()
    return items.filter((item) => item.name.toLowerCase().includes(q) || item.bindings.some((b) => b.toLowerCase().includes(q)))
  }, [items, searchQuery])

  const summary = useMemo(() => ({
    total: filtered.length,
    bindings: filtered.reduce((n, item) => n + item.bindings_count, 0),
  }), [filtered])
  const cards = countsOf(items, summary)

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

  const sorted = useMemo(() => {
    if (!sortKey) return filtered
    const list = [...filtered]
    const getValue = (item: AdmissionPolicyInfo): string | number => {
      switch (sortKey) {
        case 'name': return item.name
        case 'rules': return rulesOf(item)
        case 'bindings': return item.bindings_count
        case 'age': return parseAgeSeconds(item.created_at)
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
  }, [filtered, sortDir, sortKey])

  const { containerRef: tableContainerRef, bodyRef: tableBodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({
    recalculationKey: sorted.length,
  })
  const totalPages = Math.max(1, Math.ceil(sorted.length / rowsPerPage))

  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery, appFilter.app])

  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages)
  }, [currentPage, totalPages])

  const paged = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sorted.slice(start, start + rowsPerPage)
  }, [sorted, currentPage, rowsPerPage])

  const aiSnapshot = useMemo(() => {
    if (!Array.isArray(items)) return null
    return {
      source: 'base' as const,
      summary: `${kind}: ${items.length}`,
      data: {
        filters: { search: searchQuery || undefined, ...appFilter.ai.filters },
        ...appFilter.ai.data,
        stats: { total: items.length, bindings: items.reduce((n, item) => n + item.bindings_count, 0) },
        ...summarizeList(paged as unknown as Record<string, unknown>[], {
          total: sorted.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'failure_policy', 'param_kind', 'bindings_count', validating ? 'validations_count' : 'mutations_count'],
          linkBuilder: (w) => buildResourceLink(kind, undefined, (w as unknown as AdmissionPolicyInfo).name),
        }),
      },
    }
  }, [items, paged, sorted.length, currentPage, rowsPerPage, searchQuery, kind, validating, appFilter.ai])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    appFilter.refresh(() => refreshList(queryClient, ['cluster', plural], () => fetchList(true))))

  const columnCount = 6
  return (
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))]">
      <PageHead
        className="items-center shrink-0"
        title={
          validating
          ? tr('admissionPolicies.validating.title', 'Validating Admission Policies')
          : tr('admissionPolicies.mutating.title', 'Mutating Admission Policies')
        }
        description={<>
          {validating
          ? tr('admissionPolicies.validating.subtitle', 'CEL policies that validate API requests in the API server, with their bindings. Read-only here; create or change them through YAML.')
          : tr('admissionPolicies.mutating.subtitle', 'CEL policies that mutate API requests in the API server, with their bindings. Read-only here; create or change them through YAML.')}
          {policiesReadOnly && <> {tr('admissionPolicies.readOnlyOn', 'In this installation YAML apply is off for policies too (features.admissionPolicies.readOnly): change them in Git.')}</>}
        </>}
        actions={
          <ActionButton
            onClick={handleRefresh}
            title={tr('admissionPolicies.refreshTitle', 'Force refresh')}
            loading={isRefreshing}
            prefixIcon={<RefreshCw className="w-4 h-4" />}
          >
            {tr('admissionPolicies.refresh', 'Refresh')}
          </ActionButton>
        }
      />

      <RefreshFailure failure={refreshFailure} />

      <ListFilterRow
        search={
          <SearchInput size="small"
            aria-label={tr('admissionPolicies.searchPlaceholder', 'Search by policy or binding name…')}
            placeholder={tr('admissionPolicies.searchPlaceholder', 'Search by policy or binding name…')}
            value={searchQuery}
            onValueChange={setSearchQuery}
            data-testid="admission-policies-search"
            className="w-full"
          />
        }
        app={appFilter.picker}
      />

      {appFilter.notes}

      <div className="grid grid-cols-2 gap-3 shrink-0">
        <Stat label={tr('admissionPolicies.stats.total', 'Total policies')} value={<span data-testid="admission-policies-total">{cards.total}</span>} />
        <Stat label={tr('admissionPolicies.stats.bindings', 'Total bindings')} value={cards.bindings} />
      </div>

      {searchQuery && (
        <p className="text-sm text-fg-neutral-muted shrink-0">
          {tr('admissionPolicies.matchCount', '{{count}} polic{{suffix}} match.', {
            count: filtered.length,
            suffix: filtered.length === 1 ? 'y' : 'ies',
          })}
        </p>
      )}

      {!appFilter.failed && (
        <Card ref={tableContainerRef} fill>
          <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
            <Table fixed minWidth={760} data-testid="admission-policies-table">
              <TableHead ref={theadRef}>
                <tr>
                  <Th width={320} sort={sortKey === 'name' && sortDir} onSort={() => handleSort('name')} data-col="name">{tr('admissionPolicies.table.name', 'Name')}</Th>
                  <Th width={110} sort={sortKey === 'rules' && sortDir} onSort={() => handleSort('rules')} data-col="rules">{validating ? tr('admissionPolicies.table.validations', 'Validations') : tr('admissionPolicies.table.mutations', 'Mutations')}</Th>
                  <Th width={220} className="col-optional">{tr('admissionPolicies.table.paramKind', 'Param kind')}</Th>
                  <Th width={100} sort={sortKey === 'bindings' && sortDir} onSort={() => handleSort('bindings')} data-col="bindings">{tr('admissionPolicies.table.bindings', 'Bindings')}</Th>
                  <Th width={120}>{tr('admissionPolicies.table.failurePolicy', 'Failure policy')}</Th>
                  <Th low width={100} sort={sortKey === 'age' && sortDir} onSort={() => handleSort('age')} data-col="age">{tr('admissionPolicies.table.age', 'Age')}</Th>
                </tr>
              </TableHead>
              <TableBody>
                {paged.map((item, idx) => (
                  <tr
                    ref={idx === 0 ? firstRowRef : undefined}
                    key={item.name}
                    data-testid="admission-policy-row"
                    className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                    {...openOnPress(() => openDetail({ kind, name: item.name, rawJson: toRawJson(kind, item) }))}
                  >
                    <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{item.name}</span></td>
                    <td className="py-3 px-4 text-xs font-mono">{rulesOf(item)}</td>
                    <td className="col-optional py-3 px-4 text-xs font-mono"><span className="block truncate" title={item.param_kind || undefined}>{item.param_kind || '-'}</span></td>
                    <td className="py-3 px-4 text-xs font-mono" title={item.bindings.join(', ') || undefined}>{item.bindings_count}</td>
                    <td className="py-3 px-4 text-xs">{item.failure_policy}</td>
                    <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(item.created_at)}</td>
                  </tr>
                ))}
                {(isLoading || appFilter.reading) && <TableSkeletonRows columns={columnCount} label={t('common.loading')} />}
                {sorted.length === 0 && !isLoading && !appFilter.reading && (
                  <TableEmptyRow colSpan={columnCount} resource={plural} searching={!!searchQuery.trim() || !!appFilter.app} />
                )}
              </TableBody>
              <TableFillerRows count={rowsPerPage - paged.length} columnCount={columnCount} />
            </Table>
          </div>
          <ListPager columnsId="cluster/admission-policies" currentPage={currentPage} totalPages={totalPages} total={sorted.length} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
        </Card>
      )}
      <span className="hidden" data-testid="admission-policies-kind">{ns}</span>
    </PageShell>
  )
}
