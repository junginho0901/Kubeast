// Shaped after SEED Design's loading pattern: nothing for 1 s, a note after 5 s (@seed-design docs, Apache-2.0).
import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ProgressCircle } from './ProgressCircle'
import { LOADING_DELAY_MS, LOADING_SLOW_MS, watchLoading, type LoadingStage } from './loadingStage'

interface Props {
  /** The words under the circle; the shared "Loading..." if not given */
  label?: ReactNode
  /** The circle's size: 40 for a whole screen, 24 inside a card or a panel */
  size?: 24 | 40
  /** Drawn instead of the circle once the delay is over (a skeleton of what is coming) */
  children?: ReactNode
  delayMs?: number
  slowMs?: number
  /** The stage to start from, for a caller that has already waited */
  initialStage?: LoadingStage
  className?: string
  testId?: string
}

export function LoadingSection({ label, size = 40, children, delayMs = LOADING_DELAY_MS, slowMs = LOADING_SLOW_MS, initialStage = 'quiet', className = '', testId }: Props) {
  const { t } = useTranslation()
  const [stage, setStage] = useState<LoadingStage>(initialStage)
  useEffect(() => watchLoading(setStage, delayMs, slowMs), [delayMs, slowMs])
  // the box keeps its room while quiet, so what follows does not jump
  return (
    <div role="status" data-testid={testId} data-stage={stage} className={`state ${className}`}>
      {stage !== 'quiet' && (
        <>
          {children ?? (
            <>
              <ProgressCircle size={size} />
              <span>{label ?? t('common.loading', { defaultValue: 'Loading…' })}</span>
            </>
          )}
          {stage === 'slow' && <span data-testid="loading-slow">{t('ui.loading.slow', { defaultValue: 'This is taking longer than usual.' })}</span>}
        </>
      )}
    </div>
  )
}
