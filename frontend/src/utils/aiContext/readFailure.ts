import { failureText } from '@/utils/failureText'
import type { RefreshFailed } from '@/hooks/useRefresh'

// A read that did not answer, as the floating chat is told it next to what the screen says: a refusal (403) with the
// reason the server gave, else the status (none when no answer came) and the reason. A list read this way has no count.
export type ReadFailure = { refused: true; reason: string } | { refused?: undefined; status?: number; reason: string }

export function classifyReadFailure(err: unknown): ReadFailure {
  const status = (err as { response?: { status?: unknown } } | null | undefined)?.response?.status
  const reason = failureText(err)
  if (status === 403) return { refused: true, reason }
  return typeof status === 'number' ? { status, reason } : { reason }
}

/** The failure under a layer's name for the read: `<name>_refused: reason` or `<name>_failed: { status, reason }` (no name: `refused` / `failed`). */
export function failureFields(name: string, err: unknown): Record<string, unknown> {
  return failureFieldsOf(name, classifyReadFailure(err))
}

/** failureFields for a failure already classified (or told by the server in its answer's body). */
export function failureFieldsOf(name: string, f: ReadFailure): Record<string, unknown> {
  const key = (state: string) => (name ? `${name}_${state}` : state)
  return f.refused ? { [key('refused')]: f.reason } : { [key('failed')]: { status: f.status, reason: f.reason } }
}

/** What a read says after the screen has held an answer of it (heldRead). */
export type HeldRead<T> = {
  /** the answer to show: none once the cluster refused the read, the held one otherwise */
  data: T | undefined
  /** a read again that failed (not a refusal) while an answer is held: keep the answer, say this in a line and to the chat */
  failure: RefreshFailed | null
  /** the cluster now refuses the read (403): the held answer is taken down and the screen and the chat say it as refused */
  refused: { reason: string } | null
}

/**
 * One rule for a read again after an answer was held: a refusal (403) says refused (the query cache has already taken the
 * answer down, services/refusedDown, so a later failure shows none either); any other failure keeps the answer with a
 * failure line (`since` = when the failure began, kept while it goes on). A read that never answered holds nothing: its
 * failure is the screen's own first-read failure (classifyReadFailure on its error).
 */
export function heldRead<T>(q: { data?: T; error?: unknown; isError: boolean; errorUpdatedAt?: number }, since?: number): HeldRead<T> {
  if (!q.isError) return { data: q.data, failure: null, refused: null }
  const f = classifyReadFailure(q.error)
  if (f.refused) return { data: undefined, failure: null, refused: { reason: f.reason } }
  if (q.data === undefined || q.data === null) return { data: q.data, failure: null, refused: null }
  return { data: q.data, failure: { reason: f.reason, at: new Date(since ?? (q.errorUpdatedAt || Date.now())).toISOString() }, refused: null }
}
