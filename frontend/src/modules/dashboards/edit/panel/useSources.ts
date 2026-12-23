import { useCallback, useMemo } from 'react'
import { useQueryClient } from '@tanstack/react-query'

import { DEFAULT_SUGGESTION_RANGE, SUGGESTION_CACHE_MS, completionSourceFor, useCompletionSource } from '../../explore/useCompletionSource'
import type { CompletionSource } from '../../explore/source'
import { builderSource, cachedRead, type BuilderSource } from '../builder/source'

// The store reads the builder may make in one opening of the panel editor, and the reads the preview makes by itself
// (when a card is left; Run and Ctrl+Enter are always the person's own ask). The variables' come on top, so a new panel
// made by hand stays within 20 reads (S2): the sum below leaves room for them.
export const EDITOR_BUILDER_READS = 14
export const EDITOR_PREVIEW_AUTO_READS = 4

/** What the query builder and the code box read names from, for one cluster: the same kept reads Explore uses. Empty cluster: nothing is read. */
export function useBuilderSources(cluster: string): { source: BuilderSource; completion: CompletionSource; sourceFor: (name: string) => { source: BuilderSource; completion: CompletionSource } } {
  const queryClient = useQueryClient()
  const completion = useCompletionSource('prometheus', cluster)
  // one source per cluster and per opening of the editor: its read budget counts what the editor asked of the store
  const source = useMemo(() => builderSource({ cluster, read: cachedRead(queryClient), maxReads: EDITOR_BUILDER_READS }), [cluster, queryClient])
  // the same for a metrics store a card names: one per name, each with the same budget, its names read from that store and kept apart
  const named = useMemo(() => new Map<string, { source: BuilderSource; completion: CompletionSource }>(), [cluster, queryClient]) // eslint-disable-line react-hooks/exhaustive-deps
  const sourceFor = useCallback((name: string) => {
    if (!name) return { source, completion }
    let one = named.get(name)
    if (!one) {
      one = {
        source: builderSource({ cluster, read: cachedRead(queryClient), maxReads: EDITOR_BUILDER_READS, store: name }),
        completion: completionSourceFor({
          store: 'prometheus', cluster, source: name, ...DEFAULT_SUGGESTION_RANGE,
          read: (key, read) => queryClient.fetchQuery({ queryKey: key, queryFn: read, staleTime: SUGGESTION_CACHE_MS }),
        }),
      }
      named.set(name, one)
    }
    return one
  }, [cluster, queryClient, source, completion, named])
  return { source, completion, sourceFor }
}
