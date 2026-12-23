import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'
import { CircleAlert } from 'lucide-react'

import { commonReasonOf, type PanelShownStore } from './panelState'
import { CommonReason, retryFilters, useCountdown } from './readIssuesState'

export function CommonReasonProvider({ store, children }: { store: PanelShownStore; children: ReactNode }) {
  const panels = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot)
  const reason = useMemo(() => commonReasonOf(panels)?.reason ?? null, [panels])
  return <CommonReason.Provider value={reason}>{children}</CommonReason.Provider>
}

/**
 * The dashboard's head line for reads that failed the same way: the reason once, how many panels, and Try again, which
 * reads only the requests that failed (and, on a read limit, waits out its Retry-After).
 */
export function ReadIssuesBar({ store, cluster }: { store: PanelShownStore; cluster: string }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const panels = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot)
  const common = useMemo(() => commonReasonOf(panels), [panels])
  const [seenAt, setSeenAt] = useState<number | null>(null)
  const key = common ? `${common.reason}|${common.panels}` : ''
  useEffect(() => setSeenAt(key ? Date.now() : null), [key])
  const left = useCountdown(seenAt !== null && common?.retryAfterS ? seenAt + common.retryAfterS * 1000 : null)
  if (!common) return null
  const retry = () => void queryClient.refetchQueries(retryFilters(cluster))
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-hairline bg-slate-800 px-3 py-2" data-testid="dashboard-read-issue">
      <CircleAlert aria-hidden className="h-4 w-4 shrink-0 text-notice-text-failed" />
      <p role="alert" className="min-w-0 flex-1 text-xs text-notice-text-failed [overflow-wrap:anywhere]">{t('dashboards.issue.head', { count: common.panels, reason: common.reason })}</p>
      <button type="button" className="btn btn-secondary" disabled={left > 0} onClick={retry} data-testid="dashboard-read-retry">
        {left > 0 ? t('dashboards.issue.retryIn', { seconds: left }) : t('dashboards.issue.retry')}
      </button>
    </div>
  )
}
