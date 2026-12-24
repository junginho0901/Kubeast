// Dashboard "Quick actions" card — three buttons that open the
// Issues / Optimization / Storage modals. Extracted from
// Dashboard.tsx; the parent owns the modal state and passes click
// handlers down.

import { useTranslation } from 'react-i18next'
import { ActionButton } from '@/components/ui/ActionButton'
import { Card } from '@/components/ui/Card'
import { AlertCircle, Database, TrendingUp } from '@/components/ui/icons'

interface Props {
  onOpenIssues: () => void
  onOpenOptimization: () => void
  onOpenStorage: () => void
}

export function DashboardQuickActions({ onOpenIssues, onOpenOptimization, onOpenStorage }: Props) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })

  return (
    <Card>
      <h2 className="text-section-title text-fg-neutral mb-4">{tr('dashboard.quickActions.title', 'Quick actions')}</h2>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3">
        <ActionButton className="h-auto! justify-start! text-left" onClick={onOpenIssues}>
          <div className="flex items-center gap-3">
            <AlertCircle className="w-5 h-5 text-fg-neutral-muted" aria-hidden="true" />
            <div>
              <div className="font-medium">{tr('dashboard.quickActions.issues.title', 'Check issues')}</div>
              <div className="text-xs text-fg-neutral-muted">
                {tr('dashboard.quickActions.issues.subtitle', 'Find resources with problems')}
              </div>
            </div>
          </div>
        </ActionButton>
        <ActionButton className="h-auto! justify-start! text-left" onClick={onOpenOptimization}>
          <div className="flex items-center gap-3">
            <TrendingUp className="w-5 h-5 text-fg-neutral-muted" aria-hidden="true" />
            <div>
              <div className="font-medium">{tr('dashboard.quickActions.optimization.title', 'Optimization suggestions')}</div>
              <div className="text-xs text-fg-neutral-muted">
                {tr('dashboard.quickActions.optimization.subtitle', 'AI-powered resource optimization')}
              </div>
            </div>
          </div>
        </ActionButton>
        <ActionButton className="h-auto! justify-start! text-left" onClick={onOpenStorage}>
          <div className="flex items-center gap-3">
            <Database className="w-5 h-5 text-fg-neutral-muted" aria-hidden="true" />
            <div>
              <div className="font-medium">{tr('dashboard.quickActions.storage.title', 'Storage analysis')}</div>
              <div className="text-xs text-fg-neutral-muted">
                {tr('dashboard.quickActions.storage.subtitle', 'PV/PVC usage status')}
              </div>
            </div>
          </div>
        </ActionButton>
      </div>
    </Card>
  )
}
