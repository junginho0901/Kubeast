import { useRef } from 'react'

import { heldRead, type HeldRead } from '@/utils/aiContext/readFailure'

/** When a failure that goes on began: kept while it goes on, cleared by a read that works. */
export function failureSince(before: number | null, isError: boolean, errorUpdatedAt?: number): number | null {
  if (!isError) return null
  return before ?? (errorUpdatedAt || Date.now())
}

/** The first time of the failure of the read under `key`: another key is another read, whose failure begins at its own time. */
export function failureSinceOf(before: { key: string | undefined; since: number | null }, key: string | undefined, isError: boolean, errorUpdatedAt?: number): { key: string | undefined; since: number | null } {
  return { key, since: failureSince(before.key === key ? before.since : null, isError, errorUpdatedAt) }
}

/** heldRead for a query, with the failure's first time kept while it goes on (cleared by a read that works); `queryKey` tells another read. */
export function useHeldRead<T>(q: { data?: T; error?: unknown; isError: boolean; errorUpdatedAt?: number }, queryKey?: unknown): HeldRead<T> {
  const was = useRef<{ key: string | undefined; since: number | null }>({ key: undefined, since: null })
  was.current = failureSinceOf(was.current, queryKey === undefined ? undefined : JSON.stringify(queryKey), q.isError, q.errorUpdatedAt)
  return heldRead(q, was.current.since ?? undefined)
}
