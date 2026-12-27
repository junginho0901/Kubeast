// The label names an ad hoc filter needs before it is written into a query (adhoc.ts FilterLabels). Read only for a
// panel with a filter in effect: the metrics store's names when a filter is named as the log store names it, the log
// store's stream labels for a Loki query or a link to Loki. One read per cluster and store, shared by the panels.

import { useContext, useMemo } from 'react'
import { QueryClient, QueryClientContext, useQueries } from '@tanstack/react-query'

import { unlessRefused } from '@/services/queryDefaults'
import type { LogNames } from '@/utils/logNames'
import { logNamesAmong, sendable, type AdhocFilter, type FilterLabels } from './adhoc'
import { queryApi } from './api'
import { isExpression, feedsOf } from './expressions'
import type { Panel } from './model'
import { dashboardQueries } from './queries'

export interface FilterLabelsAsk {
  panel: Panel
  // the clusters a Prometheus query is asked of (one but on a `*` dashboard); a Loki query reads the first
  clusters: string[]
  filters: AdhocFilter[] | undefined
  logNames: LogNames
  // the cluster's log store is Loki (nothing is written into another one's queries)
  loki: boolean
  // the stores the panel's values may link to, with the filters
  links?: readonly string[]
  // the queries (by letter) that are not sent
  notSent?: ReadonlyMap<string, string>
  fromMs: number
  toMs: number
  enabled: boolean
}

// own: a query of the panel is written with the answer; else only a link from one of its values is
interface Want { store: 'prometheus' | 'loki'; cluster: string; source: string; label?: string; own: boolean }
// a label's values from the metrics store, or the log store's stream labels; null: there is no metrics store
interface Names { names: string[] | null }

const HOUR_MS = 3_600_000
// how long a read of names may take once sent; the panel then reads with the filters as chosen
export const NAMES_TIMEOUT_MS = 4_000
const FAILED_EVERY_MS = 60_000
// for a panel mounted with no query client, which only a test does
const spare = new QueryClient()

function wantsOf(ask: FilterLabelsAsk): Want[] {
  const ok = sendable(ask.filters ?? []).ok
  if (ok.length === 0) return []
  const feeds = feedsOf(ask.panel.queries)
  const queries = (ask.panel.queries ?? []).filter((q) => !isExpression(q) && (!q.hide || feeds.has(q.refId)) && !ask.notSent?.has(q.refId))
  const sources = (store: string): Array<[string, boolean]> => {
    const own = new Set(queries.filter((q) => (q.store || 'prometheus') === store).map((q) => q.source ?? ''))
    return [...new Set([...own, ...(ask.links?.includes(store) ? [''] : [])])].map((source) => [source, own.has(source)])
  }
  const logNames = logNamesAmong(ok, ask.logNames)
  return [
    ...(logNames.length > 0 ? sources('prometheus') : []).flatMap(([source, own]) => ask.clusters.flatMap((cluster) => logNames.map((label): Want => ({ store: 'prometheus', cluster, source, label, own })))),
    ...(ask.loki ? sources('loki').map(([source, own]): Want => ({ store: 'loki', cluster: ask.clusters[0], source, own })) : []),
  ]
}

/** The read, ended and failed once it has taken NAMES_TIMEOUT_MS. */
async function inTime<T>(signal: AbortSignal, read: (signal: AbortSignal) => Promise<T>): Promise<T> {
  // the panel may be gone by the time the read has its place in the queue
  signal.throwIfAborted()
  const cut = new AbortController()
  const abort = () => cut.abort()
  signal.addEventListener('abort', abort, { once: true })
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { cut.abort(); reject(new Error('timed out')) }, NAMES_TIMEOUT_MS)
  })
  try {
    return await Promise.race([read(cut.signal), late])
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
  }
}

async function readNames(want: Want, fromMs: number, toMs: number, signal: AbortSignal): Promise<Names> {
  const source = want.source || undefined
  if (want.store === 'prometheus') {
    // the values of the one label, so a store with more label names than a list holds answers too
    const since = `${Math.max(3600, Math.ceil((Date.now() - fromMs) / 1000))}s`
    const answer = await dashboardQueries.run(() => inTime(signal, (s) => queryApi.labels(want.cluster, { label: want.label, since, source }, s)), true)
    return { names: answer.available ? answer.values ?? [] : null }
  }
  // a short window: the store refuses a long one, and a stream label missed here (or cut) is still matched after the selector
  const start = new Date(Math.max(fromMs, toMs - HOUR_MS)).toISOString()
  const answer = await dashboardQueries.run(() => inTime(signal, (s) => queryApi.logLabels(want.cluster, { start, end: new Date(toMs).toISOString(), source }, s)))
  return { names: answer.values ?? [] }
}

/** labels is what was answered; waiting and unread speak of the panel's own queries only, never of a link's reads. */
export function useFilterLabels(ask: FilterLabelsAsk): { labels: FilterLabels | undefined; waiting: boolean; unread: boolean } {
  const wants = wantsOf(ask)
  const client = useContext(QueryClientContext)
  const reads = useQueries({
    queries: wants.map((w) => ({
      queryKey: ['dashboards', 'filterLabels', w.store, w.cluster, w.source, w.label ?? ''],
      queryFn: ({ signal }: { signal: AbortSignal }) => readNames(w, ask.fromMs, ask.toMs, signal),
      enabled: ask.enabled,
      staleTime: 5 * 60 * 1000,
      // a failed read is not asked again by the next panel
      retry: false,
      retryOnMount: false,
      // but once a minute, so one slow answer does not leave the filters unfit for as long as the dashboard is open
      refetchInterval: (query: { state: { data: unknown; error: unknown } }) => (query.state.data === undefined && query.state.error ? unlessRefused(query.state.error, FAILED_EVERY_MS) : false),
    })),
  }, client ?? spare)
  // one object until an answer changes, so what is worked out from it is not worked out on every render
  const answered = `${JSON.stringify(wants)}|${reads.map((r) => r.dataUpdatedAt).join()}`
  const labels = useMemo((): FilterLabels | undefined => {
    if (wants.length === 0) return undefined
    const stream = new Map<string, ReadonlySet<string>>()
    // by source and label: whether no cluster has a value of it
    const lacks = new Map<string, Map<string, boolean>>()
    wants.forEach((w, i) => {
      const names = reads[i].data?.names
      if (w.store === 'loki') {
        if (names?.length) stream.set(w.source, new Set(names))
        return
      }
      // of several clusters, a name is rewritten only where none of them has it: the query text is one for all
      const labels = lacks.get(w.source) ?? new Map<string, boolean>()
      lacks.set(w.source, labels.set(w.label as string, (labels.get(w.label as string) ?? true) && names?.length === 0))
    })
    const metricsLack = new Map([...lacks].map(([source, labels]) => [source, new Set([...labels].filter(([, none]) => none).map(([label]) => label))] as const))
    return { metricsLack, stream }
    // wants and the answers are what `answered` says
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [answered])
  if (wants.length === 0) return { labels, waiting: false, unread: false }
  // errorUpdatedAt stays through a later read, which so blanks no panel
  const waiting = ask.enabled && reads.some((r, i) => wants[i].own && r.data === undefined && r.errorUpdatedAt === 0)
  // an empty list of stream labels tells nothing, and a != on structured metadata then leaves nothing out
  const unread = reads.some((r, i) => wants[i].own && ((r.data === undefined && r.errorUpdatedAt > 0) || (wants[i].store === 'loki' && r.data?.names?.length === 0)))
  return { labels, waiting, unread }
}
