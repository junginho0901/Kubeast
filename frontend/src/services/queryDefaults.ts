import { useEffect, useRef } from 'react'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { keepEvents } from '@/utils/keptEvents'

import { isForbiddenError, type Member } from '@/services/api'
import { isClusterCredentialsRefused } from '@/utils/clusterRefused'

// A read refused (403) answers the same until the person's access changes: it is not tried again, nor asked again on a
// timer. Opening the screen again, choosing another cluster or a change of the person's access (another answer of
// /auth/me) asks once more, as for a refused metrics read (metricsReadPace), and so does the person's return to the tab
// a minute or more after the refusal, for access changed in the cluster itself (its RBAC edited, a role made again
// during an upgrade), which /auth/me does not show. Another failure is tried as before.

/** Tries a failed read again up to `times` more, never a refused one or one whose cluster refused the credentials. */
export const retryUnlessRefused = (times: number) => (failureCount: number, error: unknown): boolean =>
  failureCount < times && !isForbiddenError(error) && !isClusterCredentialsRefused(error)

/**
 * retryUnlessRefused, and a read that ran out of time (the client's limit or the gateway's 504) not tried again: the
 * same read would take as long, and the cluster would be listed again for it.
 */
export const retryUnlessTimedOut = (times: number) => (failureCount: number, error: unknown): boolean => {
  const failed = error as { code?: string; response?: { status?: number } } | null
  if (failed?.code === 'ECONNABORTED' || failed?.response?.status === 504) return false
  return retryUnlessRefused(times)(failureCount, error)
}

type FailedRead = { response?: { status?: number; headers?: Record<string, unknown> & { get?: (name: string) => unknown } } } | null

/** The wait a failed answer's Retry-After asks for (RFC 9110 10.2.3: seconds or a date), in ms; null without one. */
export function retryAfterMs(error: unknown): number | null {
  const headers = (error as FailedRead)?.response?.headers
  const value = headers?.get?.('retry-after') ?? headers?.['retry-after']
  if (value == null || value === '') return null
  const seconds = Number(value)
  if (Number.isFinite(seconds)) return Math.max(0, seconds) * 1000
  const at = Date.parse(String(value))
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : null
}

/**
 * retryUnlessRefused, and a failure whose answer carries Retry-After (a 503 while the session store's database
 * restarts) asked again for as long as the answers say so, at retryAsAskedDelay. A status in `answersTheSame` without
 * Retry-After is not tried again, as a refusal is not: a read that a second later answers the same (the AI model
 * read's 503, no model set up yet or the AI service down).
 */
export const retryAsAsked = (times: number, answersTheSame: readonly number[] = []) => (failureCount: number, error: unknown): boolean => {
  if (isForbiddenError(error)) return false
  if (retryAfterMs(error) !== null) return true
  const status = (error as FailedRead)?.response?.status
  return failureCount < times && (status === undefined || !answersTheSame.includes(status))
}

/** react-query's wait growing to 30 s, never shorter than the answer's Retry-After. */
export const retryAsAskedDelay = (failureCount: number, error: unknown): number =>
  Math.max(retryAfterMs(error) ?? 0, Math.min(1000 * 2 ** failureCount, 30_000))

/** How long after a refusal the person's return to the tab asks the refused read once more. */
export const REFUSED_ON_RETURN_MS = 60_000

/** TanStack Query's window focus refetch (the tab shown again) for a read refused a minute or more before, no other. */
export const askRefusedOnReturn = (query: { state: { error: unknown; errorUpdatedAt: number } }): boolean =>
  isForbiddenError(query.state.error) && Date.now() - query.state.errorUpdatedAt >= REFUSED_ON_RETURN_MS

/** A polled read older than this when the tab is shown again is read once more (its timer paused while the tab was hidden). */
export const MISSED_ON_RETURN_MS = 30_000

/** The timed reads of tabs that come back together start over this long after the return (`readTimedOnReturn`). */
export const RETURN_SPREAD_MS = 5_000

