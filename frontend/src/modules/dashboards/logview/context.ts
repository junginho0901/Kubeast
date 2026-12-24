// The lines before and after one line: one read of the line's own pod and container a little either side of its time,
// asked when the person presses "context" on a line (never on its own). The read goes through the console's structured
// log search, which holds it to the person's rights and the store's own labels.

import { client } from '@/services/api/client'
import type { LogSearchLine, LogSearchParams, LogSearchResult } from '@/services/api/types'

export const CONTEXT_SPAN_MS = 30_000
// what one read asks for at most, and how many lines of it show either side of the line
export const CONTEXT_READ = 200
export const CONTEXT_SHOWN = 10

/** Whether the line says where it came from well enough to read its neighbours. */
export const canContext = (l: LogSearchLine): boolean => !!l.namespace && !!l.pod && Number.isFinite(Date.parse(l.ts))

/** The one read that asks for a line's neighbours; null for a line that has no place or time. */
export function contextParams(l: LogSearchLine, span: number = CONTEXT_SPAN_MS): LogSearchParams | null {
  if (!canContext(l)) return null
  const ms = Date.parse(l.ts)
  const p: LogSearchParams = { namespace: l.namespace, pod: l.pod, start: new Date(ms - span).toISOString(), end: new Date(ms + span).toISOString(), limit: CONTEXT_READ }
  if (l.container) p.container = l.container
  return p
}

export interface ContextRows {
  before: LogSearchLine[]
  line: LogSearchLine
  after: LogSearchLine[]
  // the read was cut at its limit: lines further off may exist
  cut: boolean
}

const same = (a: LogSearchLine, b: LogSearchLine) => a.ts === b.ts && a.line === b.line && a.pod === b.pod && a.container === b.container

/**
 * What a read of the neighbourhood shows: the lines in time order, the asked line among them (put in if the read did
 * not return it), `shown` of them either side.
 */
export function contextRows(read: LogSearchLine[], line: LogSearchLine, truncated: boolean, shown: number = CONTEXT_SHOWN): ContextRows {
  // by the instant, not the text: stamps of different fraction lengths do not compare as text
  const sorted = [...read].sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts))
  let at = sorted.findIndex((r) => same(r, line))
  if (at < 0) {
    const where = sorted.findIndex((r) => Date.parse(r.ts) > Date.parse(line.ts))
    at = where < 0 ? sorted.length : where
    sorted.splice(at, 0, line)
  }
  return { before: sorted.slice(Math.max(0, at - shown), at), line: sorted[at], after: sorted.slice(at + 1, at + 1 + shown), cut: truncated }
}

export const contextApi = {
  // the one read (the console's structured log search of the line's namespace, as the person), on the panel's cluster
  read: async ({ namespace, ...params }: LogSearchParams, cluster: string | undefined, signal?: AbortSignal): Promise<LogSearchResult> => {
    const { data } = await client.get(`/cluster/namespaces/${encodeURIComponent(namespace)}/logsearch`, { params: cluster ? { ...params, cluster } : params, listStatus: false, signal })
    return data
  },
}
