import { useState } from 'react'
import { ActionButton } from '@/components/ui/ActionButton'
import { LinkButton } from '@/components/ui/LinkButton'
import { useQuery } from '@tanstack/react-query'
import { BellRing } from '@/components/ui/icons'
import { useTranslation } from 'react-i18next'

import { api, type ClusterFeatures } from '@/services/api'
import { useClusterSettled } from '@/hooks/useAccessibleClusterSelection'
import { usePermission } from '@/hooks/usePermission'
import { everyUntilRefused, retryUnlessRefused } from '@/services/queryDefaults'
import { inboxAlertHref, inboxState } from '@/utils/alertInbox'
import { formatAge } from '@/utils/time'
import { errorText } from './variableState'
import { failureFields, heldRead } from '@/utils/aiContext/readFailure'
import { failedNotice, useScreenNotice } from './screenNotices'
import { LANE_EVERY_MS, LANE_READ_LIMIT, laneCovers, laneOf, laneReads } from './alertLane'

const STATUS_CLASS: Record<string, string> = {
  firing: 'text-fg-critical',
  stale: 'text-fg-warning-contrast',
  resolved: 'text-fg-positive-contrast',
}

/**
 * The alert lane of a dashboard: the cluster's alerts of the time range shown, from the alert inbox, each with a link that
 * opens it there ("Investigate now" for a firing or stale one). It draws nothing when it is not asked for, the person
 * may not read the cluster as a whole or the installation has no inbox (alert investigation off): no source, no screen. A
 * first read that fails says so in one line; a later read that fails keeps the lane and says so beside it, and one that is
 * refused takes the lane down. The read is one per
 * dashboard and cluster, asked when shown and every 60 s while the tab is shown and the dashboard reads again (live); a
 * range change filters what was read.
 */
export default function AlertLaneStrip({ on, cluster, fromMs, toMs, defaultOpen = false, live = true, endedAt = 0 }: { on: boolean; cluster: string; fromMs: number; toMs: number; defaultOpen?: boolean; live?: boolean; endedAt?: number }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(defaultOpen)
  const settled = useClusterSettled()
  const { has, namespacesOn } = usePermission()
  const permitted = !!cluster && has('resource.pod.read', cluster) && !(namespacesOn(cluster)?.length)
  const first = laneReads({ on, permitted, settled, fromMs, toMs, inbox: 'wait' })
  const features = useQuery<ClusterFeatures>({
    queryKey: ['cluster-features', cluster],
    queryFn: () => api.getClusterFeatures(cluster),
    enabled: first.features,
    staleTime: 5 * 60 * 1000,
    retry: retryUnlessRefused(1),
  })
  const inbox = features.isLoading || !features.data ? 'wait' : inboxState(features.data, false)
  const read = useQuery({
    queryKey: ['dashboards', 'alert-lane', cluster, ...(endedAt ? [endedAt] : [])],
    // the lane stays up while a moved range is read, never with another cluster's alerts
    placeholderData: (previous, previousQuery) => (previousQuery?.queryKey[2] === cluster ? previous : undefined),
    queryFn: () => api.listAlertInbox({ limit: LANE_READ_LIMIT, cluster } as Parameters<typeof api.listAlertInbox>[0]),
    enabled: laneReads({ on, permitted, settled, fromMs, toMs, inbox }).inbox,
    staleTime: LANE_EVERY_MS / 2,
    refetchInterval: live ? everyUntilRefused(LANE_EVERY_MS) : false,
    refetchIntervalInBackground: false,
    retry: false,
  })
  // a refusal after the lane was drawn takes the lane down as a first read that failed does; any other failure keeps it
  const held = heldRead(read)
  const shown = held.data
  useScreenNotice('alert-lane', read.isError ? (held.failure ? failureFields('refresh', read.error) : failedNotice(read.error)) : null)
  if (first.features && inbox === 'on' && read.isError && !shown) {
    return <span role="alert" className="text-xs text-fg-critical" data-testid={held.refused ? 'dashboard-alert-lane-refused' : 'dashboard-alert-lane-failed'}>{t('dashboards.alertLane.failed', { reason: errorText(read.error) })}</span>
  }
  if (!first.features || inbox !== 'on' || !shown) return null
  const lane = laneOf(shown.items, fromMs, toMs)
  const covers = laneCovers(shown.items, shown.total, shown.counts, fromMs)
  const total = lane.counts.firing + lane.counts.stale + lane.counts.resolved
  const firing = lane.counts.firing
  return (
    <>
      {held.failure && <span role="alert" className="text-xs text-fg-critical" data-testid="dashboard-alert-lane-refresh-failed">{t('dashboards.alertLane.refreshFailed', { reason: errorText(read.error) })}</span>}
      <span role="group" aria-label={t('dashboards.alertLane.region')} className="flex items-center" data-testid="dashboard-alert-lane">
        <ActionButton size="xsmall" aria-expanded={open} title={t('dashboards.alertLane.region')} onClick={() => setOpen((v) => !v)} data-testid="dashboard-alert-lane-toggle">
          <BellRing aria-hidden className="h-3.5 w-3.5" />
          {t('dashboards.alertLane.button')}
          <span className={firing > 0 ? 'text-fg-critical' : 'text-fg-neutral-muted'} data-testid="dashboard-alert-lane-number">{covers ? (firing > 0 ? firing : total) : firing > 0 ? `${firing}+` : total > 0 ? `${total}+` : '?'}</span>
          <span className="sr-only" data-testid="dashboard-alert-lane-count">
            {total === 0
              ? covers ? t('dashboards.alertLane.none') : null
              : t('dashboards.alertLane.counts', { firing: lane.counts.firing, stale: lane.counts.stale, resolved: lane.counts.resolved })}
          </span>
        </ActionButton>
      </span>
      {covers ? null : <span className="text-xs text-fg-warning-contrast" data-testid="dashboard-alert-lane-partial">{t('dashboards.alertLane.partial', { count: shown.items.length })}</span>}
      {open && (
      <div className="order-last flex w-full flex-col gap-1 text-xs">
      {lane.rows.length > 0 && (
        <ul className="divide-y divide-stroke-neutral-muted" data-testid="dashboard-alert-lane-list">
          {lane.rows.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-2 py-1" data-testid="dashboard-alert-lane-row" data-status={a.status}>
              <span className={`w-16 font-medium ${STATUS_CLASS[a.status] ?? 'text-fg-neutral-muted'}`}>{t(`dashboards.lists.alerts.status.${a.status}`, { defaultValue: a.status })}</span>
              <span className="min-w-0 flex-1 truncate text-fg-neutral" title={a.summary || a.alertname}>
                {a.alertname}
                <span className="text-fg-neutral-muted">{[a.severity, a.namespace].filter(Boolean).map((x) => ` · ${x}`).join('')}</span>
              </span>
              <span className="text-fg-neutral-muted">{formatAge(a.status === 'resolved' && a.resolved_at ? a.resolved_at : a.starts_at)}</span>
              <LinkButton to={inboxAlertHref(a)} data-testid="dashboard-alert-lane-open">
                {a.status === 'resolved' ? t('dashboards.alertLane.open') : t('dashboards.alertLane.investigate')}
              </LinkButton>
            </li>
          ))}
        </ul>
      )}
      {lane.more > 0 && <p className="text-fg-neutral-muted" data-testid="dashboard-alert-lane-more">{t('dashboards.alertLane.more', { count: lane.more })}</p>}
      </div>
      )}
    </>
  )
}
