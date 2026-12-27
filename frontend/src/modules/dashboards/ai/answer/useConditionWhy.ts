// What "Why is it empty?" reads for the query's own conditions: through the dashboard's query doors, and only once the
// person has asked.

import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'

import { queryApi, traceApi } from '../../api'
import { dashboardQueries, type PanelRequest } from '../../queries'
import { failedNotice, useScreenNotice } from '../../screenNotices'
import type { ReadLabel } from '../../whyFilters'

import { parserFor, readTree, seconds } from './tree'
import { whyLogs, whyMetric, whyTraces, type ConditionWhy, type Reach } from './whyConditions'

type Sent = Exclude<PanelRequest, { kind: 'skipped' } | { kind: 'trace' }>

/** The query that is looked at: the first one sent, and none for a panel that reads several clusters. */
export function queryToExplain(requests: PanelRequest[]): { request: Sent; of?: string } | null {
  const sent = requests.filter((r): r is Sent => r.kind !== 'skipped' && r.kind !== 'trace')
  if (sent.length === 0 || new Set(sent.map((r) => r.cluster)).size > 1) return null
  return { request: sent[0], ...(sent.length > 1 ? { of: sent[0].refId } : {}) }
}

const iso = (t: string | number) => (typeof t === 'number' ? new Date(t * 1000).toISOString() : t)

/** An answer the store says is partial, or one over a shorter range than asked, proves no absence. PromQL's own remarks are on the query, not on the data. */
const partial = (warnings?: string[]) => (warnings ?? []).some((w) => !/^PromQL (?:warning|info):/.test(w))
const shortened = (asked: string | undefined, answered: string | undefined) => !!asked && !!answered && (seconds(answered) ?? Infinity) < (seconds(asked) ?? 0)

/** The label reads behind the button: through the dashboard's query door, and no answer where the store gave only part of one. */
export const labelReader = (cluster: string, source: string | undefined, since: string | undefined, signal?: AbortSignal, range?: { start: number; end: number }): ReadLabel => async (label, selector) => {
  const answer = await dashboardQueries.run(() => queryApi.labels(cluster, { label, selector, source, ...(range ?? { since }) }, signal))
  return partial(answer.warnings) || shortened(range ? `${range.end - range.start}s` : since, answer.since) ? { available: false } : answer
}

/**
 * The label reads of a selector: back from now as far as its window reaches before the range; with an offset, where the
 * selector reads, both ends moved (no answer where the panel's end or length is not known).
 */
export function reachReader(cluster: string, source: string | undefined, since: string | undefined, panel: { end?: number; span?: number }, reach: Reach, signal?: AbortSignal): ReadLabel {
  if (!reach.offset) return labelReader(cluster, source, since ? `${parseInt(since, 10) + Math.ceil(reach.window)}s` : since, signal)
  const { end, span } = panel
  if (end === undefined || span === undefined) return async () => ({ available: false })
  const to = Math.floor(end - reach.offset)
  return labelReader(cluster, source, undefined, signal, { start: to - Math.ceil(span + reach.window), end: to })
}

export async function explainEmpty(r: Sent, since: string | undefined, span: number | undefined, signal?: AbortSignal): Promise<ConditionWhy> {
  const run = dashboardQueries.run.bind(dashboardQueries)
  if (r.kind === 'prometheus') {
    return whyMetric(r.expr, await parserFor('prometheus'), {
      span,
      labels: (label, selector, reach) => reachReader(r.cluster, r.source, since, { end: r.end, span }, reach, signal)(label, selector),
      empty: async (query) => {
        const answer = await run(() => queryApi.instant(r.cluster, query, r.end, signal, r.origin, r.source, r.namespaces))
        if (!answer.available) return null
        if ((answer.results ?? []).length > 0) return false
        return partial(answer.warnings) ? null : true
      },
    })
  }
  const range = { start: iso(r.start), end: iso(r.end) }
  if (r.kind === 'traceSearch' || r.kind === 'traceMetric') {
    return whyTraces(r.expr, r.kind === 'traceMetric', await parserFor('tempo'), async (query) => {
      const answer = await run(() => traceApi.search(r.cluster, query, { ...range, limit: 1, spss: 1 }, signal, r.dashboard, r.namespace, r.origin, r.source))
      return (answer.traces ?? []).length > 0
    })
  }
  // the request does not name its log store: what is LogQL is read as LogQL, anything else as LogsQL
  const parser = await parserFor('loki')
  const store = readTree('loki', r.expr, parser) ? 'loki' : 'victorialogs'
  // the range moved by the query's offset, or the `before` seconds just ahead of its start
  const over = (shift: number, before: number) => {
    if (!shift && !before) return range
    const moved = (t: string, more: number) => new Date(Date.parse(t) - (shift + more) * 1000).toISOString()
    return before ? { start: moved(range.start, before), end: moved(range.start, 0) } : { start: moved(range.start, 0), end: moved(range.end, 0) }
  }
  const listed = async (shift: number, before: number, label?: string) => {
    const answer = await run(() => queryApi.logLabels(r.cluster, { label, ...over(shift, before), namespace: r.namespace, source: r.source }, signal))
    return { available: !partial(answer.warnings), values: answer.values, truncated: answer.truncated }
  }
  return whyLogs(store, r.expr, r.kind === 'logMetric', parser, {
    span,
    line: async (query, shift, before) => {
      const at = over(shift, before)
      const answer = await run(() => queryApi.logql(r.cluster, query, at.start, at.end, 1, signal, r.dashboard, r.namespace, r.origin, r.source))
      // an empty answer that was cut short is no proof of no line
      return (answer.lines ?? []).length > 0 ? true : answer.truncated || partial(answer.warnings) ? null : false
    },
    values: (label, shift, before) => listed(shift, before, label),
    ...(store === 'loki' ? { names: (shift: number, before: number) => listed(shift, before) } : {}),
  })
}

export interface ConditionState {
  reading: boolean
  why?: ConditionWhy
  error?: unknown
  of?: string
}

export function useConditionWhy(requests: PanelRequest[], since: string | undefined, span: number | undefined, enabled: boolean): ConditionState {
  const target = queryToExplain(requests)
  const now = target?.request
  // the request is the one at the press: a refresh moves its ends (and what is written from them) and must not read
  // again. Another range, variable or query is another view, whose button has not been pressed (PanelFrame's key).
  const [r, setPinned] = useState<Sent | null>(null)
  if (enabled && now && !r) setPinned(now)
  const read = useQuery({
    queryKey: ['dashboards', 'why-conditions', ...(r ? [r.cluster, r.source ?? '', 'namespace' in r ? r.namespace ?? '' : '', 'namespaces' in r ? (r.namespaces ?? []).join(',') : '', r.kind, r.expr, iso(r.start), iso(r.end)] : [])],
    queryFn: ({ signal }) => explainEmpty(r as Sent, since, span, signal),
    enabled: enabled && !!r,
    staleTime: 60_000,
    gcTime: 120_000,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
  const asked = enabled && !!r
  // the chat is told the verdict's name, never a value
  useScreenNotice(`why-conditions:${now?.cluster ?? ''}`, !asked ? null : read.isError ? failedNotice(read.error) : read.data ? { why: read.data.kind } : null)
  return asked ? { reading: read.isPending, why: read.data, error: read.isError ? read.error : undefined, of: target?.of } : { reading: false }
}