type TimedRead = {
  observers: ReadonlyArray<{ options: { refetchInterval?: unknown } }>
  state: { error: unknown; dataUpdatedAt: number }
}

/** True while a read's timer is on: a number, or a function that now answers one (false: no timer, as a watch that answers). */
const timerIsOn = (query: TimedRead): boolean =>
  query.observers.some((o) => {
    const every = o.options.refetchInterval
    return !!(typeof every === 'function' ? (every as (q: unknown) => unknown)(query) : every)
  })

/** A read whose timer is on, not refused, with data MISSED_ON_RETURN_MS old or more (and stale, which the refetch filter asks). */
export const missedOnReturn = (query: TimedRead): boolean =>
  timerIsOn(query) && !isForbiddenError(query.state.error) && Date.now() - query.state.dataUpdatedAt >= MISSED_ON_RETURN_MS

/**
 * The tab shown again reads each timed read it missed once, RETURN_SPREAD_MS at most after the return (a random time per
 * tab, so people who come back together do not send their reads in one second). Nothing else waits: the focus signal of
 * TanStack Query, the watch lists' resync and the drawers' reads go at once. Hidden again, or hidden before its turn,
 * cancels it; shown several times it reads once. Called once, from main.tsx; returns what undoes it.
 */
export function readTimedOnReturn(
  queryClient: Pick<QueryClient, 'refetchQueries'>,
  focus: { subscribe: (listener: (focused: boolean) => void) => () => void },
): () => void {
  let pending: ReturnType<typeof setTimeout> | undefined
  const stop = focus.subscribe((focused) => {
    clearTimeout(pending)
    if (!focused) return
    pending = setTimeout(() => {
      void queryClient.refetchQueries({ type: 'active', stale: true, predicate: (q) => missedOnReturn(q as unknown as TimedRead) }, { cancelRefetch: false })
    }, Math.random() * RETURN_SPREAD_MS)
  })
  return () => {
    clearTimeout(pending)
    stop()
  }
}

/** The app's query defaults (main.tsx). */
export const queryDefaults = {
  refetchOnWindowFocus: askRefusedOnReturn,
  retry: retryUnlessRefused(1),
  structuralSharing: keepEvents,
}

/**
 * The app's write defaults (main.tsx). A write goes out when it is pressed or fails there: TanStack Query's default
 * holds one pressed offline and sends it when the connection is back, to the cluster selected by then.
 */
export const mutationDefaults = { networkMode: 'always' } as const

/** `every`, or false once the read was refused: a timer that stops there. */
export const unlessRefused = (error: unknown, every: number | false | undefined): number | false =>
  isForbiddenError(error) ? false : every ?? false

/** A read asked again every `ms` until it is refused. */
export const everyUntilRefused = (ms: number) => (query: { state: { error: unknown } }): number | false =>
  unlessRefused(query.state.error, ms)

/** Each read on screen the cluster or Kubeast refused asks once more. */
export function askRefusedAgain(queryClient: QueryClient): Promise<void> {
  return queryClient.refetchQueries({ type: 'active', predicate: (q) => isForbiddenError(q.state.error) }, { cancelRefetch: false })
}

// What of /auth/me decides what the person may read.
const accessOf = (me: Member | undefined): string | undefined =>
  me ? JSON.stringify([me.role ?? null, me.permissions_matrix ?? null, me.cluster_roles ?? null, me.cluster_namespaces ?? null]) : undefined

/** When /auth/me answers with other access than before, each read on screen that was refused asks once more. */
export function useAskRefusedOnAccessChange(me: Member | undefined): void {
  const queryClient = useQueryClient()
  const before = useRef<string | undefined>(undefined)
  const access = accessOf(me)
  useEffect(() => {
    if (access === undefined) return
    const was = before.current
    before.current = access
    if (was !== undefined && was !== access) void askRefusedAgain(queryClient)
  }, [access, queryClient])
}
