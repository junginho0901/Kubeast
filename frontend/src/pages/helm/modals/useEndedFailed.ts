import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type HelmReleaseDetail } from '@/services/api'

// The revision a write sent from a window is known to have ended failed as: the release, read again, has a newer one
// than at the send and it is failed. Undefined while it is pending or not read yet. It shares the release page's read,
// which the Helm stream's events read again; nothing is read on a timer.
export function useEndedFailed(namespace: string, name: string) {
  const queryClient = useQueryClient()
  const queryKey = ['helm-release', namespace, name]
  const { data } = useQuery({ queryKey, queryFn: () => api.helm.getRelease(namespace, name), staleTime: Infinity })
  const [sentAt, setSentAt] = useState<number | undefined>(undefined)
  return {
    sent: () => setSentAt(queryClient.getQueryData<HelmReleaseDetail>(queryKey)?.revision),
    endedRevision: sentAt !== undefined && data?.status === 'failed' && data.revision > sentAt ? data.revision : undefined,
  }
}
