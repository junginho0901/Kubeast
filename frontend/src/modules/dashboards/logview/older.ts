// Older lines for a logs panel: the same log read the panel made (its query, its start, its door: dashboard, namespace
// route, origin and source), asked again with its end moved back to the oldest line held. It goes through the same
// route as the panel's first read, so the server holds it to the same rights and the same namespaces; this file adds no
// scope of its own and draws no line the answer did not give. One page is the panel's own limit, and what the panel
// holds is capped (OLDER_MAX_LINES) so a long scroll does not grow the tab without bound.

import type { LogSearchLine } from '@/services/api/types'
import { queryApi } from '../api'
import type { PanelRequest } from '../queries'
import { attachLabels, mergeSources, tagSources } from './drawer'

/** The most lines a panel holds after reading older ones (the first read's included). */
export const OLDER_MAX_LINES = 5000

export interface OlderPage {
  lines: LogSearchLine[]
  // the store had more lines in the page's range than it was asked for
  truncated: boolean
}

export type OlderRead = (beforeMs: number, signal?: AbortSignal) => Promise<OlderPage>

/** The way to read older lines of a panel: only a panel with exactly one log read (several would have no one "older"). */
export function olderReader(requests: PanelRequest[]): OlderRead | undefined {
  const logs = requests.filter((r) => r.kind === 'logs')
  const r = logs.length === 1 ? logs[0] : undefined
  if (!r || r.kind !== 'logs') return undefined
  return async (beforeMs, signal) => {
    // the end is exclusive, so one millisecond past the oldest line asks for it again: lines of that millisecond that the
    // first read cut are not lost, and the repeated ones are dropped by mergeOlder
    const end = new Date(beforeMs + 1).toISOString()
    const a = await queryApi.logql(r.cluster, r.expr, r.start, end, r.limit, signal, r.dashboard, r.namespace, r.origin, r.source, true)
    const lines = a.lines ?? []
    attachLabels(lines, a.streams, a.labelsCut)
    tagSources(lines, mergeSources(undefined, a.fieldSources))
    return { lines, truncated: !!a.truncated }
  }
}

const same = (a: LogSearchLine, b: LogSearchLine) => a.ts === b.ts && a.line === b.line && a.pod === b.pod && a.container === b.container && a.namespace === b.namespace

/** The lines held with the page added: a line already held is not added again, and the whole stays within OLDER_MAX_LINES. */
export function mergeOlder(held: LogSearchLine[], page: LogSearchLine[]): { lines: LogSearchLine[]; added: number } {
  const byTs = new Map<string, LogSearchLine[]>()
  for (const l of held) byTs.set(l.ts, [...(byTs.get(l.ts) ?? []), l])
  const fresh = page.filter((l) => !(byTs.get(l.ts) ?? []).some((h) => same(h, l)))
  const room = Math.max(0, OLDER_MAX_LINES - held.length)
  const take = fresh.slice(0, room)
  return { lines: [...held, ...take], added: take.length }
}

/** The time (ms) before which older lines are asked: the oldest line held, none where no line has a time. */
export function oldestMs(lines: LogSearchLine[]): number | undefined {
  const ts = lines.map((l) => Date.parse(l.ts)).filter(Number.isFinite)
  return ts.length > 0 ? Math.min(...ts) : undefined
}
