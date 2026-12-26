// What "Why is it empty?" reads for the query's own conditions: through the dashboard's query doors, and only once the
// person has asked.

import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'

import { queryApi, traceApi } from '../../api'
import { dashboardQueries, type PanelRequest } from '../../queries'
import { failedNotice, useScreenNotice } from '../../screenNotices'

import { parserFor, readTree, seconds } from './tree'
import { whyLogs, whyMetric, whyTraces, type ConditionWhy } from './whyConditions'

type Sent = Exclude<PanelRequest, { kind: 'skipped' } | { kind: 'trace' }>

/** The query that is looked at: the first one sent, and none for a panel that reads several clusters. */
export function queryToExplain(requests: PanelRequest[]): { request: Sent; of?: string } | null {
  const sent = requests.filter((r): r is Sent => r.kind !== 'skipped' && r.kind !== 'trace')
  if (sent.length === 0 || new Set(sent.map((r) => r.cluster)).size > 1) return null
  return { request: sent[0], ...(sent.length > 1 ? { of: sent[0].refId } : {}) }
}

const iso = (t: string | number) => (typeof t === 'number' ? new Date(t * 1000).toISOString() : t)

/** An answer the store says is partial, or one over a shorter range than asked, proves no absence. */
const partial = (warnings?: string[]) => (warnings?.length ?? 0) > 0
const shortened = (asked: string | undefined, answered: string | undefined) => !!asked && !!answered && (seconds(answered) ?? Infinity) < (seconds(asked) ?? 0)

export async function explainEmpty(r: Sent, since: string | undefined, signal?: AbortSignal): Promise<ConditionWhy> {
  const run = dashboardQueries.run.bind(dashboardQueries)
  if (r.kind === 'prometheus') {
    return whyMetric(r.expr, await parserFor('prometheus'), {
      labels: async (label, selector) => {
        const answer = await run(() => queryApi.labels(r.cluster, { label, selector, since, source: r.source }, signal))
        return partial(answer.warnings) || shortened(since, answer.since) ? { available: false } : answer
      },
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
  const listed = async (label?: string) => {
    const answer = await run(() => queryApi.logLabels(r.cluster, { label, ...range, namespace: r.namespace, source: r.source }, signal))
    return { available: !partial(answer.warnings), values: answer.values, truncated: answer.truncated }
  }
  return whyLogs(store, r.expr, r.kind === 'logMetric', parser, {
    line: async (query) => {
      const answer = await run(() => queryApi.logql(r.cluster, query, range.start, range.end, 1, signal, r.dashboard, r.namespace, r.origin, r.source))
      // an empty answer that was cut short is no proof of no line
      return (answer.lines ?? []).length > 0 ? true : answer.truncated || partial(answer.warnings) ? null : false
    },
    values: (label) => listed(label),
    ...(store === 'loki' ? { names: () => listed() } : {}),
  })
}

export interface ConditionState {
  reading: boolean
  why?: ConditionWhy
  error?: unknown
  of?: string
}

export function useConditionWhy(requests: PanelRequest[], since: string | undefined, enabled: boolean): ConditionState {
  const target = queryToExplain(requests)
  const now = target?.request
  const id = now ? [now.cluster, now.source ?? '', 'namespace' in now ? now.namespace ?? '' : '', 'namespaces' in now ? (now.namespaces ?? []).join(',') : '', now.kind, now.expr, Date.parse(iso(now.end)) - Date.parse(iso(now.start))] : []
  const key = JSON.stringify(id)
  // the ends are the ones at the press: a panel's refresh moves them on and must not read again. An end that went back
  // is another window of the same width.
  const [pinned, setPinned] = useState<{ key: string; request: Sent } | null>(null)
  if (enabled && now && (pinned?.key !== key || Date.parse(iso(now.end)) < Date.parse(iso(pinned.request.end)))) setPinned({ key, request: now })
  const r = pinned?.key === key ? pinned.request : undefined
  const read = useQuery({
    queryKey: ['dashboards', 'why-conditions', ...id, r ? iso(r.end) : ''],
    queryFn: ({ signal }) => explainEmpty(r as Sent, since, signal),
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
