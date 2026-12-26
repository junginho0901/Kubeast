// What "Why is it empty?" reads for the query's own conditions: through the dashboard's query doors, and only once the
// person has asked.

import { useQuery } from '@tanstack/react-query'

import { queryApi, traceApi } from '../../api'
import { dashboardQueries, type PanelRequest } from '../../queries'
import { failedNotice, useScreenNotice } from '../../screenNotices'

import { parserFor, readTree } from './tree'
import { whyLogs, whyMetric, whyTraces, type ConditionWhy } from './whyConditions'

type Sent = Exclude<PanelRequest, { kind: 'skipped' } | { kind: 'trace' }>

/** The query that is looked at: the first one sent, and none for a panel that reads several clusters. */
export function queryToExplain(requests: PanelRequest[]): { request: Sent; of?: string } | null {
  const sent = requests.filter((r): r is Sent => r.kind !== 'skipped' && r.kind !== 'trace')
  if (sent.length === 0 || new Set(sent.map((r) => r.cluster)).size > 1) return null
  return { request: sent[0], ...(sent.length > 1 ? { of: sent[0].refId } : {}) }
}

const iso = (t: string | number) => (typeof t === 'number' ? new Date(t * 1000).toISOString() : t)

export async function explainEmpty(r: Sent, since: string | undefined, signal?: AbortSignal): Promise<ConditionWhy> {
  const run = dashboardQueries.run.bind(dashboardQueries)
  if (r.kind === 'prometheus') {
    return whyMetric(r.expr, await parserFor('prometheus'), {
      labels: (label, selector) => run(() => queryApi.labels(r.cluster, { label, selector, since, source: r.source }, signal)),
      empty: async (query) => {
        const answer = await run(() => queryApi.instant(r.cluster, query, r.end, signal, r.origin, r.source, r.namespaces))
        return answer.available ? (answer.results ?? []).length === 0 : null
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
  return whyLogs(store, r.expr, r.kind === 'logMetric', parser, {
    line: async (query) => {
      const answer = await run(() => queryApi.logql(r.cluster, query, range.start, range.end, 1, signal, r.dashboard, r.namespace, r.origin, r.source))
      // an empty answer that was cut short is no proof of no line
      return (answer.lines ?? []).length > 0 ? true : answer.truncated ? null : false
    },
    values: async (label) => {
      const answer = await run(() => queryApi.logLabels(r.cluster, { label, ...range, namespace: r.namespace, source: r.source }, signal))
      return { available: true, values: answer.values, truncated: answer.truncated }
    },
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
  const r = target?.request
  const read = useQuery({
    // by the query and the width of its range, not its ends: a panel's refresh must not read again on its own
    queryKey: ['dashboards', 'why-conditions', r?.cluster ?? '', r?.source ?? '', r && 'namespace' in r ? r.namespace ?? '' : '', r?.kind ?? '', r?.expr ?? '', r ? Date.parse(iso(r.end)) - Date.parse(iso(r.start)) : 0],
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
  useScreenNotice(`why-conditions:${r?.cluster ?? ''}`, !asked ? null : read.isError ? failedNotice(read.error) : read.data ? { why: read.data.kind } : null)
  return asked ? { reading: read.isPending, why: read.data, error: read.isError ? read.error : undefined, of: target?.of } : { reading: false }
}
