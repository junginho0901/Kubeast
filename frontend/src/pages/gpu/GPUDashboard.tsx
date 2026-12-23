import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { useAIContext } from '@/hooks/useAIContext'
import { summarizeKPI } from '@/utils/aiContext/summarizeKPI'
import { buildResourceLink } from '@/utils/resourceLink'
import { forbiddenResourceFromUrl } from '@/utils/forbiddenResource'
import { failureFields } from '@/utils/aiContext/readFailure'
import { isForbiddenError } from '@/services/api'
import { RefreshFailure } from '@/components/RefreshFailure'
import { failureOf } from '@/hooks/useRefresh'
import { nodeReadiness } from '@/utils/nodeStatus'
import { devicePluginState, gpuHolderPods, gpuNodeCounts, gpuRealtimeAverages, gpusReportingUtil } from './gpuNumbers'
import type { GPUDevicePlugin } from '@/services/api'
import { RefreshCw } from 'lucide-react'

import { useGPUDashboardData } from './gpu-dashboard/useGPUDashboardData'
import { GPUDashboardLoading, GPUDashboardError, GPUDashboardEmpty } from './gpu-dashboard/GPUDashboardStates'
import { SummaryCardsRow } from './gpu-dashboard/SummaryCardsRow'
import { RealtimeMetricsSection } from './gpu-dashboard/RealtimeMetricsSection'
import { NodeAllocationSection } from './gpu-dashboard/NodeAllocationSection'
import { DistributionsSection } from './gpu-dashboard/DistributionsSection'
import { RecentPodsSection } from './gpu-dashboard/RecentPodsSection'

