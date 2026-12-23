import { useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from '@/services/api'
import { unlessRefused } from '@/services/queryDefaults'

// The drain's status read, once a second. Before its first answer the query drops `error` at every fetch start, so the
// failure to tell is the last one newer than the last answer (errorUpdatedAt is not cleared), kept in a ref across the
// tries; a failed read does not blink off while the next one is on its way.
export function useDrainStatusRead(name: string, drainId: string | null) {
  const q = useQuery({
    queryKey: ['cluster', 'nodes', 'drain-status', drainId],
    queryFn: () => api.getNodeDrainStatus(name, drainId as string),
    enabled: Boolean(drainId),
    refetchInterval: (query) => (drainId ? unlessRefused(query.state.error, 1000) : false),
  })
  const last = useRef<{ id: string | null; error: unknown } | null>(null)
  if (q.error) last.current = { id: drainId, error: q.error }
  const failed = q.errorUpdatedAt > q.dataUpdatedAt
  const kept = last.current?.id === drainId ? last.current.error : null
  return { data: q.data, readError: failed ? (q.error ?? kept) : null }
}
