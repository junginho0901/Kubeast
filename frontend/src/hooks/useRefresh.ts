import { useCallback, useRef, useState } from 'react'
import type { QueryClient, QueryKey } from '@tanstack/react-query'
import { useLocation } from 'react-router-dom'

import { failureText } from '@/utils/failureText'

export type RefreshFailed = { reason: string; at: string }

// The spinner shows at least this long, so a read that answers at once is still seen to have run.
export const REFRESH_SPIN_MS = 500

// A query's own failure as RefreshFailure shows it (useQuery's error and errorUpdatedAt), for a list that reads by
// itself — a poll, a refetch — and keeps its rows when a read fails.
export const failureOf = (error: unknown, errorUpdatedAt: number): RefreshFailed | null =>
  error ? { reason: failureText(error), at: new Date(errorUpdatedAt || Date.now()).toISOString() } : null

// One read: why it failed and when, or null when it worked.
export async function readFailure(read: () => Promise<unknown>, now: () => Date = () => new Date()): Promise<RefreshFailed | null> {
  try {
    await read()
    return null
  } catch (e) {
    return { reason: failureText(e), at: now().toISOString() }
  }
}

// A list's Refresh: one read past the server's cache of the list, made as the list's own read. The list keeps its place
// in the cache, so its screen has nothing left to read after it (a list taken out and written back is a new one, which
// the screen reads again), and the frames of its watch that come while the read is on its way are applied again to the
// answer (followList, and followHelmReleases for the Helm releases). A read of the list already on its way gives way to
// it; a failed one is not tried again. A read asked for while it is on its way (a RESYNC, an invalidate after a delete)
// takes its place and answers for it with the page's own read, from the server's cache: then it reads past the cache
// once more.
export async function refreshList<T>(queryClient: QueryClient, queryKey: QueryKey, read: () => Promise<T>): Promise<T> {
  for (let again = false; ; again = true) {
    await queryClient.cancelQueries({ queryKey, exact: true })
    const own: { came: boolean; answer?: T } = { came: false }
    const answer = await queryClient.fetchQuery({
      queryKey,
      queryFn: async () => {
        const got = await read()
        own.came = true
        own.answer = got
        return got
      },
      staleTime: 0,
      retry: false,
    })
    if (again || (own.came && own.answer === answer)) return answer
  }
}

// Reads of one Refresh that go side by side: each runs whatever another answers (a refused one does not leave the next list's
// rows unread, which a refusal takes down too), and the first one that failed, in the order given, is the Refresh's failure.
export async function refreshAll(reads: Promise<unknown>[]): Promise<void> {
  const failed = (await Promise.allSettled(reads)).find((r): r is PromiseRejectedResult => r.status === 'rejected')
  if (failed) throw failed.reason
}

// A page's Refresh: runs the read (which must reject when it fails — invalidateQueries and refetchQueries do so only
// with { throwOnError: true }), turns the spinner for at least REFRESH_SPIN_MS, and keeps why the last read failed
// and when, until a read succeeds or the address changes (another namespace, cluster or page: the failure was not
// about what that shows). RefreshFailure says it under the header.
/** The page a failure is about: its address without the parameters in `keeps`, which change nothing that was read. */
export function addressRead(pathname: string, search: string, keeps: string[] = []): string {
  if (!keeps.length) return pathname + search
  const params = new URLSearchParams(search)
  for (const name of keeps) params.delete(name)
  return `${pathname}?${params}`
}

export function useRefresh(read: () => Promise<unknown>, keeps?: string[]): { refresh: () => Promise<void>; refreshing: boolean; failure: RefreshFailed | null } {
  const [refreshing, setRefreshing] = useState(false)
  const [failure, setFailure] = useState<RefreshFailed | null>(null)
  const { pathname, search } = useLocation()
  const address = addressRead(pathname, search, keeps)
  const [shownAt, setShownAt] = useState(address)
  if (shownAt !== address) {
    setShownAt(address)
    if (failure) setFailure(null)
  }
  const running = useRef(false)
  const readRef = useRef(read)
  readRef.current = read
  const refresh = useCallback(async () => {
    if (running.current) return
    running.current = true
    setRefreshing(true)
    const started = Date.now()
    setFailure(await readFailure(readRef.current))
    const left = REFRESH_SPIN_MS - (Date.now() - started)
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, left)))
    running.current = false
    setRefreshing(false)
  }, [])
  return { refresh, refreshing, failure }
}
