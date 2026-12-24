import { useCallback, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { ArrowRight } from 'lucide-react'
import { api } from '@/services/api'
import { useDashboardLink } from '@/hooks/useDashboardLink'
import { metricsHref } from '@/utils/dashboardLink'
import MonitoringNodes from './monitoring/MonitoringNodes'
import MonitoringPods from './monitoring/MonitoringPods'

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
    <div className="flex flex-col h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))] gap-4">
      {/* Header */}
      <div className="page-head items-start shrink-0">
        <div>
          <h1 className="text-3xl font-semibold text-ink">{t('monitoring.title')}</h1>
          <p className="mt-1 text-sm text-slate-400">{t('monitoring.subtitle')}</p>
        </div>
        <div className="flex items-center gap-2">
          <div className="seg">
            <button
              type="button"
              onClick={() => setActiveTab('nodes')}
              data-on={activeTab === 'nodes'}
            >
              {t('monitoring.tabs.nodes')}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('pods')}
              data-on={activeTab === 'pods'}
            >
              {t('monitoring.tabs.pods')}
            </button>
          </div>
        </div>
      </div>

      {moreInMetrics && (
        <div className="shrink-0 -mt-2 text-sm">
          <Link to={metricsHref()} className="link-button inline-flex items-center gap-1" data-testid="monitoring-more-in-metrics">
            {t('monitoring.moreInMetrics')} <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </div>
      )}

      {notServed && (
        <div className="box shrink-0 p-4 text-sm text-slate-300">
          {t('monitoring.metricsUnavailable', 'Metrics server not available for this cluster')}
        </div>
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
    </div>
  )
}
