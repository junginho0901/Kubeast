import { useMemo } from 'react'
import { useQueryClient } from '@tanstack/react-query'

import { resolveRange } from '../timeRange'
import type { QueryStore } from './completion'
import { completionSource, type CachedRead, type CompletionSource, type SourceOptions } from './source'

// The suggestions of a query box for a store, a cluster and the range on screen: Explore's box and the panel editor's
// share this one, so the same names are asked for the same way (a minute kept, one read per name).
export const SUGGESTION_CACHE_MS = 60_000

/** The source for a range given as the time picker writes it (`now-1h`, `now`); an unreadable range is the last hour. */
export function completionSourceFor(opts: { store: QueryStore; cluster: string; source?: string; from: string; to: string; namespace?: string; read: CachedRead; peek?: SourceOptions['peek']; now?: number }): CompletionSource {
  const now = opts.now ?? Date.now()
  const r = resolveRange({ from: opts.from, to: opts.to }, now) ?? { fromMs: now - 3_600_000, toMs: now }
  return completionSource({ store: opts.store, cluster: opts.cluster, source: opts.source, fromMs: r.fromMs, toMs: r.toMs, namespace: opts.namespace, read: opts.read, peek: opts.peek })
}

export const DEFAULT_SUGGESTION_RANGE = { from: 'now-1h', to: 'now' }

export function useCompletionSource(store: QueryStore, cluster: string, range: { from: string; to: string } = DEFAULT_SUGGESTION_RANGE, namespace?: string, source?: string): CompletionSource {
  const queryClient = useQueryClient()
  const { from, to } = range
  return useMemo(
    () => completionSourceFor({
      store, cluster, from, to, namespace, source,
      read: (key, read) => queryClient.fetchQuery({ queryKey: key, queryFn: read, staleTime: SUGGESTION_CACHE_MS }),
      peek: () => queryClient.getQueriesData({ queryKey: ['dashboards', 'explore', 'metrics', cluster, source ?? ''] }),
    }),
    [store, cluster, from, to, namespace, source, queryClient],
  )
}
