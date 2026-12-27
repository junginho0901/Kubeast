import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { useAIContext } from '@/hooks/useAIContext'
import { failureFields } from '@/utils/aiContext/readFailure'
import { summarizeKPI } from '@/utils/aiContext/summarizeKPI'
import { buildResourceLink } from '@/utils/resourceLink'
import { forbiddenResourceFromUrl } from '@/utils/forbiddenResource'
import { isForbiddenError } from '@/services/api'
import { nodeReadiness } from '@/utils/nodeStatus'
import { devicePluginState, gpuHolderPods, gpuNodeCounts, gpuRealtimeAverages, gpusReportingUtil } from './gpuNumbers'
import type { GPUDevicePlugin } from '@/services/api'
import { RefreshCw } from '@/components/ui/icons'
import { RefreshFailure } from '@/components/RefreshFailure'

import { useGPUDashboardData } from './gpu-dashboard/useGPUDashboardData'
import { isClusterCredentialsRefused } from '@/utils/clusterRefused'
import { failureText } from '@/utils/failureText'
import { GPUDashboardLoading, GPUDashboardError, GPUDashboardEmpty } from './gpu-dashboard/GPUDashboardStates'
import { DRAPublicationNotice } from './gpu-dashboard/DRAPublicationNotice'
import { SummaryCardsRow } from './gpu-dashboard/SummaryCardsRow'
import { RealtimeMetricsSection } from './gpu-dashboard/RealtimeMetricsSection'
import { NodeAllocationSection } from './gpu-dashboard/NodeAllocationSection'
import { DistributionsSection } from './gpu-dashboard/DistributionsSection'
import { RecentPodsSection } from './gpu-dashboard/RecentPodsSection'
import { ActionButton } from '@/components/ui/ActionButton'
import { PageHead } from '@/components/ui/PageHead'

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
    readAgainFailed,
    refetch,
  } = useGPUDashboardData()

  // what the screen says when the read failed; the floating chat is told the same, with the reason
  // a failed read again keeps the numbers already read (the failure line says it); a refusal (heldRead takes the numbers down) or a first read that failed replaces the page
  const unread = isError && (!data || isForbiddenError(error))
  const forbiddenText = isError && isForbiddenError(error)
    ? t('common.forbiddenEmpty', { resource: forbiddenResourceFromUrl('/cluster/gpu/dashboard'), defaultValue: 'You do not have permission to view {{resource}} in this cluster.' })
    : undefined
  // a cluster that refused Kubeast's credentials is not "unreachable": the server's words, as other screens say them
  const failedText = isClusterCredentialsRefused(error) ? failureText(error) : tr('gpuDashboardPage.error', 'Could not load GPU data. The cluster may be temporarily unreachable. Try again in a moment.')

  // 플로팅 AI 위젯용 스냅샷
  const aiSnapshot = useMemo(() => {
    if (unread) return { source: 'base' as const, summary: forbiddenText ?? failedText, data: failureFields('', error) }
    if (!data) return null
    const plugins: GPUDevicePlugin[] = data.device_plugins ?? []
    const averages = metrics ? gpuRealtimeAverages(metrics) : undefined
    const reportingUtil = metrics ? gpusReportingUtil(metrics.gpus ?? []) : 0
    // a plugin not found is not an unhealthy one
    const unhealthy = plugins.filter((p) => devicePluginState(p) === 'unhealthy')
    const freeCount = Math.max(0, data.total_gpu_allocatable - data.total_gpu_used)
    const gone = data.dra_publication?.total ?? 0
    const prefix = unhealthy.length > 0 || gone > 0 || allocationRate >= 90 ? '⚠️ ' : ''
    const summary = `${prefix}GPU ${data.total_gpu_used}/${data.total_gpu_allocatable} allocated (${allocationRate}%), nodes: ${data.gpu_nodes.length}, Pod: ${data.gpu_pods.length}${gone > 0 ? `, DRA pools no ResourceSlice publishes (any DRA driver's): ${gone}` : ''}`

    const interpretations: string[] = []
    for (const p of unhealthy) {
      interpretations.push(`⚠️ ${p.vendor} device plugin unhealthy (ready ${p.ready}/${p.desired})`)
    }
    if (gone > 0) {
      interpretations.push(`⚠️ DRA devices are held from ${gone} pool(s) no ResourceSlice publishes (dra_publication): their driver may not be running, their node may be gone, or its kubelet just restarted and the driver has not published again yet`)
    }
    if (data.dra_publication?.not_read) {
      interpretations.push('DRA devices are held but ResourceSlices were not read: whether their drivers still publish them is unknown')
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
          ...(metrics?.warnings?.length ? { store_warnings: metrics.warnings } : {}),
          // devices given through DRA are not in the GPU counts
          ...((data.dra_pods?.length ?? 0) > 0 ? { pods_holding_devices_through_dra_not_counted: data.dra_pods?.length } : {}),
          device_plugins: plugins.map((p) => ({
            vendor: p.vendor, state: devicePluginState(p), ready: p.ready, desired: p.desired,
            ...(devicePluginState(p) === 'missing' ? { note: 'not under the names Kubeast looks for; it may run under another name' } : {}),
            ...(devicePluginState(p) === 'unread' ? { note: 'its DaemonSet could not be read, so whether it is there is unknown' } : {}),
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
        ...(data.dra_publication ? { dra_publication: data.dra_publication } : {}),
        ...(interpretations.length > 0 ? { interpretations } : {}),
      },
    }
  }, [data, metrics, allocationRate, unread, error, forbiddenText, failedText])

  useAIContext(aiSnapshot, [aiSnapshot])

  if (isLoading) return <GPUDashboardLoading />
  if (unread) {
    return <GPUDashboardError tr={tr} onRefetch={() => refetch()} forbidden={forbiddenText} failed={failedText} />
  }
  // empty only without GPUs, without pods asking for one (pods can wait for GPU nodes that are not there yet) and without
  // a device plugin that has nodes to run on (one that is not ready leaves them with 0 GPUs)
  if (!data || (data.total_gpu_capacity === 0 && data.gpu_pods.length === 0 && !data.device_plugins?.some((p) => p.found && (p.desired ?? 0) > 0))) return <GPUDashboardEmpty tr={tr} onRefetch={() => refetch()} failure={readAgainFailed} draPods={data?.dra_pods?.length ?? 0} publication={data?.dra_publication} />

  const { ready: nodeReadyCount, notReady: nodeNotReadyCount } = gpuNodeCounts(data.gpu_nodes)
  const gpuPodKeys = gpuHolderPods(data)

  return (
    <div className="space-y-4">
      {/* Header */}
      <PageHead className="items-center"
        title={tr('gpuDashboardPage.title', 'GPU Dashboard')}
        description={tr('gpuDashboardPage.subtitle', 'Cluster-wide GPU resource overview')}
        actions={
          <ActionButton onClick={() => refetch()}>
            <RefreshCw className="h-4 w-4" />
            {tr('common.refresh', 'Refresh')}
          </ActionButton>
        }
      />

      <RefreshFailure failure={readAgainFailed} />

      <DRAPublicationNotice publication={data.dra_publication} />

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
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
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
