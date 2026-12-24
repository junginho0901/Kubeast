import { useCallback, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ArrowRight } from '@/components/ui/icons'
import { api } from '@/services/api'
import { useDashboardLink } from '@/hooks/useDashboardLink'
import { metricsHref } from '@/utils/dashboardLink'
import MonitoringNodes from './monitoring/MonitoringNodes'
import MonitoringPods from './monitoring/MonitoringPods'
import { Box } from '@/components/ui/Box'
import { PageHead } from '@/components/ui/PageHead'
import { LinkButton } from '@/components/ui/LinkButton'
import PageShell from '@/components/ui/PageShell'
import { SegmentedControl } from '@/components/ui/SegmentedControl'

// Monitoring entry — tab routing + the "metrics unavailable" banner.
// The Nodes/Pods tabs each own their own queries, AI snapshot, and
// metrics-error handling. Namespace list is fetched here so it survives
// tab switches without a refetch.
export default function Monitoring() {
  const { t } = useTranslation()
  const moreInMetrics = useDashboardLink()
  const [activeTab, setActiveTab] = useState<'nodes' | 'pods'>('nodes')
  // a tab's last answer says the cluster serves no metrics.k8s.io: the notice, while the tab asks again each minute
  const [notServed, setNotServed] = useState(false)

  // Namespace list (used by the Pods tab dropdown). Lifted here so
  // switching tabs does not trigger a refetch.
  const { data: namespaces } = useQuery({
    queryKey: ['namespaces'],
    queryFn: () => api.getNamespaces(),
    staleTime: 30000,
  })

  const handleMetricsUnavailable = useCallback((unavailable: boolean) => {
    setNotServed(unavailable)
  }, [])

  // sized to the screen: each tab's list fits its rows and footer in the space left, as the list pages do
  return (
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))]">
      {/* Header */}
      <PageHead
        className="items-start shrink-0"
        title={t('monitoring.title')}
        description={t('monitoring.subtitle')}
        actions={
          <SegmentedControl
            activation="manual"
            aria-label={t('monitoring.title')}
            value={activeTab}
            onValueChange={setActiveTab}
            options={[
              { value: 'nodes', label: t('monitoring.tabs.nodes') },
              { value: 'pods', label: t('monitoring.tabs.pods') },
            ]}
          />
        }
      />

      {moreInMetrics && (
        <div className="shrink-0 -mt-2 text-sm">
          <LinkButton to={metricsHref()} className="inline-flex items-center gap-1" data-testid="monitoring-more-in-metrics">
            {t('monitoring.moreInMetrics')} <ArrowRight className="w-3.5 h-3.5" />
          </LinkButton>
        </div>
      )}

      {notServed && (
        <Box className="shrink-0 text-sm text-fg-neutral-muted">
          {t('monitoring.metricsUnavailable', 'Metrics server not available for this cluster.')}
        </Box>
      )}

      {activeTab === 'nodes' ? (
        <MonitoringNodes pageNotice={notServed} onMetricsUnavailable={handleMetricsUnavailable} />
      ) : (
        <MonitoringPods
          pageNotice={notServed}
          onMetricsUnavailable={handleMetricsUnavailable}
          namespaces={namespaces}
        />
      )}
    </PageShell>
  )
}
