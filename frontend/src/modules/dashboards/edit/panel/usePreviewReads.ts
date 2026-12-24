import { useCallback, useMemo } from 'react'
import { useQueries, useQueryClient } from '@tanstack/react-query'

import { requestKey, type PanelRequest, type RequestResult } from '../../queries'
import { cardStatuses, type CardStatus, type ReadSnap } from './readModes'

export interface PreviewReads {
  // the card head's state by query letter
  status: Record<string, CardStatus>
  // a read of the preview is on its way
  reading: boolean
  // stops the reads on their way: only the requests are aborted, nothing is sent
  stop: () => void
}

// What the editor's preview reads, as the query cache holds it: the preview panel sends the requests (the panel frame
// hands them up), and these observers only look at the same keys, so they send nothing of their own.
export function usePreviewReads(requests: PanelRequest[]): PreviewReads {
  const queryClient = useQueryClient()
  const sent = useMemo(() => requests.filter((r) => r.kind !== 'skipped'), [requests])
  const reads = useQueries({
    queries: sent.map((r) => ({ queryKey: requestKey(r), enabled: false, staleTime: Infinity, gcTime: 120_000, retry: false })),
  })
  const snaps: ReadSnap[] = reads.map((q) => ({ isFetching: q.isFetching, isError: q.isError, error: q.error, data: q.data as RequestResult | undefined }))
  const status = cardStatuses(sent, snaps)
  const reading = snaps.some((s) => s.isFetching)
  const stop = useCallback(() => { for (const r of sent) void queryClient.cancelQueries({ queryKey: requestKey(r) }) }, [queryClient, sent])
  return { status, reading, stop }
}
