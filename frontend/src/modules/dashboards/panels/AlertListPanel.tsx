import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'

import { api, type ClusterFeatures } from '@/services/api'
import type { AlertInboxItem } from '@/services/api/alertInbox'
import { useCluster } from '@/contexts/ClusterContext'
import { useClusterSettled } from '@/hooks/useAccessibleClusterSelection'
import { retryUnlessRefused } from '@/services/queryDefaults'
import { inboxAlertHref, inboxState } from '@/utils/alertInbox'
import { formatAge } from '@/utils/time'
import type { PanelProps } from './common'
import { ALERT_LIST_EVERY_MS, alertListFilters, alertListOptions, type SelfShown } from './listKinds'
import { SelfNote } from './selfRead'
import { listEvery, readState, useTell } from './selfState'

const STATUS_CLASS: Record<string, string> = {
  firing: 'text-notice-text-failed',
  stale: 'text-notice-text-warning',
  resolved: 'text-notice-text-succeeded',
}

// An alert list panel: the console's alert inbox for the panel's cluster, newest first, at most maxItems of it, each
// row opening that alert in the inbox (where "Investigate now" is). It reads the inbox route as the signed-in person, so
// it lists what the inbox lets them see and a person the inbox refuses sees the refusal in the panel's place. It asks
// once the panel is near the screen and the tab shown, then every ALERT_LIST_EVERY_MS; panels with the same options
// share one read.
export default function AlertListPanel({ panel, cluster, active = false, live, onSelf }: PanelProps) {
  const { t } = useTranslation()
  const { currentCluster } = useCluster()
  const settled = useClusterSettled()
  const opts = alertListOptions(panel)
  const target = cluster || currentCluster
  const features = useQuery<ClusterFeatures>({
    queryKey: ['cluster-features', target],
    queryFn: () => api.getClusterFeatures(target && target !== currentCluster ? target : undefined),
    enabled: active && settled && !!target,
    staleTime: 5 * 60 * 1000,
    retry: retryUnlessRefused(1),
  })
  const inbox = features.isLoading ? 'wait' : inboxState(features.data, false)
  const filters = alertListFilters(opts, target)
  const list = useQuery({
    queryKey: ['dashboards', 'alertlist', filters],
    queryFn: async () => {
      // not resolved is firing and then stale, two reads of the inbox the server orders; the list is the firing ones first
      const answers = await Promise.all(filters.map((f) => api.listAlertInbox(f)))
      return { items: answers.flatMap((a) => a.items), total: answers.reduce((n, a) => n + a.total, 0) }
    },
    enabled: active && inbox === 'on' && !!target,
    refetchInterval: listEvery(ALERT_LIST_EVERY_MS, live),
    retry: false,
    staleTime: ALERT_LIST_EVERY_MS / 2,
  })
  const items = list.data?.items.slice(0, opts.maxItems)
  const shown: SelfShown = inbox === 'off' || inbox === 'aiOff' ? { state: 'no_data', reason: inbox } : readState({ active, loading: list.isLoading, error: list.error, items: items?.length })
  useTell(onSelf, shown)

  if (inbox === 'off' || inbox === 'aiOff') return <SelfNote tone="quiet" text={t(inbox === 'off' ? 'dashboards.lists.alerts.off' : 'dashboards.lists.alerts.aiOff')} testId="alertlist-off" />
  if (list.error) {
    const refused = shown.state === 'refused'
    return (
      <SelfNote tone={shown.state === 'limited' ? 'quiet' : 'failed'} text={refused ? t('dashboards.lists.refused', { reason: shown.reason }) : t('dashboards.lists.failed', { reason: shown.reason })} testId="alertlist-error">
        {!refused && <button type="button" className="btn-row" onClick={() => void list.refetch()} data-testid="alertlist-retry">{t('dashboards.issue.retry')}</button>}
      </SelfNote>
    )
  }
  if (!items) return <p className="text-xs text-slate-400" data-testid="panel-waiting">{active ? t('dashboards.panel.loading') : ''}</p>
  if (items.length === 0) return <SelfNote tone="quiet" text={panel.fieldDefaults?.noValue || t('dashboards.lists.alerts.none')} testId="alertlist-none" />
  return <AlertRows items={items} total={list.data?.total ?? items.length} />
}

/** The rows of an alert list: the state in words (colour is the second sign), the alert's name, where it is and how long. */
export function AlertRows({ items, total }: { items: AlertInboxItem[]; total: number }) {
  const { t } = useTranslation()
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="alertlist-panel">
      <ul className="min-h-0 flex-1 divide-y divide-hairline overflow-auto text-xs">
        {items.map((a) => (
          <li key={a.id} data-testid="alertlist-row" data-status={a.status}>
            <Link to={inboxAlertHref(a)} className="grid min-h-8 grid-cols-[5rem_minmax(0,1fr)_auto] items-center gap-2 rounded-sm px-1 py-1 hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-primary-400">
              <span className={`font-medium ${STATUS_CLASS[a.status] ?? 'text-slate-400'}`}>{t(`dashboards.lists.alerts.status.${a.status}`, { defaultValue: a.status })}</span>
              <span className="min-w-0 truncate text-ink" title={a.summary || a.alertname}>
                {a.alertname}
                <span className="text-slate-400">{[a.severity, a.namespace].filter(Boolean).map((x) => ` · ${x}`).join('')}</span>
              </span>
              <span className="text-slate-400">{formatAge(a.status === 'resolved' && a.resolved_at ? a.resolved_at : a.starts_at)}</span>
            </Link>
          </li>
        ))}
      </ul>
      {total > items.length && <p className="pt-1 text-xs text-slate-400" data-testid="alertlist-more">{t('dashboards.lists.more', { shown: items.length, total })}</p>}
    </div>
  )
}