export default function GPUDashboard() {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, unknown>) => t(key, { defaultValue: fallback, ...options })
  const { open: openDetail } = useResourceDetail()

  const {
    data,
    metrics,
    metricsAvailable,
    metricsFailure,
    gpusByHost,
    allocationRate,
    devicePlugins,
    nodeAllocation,
    modelDistribution,
    podStatusDist,
    recentPods,
    isLoading,
    isError,
    error,
    errorUpdatedAt,
    refetch,
  } = useGPUDashboardData()

  // A refusal, or a read that failed with nothing held, is all the screen shows. A read that fails after a good one (it
  // reads every 30 s) leaves the values on screen beside its refresh failure, as the lists do.
  const failedWhole = isError && (!data || isForbiddenError(error))
  // 플로팅 AI 위젯용 스냅샷
  const aiSnapshot = useMemo(() => {
    if (failedWhole) {
      return { source: 'base' as const, summary: `GPU dashboard · the read ${isForbiddenError(error) ? 'was refused' : 'failed'}`, data: failureFields('dashboard', error) }
    }
    if (!data) return null
    const plugins: GPUDevicePlugin[] = data.device_plugins ?? []
    const averages = metrics ? gpuRealtimeAverages(metrics) : undefined
    const reportingUtil = metrics ? gpusReportingUtil(metrics.gpus ?? []) : 0
    // a plugin not found is not an unhealthy one
    const unhealthy = plugins.filter((p) => devicePluginState(p) === 'unhealthy')
    const freeCount = Math.max(0, data.total_gpu_allocatable - data.total_gpu_used)
    const prefix = unhealthy.length > 0 || allocationRate >= 90 ? '⚠️ ' : ''
    const summary = `${prefix}GPU ${data.total_gpu_used}/${data.total_gpu_allocatable} allocated (${allocationRate}%), nodes: ${data.gpu_nodes.length}, Pod: ${data.gpu_pods.length}`

    const interpretations: string[] = []
    for (const p of unhealthy) {
      interpretations.push(`⚠️ ${p.vendor} device plugin unhealthy (ready ${p.ready}/${p.desired})`)
    }
    if (allocationRate >= 90) {
      interpretations.push(`⚠️ GPU allocation ${allocationRate}% — ${freeCount} free`)
    }
    if (data.total_gpu_waiting > 0) {
      interpretations.push(`GPU requested by Pods waiting for a node: ${data.total_gpu_waiting} (not counted as allocated)`)
    }
    const hotNodes = data.gpu_nodes
      .filter((n) => n.gpu_capacity > 0 && nodeReadiness(n.status) !== 'Ready')
      .map((n) => n.name)
    if (hotNodes.length > 0) {
      interpretations.push(`⚠️ ${hotNodes.length} NotReady GPU nodes: ${hotNodes.slice(0, 5).join(', ')}`)
    }

    const kpi = summarizeKPI<
      { name: string; gpu_model?: string | null; gpu_capacity: number; gpu_allocatable: number; status: string } & Record<string, unknown>,
      { name: string; namespace: string; node_name?: string | null; gpu_requested: number; status: string } & Record<string, unknown>
    >(
      {
        cluster_gpu: {
          total_capacity: data.total_gpu_capacity,
          total_allocatable: data.total_gpu_allocatable,
          total_used: data.total_gpu_used,
          total_waiting: data.total_gpu_waiting,
          allocation_rate: allocationRate,
          ready_nodes: gpuNodeCounts(data.gpu_nodes).ready,
          // each company's GPUs: capacity, allocatable, in use and waiting
          vendors: data.vendors ?? [],
          mig_enabled: data.mig_enabled,
          time_slicing_enabled: data.time_slicing_enabled,
          device_plugins: plugins.map((p) => ({
            vendor: p.vendor, state: devicePluginState(p), ready: p.ready, desired: p.desired,
            ...(devicePluginState(p) === 'missing' ? { note: 'not under the names Kubeast looks for; it may run under another name' } : {}),
          })),
          avg_gpu_util: averages?.util,
          // the average leaves out the GPUs reporting no utilization, as the card's title says
          ...(metrics && reportingUtil > 0 && reportingUtil < (metrics.gpu_count ?? 0) ? { avg_gpu_util_of: `${reportingUtil} of ${metrics.gpu_count} GPUs` } : {}),
          avg_memory_util: averages?.memory,
        },
        nodes: data.gpu_nodes as Array<typeof data.gpu_nodes[number] & Record<string, unknown>>,
        // the pods asking for the most GPUs first
        top_consumers: [...data.gpu_pods].sort((a, b) => b.gpu_requested - a.gpu_requested) as Array<typeof data.gpu_pods[number] & Record<string, unknown>>,
      },
      {
        nodePickFields: ['name', 'gpu_vendors', 'gpu_model', 'gpu_capacity', 'gpu_allocatable', 'gpu_used', 'status', 'mig_strategy'],
        consumerPickFields: ['name', 'namespace', 'node_name', 'gpu_requested', 'gpu_vendors', 'status'],
        topN: { nodes: 10, consumers: 10 },
      },
    )

    // 각 consumer 에 kubest:// 링크 부착
    const consumers_with_link = kpi.top_consumers.map((c) => {
      const namespace = c.namespace as string | undefined
      const name = c.name as string | undefined
      const link = name ? buildResourceLink('Pod', namespace, name) : null
      return link ? { ...c, _link: link } : c
    })

    return {
      source: 'base' as const,
      summary,
      data: {
        ...kpi,
        top_consumers: consumers_with_link,
        ...(interpretations.length > 0 ? { interpretations } : {}),
      },
    }
  }, [data, metrics, allocationRate, failedWhole, error])

  useAIContext(aiSnapshot, [aiSnapshot])

  if (isLoading) return <GPUDashboardLoading />
  if (failedWhole) {
    const forbidden = isForbiddenError(error)
      ? t('common.forbiddenEmpty', { resource: forbiddenResourceFromUrl('/cluster/gpu/dashboard'), defaultValue: 'You do not have permission to view {{resource}} in this cluster.' })
      : undefined
    return <GPUDashboardError tr={tr} onRefetch={() => refetch()} forbidden={forbidden} />
  }
  // empty only without GPUs and without pods asking for one (pods can wait for GPU nodes that are not there yet)
  if (!data || (data.total_gpu_capacity === 0 && data.gpu_pods.length === 0)) return <GPUDashboardEmpty tr={tr} onRefetch={() => refetch()} />

  const { ready: nodeReadyCount, notReady: nodeNotReadyCount } = gpuNodeCounts(data.gpu_nodes)
  const gpuPodKeys = gpuHolderPods(data)

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="page-head items-center">
        <div>
          <h1 className="text-3xl font-semibold text-ink">
            {tr('gpuDashboardPage.title', 'GPU Dashboard')}
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            {tr('gpuDashboardPage.subtitle', 'GPU resource overview across the cluster')}
          </p>
        </div>
        <button
          onClick={() => refetch()}
          className="btn btn-primary flex items-center gap-2"
        >
          <RefreshCw className="h-4 w-4" />
          {tr('common.refresh', 'Refresh')}
        </button>
      </div>

      {isError && <RefreshFailure failure={failureOf(error, errorUpdatedAt)} />}

      <SummaryCardsRow
        data={data}
        allocationRate={allocationRate}
        devicePlugins={devicePlugins}
        tr={tr}
      />

      <RealtimeMetricsSection
        metricsAvailable={metricsAvailable}
        metricsFailure={metricsFailure}
        metrics={metrics}
        gpusByHost={gpusByHost}
        gpuPodKeys={gpuPodKeys}
        tr={tr}
      />

      {/* Node GPU Allocation + GPU Model / Pod Status */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <NodeAllocationSection
          nodeAllocation={nodeAllocation}
          nodeReadyCount={nodeReadyCount}
          nodeNotReadyCount={nodeNotReadyCount}
          openDetail={openDetail}
          tr={tr}
        />
        <DistributionsSection
          data={data}
          modelDistribution={modelDistribution}
          podStatusDist={podStatusDist}
          tr={tr}
        />
      </div>

      <RecentPodsSection recentPods={recentPods} openDetail={openDetail} tr={tr} />
    </div>
  )
}
