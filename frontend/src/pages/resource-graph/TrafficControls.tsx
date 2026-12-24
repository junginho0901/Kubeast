import { useTranslation } from 'react-i18next'
import { Chip } from '@/components/ui/Chip'
import { RefreshCw } from '@/components/ui/icons'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import type { GraphView, TrafficSource } from './traffic'

// The header's switch between the objects (structure), who talks to whom (traffic) and both, with the
// traffic's source and a refresh. Traffic is read when it is switched on and on refresh only.

export function TrafficControls({ view, setView, sources, source, setSource, metricsFailure, onRefresh, fetching }: {
  view: GraphView
  setView: (v: GraphView) => void
  sources: TrafficSource[]
  source?: TrafficSource
  setSource: (s: TrafficSource) => void
  // the cluster's Prometheus is set but did not answer: said where the metrics sources would be (traffic.metricsFailure)
  metricsFailure?: string | null
  onRefresh: () => void
  fetching: boolean
}) {
  const { t } = useTranslation()
  const views: [GraphView, string][] = [['structure', 'Structure'], ['traffic', 'Traffic'], ['both', 'Both']]
  const sourceLabel: Record<TrafficSource, string> = {
    relay: t('resourceGraph.traffic.sourceRelay', 'Recent flows'),
    '1h': t('resourceGraph.traffic.sourceMetrics', { defaultValue: 'Metrics {{w}}', w: '1h' }),
    '24h': t('resourceGraph.traffic.sourceMetrics', { defaultValue: 'Metrics {{w}}', w: '24h' }),
  }
  return (
    <>
      <SegmentedControl
        activation="manual"
        aria-label={t('resourceGraph.traffic.viewLabel', 'What the lines show')}
        value={view}
        onValueChange={setView}
        options={views.map(([v, label]) => ({ value: v, label: t(`resourceGraph.traffic.view.${v}`, label), testId: `graph-view-${v}` }))}
      />
      {view !== 'structure' && (
        <>
          {sources.length > 0 && (
            <SegmentedControl<TrafficSource>
              activation="manual"
              aria-label={t('resourceGraph.traffic.sourceLabel', 'Traffic source')}
              value={source as TrafficSource}
              onValueChange={setSource}
              options={sources.map((s) => ({ value: s, label: sourceLabel[s], testId: `traffic-source-${s}` }))}
            />
          )}
          {metricsFailure && (
            <span className="max-w-xs truncate text-xs text-fg-warning-contrast" title={metricsFailure} data-testid="traffic-metrics-failure">
              {t('dashboard.prometheusNotAnswering', { defaultValue: 'Prometheus did not answer: {{reason}}', reason: metricsFailure })}
            </span>
          )}
          {/* the outline of the chips beside it */}
          <Chip
            size="medium"
            onClick={onRefresh}
            loading={fetching}
            className="w-9 shrink-0 justify-center px-0!"
            aria-label={t('resourceGraph.traffic.refresh', 'Read the traffic again')}
            title={t('resourceGraph.traffic.refresh', 'Read the traffic again')}
            data-testid="traffic-refresh"
          >
            <RefreshCw className="h-4 w-4" />
          </Chip>
        </>
      )}
    </>
  )
}
