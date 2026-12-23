import { useCallback, useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Loader2, RefreshCw } from 'lucide-react'
import { api, type HelmReleaseSummary } from '@/services/api'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { useHelmWatchList } from '@/services/useHelmWatchList'
import { useCluster } from '@/contexts/ClusterContext'
import { inNamespaces, useNamespaceParam } from '@/hooks/useNamespaceParam'
import {
  sortReleases,
  type SortKey,
  type SortDir,
  type SummaryCard,
} from './releases/releaseHelpers'
import { useReleasesAISnapshot } from './releases/useReleasesAISnapshot'
import ReleaseFilters from './releases/ReleaseFilters'
import ReleaseTable from './releases/ReleaseTable'
import { isProtectedNamespaceError } from '@/utils/protectedNamespace'
import { RefreshFailure } from '@/components/RefreshFailure'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { NOT_COUNTED } from '@/utils/listCounts'
import { failureText } from '@/utils/failureText'

export default function HelmReleasesPage() {
  const { t } = useTranslation()
  const { currentCluster } = useCluster()
  const cluster = currentCluster || 'default'
  // the namespace sits in the address (?namespace=), as on the other list pages
  // two or more read the one stream of every namespace and the rows are cut to them here
  const [namespaceParam, setNamespaceParam, chosenNamespaces] = useNamespaceParam()
  const namespace = namespaceParam === 'all' ? '' : namespaceParam
  const [q, setQ] = useState<string>('')
  const [sortKey, setSortKey] = useState<SortKey>(null)
  const [sortDir, setSortDir] = useState<SortDir>('asc')
  const [currentPage, setCurrentPage] = useState(1)

  // Initial REST fetch primes the cache; the watch below keeps it fresh
  // event-by-event, so refetchInterval is gone and staleTime is Infinity.
  // The Refresh button reads the cluster again past the server's 30-second
  // list cache — the recovery hatch if the stream ever desyncs.
  // Cluster is part of the key so a switch is a distinct query (no cross-cluster
  // bleed) and the watch below writes events into the right cluster's cache.
  const queryKey = useMemo(
    () => ['helm-releases', cluster, namespace] as const,
    [cluster, namespace],
  )
  const queryClient = useQueryClient()
  const { refresh, failure: refreshFailure } = useRefresh(() =>
    refreshList(queryClient, queryKey, () => api.helm.listReleases({ ...(namespace ? { namespace } : {}), force_refresh: true })))

  // Another namespace or cluster waits for its own answer, as on first open: the releases of the one before are not
  // its releases. A list marked stale (its release changed on the detail page, a rollback, upgrade or uninstall, a read
  // that failed) is read past the server's 30 s cache when it is shown again: that read is on its way as the stream
  // opens, so the stream asks for no resync, and a release uninstalled outside Kubeast meanwhile stays in that cache.
  const { data, isLoading, isFetching, error } = useQuery({
    queryKey,
    queryFn: () => queryClient.getQueryState(queryKey)?.isInvalidated
      ? api.helm.listReleases({ ...(namespace ? { namespace } : {}), force_refresh: true })
      : api.helm.listReleases(namespace ? { namespace } : undefined),
    staleTime: Infinity,
  })

  // Helm keeps releases in Secrets, so a user whose cluster role cannot read
  // Secrets (a viewer) gets 403 from the list: say so instead of "no releases".
  const helmForbidden =
    (error as { response?: { status?: number } } | null)?.response?.status === 403
  // any other failure with no rows is not "no releases": the page says it could not read them, with the reason
  const listFailed = !helmForbidden && !!error && !Array.isArray(data)

  // When the stream says it missed something, the list is read past the server's 30 s cache of it, as Refresh reads it:
  // a release uninstalled outside Kubeast stays in that cache. A read of the list on its way answers for this one, and
  // one asked for while this one is on its way takes its place — the page's own read, from that cache: an answer that
  // is not this read's own is followed by one more read past the cache, as refreshList does, without stopping a Refresh.
  const readAgain = useCallback(() => {
    const read = async () => {
      for (let again = false; ; again = true) {
        const own: { answer?: HelmReleaseSummary[] } = {}
        const answer = await queryClient.fetchQuery({
          queryKey,
          queryFn: async () => {
            own.answer = await api.helm.listReleases({ ...(namespace ? { namespace } : {}), force_refresh: true })
            return own.answer
          },
          staleTime: 0,
        })
        if (again || answer === own.answer) return
      }
    }
    void read().catch(() => {})
  }, [queryClient, queryKey, namespace])

  useHelmWatchList({
    cluster,
    namespace: namespace || undefined,
    enabled: !isLoading && !helmForbidden,
    queryKey,
    onResync: readAgain,
  })

  const items: HelmReleaseSummary[] = useMemo(
    () => inNamespaces(data ?? [], chosenNamespaces, (r) => r.namespace) ?? [],
    [data, chosenNamespaces],
  )

  // Client-side name filtering only — the server already narrows by
  // namespace which is the big cardinality reducer. Keeping the text
  // filter local means typing does not thrash the API.
  const filtered = useMemo(() => {
    if (!q.trim()) return items
    const needle = q.trim().toLowerCase()
    return items.filter(
      (r) =>
        r.name.toLowerCase().includes(needle) ||
        r.chart.toLowerCase().includes(needle),
    )
  }, [items, q])

  // Stats count across *unfiltered* items so the header numbers stay
  // stable while the user narrows the table with the search box.
  const stats = useMemo(() => {
    let total = 0
    let deployed = 0
    let failed = 0
    let pending = 0
    let superseded = 0
    for (const r of items) {
      total += 1
      const s = r.status.toLowerCase()
      if (s === 'deployed') deployed += 1
      else if (s === 'failed') failed += 1
      else if (s.startsWith('pending')) pending += 1
      else if (s === 'superseded') superseded += 1
    }
    return { total, deployed, failed, pending, superseded }
  }, [items])

  const summaryCards = useMemo<SummaryCard[]>(() => {
    // a list the cluster refused counts nothing: the cards say "-", not 0
    const n = (v: number) => (helmForbidden || !Array.isArray(data) ? NOT_COUNTED : v)
    return [
      [t('helmReleases.stats.total'), n(stats.total), 'border-slate-700 bg-slate-900/50', 'text-slate-400'],
      [t('helmReleases.stats.deployed'), n(stats.deployed), 'border-slate-700 bg-slate-900/50', 'text-emerald-300'],
      [t('helmReleases.stats.failed'), n(stats.failed), 'border-slate-700 bg-slate-900/50', 'text-summary-text-failed'],
      [t('helmReleases.stats.pending'), n(stats.pending), 'border-slate-700 bg-slate-900/50', 'text-amber-300'],
      [t('helmReleases.stats.superseded'), n(stats.superseded), 'border-slate-700 bg-slate-900/50', 'text-slate-400'],
    ]
  }, [stats, t, helmForbidden, data])

  // The picker offers the cluster's namespaces, as the other list pages do: a list read for one namespace holds that
  // namespace only, so picking from it left no way to the others.
  const { data: namespaceList } = useQuery({
    queryKey: ['namespaces'],
    queryFn: () => api.getNamespaces(),
    staleTime: 30_000,
    enabled: !helmForbidden,
  })
  const namespaces = useMemo(() => {
    const set = new Set<string>((namespaceList ?? []).map((n) => n.name))
    for (const r of data ?? []) set.add(r.namespace)
    for (const n of chosenNamespaces) set.add(n)
    return Array.from(set).sort()
  }, [namespaceList, data, chosenNamespaces])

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
    // Third click on same column clears the sort — returns natural order.
    setSortKey(null)
  }

  const sorted = useMemo(
    () => sortReleases(filtered, sortKey, sortDir),
    [filtered, sortKey, sortDir],
  )

  const { containerRef: tableContainerRef, bodyRef: tableBodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({
    recalculationKey: sorted.length,
  })
  const totalPages = Math.max(1, Math.ceil(sorted.length / rowsPerPage))

  // Reset to page 1 when filters change so the user isn't stranded on
  // an out-of-range page after the result set shrinks.
  useEffect(() => {
    setCurrentPage(1)
  }, [q, namespace, chosenNamespaces])

  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages)
  }, [currentPage, totalPages])

  const paged = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sorted.slice(start, start + rowsPerPage)
  }, [sorted, currentPage, rowsPerPage])

  useReleasesAISnapshot({
    loaded: data !== undefined,
    error: helmForbidden || listFailed ? error : null,
    stats,
    paged,
    sortedCount: sorted.length,
    currentPage,
    rowsPerPage,
    namespace: chosenNamespaces.length > 1 ? chosenNamespaces.join(',') : namespace,
    searchQuery: q,
  })

  return (
    <div className="flex flex-col h-[calc(100vh-4rem-var(--app-bar-h,0px))] gap-4">
      <div className="page-head items-center shrink-0">
        <div>
          <h1 className="text-3xl font-semibold text-ink">{t('helmReleases.title')}</h1>
          <p className="mt-1 text-sm text-slate-400">{t('helmReleases.subtitle')}</p>
        </div>
        <button
          onClick={() => void refresh()}
          disabled={isFetching}
          className="btn btn-primary flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <RefreshCw className={`w-4 h-4 ${isFetching ? 'animate-spin' : ''}`} />
          {t('helmReleases.refresh')}
        </button>
      </div>

      <RefreshFailure failure={refreshFailure} />

      <ReleaseFilters
        searchQuery={q}
        onSearchChange={setQ}
        selectedNamespaces={chosenNamespaces}
        onNamespaceChange={setNamespaceParam}
        namespaces={namespaces}
      />

      {/* Stats row — counts come from full items, not filtered, so the
          header numbers stay stable when the search input narrows the
          table. */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3 shrink-0">
        {summaryCards.map(([label, value, boxClass, labelColor]) => (
          <div key={label} className={`rounded-lg border px-3 py-2.5 ${boxClass}`}>
            <div className={`text-xs leading-4 break-words ${labelColor}`}>{label}</div>
            <div className="mt-1 text-lg font-semibold text-ink">{value}</div>
          </div>
        ))}
      </div>

      {isLoading ? (
        <div className="flex items-center justify-center py-16 text-slate-400 flex-1">
          <Loader2 className="w-5 h-5 animate-spin" />
        </div>
      ) : helmForbidden ? (
        <div
          data-testid="helm-forbidden"
          className="flex items-center justify-center rounded-lg border border-hairline bg-slate-800 py-16 text-center text-notice-text-empty"
        >
          {isProtectedNamespaceError(error) ? t('helmReleases.protected') : t('helmReleases.forbidden')}
        </div>
      ) : listFailed ? (
        <div
          role="alert"
          data-testid="helm-read-failed"
          className="flex items-center justify-center rounded-lg border border-hairline bg-slate-800 px-4 py-16 text-center text-notice-text-failed break-words"
        >
          {t('common.readFailed', { defaultValue: 'Could not read the list: {{reason}}', reason: failureText(error) })}
        </div>
      ) : (
        <ReleaseTable
          paged={paged}
          sortedCount={sorted.length}
          searching={!!q.trim() && items.length > 0}
          sortKey={sortKey}
          sortDir={sortDir}
          onSort={handleSort}
          currentPage={currentPage}
          totalPages={totalPages}
          rowsPerPage={rowsPerPage}
          onPageChange={setCurrentPage}
          tableContainerRef={tableContainerRef}
          tableBodyRef={tableBodyRef}
          theadRef={theadRef}
          firstRowRef={firstRowRef}
        />
      )}
    </div>
  )
}
