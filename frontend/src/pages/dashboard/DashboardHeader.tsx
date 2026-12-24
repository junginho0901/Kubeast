// Dashboard page header — title / subtitle / cluster version line +
// Refresh button. Extracted from Dashboard.tsx; the parent passes the
// cluster version (when known) and the refresh handler/spinner state.

import { useTranslation } from 'react-i18next'
import { ActionButton } from '@/components/ui/ActionButton'
import { RefreshCw } from '@/components/ui/icons'
import { PageHead } from '@/components/ui/PageHead'

interface Props {
  clusterVersion?: string
  isRefreshing: boolean
  onRefresh: () => void
}

export function DashboardHeader({ clusterVersion, isRefreshing, onRefresh }: Props) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })

  return (
    <PageHead
      className="items-start"
      title={tr('dashboard.title', 'Overview')}
      description={
        <>
          {tr('dashboard.subtitle', 'Get a quick overview of your Kubernetes cluster.')}
          {clusterVersion && (
            <span className="mt-1 block text-fg-neutral-subtle">
              {tr('dashboard.clusterVersion', 'Cluster version: {{version}}', { version: clusterVersion })}
            </span>
          )}
        </>
      }
      actions={
        <ActionButton
          onClick={onRefresh}
          disabled={isRefreshing}
          loading={isRefreshing}
          title={tr('dashboard.refreshTitle', 'Force refresh')}
          prefixIcon={<RefreshCw className="h-4 w-4" />}
        >
          {tr('dashboard.refresh', 'Refresh')}
        </ActionButton>
      }
    />
  )
}
