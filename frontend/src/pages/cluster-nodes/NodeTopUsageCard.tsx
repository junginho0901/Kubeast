import { useMemo } from 'react'
import { Server } from 'lucide-react'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { RefusedMetrics } from '@/components/RefusedMetrics'
import type { RefreshFailed } from '@/hooks/useRefresh'
import { formatTime, utcTitle } from '@/utils/time'
import type { NodeMetric } from './clusterNodeHelpers'

interface Props {
  metrics: NodeMetric[] | undefined
  metricsAvailable: boolean
  isLoadingMetrics: boolean
  isMetricsError: boolean
  /** the cluster now refuses the usage (the held usage is down) */
  refused?: { reason: string } | null
  /** a read again that failed (not a refusal) while the usage is held: the usage stays with this line */
  failure?: RefreshFailed | null
  tr: (key: string, fallback: string, options?: Record<string, any>) => string
}

export default function NodeTopUsageCard({
  metrics,
  metricsAvailable,
  isLoadingMetrics,
  isMetricsError,
  refused = null,
  failure = null,
  tr,
}: Props) {
  const { open: openDetail } = useResourceDetail()
  const topNodes = useMemo(() => {
    if (!Array.isArray(metrics) || metrics.length === 0) return [] as NodeMetric[]
    const parsePercent = (value: string | undefined) => {
      if (!value) return 0
      const numeric = Number(String(value).replace('%', ''))
      return Number.isFinite(numeric) ? numeric : 0
    }
    return [...metrics]
      .map((node) => {
        const cpuPercent = parsePercent(node.cpu_percent)
        const memPercent = parsePercent(node.memory_percent)
        return {
          ...node,
          _score: cpuPercent * 0.7 + memPercent * 0.3,
        } as NodeMetric & { _score: number }
      })
      .sort((a, b) => b._score - a._score)
      .slice(0, 3)
  }, [metrics])

  return (
    <div className="card shrink-0">
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-lg font-semibold text-ink">
          {tr('nodes.top.title', 'Top nodes by resource usage')}
        </h2>
        <Server className="w-4 h-4 text-slate-400" />
      </div>
      {!metricsAvailable ? (
        <p className="text-sm text-slate-400">{tr('nodes.top.unavailable', 'Metrics server not available for this cluster')}</p>
      ) : isLoadingMetrics ? (
        <p className="text-sm text-slate-400">{tr('nodes.top.loading', 'Loading metrics...')}</p>
      ) : refused ? (
        <RefusedMetrics path="/cluster/metrics/nodes" reason={refused.reason} testId="top-nodes-refused" />
      ) : isMetricsError && topNodes.length === 0 ? (
        <p className="text-sm text-slate-400">{tr('nodes.top.error', 'Metrics unavailable')}</p>
      ) : topNodes.length > 0 ? (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
          {topNodes.map((node, index) => {
            const cpuPercent = parseFloat(node.cpu_percent)
            const memPercent = parseFloat(node.memory_percent)
            return (
              <button
                type="button"
                key={node.name}
                onClick={() => openDetail({ kind: 'Node', name: node.name })}
                data-testid="node-top-usage"
                className="block min-w-0 w-full text-left rounded-lg px-3 py-2 hover:bg-slate-700/50 transition-colors cursor-pointer focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary-400"
              >
                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-sm text-ink">
                  <span className="min-w-0 font-medium break-all">#{index + 1} {node.name}</span>
                  <span className="text-xs text-slate-400 tabular-nums">{node.cpu} / {node.memory}</span>
                </div>
                <div className="mt-3 space-y-2">
                  <div className="text-xs text-slate-400 flex items-center justify-between">
                    <span>CPU</span>
                    <span className="font-medium text-slate-200">{node.cpu_percent}</span>
                  </div>
                  <div className="w-full h-2.5 bg-slate-700 rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full ${cpuPercent >= 80 ? 'bg-red-500' : cpuPercent >= 60 ? 'bg-mark-warning' : 'bg-primary-bright'}`}
                      style={{ width: `${Math.min(cpuPercent, 100)}%` }}
                    />
                  </div>
                  <div className="text-xs text-slate-400 flex items-center justify-between">
                    <span>MEM</span>
                    <span className="font-medium text-slate-200">{node.memory_percent}</span>
                  </div>
                  <div className="w-full h-2.5 bg-slate-700 rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full ${memPercent >= 80 ? 'bg-red-500' : memPercent >= 60 ? 'bg-mark-warning' : 'bg-primary-bright'}`}
                      style={{ width: `${Math.min(memPercent, 100)}%` }}
                    />
                  </div>
                </div>
              </button>
            )
          })}
        </div>
      ) : (
        <p className="text-sm text-slate-400">{tr('nodes.top.empty', 'No metrics available')}</p>
      )}
      {failure && !refused && topNodes.length > 0 && (
        <p role="alert" data-testid="top-nodes-refresh-failed" title={utcTitle(failure.at) ?? undefined} className="mt-2 text-sm text-notice-text-failed break-words">
          {tr('common.refreshFailed', 'Refresh failed at {{time}}: {{reason}}', { time: formatTime(failure.at), reason: failure.reason })}
        </p>
      )}
    </div>
  )
}
