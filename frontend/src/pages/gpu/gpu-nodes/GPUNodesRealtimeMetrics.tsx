import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { GPUDeviceMetric } from '@/services/api'
import { ListPager } from '@/components/ui/TablePagination'
import { usePagedItems } from '@/hooks/usePagedItems'
import { failureText } from '@/utils/failureText'
import { useMetricsNotReadForChat } from '@/hooks/useMetricsNotRead'
import { prometheusNotRead } from '@/utils/aiContext/metricsNotRead'
import { gpuHostAverages, gpuPercentText, hostsByName } from '../gpuNumbers'
import { ProgressBar } from '@/components/ui/ProgressBar'
import { Card } from '@/components/ui/Card'
import { Divider } from '@/components/ui/Divider'
import { StoreWarnings } from '@/components/StoreWarnings'

// Hosts per page of the panel (two columns): it sits above the table, so a fixed count rather than a fit
const NODES_METRICS_HOSTS_PER_PAGE = 4

// physical GPUs: MIG instances share their GPU's uuid
const gpuCount = (gpus: GPUDeviceMetric[]) => new Set(gpus.map((g) => g.uuid)).size

interface Props {
  gpusByHost: Map<string, GPUDeviceMetric[]>
  // the metrics read's error when the cluster's Prometheus is set but did not answer
  metricsFailure?: unknown
  warnings?: string[]
}

export default function GPUNodesRealtimeMetrics({ gpusByHost, metricsFailure = null, warnings }: Props) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })
  const hosts = useMemo(() => hostsByName(gpusByHost), [gpusByHost])
  const { items: pagedHosts, page, totalPages, total, setPage } = usePagedItems(hosts, NODES_METRICS_HOSTS_PER_PAGE)

  const notAnswering = metricsFailure ? tr('gpuDashboardPage.realtime.notAnswering', 'Prometheus did not answer: {{reason}}', { reason: failureText(metricsFailure) }) : null
  useMetricsNotReadForChat(notAnswering ? prometheusNotRead(tr('gpuNodes.realtimeMetrics', 'Real-time GPU utilization'), notAnswering, failureText(metricsFailure)) : null)
  if (metricsFailure) {
    return (
      <Card className="shrink-0" data-testid="gpu-realtime-not-answering">
        <h2 className="text-subsection-title text-fg-neutral mb-2">{tr('gpuNodes.realtimeMetrics', 'Real-time GPU utilization')}</h2>
        <p className="text-xs text-fg-neutral-muted">{notAnswering}</p>
      </Card>
    )
  }
  if (gpusByHost.size === 0) return null

  return (
    <Card className="shrink-0">
      <div className="flex items-center gap-2 mb-4">
        <div className="h-2 w-2 rounded-full bg-fg-positive animate-pulse motion-reduce:animate-none" />
        <h2 className="text-section-title text-fg-neutral">
          {tr('gpuNodes.realtimeMetrics', 'Real-time GPU utilization')}
        </h2>
      </div>
      <StoreWarnings warnings={warnings} />
      <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-4" data-list="GPU hosts">
        {pagedHosts.map(([hostname, gpus]) => {
          const averages = gpuHostAverages(gpus)
          return (
            <div key={hostname} className="min-w-0" data-testid="gpu-nodes-host" data-host={hostname}>
              <Divider tone="subtle" className="mb-3" />
              <div className="flex items-center justify-between text-sm text-fg-neutral mb-3">
                <span className="font-medium break-all">{hostname}</span>
                <span className="text-xs text-fg-neutral-muted shrink-0 ml-2">{gpuCount(gpus)} GPU{gpuCount(gpus) !== 1 ? 's' : ''}</span>
              </div>
              <div className="space-y-2">
                {gpus.map((gpu) => (
                  <div key={`${gpu.uuid}/${gpu.mig_instance_id ?? ''}`} className="flex items-center gap-3" data-testid="gpu-nodes-gpu" data-uuid={gpu.uuid}>
                    <span className="text-xs text-fg-neutral-muted w-16 shrink-0 break-words">{gpu.mig_instance_id ? `GPU ${gpu.gpu} · MIG ${gpu.mig_profile || ''} #${gpu.mig_instance_id}` : `GPU ${gpu.gpu}`}</span>
                    <div className="flex-1 min-w-0 space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-fg-neutral-subtle w-12 shrink-0 whitespace-nowrap">{tr('gpuDashboardPage.realtime.core', 'Core')}</span>
                        <ProgressBar aria-label={`GPU ${gpu.gpu} ${tr('gpuDashboardPage.realtime.core', 'Core')}`} className="flex-1 h-2" value={gpu.gpu_util ?? 0} tone={(gpu.gpu_util ?? 0) >= 80 ? 'critical' : (gpu.gpu_util ?? 0) >= 50 ? 'warning' : 'brand'} />
                        <span className="text-xs font-mono text-fg-neutral w-10 shrink-0 text-right" data-testid="gpu-nodes-core">{gpuPercentText(gpu.gpu_util)}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-fg-neutral-subtle w-12 shrink-0 whitespace-nowrap">{tr('gpuDashboardPage.realtime.mem', 'Mem')}</span>
                        <ProgressBar aria-label={`GPU ${gpu.gpu} ${tr('gpuDashboardPage.realtime.mem', 'Mem')}`} className="flex-1 h-2" value={gpu.memory_util_percent ?? 0} tone={(gpu.memory_util_percent ?? 0) >= 80 ? 'critical' : (gpu.memory_util_percent ?? 0) >= 50 ? 'warning' : 'brand'} />
                        <span className="text-xs font-mono text-fg-neutral w-10 shrink-0 text-right" data-testid="gpu-nodes-mem">{gpuPercentText(gpu.memory_util_percent)}</span>
                      </div>
                    </div>
                    {gpu.memory_temp !== null && gpu.memory_temp > 0 && (
                      <span className={`text-xs w-10 shrink-0 text-right ${gpu.memory_temp >= 85 ? 'text-fg-critical' : gpu.memory_temp >= 70 ? 'text-fg-warning' : 'text-fg-neutral-muted'}`}>
                        {gpu.memory_temp}°C
                      </span>
                    )}
                  </div>
                ))}
              </div>
              <div className="mt-2 flex flex-wrap gap-4 text-xs text-fg-neutral-subtle">
                <Divider tone="subtle" className="w-full" />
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
    </Card>
  )
}
