import { useCallback, useContext, useSyncExternalStore } from 'react'
import { QueryClientContext } from '@tanstack/react-query'

import type { ClusterMeta } from '@/services/api/clusters'

/**
 * The person's clusters as the picker holds them, without asking for them: undefined where they were not read (and where
 * the tree has no query client). Draws again when the picker's list comes or changes.
 */
export function useKnownClusters(): ClusterMeta[] | undefined {
  const client = useContext(QueryClientContext)
  const subscribe = useCallback((changed: () => void) => client?.getQueryCache().subscribe(changed) ?? (() => {}), [client])
  const read = () => client?.getQueryData<ClusterMeta[]>(['clusters-accessible'])
  const list = useSyncExternalStore(subscribe, read, read)
  return Array.isArray(list) ? list : undefined
}

/** A cluster by the name the picker shows, by its id where the list does not say. */
export const clusterLabel = (clusters: readonly ClusterMeta[] | undefined, id: string): string => clusters?.find((c) => c.id === id)?.display_name || id
