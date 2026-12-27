import { useCallback, useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type GatewayPolicyItem, type GatewayPolicyKindInfo } from '@/services/api'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { ageSeconds as parseAgeSeconds, formatAge } from '@/utils/time'
import { ListPager } from '@/components/ui/TablePagination'
import { Table, TableBody, TableFillerRows, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { useAIContext } from '@/hooks/useAIContext'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { RefreshFailure } from '@/components/RefreshFailure'
import { summarizeList } from '@/utils/aiContext/summarizeList'
import { buildResourceLink } from '@/utils/resourceLink'
import { RefreshCw } from '@/components/ui/icons'
import Select from '@/components/ui/Select'
import { countsOf } from '@/utils/listCounts'
import { openOnPress } from '@/components/openOnPress'
import { ActionButton } from '@/components/ui/ActionButton'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import { Stat } from '@/components/ui/Stat'
import type { Tone } from '@/components/ui/badgeTone'
import { SearchInput } from '@/components/ui/SearchInput'
import { Badge } from '@/components/ui/Badge'
import { Card } from '@/components/ui/Card'

// Gateway → Policies: one table of every policy object attached to Gateway
// API resources, whichever implementation owns the kind (label-discovered
// CRDs, the Envoy Gateway / Istio built-in table, configured extras). Rows
// open the generic custom-resource drawer (describe / YAML / delete); the
// upstream BackendTLSPolicy has its own drawer.

type SortKey = null | 'kind' | 'name' | 'namespace' | 'target' | 'age'
type SummaryCard = [label: string, value: number | string, tone?: Tone]
// a kind is its Kind within its group: two implementations may name a policy kind alike
const kindKey = (k: { group: string; kind: string }) => `${k.group}/${k.kind}`

const QUERY_KEY = ['gateway', 'policies'] as const

function formatPolicyTargets(item: GatewayPolicyItem): string {
  const targets = item.targets || []
  if (targets.length === 0) return '-'
  return targets
    .map((t) => {
      const ns = t.namespace ? `${t.namespace}/` : ''
      const section = t.section ? `#${t.section}` : ''
      return `${t.kind || '?'} ${ns}${t.name || ''}${section}`
    })
    .join(', ')
}

export default function Policies() {
  const queryClient = useQueryClient()
  const { t } = useTranslation()
  const tr = useCallback((key: string, fallback: string, options?: Record<string, any>) => t(key, { defaultValue: fallback, ...options }), [t])
  const { open: openDetail } = useResourceDetail()

  const [searchQuery, setSearchQuery] = useState('')
  const [kindFilter, setKindFilter] = useState('')
  const [namespaceFilter, setNamespaceFilter] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>(null)
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [currentPage, setCurrentPage] = useState(1)

  const { data, isLoading } = useQuery({
    queryKey: QUERY_KEY,
    queryFn: () => api.getAllGatewayPolicies(),
  })
  const items = useMemo(() => (Array.isArray(data?.items) ? data.items : []), [data])
  const kinds = useMemo<GatewayPolicyKindInfo[]>(() => (Array.isArray(data?.kinds) ? data.kinds : []), [data])

  // the Kind alone names a kind; one two groups share is named with its group
  const sharedKinds = useMemo(() => {
    const groups = new Map<string, Set<string>>()
    for (const k of kinds) groups.set(k.kind, (groups.get(k.kind) ?? new Set()).add(k.group))
    return new Set([...groups].filter(([, g]) => g.size > 1).map(([kind]) => kind))
  }, [kinds])
  const kindLabel = useCallback((k: { group: string; kind: string }) => (sharedKinds.has(k.kind) ? `${k.kind} (${k.group})` : k.kind), [sharedKinds])
  const kindOptions = useMemo(() => {
    const seen = new Map<string, GatewayPolicyItem>()
    for (const i of items) if (!seen.has(kindKey(i))) seen.set(kindKey(i), i)
    return [...seen.values()].map((i) => ({ value: kindKey(i), label: kindLabel(i) })).sort((a, b) => a.label.localeCompare(b.label))
  }, [items, kindLabel])
  const uniqueNamespaces = useMemo(() => Array.from(new Set(items.map((i) => i.namespace).filter(Boolean))).sort(), [items])

  const filteredItems = useMemo(() => {
    let result = items
    if (kindFilter) result = result.filter((i) => kindKey(i) === kindFilter)
    if (namespaceFilter) result = result.filter((i) => i.namespace === namespaceFilter)
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase()
      result = result.filter((i) => (
        i.name.toLowerCase().includes(q)
        || (i.namespace || '').toLowerCase().includes(q)
        || i.kind.toLowerCase().includes(q)
        || i.group.toLowerCase().includes(q)
        || formatPolicyTargets(i).toLowerCase().includes(q)
      ))
    }
    return result
  }, [items, kindFilter, namespaceFilter, searchQuery])

  const summary = useMemo(() => {
    const kindSet = new Set<string>()
    let accepted = 0
    for (const i of filteredItems) {
      kindSet.add(kindKey(i))
      if (i.accepted === true) accepted += 1
    }
    return { total: filteredItems.length, kinds: kindSet.size, accepted }
  }, [filteredItems])
  const cards = countsOf(data?.items, summary)

  const summaryCards = useMemo<SummaryCard[]>(
    () => [
      [tr('policiesPage.stats.total', 'Total'), cards.total],
      [tr('policiesPage.stats.kinds', 'Kinds'), cards.kinds],
      [tr('policiesPage.stats.accepted', 'Accepted'), cards.accepted, 'positive'],
    ],
    [cards.total, cards.kinds, cards.accepted, tr],
  )

  const handleSort = (key: NonNullable<SortKey>) => {
    if (sortKey !== key) { setSortKey(key); setSortDir('asc'); return }
    if (sortDir === 'asc') { setSortDir('desc'); return }
    setSortKey(null)
  }

  const sortedItems = useMemo(() => {
    if (!sortKey) return filteredItems
    const list = [...filteredItems]
    const getValue = (i: GatewayPolicyItem): string | number => {
      switch (sortKey) {
        case 'kind': return i.kind
        case 'name': return i.name
        case 'namespace': return i.namespace || ''
        case 'target': return formatPolicyTargets(i)
        case 'age': return parseAgeSeconds(i.created_at)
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

  useEffect(() => { setCurrentPage(1) }, [searchQuery, kindFilter, namespaceFilter])
  useEffect(() => { if (currentPage > totalPages) setCurrentPage(totalPages) }, [currentPage, totalPages])

  const pagedItems = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sortedItems.slice(start, start + rowsPerPage)
  }, [sortedItems, currentPage, rowsPerPage])

  const aiSnapshot = useMemo(() => {
    if (!data) return null
    // a kind the cluster refused or could not list comes with a count of 0 beside its `error`: named as its chip names it, not counted
    const forbiddenKinds = kinds.filter((k) => k.error === 'forbidden').map(kindLabel)
    const failedKinds = kinds.filter((k) => k.error && k.error !== 'forbidden').map((k) => ({ kind: kindLabel(k), reason: k.error }))
    return {
      source: 'base' as const,
      summary: `Gateway policies${data.labelled_error ? ' (kinds registered by label were not listed)' : ''}: ${items.length}${kindFilter ? ` · ${kindFilter}` : ''}${forbiddenKinds.length ? ` · kinds without permission to view: ${forbiddenKinds.join(', ')}` : ''}${failedKinds.length ? ` · kinds that could not be loaded: ${failedKinds.map((f) => f.kind).join(', ')}` : ''}`,
      data: {
        filters: { kind: kindFilter || undefined, namespace: namespaceFilter || undefined, search: searchQuery || undefined },
        stats: { total: items.length, kinds: kinds.map((k) => `${kindLabel(k)} (${k.source}, ${k.error ? (k.error === 'forbidden' ? 'no permission' : 'not read') : k.count})`) },
        forbidden_kinds: forbiddenKinds.length ? forbiddenKinds : undefined,
        failed_kinds: failedKinds.length ? failedKinds : undefined,
        ...summarizeList(pagedItems as unknown as Record<string, unknown>[], {
          total: sortedItems.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['kind', 'name', 'namespace', 'targets', 'accepted'],
          linkBuilder: (i) => {
            const p = i as unknown as GatewayPolicyItem
            return buildResourceLink(p.kind, p.namespace, p.name, `${p.group}/${p.version}`)
          },
        }),
      },
    }
  }, [data, items, kinds, kindLabel, pagedItems, sortedItems.length, currentPage, rowsPerPage, kindFilter, namespaceFilter, searchQuery])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(async () => {
    await refreshList(queryClient, QUERY_KEY, () => api.getAllGatewayPolicies())
  })

  const sourceLabel = (source: string) => {
    if (source === 'label') return tr('policiesPage.source.label', 'labelled CRD')
    if (source === 'configured') return tr('policiesPage.source.configured', 'configured')
    return tr('policiesPage.source.builtin', 'built-in')
  }

  const columnCount = 6

  return (
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))] gap-4">
      <PageHead
        className="items-center shrink-0"
        title={tr('policiesPage.title', 'Policies')}
        description={tr('policiesPage.subtitle', 'Policies attached to Gateway API objects, from every implementation installed on the cluster.')}
        actions={
          <ActionButton
            onClick={handleRefresh}
            disabled={isRefreshing}
            title={tr('policiesPage.refreshTitle', 'Force refresh')}
            loading={isRefreshing}
            prefixIcon={<RefreshCw className="w-4 h-4" />}
          >
            {tr('policiesPage.refresh', 'Refresh')}
          </ActionButton>
        }
      />

      <RefreshFailure failure={refreshFailure} />

      <div className="flex flex-wrap gap-3 shrink-0">
        <SearchInput
          size="small"
          className="flex-1 min-w-[min(100%,18rem)]"
          placeholder={tr('policiesPage.searchPlaceholder', 'Search by name, namespace, kind, group, or target…')}
          aria-label={tr('policiesPage.searchPlaceholder', 'Search by name, namespace, kind, group, or target…')}
          value={searchQuery}
          onValueChange={setSearchQuery}
        />
        <Select
          size="small"
          className="min-w-[180px] flex-1 lg:flex-none"
          testId="policies-kind"
          value={kindFilter}
          onChange={setKindFilter}
          options={[{ value: '', label: tr('policiesPage.allKinds', 'All kinds') }, ...kindOptions]}
        />
        <Select
          size="small"
          className="min-w-[180px] flex-1 lg:flex-none"
          testId="policies-namespace"
          value={namespaceFilter}
          onChange={setNamespaceFilter}
          options={[{ value: '', label: tr('policiesPage.allNamespaces', 'All namespaces') }, ...uniqueNamespaces.map((ns) => ({ value: ns, label: ns }))]}
        />
      </div>

      <div className="grid grid-cols-3 gap-3 shrink-0">
        {summaryCards.map(([label, value, tone]) => (
          <Stat key={label} label={label} value={value} tone={tone} />
        ))}
      </div>

      {/* Which kinds were scanned, where each came from, and any the caller may not list */}
      <div className="flex flex-wrap items-center gap-2 shrink-0 text-xs" data-testid="policy-kinds">
        <span className="text-fg-neutral-muted">{tr('policiesPage.kinds.title', 'Scanned kinds')}:</span>
        {!isLoading && kinds.length === 0 && (
          <span className="text-fg-neutral-subtle">{tr('policiesPage.kinds.none', 'No policy kinds are installed on this cluster.')}</span>
        )}
        {kinds.map((k) => (
          <Badge
            key={`${k.group}/${k.plural}`}
            data-testid={k.error ? (k.error === 'forbidden' ? 'policy-kind-refused' : 'policy-kind-failed') : undefined}
            title={`${k.plural}.${k.group}/${k.version} · ${sourceLabel(k.source)}${k.error ? ` · ${k.error}` : ''}`}
            variant="outline"
            tone={k.error ? 'warning' : 'neutral'}
            className="gap-1"
          >
            <span className="font-mono break-all">{kindLabel(k)}</span>
            <span className="text-fg-neutral-subtle">{k.error ? (k.error === 'forbidden' ? tr('policiesPage.kinds.forbidden', 'no permission') : k.error) : k.count}</span>
          </Badge>
        ))}
      </div>
      {data?.labelled_error && (
        <p className="text-xs text-fg-warning shrink-0" role="status" data-testid="policy-labelled-unread">
          {data.labelled_error === 'forbidden'
            ? tr('policiesPage.kinds.labelledForbidden', 'You may not list CustomResourceDefinitions, so policy kinds registered by label are not looked for.')
            : tr('policiesPage.kinds.labelledFailed', 'Policy kinds registered by label could not be listed: {{reason}}', { reason: data.labelled_error })}
        </p>
      )}

      {searchQuery && (
        <p className="text-sm text-fg-neutral-muted shrink-0">
          {tr('policiesPage.matchCount', '{{count}} results match.', { count: filteredItems.length })}
        </p>
      )}

      <Card ref={tableContainerRef} fill>
        <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
          <Table minWidth={900} fixed>
            <TableHead ref={theadRef}>
              <tr>
                <Th className="w-[190px]" data-col="kind" sort={sortKey === 'kind' && sortDir} onSort={() => handleSort('kind')}>
                  {tr('policiesPage.table.kind', 'Kind')}
                </Th>
                <Th data-col="name" sort={sortKey === 'name' && sortDir} onSort={() => handleSort('name')}>
                  {tr('policiesPage.table.name', 'Name')}
                </Th>
                <Th className="w-[160px]" data-col="namespace" sort={sortKey === 'namespace' && sortDir} onSort={() => handleSort('namespace')}>
                  {tr('policiesPage.table.namespace', 'Namespace')}
                </Th>
                <Th data-col="target" sort={sortKey === 'target' && sortDir} onSort={() => handleSort('target')}>
                  {tr('policiesPage.table.target', 'Target')}
                </Th>
                <Th className="w-[110px]">{tr('policiesPage.table.accepted', 'Accepted')}</Th>
                <Th low className="w-[100px]" data-col="age" sort={sortKey === 'age' && sortDir} onSort={() => handleSort('age')}>
                  {tr('policiesPage.table.age', 'Age')}
                </Th>
              </tr>
            </TableHead>
            <TableBody>
              {pagedItems.map((item, idx) => (
                <tr
                  ref={idx === 0 ? firstRowRef : undefined}
                  key={`${item.group}/${item.kind}/${item.namespace || '-'}/${item.name}`}
                  className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                  {...openOnPress(() => openDetail(item.group === 'gateway.networking.k8s.io' && item.kind === 'BackendTLSPolicy'
                    ? { kind: 'BackendTLSPolicy', name: item.name, namespace: item.namespace }
                    : {
                        kind: 'CustomResourceInstance',
                        name: item.name,
                        namespace: item.namespace || undefined,
                        rawJson: { kind: item.kind, group: item.group, version: item.version, crd_name: `${item.plural}.${item.group}`, scope: item.scope },
                      }))}
                >
                  <td className="py-3 px-4 text-xs font-mono" title={`${item.plural}.${item.group}/${item.version}`}><span className="block truncate">{kindLabel(item)}</span></td>
                  <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{item.name}</span></td>
                  <td className="py-3 px-4 text-xs"><span className="block truncate">{item.namespace || '-'}</span></td>
                  <td className="py-3 px-4 text-xs font-mono"><span className="block truncate" title={formatPolicyTargets(item)}>{formatPolicyTargets(item)}</span></td>
                  <td className="py-3 px-4 text-xs">
                    {item.accepted === true && <span className="text-fg-positive-contrast">{tr('policiesPage.accepted.yes', 'Yes')}</span>}
                    {item.accepted === false && <span className="text-fg-critical-contrast">{tr('policiesPage.accepted.no', 'No')}</span>}
                    {item.accepted === undefined && <span className="text-fg-neutral-subtle">-</span>}
                  </td>
                  <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(item.created_at)}</td>
                </tr>
              ))}
              {isLoading && <TableSkeletonRows columns={columnCount} label={tr('common.loading', 'Loading…')} />}
              {sortedItems.length === 0 && !isLoading && (
                <TableEmptyRow colSpan={columnCount} resource="gateway-policies" searching={!!searchQuery.trim()} />
              )}
            </TableBody>
            <TableFillerRows count={rowsPerPage - pagedItems.length - (isLoading ? 5 : 0)} columnCount={columnCount} />
          </Table>
        </div>

        <ListPager columnsId="gateway/policies" currentPage={currentPage} totalPages={totalPages} total={sortedItems.length} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
      </Card>
    </PageShell>
  )
}
