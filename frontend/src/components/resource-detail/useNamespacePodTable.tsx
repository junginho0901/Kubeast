import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { api, isForbiddenError } from '@/services/api'
import type { PodInfo, PodListRow, PodPage } from '@/services/api'
import { podPagePollEvery } from '@/services/podPageRead'
import { noteRead } from '@/services/refusedDown'
import { LIST_GATHER_MS, useKubeWatchList } from '@/services/useKubeWatchList'
import { applyPodWatchEvent } from '@/pages/workloads/pods/podWatchNormalize'
import { Tx } from './DetailCommon'
import { drawerPodsKey, drawerPodsRead, pagerNav, useServerPodPage, type ServerPodFilter } from './useServerPods'
import { PodPageNotFiltered, isClientError, podPageApplied, podTableNote, podTableReadEvery, podTableReadsPages, podTableReadsWhole, podTableShows } from './namespacePodTable'
import { isClusterCredentialsRefused } from '@/utils/clusterRefused'

const PAGE_SIZE = 10

// The tables whose pods were refused and have not been read since, per client: a refusal stays until a pod read answers.
// A 502 or a wait after the 403 is no word that the person may read the pods again.
const refusedTables = new WeakMap<QueryClient, Set<string>>()

export type PodTableRow = PodListRow | PodInfo

