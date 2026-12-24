import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { GPUDeviceMetric } from '@/services/api'
import { ListPager } from '@/components/ListPager'
import { usePagedItems } from '@/hooks/usePagedItems'
import { failureText } from '@/utils/failureText'
import { useMetricsNotReadForChat } from '@/hooks/useMetricsNotRead'
import { prometheusNotRead } from '@/utils/aiContext/metricsNotRead'
import { gpuHostAverages, gpuPercentText, hostsByName } from '../gpuNumbers'

// Hosts per page of the panel (two columns): it sits above the table, so a fixed count rather than a fit
const NODES_METRICS_HOSTS_PER_PAGE = 4

interface Props {
  gpusByHost: Map<string, GPUDeviceMetric[]>
  // the metrics read's error when the cluster's Prometheus is set but did not answer
  metricsFailure?: unknown
}

export default function GPUNodesRealtimeMetrics({ gpusByHost, metricsFailure = null }: Props) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })
  const hosts = useMemo(() => hostsByName(gpusByHost), [gpusByHost])
  const { items: pagedHosts, page, totalPages, total, setPage } = usePagedItems(hosts, NODES_METRICS_HOSTS_PER_PAGE)

  const notAnswering = metricsFailure ? tr('gpuDashboardPage.realtime.notAnswering', 'Prometheus did not answer: {{reason}}', { reason: failureText(metricsFailure) }) : null
  useMetricsNotReadForChat(notAnswering ? prometheusNotRead(tr('gpuNodes.realtimeMetrics', 'Real-time GPU utilization'), notAnswering, failureText(metricsFailure)) : null)
  if (metricsFailure) {
    return (
      <div className="card shrink-0" data-testid="gpu-realtime-not-answering">
        <h2 className="text-sm font-semibold text-ink mb-2">{tr('gpuNodes.realtimeMetrics', 'Real-time GPU utilization')}</h2>
        <p className="text-xs text-slate-400">{notAnswering}</p>
      </div>
    )
  }
  if (gpusByHost.size === 0) return null

  return (
    <div className="card shrink-0">
      <div className="flex items-center gap-2 mb-4">
        <div className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse motion-reduce:animate-none" />
        <h2 className="text-lg font-semibold text-ink">
          {tr('gpuNodes.realtimeMetrics', 'Real-time GPU utilization')}
        </h2>
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4" data-list="GPU hosts">
        {pagedHosts.map(([hostname, gpus]) => {
          const averages = gpuHostAverages(gpus)
          return (
            <div key={hostname} className="min-w-0 border-t border-slate-700/50 pt-3" data-testid="gpu-nodes-host" data-host={hostname}>
              <div className="flex items-center justify-between text-sm text-ink mb-3">
                <span className="font-medium break-all">{hostname}</span>
                <span className="text-xs text-slate-400 shrink-0 ml-2">{gpus.length} GPU{gpus.length !== 1 ? 's' : ''}</span>
              </div>
              <div className="space-y-2">
                {gpus.map((gpu) => (
                  <div key={gpu.uuid} className="flex items-center gap-3" data-testid="gpu-nodes-gpu" data-uuid={gpu.uuid}>
                    <span className="text-xs text-slate-400 w-16 shrink-0">GPU {gpu.gpu}</span>
                    <div className="flex-1 min-w-0 space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-slate-500 w-7 shrink-0">{tr('gpuDashboardPage.realtime.core', 'Core')}</span>
                        <div className="flex-1 h-2 bg-slate-700 rounded-full overflow-hidden">
                          <div
                            className={`h-full rounded-full ${(gpu.gpu_util ?? 0) >= 80 ? 'bg-red-500' : (gpu.gpu_util ?? 0) >= 50 ? 'bg-mark-warning' : 'bg-primary-bright'}`}
                            style={{ width: `${Math.min(gpu.gpu_util ?? 0, 100)}%` }}
                          />
                        </div>
                        <span className="text-xs font-mono text-slate-300 w-10 shrink-0 text-right" data-testid="gpu-nodes-core">{gpuPercentText(gpu.gpu_util)}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-slate-500 w-7 shrink-0">{tr('gpuDashboardPage.realtime.mem', 'Mem')}</span>
                        <div className="flex-1 h-2 bg-slate-700 rounded-full overflow-hidden">
                          <div
                            className={`h-full rounded-full ${(gpu.memory_util_percent ?? 0) >= 80 ? 'bg-red-500' : (gpu.memory_util_percent ?? 0) >= 50 ? 'bg-mark-warning' : 'bg-primary-bright'}`}
                            style={{ width: `${Math.min(gpu.memory_util_percent ?? 0, 100)}%` }}
                          />
                        </div>
                        <span className="text-xs font-mono text-slate-300 w-10 shrink-0 text-right" data-testid="gpu-nodes-mem">{gpuPercentText(gpu.memory_util_percent)}</span>
                      </div>
                    </div>
                    {gpu.memory_temp !== null && gpu.memory_temp > 0 && (
                      <span className={`text-xs w-10 shrink-0 text-right ${gpu.memory_temp >= 85 ? 'text-red-400' : gpu.memory_temp >= 70 ? 'text-amber-400' : 'text-slate-400'}`}>
                        {gpu.memory_temp}°C
                      </span>
                    )}
                  </div>
                ))}
              </div>
              <div className="mt-2 pt-2 border-t border-slate-700/50 flex flex-wrap gap-4 text-xs text-slate-500">
                <span data-testid="gpu-nodes-avg-core">{tr('gpuNodes.avgCore', 'Avg core')}: {gpuPercentText(averages.util)}</span>
                <span data-testid="gpu-nodes-avg-mem">{tr('gpuNodes.avgMem', 'Avg mem')}: {gpuPercentText(averages.memory)}</span>
              </div>
            </div>
          )
        })}
      </div>
      <div className="mt-3">
        <ListPager currentPage={page} totalPages={totalPages} total={total} rowsPerPage={NODES_METRICS_HOSTS_PER_PAGE} onPageChange={setPage} showPageSize={false} testId="gpu-nodes-host-pager" />
      </div>
    </div>
  )
}
