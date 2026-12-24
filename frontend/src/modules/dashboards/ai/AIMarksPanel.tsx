import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import type { AIUsagePanelProps } from '@/modules/contract'
import { failureText } from '@/utils/failureText'
import { aiMarksSummary } from '../api'
import { marksByTask } from './marksSummary'

// Under Admin > AI usage's table: the good and bad marks people gave the dashboard AI's answers, per task, with the
// reasons of the bad ones. Read once when the screen opens or its period changes (the AI usage read beside it is the
// audited one), never polled; nothing is drawn while there are no marks.
export default function AIMarksPanel({ since, until }: AIUsagePanelProps) {
  const { t } = useTranslation()
  const { data, error } = useQuery({
    queryKey: ['dashboards-ai-marks', since, until],
    queryFn: () => aiMarksSummary({ since, until }),
    enabled: since !== '' && until !== '',
    retry: false,
    staleTime: 60_000,
    refetchInterval: false,
    refetchOnWindowFocus: false,
  })
  if (error) {
    return <span className="mr-1 block text-fg-warning" role="alert" data-testid="ai-usage-dash-marks-failed">{t('dashboards.ai.marks.failed', { reason: failureText(error) })}</span>
  }
  const tasks = data ? marksByTask(data) : []
  if (tasks.length === 0) return null
  return (
    <span className="mr-1 block text-fg-neutral" data-testid="ai-usage-dash-marks">
      <span className="text-fg-neutral-muted">{t('dashboards.ai.marks.title')}:</span>{' '}
      {tasks.map((m) => {
        const why = m.reasons.slice(0, 3).map((r) => `${t(`dashboards.ai.feedback.reason.${r.reason}`)} ${r.count.toLocaleString()}`).join(', ')
        return `${t(`dashboards.ai.marks.task.${m.task}`, { defaultValue: m.task })} +${m.up.toLocaleString()} −${m.down.toLocaleString()}${why ? ` (${why})` : ''}`
      }).join(' · ')}
      {data?.truncated && <span className="ml-1 text-fg-warning">{t('dashboards.ai.marks.cut')}</span>}
    </span>
  )
}
