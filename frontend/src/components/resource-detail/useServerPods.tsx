import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { hashKey, useQuery, useQueryClient } from '@tanstack/react-query'
import { isForbiddenError } from '@/services/api'
import type { PodListRow, PodPage, PodPageParams } from '@/services/api'
import { readPodPageSince } from '@/services/podPageRead'
import { unlessRefused } from '@/services/queryDefaults'
import { keepSameRead } from '@/utils/keepSameRead'
import { Tx } from './DetailCommon'
import { ActionButton } from '@/components/ui/ActionButton'
import { Divider } from '@/components/ui/Divider'

export type ServerPodFilter = Omit<PodPageParams, 'offset' | 'limit'>

// The read every page of a drawer's pods is (keepSameRead's name for it): a table that also reads the pods whole notes its whole read under it, so a refusal of either takes both down (services/refusedDown).
export const drawerPodsRead = (filter: ServerPodFilter | null): string => hashKey(['drawer-pods', JSON.stringify(filter)])

export const drawerPodsKey = (filter: ServerPodFilter | null, page: number, pageSize: number) => ['drawer-pods', JSON.stringify(filter), page, pageSize]

// A drawer's pod list from the Pods page's server page (filtered on the server, a page at a time), with the same
// pager as usePagination — so a drawer does not take every pod of the cluster to show the few that match.
// `null` filter: nothing to ask yet.
export function useServerPods(filter: ServerPodFilter | null, pageSize = 10): {
  items: PodListRow[]
  total: number
  isLoading: boolean
  nav: ReactNode
  /** The pods were not read (no answer yet, or the read failed or was refused and nothing is held): `total` is no count then. */
  unread: boolean
  /** The last read's failure, with or without rows held from before. */
  error: unknown
} {
  const [page, setPage] = useState(1)
  const key = JSON.stringify(filter)
  useEffect(() => setPage(1), [key])
  const query = useServerPodPage(filter, page, pageSize)
  const total = query.data?.total ?? 0
  // the last count this pager was drawn for: a page that failed holds none, and the pager stays so the other pages can be asked
  const known = useRef({ key, total: 0 })
  if (query.data) known.current = { key, total }
  const pagerTotal = query.data ? total : known.current.key === key && !isForbiddenError(query.error) ? known.current.total : 0
  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  // a page that failed holds no total: the table stays on its page and says why, it does not go back to the first
  const read = query.data !== undefined
  useEffect(() => {
    if (read && page > totalPages) setPage(totalPages)
  }, [read, page, totalPages])
  return { items: query.data?.items ?? [], total, isLoading: query.isLoading, nav: pagerNav(page, pageSize, pagerTotal, setPage), unread: query.data === undefined, error: query.error }
}

/** The count a "Used by Pods (n)" title shows: "—" for pods that were not read, never 0. */
export const podsCount = (pods: { unread: boolean; total: number }): number | string => (pods.unread ? '—' : pods.total)

// One page of a drawer's pods; `readEvery` reads it again with the revision it holds, `retry` says whether a failure is asked again at once, `check` throws on an answer the caller cannot take.
// The rows stay while another page of the same pods loads, not while another object's (a drawer moved to another object keeps its component).
export function useServerPodPage(
  filter: ServerPodFilter | null,
  page: number,
  pageSize: number,
  options: {
    readEvery?: (data: PodPage | undefined, error: unknown) => number | false
    retry?: (failures: number, error: unknown) => boolean
    check?: (answer: PodPage) => void
  } = {},
) {
  const client = useQueryClient()
  const queryKey = drawerPodsKey(filter, page, pageSize)
  const { readEvery, retry, check } = options
  return useQuery({
    queryKey,
    queryFn: async () => {
      const answer = await readPodPageSince(client, queryKey, { ...filter!, offset: (page - 1) * pageSize, limit: pageSize }, true)
      check?.(answer)
      return answer
    },
    enabled: filter !== null,
    staleTime: 30_000,
    placeholderData: keepSameRead(queryKey, [2, 3]),
    refetchInterval: readEvery ? (query) => unlessRefused(query.state.error, readEvery(query.state.data, query.state.error)) : undefined,
    ...(retry ? { retry } : {}),
  })
}

// The pager of a drawer's table, as usePagination draws it: nothing while the rows fit one page.
export function pagerNav(page: number, pageSize: number, total: number, setPage: (next: (page: number) => number) => void): ReactNode {
  if (total <= pageSize) return null
  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  const start = (page - 1) * pageSize + 1
  const end = Math.min(page * pageSize, total)
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-fg-neutral-muted mt-2">
      <Divider className="w-full" />
      <span>{start}-{end} / {total}</span>
      <div className="flex gap-1">
        <ActionButton
          size="tiny"
          onClick={() => setPage((p) => Math.max(1, p - 1))}
          disabled={page <= 1}
          className="min-h-6"
        >
          <Tx>Prev</Tx></ActionButton>
        <ActionButton
          size="tiny"
          onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
          disabled={page >= totalPages}
          className="min-h-6"
        >
          <Tx>Next</Tx></ActionButton>
      </div>
    </div>
  )
}
