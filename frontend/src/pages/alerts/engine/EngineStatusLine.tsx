import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { Callout } from '@/components/ui/Callout'
import { alertEngineApi } from '@/services/api/alertEngine'
import { failureText } from '@/utils/failureText'
import { formatTime } from '@/utils/time'

// What the engine last wrote of itself. Read when the tab opens and on Refresh, never on a timer. brief leaves out all
// but what is wrong, for the screen's first tabs.
export default function EngineStatusLine({ brief = false }: { brief?: boolean }) {
  const { t } = useTranslation()
  const { data, error } = useQuery({ queryKey: ['alert-engine', 'status'], queryFn: alertEngineApi.status, retry: false })
  if (error) return <p role="alert" className="text-sm text-fg-critical" data-testid="engine-status-failed">{t('alertEngine.status.failed', { reason: failureText(error) })}</p>
  if (!data) return null
  const last = data.last_pass_at ? formatTime(data.last_pass_at) : t('alertEngine.status.never')
  return (
    <>
      {data.stale && <Callout tone="warning" className="shrink-0" data-testid="engine-stale">{t('alertEngine.status.stale', { time: last })}</Callout>}
      {!!data.failing_contacts && <Callout tone="warning" className="shrink-0" data-testid="engine-sends-failing">{t('alertEngine.status.failing', { count: data.failing_contacts })}</Callout>}
      {!brief && data.watchdog === false && <p className="shrink-0 text-xs text-fg-warning-contrast" data-testid="engine-no-watchdog">{t('alertEngine.contacts.noWatchdog')}</p>}
      {!brief && <p className="shrink-0 text-xs text-fg-neutral-muted" data-testid="engine-status">{t('alertEngine.status.line', { time: last, rules: data.rules, missed: data.missed_total })}</p>}
    </>
  )
}
