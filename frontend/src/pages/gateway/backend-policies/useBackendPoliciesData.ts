import { useMemo } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '@/services/api'
import { useDescribeReads } from '@/services/pacedReads'
import { LIST_GATHER_MS, useKubeWatchList } from '@/services/useKubeWatchList'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { useAIContext } from '@/hooks/useAIContext'
import { useCanCreate } from '@/hooks/useCanCreate'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { useAppFilter } from '@/hooks/useAppFilter'
import { useKindServed } from '@/services/listStatusStore'
import { summarizeList } from '@/utils/aiContext/summarizeList'
import { buildResourceLink } from '@/utils/resourceLink'
import { countsOf } from '@/utils/listCounts'
import {
  applyWatchEvent,
  formatTargetRefs,
  parseAgeSeconds,
  type BackendPolicyLike,
  type SortKey,
} from './helpers'
import { namespaceSelect } from '@/hooks/useNamespaceParam'

export interface BackendPolicyConfig<T extends BackendPolicyLike> {
  kind: string
  /** Tuple prefix preserved verbatim for cache invalidation cross-module (e.g. ['gateway', 'backendtlspolicies']) */
  queryKeyPrefix: readonly [string, string]
  watchPath: (namespace: string) => string
  describeQueryKey: string
  permissionCreate: string
  list: (namespace: string, force: boolean) => Promise<T[]>
  listAll: (force: boolean) => Promise<T[]>
  aiSummaryLabel: string
}

interface UseParams<T extends BackendPolicyLike> {
  config: BackendPolicyConfig<T>
  searchQuery: string
  selectedNamespace: string
  /** the namespaces chosen (two or more are cut from the one read of every namespace) */
  selectedNamespaces: string[]
  sortKey: SortKey
  sortDir: 'asc' | 'desc'
  currentPage: number
}

export function useBackendPoliciesData<T extends BackendPolicyLike>({
  config,
  searchQuery,
  selectedNamespace,
  selectedNamespaces,
  sortKey,
  sortDir,
  currentPage,
}: UseParams<T>) {
  const queryClient = useQueryClient()
  const describes = useDescribeReads()

  const { data: namespaces } = useQuery({
    queryKey: ['namespaces'],
    queryFn: () => api.getNamespaces(),
    staleTime: 30000,
  })

  const queryKey = [...config.queryKeyPrefix, selectedNamespace]

  const { data: listedPolicies, isLoading } = useQuery({
    select: namespaceSelect(selectedNamespaces),
    queryKey,
    queryFn: () => (
      selectedNamespace === 'all'
        ? config.listAll(false)
        : config.list(selectedNamespace, false)
    ),
  })
  const appFilter = useAppFilter(config.queryKeyPrefix[1], { namespace: selectedNamespace, rows: listedPolicies, listKey: queryKey })
  const policies = appFilter.rows
  const served = useKindServed(config.queryKeyPrefix[1])
  const canCreate = useCanCreate(config.permissionCreate, { group: 'gateway.networking.k8s.io', resource: config.queryKeyPrefix[1], namespace: selectedNamespace }) && served

  useKubeWatchList({
    enabled: true,
    queryKey,
    path: config.watchPath(selectedNamespace),
    query: 'watch=1',
    applyEvent: (prev, event) => applyWatchEvent<T>(prev as T[] | undefined, event),
    gatherEveryMs: LIST_GATHER_MS,
    onEvent: (event) => {
      if (event?.type === 'DELETED') return
      const name = event?.object?.name || event?.object?.metadata?.name
      const ns = event?.object?.namespace || event?.object?.metadata?.namespace
      if (name && ns) {
        describes.changed([config.describeQueryKey, ns, name])
      }
    },
  })

  const filteredPolicies = useMemo(() => {
    if (!Array.isArray(policies)) return [] as T[]
    if (!searchQuery.trim()) return policies as T[]
    const q = searchQuery.toLowerCase()
    return (policies as T[]).filter((item) => (
      item.name.toLowerCase().includes(q)
      || item.namespace.toLowerCase().includes(q)
      || formatTargetRefs(item).toLowerCase().includes(q)
    ))
  }, [policies, searchQuery])

  const summary = useMemo(() => {
    const total = filteredPolicies.length
    let accepted = 0
    let withTargetRefs = 0
    for (const item of filteredPolicies) {
      if ((item.target_refs || []).length > 0) withTargetRefs += 1
      const conds = Array.isArray(item.conditions) ? item.conditions : []
      const acc = conds.find((c) => c.type === 'Accepted')
      if (acc && acc.status === 'True') accepted += 1
    }
    return { total, accepted, withTargetRefs }
  }, [filteredPolicies])
  const cards = countsOf(policies, summary)

  const sortedPolicies = useMemo(() => {
    if (!sortKey) return filteredPolicies
    const list = [...filteredPolicies]
    const getValue = (item: T): string | number => {
      switch (sortKey) {
        case 'name': return item.name
        case 'namespace': return item.namespace
        case 'targetRef': return formatTargetRefs(item)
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
  }, [filteredPolicies, sortDir, sortKey])

  const adaptive = useAdaptiveTable({ recalculationKey: sortedPolicies.length })
  const { rowsPerPage } = adaptive
  const totalPages = Math.max(1, Math.ceil(sortedPolicies.length / Math.max(rowsPerPage, 1)))

  const pagedPolicies = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sortedPolicies.slice(start, start + rowsPerPage)
  }, [sortedPolicies, currentPage, rowsPerPage])

  const aiSnapshot = useMemo(() => {
    if (!Array.isArray(policies)) return null
    const nsLabel = selectedNamespaces.length > 1 ? selectedNamespaces.join(', ') : selectedNamespace === 'all' ? 'all namespaces' : selectedNamespace
    const total = policies.length
    return {
      source: 'base' as const,
      summary: `${nsLabel} ${config.aiSummaryLabel}: ${total}`,
      data: {
        filters: { namespace: selectedNamespaces.length > 1 ? selectedNamespaces.join(',') : selectedNamespace, search: searchQuery || undefined, ...appFilter.ai.filters },
        ...appFilter.ai.data,
        stats: { total },
        ...summarizeList(pagedPolicies as unknown as Record<string, unknown>[], {
          total: sortedPolicies.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'namespace', 'target_refs'],
          linkBuilder: (p) => {
            const pol = p as unknown as BackendPolicyLike
            return buildResourceLink(config.kind, pol.namespace, pol.name)
          },
        }),
      },
    }
  }, [policies, pagedPolicies, sortedPolicies.length, currentPage, rowsPerPage, selectedNamespace, selectedNamespaces, searchQuery, config.aiSummaryLabel, config.kind, appFilter.ai])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    appFilter.refresh(() => refreshList(queryClient, queryKey, () => selectedNamespace === 'all'
      ? config.listAll(true)
      : config.list(selectedNamespace, true))))

  return {
    namespaces,
    canCreate,
    served,
    appFilter,
    isLoading,
    isRefreshing,
    handleRefresh,
    refreshFailure,
    filteredPolicies,
    sortedPolicies,
    pagedPolicies,
    summary,
    cards,
    rowsPerPage,
    totalPages,
    tableContainerRef: adaptive.containerRef,
    tableBodyRef: adaptive.bodyRef,
    theadRef: adaptive.theadRef,
    firstRowRef: adaptive.firstRowRef,
    queryClient,
    queryKey,
  }
}
