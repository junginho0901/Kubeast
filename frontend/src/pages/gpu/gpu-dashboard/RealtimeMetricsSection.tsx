// GPU Dashboard 의 Real-time GPU Metrics 섹션 — Prometheus/DCGM 기반.
//   - Avg GPU Util / Avg Memory Util / Memory Used / Physical GPUs 4 카드
//   - Per-GPU bars grouped by host (Core / Mem / Temp / Pod 정보)
//
// 추출 출처: GPUDashboard.tsx (Phase 4.11) — metricsAvailable && metrics 일 때만
// 렌더. 본체에서는 한 줄로 호출.

import { useMemo } from 'react'
import { Activity } from '@/components/ui/icons'
import type { GPUMetricsData, GPUDeviceMetric } from '@/services/api'
import { ListPager } from '@/components/ui/TablePagination'
import { usePagedItems } from '@/hooks/usePagedItems'
import { failureText } from '@/utils/failureText'
import { useMetricsNotReadForChat } from '@/hooks/useMetricsNotRead'
import { prometheusNotRead } from '@/utils/aiContext/metricsNotRead'
import { gpuPercentText, gpuRealtimeAverages, gpusReportingUtil, gpuSeriesPod, hostsByName } from '../gpuNumbers'
import { Box } from '@/components/ui/Box'
import { Card } from '@/components/ui/Card'
import { ProgressBar } from '@/components/ui/ProgressBar'
import { Divider } from '@/components/ui/Divider'
import { StoreWarnings } from '@/components/StoreWarnings'

// Hosts per page of the section (a host of 8 GPUs is about 250px): the dashboard scrolls, so a fixed count
const REALTIME_HOSTS_PER_PAGE = 4

interface Props {
  metricsAvailable: boolean
  // the metrics read's error when the cluster's Prometheus is set but did not answer
  metricsFailure?: unknown
  metrics: GPUMetricsData | undefined
  gpusByHost: Map<string, GPUDeviceMetric[]>
  // namespace/name of the pods that ask for a GPU or hold a DRA claim's devices (gpuHolderPods): a GPU's pod is named
  // only when it is one of them
  gpuPodKeys: Set<string>
  tr: (key: string, fallback: string, options?: Record<string, unknown>) => string
}

