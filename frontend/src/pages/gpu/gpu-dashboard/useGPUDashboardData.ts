// GPUDashboard 의 데이터 fetching + 파생 계산 묶음 hook.
//
// 추출 출처: GPUDashboard.tsx (Phase 4.11) — useQuery × 2 (gpu/dashboard,
// gpu/metrics) + useMemo × 7 (gpusByHost / allocationRate / devicePlugins
// / nodeAllocation / modelDistribution / podStatusDist / recentPods).
// 본체는 destructuring 한 번으로 모든 파생 값을 받고 JSX orchestration 만 담당.

import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useHeldRead } from '@/hooks/useHeldRead'
import { api } from '@/services/api'
import type { GPUDashboardData, GPUMetricsData, GPUDeviceMetric } from '@/services/api'
import { prometheusNotAnswering } from '@/hooks/usePrometheusQuery'
import { byNodeName, devicePluginBadges, gpuModels } from '../gpuNumbers'
import { everyUntilRefused, retryUnlessRefused } from '@/services/queryDefaults'

export function useGPUDashboardData() {
  const dashboardQuery = useQuery<GPUDashboardData>({
    // a read of its own: GPU Nodes and GPU Pods ask under ['gpu', 'dashboard'] without dra_publication, and their answer here
    // would read as no pool to warn of
    queryKey: ['gpu', 'dashboard', 'dra-publication'],
    queryFn: () => api.getGPUDashboard(false, true),
    refetchInterval: everyUntilRefused(30000),
    retry: retryUnlessRefused(2),
    retryDelay: 1000,
  })

  const { isLoading, isError, error, refetch } = dashboardQuery
  // a refusal after the numbers were read takes them down; another failure keeps them with a failure line (heldRead)
  const dashboardRead = useHeldRead(dashboardQuery)
  const data = dashboardRead.data

  const { data: metrics, error: metricsError } = useQuery<GPUMetricsData>({
    queryKey: ['gpu', 'metrics'],
    queryFn: () => api.getGPUMetrics(),
    refetchInterval: everyUntilRefused(15000),
    retry: retryUnlessRefused(1),
    retryDelay: 2000,
  })

  const metricsAvailable = metrics?.available ?? false
  const metricsFailure = metricsAvailable ? null : prometheusNotAnswering(metricsError)

  // Per-GPU metrics grouped by hostname
  const gpusByHost = useMemo(() => {
    if (!metrics?.gpus) return new Map<string, GPUDeviceMetric[]>()
    const map = new Map<string, GPUDeviceMetric[]>()
    for (const gpu of metrics.gpus) {
      const host = gpu.hostname || 'Unknown'
      const list = map.get(host) ?? []
      list.push(gpu)
      map.set(host, list)
    }
    return map
  }, [metrics])

  const allocationRate = useMemo(() => {
    if (!data || data.total_gpu_allocatable === 0) return 0
    return Math.round((data.total_gpu_used / data.total_gpu_allocatable) * 100)
  }, [data])

  const devicePlugins = useMemo(() => devicePluginBadges(data?.device_plugins), [data])

  // Per-node GPU allocation bars: each node's gpu_used is kubectl describe node's Allocated resources (server); ties by
  // name, so the section's pages keep their nodes between refreshes
  const nodeAllocation = useMemo(() => {
    if (!data) return []
    return [...data.gpu_nodes].sort((a, b) => b.gpu_capacity - a.gpu_capacity || byNodeName(a.name, b.name))
  }, [data])

  // GPU model distribution: each company's GPUs of a node under its own model
  const modelDistribution = useMemo<[string, number][]>(() => {
    if (!data) return []
    return gpuModels(data.gpu_nodes).map(([model, e]) => [model, e.totalCapacity])
  }, [data])

  // Pod status distribution
  const podStatusDist = useMemo(() => {
    if (!data) return []
    const map = new Map<string, number>()
    for (const pod of data.gpu_pods) {
      map.set(pod.status, (map.get(pod.status) || 0) + 1)
    }
    return [...map.entries()].sort((a, b) => b[1] - a[1])
  }, [data])

  // Recent pods (latest 5)
  const recentPods = useMemo(() => {
    if (!data) return []
    return [...data.gpu_pods]
      .sort((a, b) => {
        const ta = a.created_at ? new Date(a.created_at).getTime() : 0
        const tb = b.created_at ? new Date(b.created_at).getTime() : 0
        return tb - ta
      })
      .slice(0, 5)
  }, [data])

  return {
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
    readAgainFailed: dashboardRead.failure,
    refetch,
  }
}
