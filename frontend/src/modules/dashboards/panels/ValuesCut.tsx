import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

/** A panel's body with, under it, a line saying how many of the values All values drew (none where it left no value out). */
export default function ValuesCut({ shown, cut, children }: { shown: number; cut: number; children: ReactNode }) {
  const { t } = useTranslation()
  if (cut <= 0) return <>{children}</>
  return (
    <div className="flex h-full min-h-0 flex-col gap-1" data-testid="values-cut-frame">
      <div className="min-h-0 flex-1">{children}</div>
      <span className="shrink-0 text-xs text-fg-neutral-muted" data-testid="values-cut">{t('dashboards.chart.valuesCut', { shown, count: shown + cut })}</span>
    </div>
  )
}