export function RealtimeMetricsSection({ metricsAvailable, metricsFailure = null, metrics, gpusByHost, gpuPodKeys, tr }: Props) {
  const hosts = useMemo(() => hostsByName(gpusByHost), [gpusByHost])
  const { items: pagedHosts, page, totalPages, total, setPage } = usePagedItems(hosts, REALTIME_HOSTS_PER_PAGE)
  const notAnswering = !metricsAvailable && metricsFailure ? tr('gpuDashboardPage.realtime.notAnswering', 'Prometheus did not answer: {{reason}}', { reason: failureText(metricsFailure) }) : null
  useMetricsNotReadForChat(notAnswering ? prometheusNotRead(tr('gpuDashboardPage.realtime.title', 'Real-time GPU metrics'), notAnswering, failureText(metricsFailure)) : null)
  if (!metricsAvailable && metricsFailure) {
    return (
      <Box padding="none" className="p-5" data-testid="gpu-realtime-not-answering">
        <h2 className="text-subsection-title text-fg-neutral mb-2">{tr('gpuDashboardPage.realtime.title', 'Real-time GPU metrics')}</h2>
        <p className="text-xs text-fg-neutral-muted">{notAnswering}</p>
      </Box>
    )
  }
  if (!metricsAvailable || !metrics) return null
  const podOf = (gpu: GPUDeviceMetric) => gpuSeriesPod(gpu, gpuPodKeys)
  const { util, memory } = gpuRealtimeAverages(metrics)
  const memoryUsedMb = metrics.total_memory_used_mb ?? 0
  const memoryTotalMb = metrics.total_memory_mb ?? 0
  const reportingUtil = gpusReportingUtil(metrics.gpus ?? [])
  // what the average leaves out, on the card only while it leaves some GPUs out and has others to average
  const utilTitle = reportingUtil > 0 && reportingUtil < (metrics.gpu_count ?? 0)
    ? tr('gpuDashboardPage.realtime.avgUtilOf', 'The {{n}} of {{total}} GPUs that report utilization', { n: reportingUtil, total: metrics.gpu_count })
    : undefined

  return (
    <Card data-testid="gpu-realtime">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <div className="flex flex-wrap items-center gap-2">
          <Activity className="h-4 w-4 text-fg-neutral-muted" />
          <h2 className="text-section-title text-fg-neutral">
            {tr('gpuDashboardPage.realtime.title', 'Real-time GPU metrics')}
          </h2>
          {metrics.gpu_count !== 0 && (
            <span className="text-xs text-fg-positive">
              {tr('gpuDashboardPage.realtime.live', 'Live')}
            </span>
          )}
        </div>
        <span className="text-xs text-fg-neutral-subtle" data-testid="gpu-realtime-detected">
          {/* no DCGM series is no exporter scraped, not "0 GPUs" */}
          {metrics.gpu_count === 0
            ? tr('gpuDashboardPage.realtime.noSeries', 'Prometheus has no DCGM series, so GPU use is not read. Check that dcgm-exporter is scraped.')
            : tr(metrics.gpu_count === 1 ? 'gpuDashboardPage.realtime.detectedOne' : 'gpuDashboardPage.realtime.detected', metrics.gpu_count === 1 ? '{{n}} GPU detected' : '{{n}} GPUs detected', { n: metrics.gpu_count })}
        </span>
      </div>
      <StoreWarnings warnings={metrics.warnings} />

      {/* Avg metrics summary */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
        <div className="min-w-0 px-3 py-2.5">
          <div className="text-xs text-fg-neutral-muted">{tr('gpuDashboardPage.realtime.avgUtil', 'Avg GPU utilization')}</div>
          <div className="mt-1 text-lg font-semibold text-fg-neutral" data-testid="gpu-realtime-avg-util" title={utilTitle}>{gpuPercentText(util)}</div>
          <ProgressBar aria-label={tr('gpuDashboardPage.realtime.avgUtil', 'Avg GPU utilization')} className="mt-1 w-full" value={util ?? 0} tone={(util ?? 0) >= 80 ? 'critical' : (util ?? 0) >= 50 ? 'warning' : 'brand'} />
        </div>
        <div className="min-w-0 px-3 py-2.5">
          <div className="text-xs text-fg-neutral-muted">{tr('gpuDashboardPage.realtime.avgMemUtil', 'Avg memory utilization')}</div>
          <div className="mt-1 text-lg font-semibold text-fg-neutral" data-testid="gpu-realtime-avg-mem">{gpuPercentText(memory)}</div>
          <ProgressBar aria-label={tr('gpuDashboardPage.realtime.avgMemUtil', 'Avg memory utilization')} className="mt-1 w-full" value={memory ?? 0} tone={(memory ?? 0) >= 80 ? 'critical' : (memory ?? 0) >= 50 ? 'warning' : 'brand'} />
        </div>
        <div className="min-w-0 px-3 py-2.5">
          <div className="text-xs text-fg-neutral-muted">{tr('gpuDashboardPage.realtime.memUsed', 'Memory used')}</div>
          <div className="mt-1 text-lg font-semibold text-fg-neutral" data-testid="gpu-realtime-mem-used">
            {memoryTotalMb > 0 ? `${(memoryUsedMb / 1024).toFixed(1)} GiB` : '-'}
          </div>
          <div className="text-xs text-fg-neutral-subtle" data-testid="gpu-realtime-mem-total">
            / {memoryTotalMb > 0 ? `${(memoryTotalMb / 1024).toFixed(1)} GiB` : '-'}
          </div>
        </div>
        <div className="min-w-0 px-3 py-2.5">
          <div className="text-xs text-fg-neutral-muted">{tr('gpuDashboardPage.realtime.gpuCount', 'Physical GPUs')}</div>
          <div className="mt-1 text-lg font-semibold text-fg-neutral" data-testid="gpu-realtime-count">{(metrics.gpu_count ?? 0) > 0 ? metrics.gpu_count : '-'}</div>
        </div>
      </div>

      {/* Per-GPU bars by host, a page of hosts at a time */}
      <div className="space-y-3" data-list="GPU hosts">
        {pagedHosts.map(([hostname, gpus]) => (
          <div key={hostname} data-testid="gpu-realtime-host" data-host={hostname}>
            <Divider tone="subtle" className="mb-3" />
            <div className="text-xs font-medium text-fg-neutral mb-2 break-words">{hostname}</div>
            <div className="grid grid-cols-1 gap-x-6 gap-y-3 md:grid-cols-2">
              {gpus.map((gpu) => (
                <div key={`${gpu.uuid}/${gpu.mig_instance_id ?? ''}`} className="space-y-1.5" data-testid="gpu-realtime-gpu" data-uuid={gpu.uuid}>
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-fg-neutral-muted">
                      GPU {gpu.gpu}{gpu.mig_instance_id ? ` · MIG ${gpu.mig_profile || ''} #${gpu.mig_instance_id}` : ''} {gpu.model_name ? `(${gpu.model_name})` : ''}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-fg-neutral-subtle w-12 shrink-0 whitespace-nowrap">{tr('gpuDashboardPage.realtime.core', 'Core')}</span>
                    <ProgressBar aria-label={`GPU ${gpu.gpu} ${tr('gpuDashboardPage.realtime.core', 'Core')}`} className="flex-1 h-2" value={gpu.gpu_util ?? 0} tone={(gpu.gpu_util ?? 0) >= 80 ? 'critical' : (gpu.gpu_util ?? 0) >= 50 ? 'warning' : 'brand'} />
                    <span className="text-xs font-mono text-fg-neutral w-10 shrink-0 text-right" data-testid="gpu-realtime-core">{gpuPercentText(gpu.gpu_util)}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-fg-neutral-subtle w-12 shrink-0 whitespace-nowrap">{tr('gpuDashboardPage.realtime.mem', 'Mem')}</span>
                    <ProgressBar aria-label={`GPU ${gpu.gpu} ${tr('gpuDashboardPage.realtime.mem', 'Mem')}`} className="flex-1 h-2" value={gpu.memory_util_percent ?? 0} tone={(gpu.memory_util_percent ?? 0) >= 80 ? 'critical' : (gpu.memory_util_percent ?? 0) >= 50 ? 'warning' : 'brand'} />
                    <span className="text-xs font-mono text-fg-neutral w-10 shrink-0 text-right" data-testid="gpu-realtime-mem">{gpuPercentText(gpu.memory_util_percent)}</span>
                  </div>
                  {((gpu.memory_temp ?? 0) > 0 || podOf(gpu)) && (
                    <div className="text-xs text-fg-neutral-subtle break-words">
                      {gpu.memory_temp !== null && gpu.memory_temp > 0 && (
                        <span className="mr-2" data-testid="gpu-realtime-temp">
                          {tr('gpuDashboardPage.realtime.temp', 'Temp')}: <span className={gpu.memory_temp >= 85 ? 'text-fg-critical' : gpu.memory_temp >= 70 ? 'text-fg-warning' : 'text-fg-neutral-muted'}>{gpu.memory_temp}°C</span>
                        </span>
                      )}
                      {podOf(gpu) && <span data-testid="gpu-realtime-pod">{tr('gpuDashboardPage.realtime.pod', 'Pod')}: {podOf(gpu)}</span>}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
      {hosts.length > 0 && (
        <div className="mt-3">
          <ListPager currentPage={page} totalPages={totalPages} total={total} rowsPerPage={REALTIME_HOSTS_PER_PAGE} onPageChange={setPage} showPageSize={false} testId="gpu-realtime-pager" />
        </div>
      )}
    </Card>
  )
}
