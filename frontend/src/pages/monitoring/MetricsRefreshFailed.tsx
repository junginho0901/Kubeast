import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Callout } from '@/components/ui/Callout'
import { humanDuration } from '@/utils/time'
import type { MetricsRefreshFailure } from './metricsRefresh'

interface Props {
  failure: MetricsRefreshFailure
  testId: string
}

export function MetricsRefreshFailed({ failure, testId }: Props) {
  const { t } = useTranslation()
  // its own clock, so the age moves without drawing the table again
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const age = humanDuration(Math.max(0, now - failure.valuesFrom) / 1000)
  return (
    <Callout tone="warning" role="status" data-testid={testId} className="mb-4 block text-xs break-keep">
      <p>
        {t('monitoring.refreshFailed', { age, defaultValue: 'Could not refresh. These values are from {{age}} ago.' })}
        {` ${t('monitoring.pods.retrying')}`}
      </p>
      {failure.detail && <p className="mt-1 break-all text-fg-neutral-muted">{failure.detail}</p>}
    </Callout>
  )
}