// A drawer's table of the pods that use its object: whole and live when the server's first page says they are few, else the server's pages (namespacePodTable.ts).
export function useNamespacePodTable(options: {
  enabled: boolean
  namespace: string
  // what the server keeps, the same pods as `keeps`
  filter: Omit<ServerPodFilter, 'namespace'>
  // the whole read's key, and what the table keeps of it
  queryKey: unknown[]
  keeps: (pod: PodInfo) => boolean
  // the whole read's label selector, which its watch takes too
  selector?: string
  // false: the whole read is read when the table opens and not followed
  follows?: boolean
  staleTime?: number
  // past this many pods it reads pages (POD_TABLE_WATCH_MAX when not given)
  line?: number
}): {
  items: PodTableRow[]
  total: number
  loading: boolean
  /** No pods were read (on its way, failed or refused with nothing held): `total` is no count then (`podsCount`, `PodsReadNote`). */
  unread: boolean
  /** The failure of the read the table stands on, with or without rows held from before. */
  error: unknown
  /** The pods were refused (403) by the page read or the whole read, and no pod read has answered since. */
  refused: boolean
  nav: ReactNode
  note: ReactNode
  // what the rows shown come from: every kept row of the whole read, or the server's page
  whole?: PodInfo[]
  page?: PodPage
} {
  const { enabled, namespace, selector, queryKey, keeps, follows = true, staleTime = 5_000, line } = options
  const client = useQueryClient()
  const bySelector = selector !== undefined
  const serverFilter: ServerPodFilter | null = enabled ? { namespace, ...options.filter } : null
  const tableKey = JSON.stringify(serverFilter)
  // the page read and the whole read are one read of these pods: a refusal of either leaves no rows of the other
  noteRead(queryKey, drawerPodsRead(serverFilter))
  const [page, setPage] = useState(1)
  useEffect(() => setPage(1), [tableKey])

  // Once it reads pages it keeps to them while it shows this object.
  const [pagesFor, setPagesFor] = useState<string | null>(null)
  const firstPage = enabled ? client.getQueryData<PodPage>(drawerPodsKey(serverFilter, 1, PAGE_SIZE)) : undefined
  const heldNow = enabled ? client.getQueryData<PodInfo[]>(queryKey) : undefined
  const pagesWanted = pagesFor === tableKey || podTableReadsPages({ answered: firstPage, held: heldNow?.length }, bySelector, line)

  const pageQuery = useServerPodPage(serverFilter, pagesWanted ? page : 1, PAGE_SIZE, {
    readEvery: (data, error) => podTableReadEvery(pagesWanted, data, error),
    retry: (failures, error) => !isClientError(error) && !(error instanceof PodPageNotFiltered) && !isClusterCredentialsRefused(error) && failures < 1,
    check: (answer) => {
      if (!podPageApplied(serverFilter ?? {}, answer)) throw new PodPageNotFiltered()
    },
  })
  // A server that did not apply the condition is read the old way, whole and live.
  const notFiltered = pageQuery.error instanceof PodPageNotFiltered
  const pages = pagesWanted && !notFiltered
  useEffect(() => {
    if (pages && pagesFor !== tableKey) setPagesFor(tableKey)
  }, [pages, pagesFor, tableKey])
  const pageRows = notFiltered ? undefined : pageQuery.data
  const answered = pageRows !== undefined && !pageQuery.isPlaceholderData
  const refused = pageQuery.data === undefined && isClientError(pageQuery.error)
  const readsWhole = enabled && podTableReadsWhole(pages, answered, refused || notFiltered)

  const whole = useQuery({
    queryKey,
    queryFn: () => (selector === undefined ? api.getPods(namespace, undefined, false, true) : api.getPods(namespace, selector, false, true)),
    enabled: readsWhole,
    staleTime,
  })
  useKubeWatchList({
    enabled: readsWhole && follows,
    queryKey,
    path: `/api/v1/namespaces/${namespace}/pods`,
    query: selector === undefined ? 'watch=1' : `watch=1&labelSelector=${encodeURIComponent(selector)}`,
    applyEvent: (prev, event) => applyPodWatchEvent(prev as PodInfo[] | undefined, event),
    gatherEveryMs: LIST_GATHER_MS,
  })

  // Past the line while open: the page on hand is older than the rows, so it is read now.
  const crossed = pages && whole.data !== undefined && pageQuery.dataUpdatedAt < whole.dataUpdatedAt
  const { refetch } = pageQuery
  useEffect(() => {
    if (crossed) void refetch({ cancelRefetch: false })
  }, [crossed, refetch])

  const shows = podTableShows({ pages, held: whole.data !== undefined, answered, pageAt: pageQuery.dataUpdatedAt, heldAt: whole.dataUpdatedAt })
  const wholeRows = whole.data
  const kept = useMemo(() => (shows === 'whole' ? (wholeRows ?? []).filter(keeps) : undefined), [shows, wholeRows, keeps])
  const total = kept ? kept.length : (pageRows?.total ?? 0)
  const items: PodTableRow[] = kept ? kept.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE) : (pageRows?.items ?? [])
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  // a page that failed holds no total: the table stays on its page and says why, it does not go back to the first
  const rowsRead = kept !== undefined || pageRows !== undefined
  useEffect(() => {
    if (rowsRead && page > totalPages) setPage(totalPages)
  }, [rowsRead, page, totalPages])

  const every = pages && pageRows ? podPagePollEvery(pageRows) : false
  const noteText = podTableNote(options.filter.owner, bySelector)
  const note = every ? (
    <p className="mb-2 text-xs text-fg-neutral-muted" data-testid="drawer-pods-read-every">
      <Tx text={noteText.text} values={{ ...noteText.values, seconds: every / 1000 }} />
    </p>
  ) : null
  // with no page rows to show: waiting for the page, or for the whole read when that is the way
  const loading = enabled && whole.data === undefined && pageRows === undefined && (readsWhole ? !whole.isError : !pageQuery.isError)
  const unread = enabled && whole.data === undefined && pageRows === undefined
  // a page read the server refused or could not answer is asked the old way (the whole read) only for a client error or an unfiltered answer; its failure is the table's otherwise
  const error = enabled ? (readsWhole || notFiltered ? whole.error : pageQuery.error) : null
  const refusedSet = refusedTables.get(client) ?? refusedTables.set(client, new Set()).get(client)!
  const forbiddenNow = enabled && (isForbiddenError(pageQuery.error) || isForbiddenError(whole.error))
  const answeredNow = pageRows !== undefined || whole.data !== undefined
  if (forbiddenNow) refusedSet.add(tableKey)
  else if (answeredNow) refusedSet.delete(tableKey)
  const refusedStill = enabled && (forbiddenNow || (!answeredNow && !!(pageQuery.error || whole.error) && refusedSet.has(tableKey)))
  return { items, total, loading, unread, error, refused: refusedStill, nav: pagerNav(page, PAGE_SIZE, total, setPage), note, whole: kept, page: kept ? undefined : pageRows }
}
