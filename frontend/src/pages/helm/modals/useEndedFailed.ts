import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type HelmReleaseDetail } from '@/services/api'

// The revision a write sent from a window is known to have ended failed as: the release, read again, is at the one the
// write makes, the next after the revision it was sent from, and that one is failed. Undefined while it is pending or not
// read yet, and when the release is further on: a later failure is another write's. It shares the release page's read,
// which the Helm stream's events read again; nothing is read on a timer.
export function useEndedFailed(namespace: string, name: string) {
  const queryClient = useQueryClient()
  const queryKey = ['helm-release', namespace, name]
  const { data } = useQuery({ queryKey, queryFn: () => api.helm.getRelease(namespace, name), staleTime: Infinity })
  const [sentAt, setSentAt] = useState<number | undefined>(undefined)
  return {
    // from: the revision the write is sent onto, when the window knows it; else the release page's
    sent: (from?: number) => setSentAt(from ?? queryClient.getQueryData<HelmReleaseDetail>(queryKey)?.revision),
    endedRevision: sentAt !== undefined && data?.status === 'failed' && data.revision === sentAt + 1 ? data.revision : undefined,
  }
}
