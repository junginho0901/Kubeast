import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type HelmReleaseDetail } from '@/services/api'

// Whether a write sent from a window is known to have ended failed: the release, read again, has a newer revision than
// at the send and that one is failed. While it is pending or not read yet it is not. It shares the release page's read,
// which the Helm stream's events read again; nothing is read on a timer.
export function useEndedFailed(namespace: string, name: string) {
  const queryClient = useQueryClient()
  const queryKey = ['helm-release', namespace, name]
  const { data } = useQuery({ queryKey, queryFn: () => api.helm.getRelease(namespace, name), staleTime: Infinity })
  const [sentAt, setSentAt] = useState<number | undefined>(undefined)
  return {
    sent: () => setSentAt(queryClient.getQueryData<HelmReleaseDetail>(queryKey)?.revision),
    endedFailed: sentAt !== undefined && data?.status === 'failed' && data.revision > sentAt,
  }
}
