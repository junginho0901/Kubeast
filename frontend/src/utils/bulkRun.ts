import { isClusterGone } from '@/utils/clusterGone'
import { isClusterCredentialsRefused } from '@/utils/clusterRefused'
import { failureText } from '@/utils/failureText'

/** The most a bulk action takes at once. */
export const BULK_MAX = 50
/** How many requests go out at the same time. */
export const BULK_CONCURRENCY = 5

export type BulkState = 'waiting' | 'running' | 'done' | 'gone' | 'failed' | 'noAnswer' | 'notSent'

export interface BulkRow {
  state: BulkState
  /** the server's words for a failure, or why a row was not sent */
  message?: string
}

/** What one failed request means for its row, and whether the rows after it are sent at all. */
export interface BulkFailure {
  state: 'failed' | 'gone' | 'noAnswer'
  message: string
  /** 401 (signed out), 503 (the audit store cannot take a row) and a cluster that refuses the credentials: nothing more is sent */
  stop: boolean
}

function statusOf(err: unknown): number | undefined {
  const status = (err as { response?: { status?: unknown } } | null | undefined)?.response?.status
  return typeof status === 'number' ? status : undefined
}

/**
 * Reads a failed request: 403, 404, 409 and 422 are that row's alone (a pod's 404 is "Already gone", not a failure);
 * 401, 503 and a cluster's refusal of the credentials stop the rows after it; an answer that never came (timeout, a cut connection) is not a failure either: the
 * request may have been done.
 */
export function classifyFailure(err: unknown, opts: { missingIsGone?: boolean } = {}): BulkFailure {
  const status = statusOf(err)
  const message = failureText(err)
  if (status === undefined) return { state: 'noAnswer', message, stop: false }
  if (status === 404 && opts.missingIsGone && !isClusterGone(err)) return { state: 'gone', message, stop: false }
  // a 502, but the cluster answered: nothing was done, and every row after it would get the same
  if (isClusterCredentialsRefused(err)) return { state: 'failed', message, stop: true }
  // a gateway that gave up (502, 504) says nothing of whether the server did it: not a failure either
  if (status === 502 || status === 504) return { state: 'noAnswer', message, stop: false }
  return { state: 'failed', message, stop: status === 401 || status === 503 }
}

export interface BulkRunOptions {
  concurrency?: number
  /** a 404 on a row means it is already gone (a pod's delete) */
  missingIsGone?: boolean
  /** read before each request goes out: true sends no more (Stop, another cluster) */
  shouldStop?: () => string | null
  /** each row's new state, as it changes */
  onRow: (index: number, row: BulkRow) => void
}

/**
 * Sends `run` for each item, as many at once as `concurrency` (5), each as the person, one request each: the server's
 * rights, guards, namespace protection and audit rows apply to each one as to a button on its own. Nothing is
 * sent after a stop: the rows still waiting are `notSent`. Returns why it stopped, or null.
 */
export async function runBulk<T>(items: readonly T[], run: (item: T, index: number) => Promise<unknown>, opts: BulkRunOptions): Promise<string | null> {
  const width = Math.max(1, Math.min(opts.concurrency ?? BULK_CONCURRENCY, items.length || 1))
  let next = 0
  let stopped: string | null = null
  const worker = async () => {
    for (;;) {
      if (stopped === null) stopped = opts.shouldStop?.() ?? null
      if (stopped !== null || next >= items.length) return
      const index = next++
      opts.onRow(index, { state: 'running' })
      try {
        await run(items[index], index)
        opts.onRow(index, { state: 'done' })
      } catch (err) {
        const failure = classifyFailure(err, { missingIsGone: opts.missingIsGone })
        opts.onRow(index, { state: failure.state, message: failure.message })
        if (failure.stop && stopped === null) stopped = failure.message
      }
    }
  }
  await Promise.all(Array.from({ length: width }, worker))
  for (; next < items.length; next++) opts.onRow(next, { state: 'notSent', message: stopped ?? undefined })
  return stopped
}

export interface BulkTally {
  total: number
  done: number
  failed: number
  noAnswer: number
  notSent: number
}

/** The counts of a run; a pod already gone counts as done. */
export function tally(rows: readonly BulkRow[]): BulkTally {
  const t: BulkTally = { total: rows.length, done: 0, failed: 0, noAnswer: 0, notSent: 0 }
  for (const r of rows) {
    if (r.state === 'done' || r.state === 'gone') t.done++
    else if (r.state === 'failed') t.failed++
    else if (r.state === 'noAnswer') t.noAnswer++
    else if (r.state === 'notSent') t.notSent++
  }
  return t
}

/** The rows to show first: failures, then rows with no answer, then the rest in their own order. */
export function failuresFirst(rows: readonly BulkRow[]): number[] {
  const rank = (s: BulkState) => (s === 'failed' ? 0 : s === 'noAnswer' ? 1 : s === 'notSent' ? 2 : 3)
  return rows.map((_, i) => i).sort((a, b) => rank(rows[a].state) - rank(rows[b].state) || a - b)
}
