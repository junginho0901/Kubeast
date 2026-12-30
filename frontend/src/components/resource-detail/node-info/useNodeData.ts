import { useTranslation } from 'react-i18next'
import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, isForbiddenError, isMetricsUnavailableError } from '@/services/api'
import { useNodeShellSettings } from '@/services/nodeShellSettings'
import { retryUnlessRefused } from '@/services/queryDefaults'
import { applyWatchEvent, useKubeWatchList } from '@/services/useKubeWatchList'
import { useChangeReader } from '@/services/useWatchChanges'
import { useAIContext } from '@/hooks/useAIContext'
import { notRunningPods, podCounts } from '@/utils/aiContext/podCounts'
import { buildResourceLink } from '@/utils/resourceLink'
import { failureText } from '@/utils/failureText'
import { formatBytes } from '@/pages/dashboard/utils'
import { parseQuantityToBytes } from '@/pages/storage/pvcs/pvcHelpers'
import { eventsNewestFirst } from '../detailFormat'
import { useDrawerFollowsObject } from '../useDrawerFollowsObject'
import { useWindowWrite } from '../useWindowWrite'
import { nodeEventNamesNode } from '../useDrawerFollowsEvents'
import { nodeAllocatedView, readyChangedAt } from './nodeAllocated'
import { changesAllocated } from './nodePodsChange'
import { drainLayer, drainView, type DrainState } from './drainState'
import { useDrainStatusRead } from './useDrainStatusRead'
import { eventsAreOf, eventsReadBefore } from '@/utils/keptEvents'

// Byte-valued node resources shown in binary units ("977896124416" → "910.7Gi").
export function formatCapacity(key: string, value: string | undefined): string {
  if (value == null) return '-'
  if (key !== 'memory' && key !== 'ephemeral-storage' && !key.startsWith('hugepages-')) return value
  const bytes = parseQuantityToBytes(value)
  return bytes == null ? value : formatBytes(bytes)
}

const PAGE_SIZE = 10
const NOT_RUNNING_TOLD = 20

export function useNodeData(name: string) {
  const { t } = useTranslation()
  const qc = useQueryClient()

  const [podFilter, setPodFilter] = useState('')
  const [podPage, setPodPage] = useState(1)
  const [drainDialogOpen, setDrainDialogOpen] = useState(false)
  const [drainId, setDrainId] = useState<string | null>(null)
  const [drainStatus, setDrainStatus] = useState<DrainState>('idle')
  const [drainError, setDrainError] = useState<string | null>(null)
  // the drain's nodes still cordoned once it failed or was interrupted (null: not read)
  const [drainCordoned, setDrainCordoned] = useState<string[] | null>(null)
  const [drainPods, setDrainPods] = useState<{ done: number; total: number } | null>(null)
  const [metricsAvailable] = useState(true)

  const { data: nodeDescribe, isLoading, isError, error } = useQuery({
    queryKey: ['cluster', 'nodes', 'describe', name],
    queryFn: () => api.describeNode(name),
    enabled: !!name,
  })

  const { data: metrics, error: metricsError } = useQuery({
    queryKey: ['cluster', 'node-metrics'],
    queryFn: () => api.getNodeMetrics(),
    enabled: metricsAvailable,
    // the answer that the cluster serves no metrics.k8s.io is not tried again, nor a refusal
    retry: (failureCount, error) => !isMetricsUnavailableError(error) && retryUnlessRefused(1)(failureCount, error),
  })

  useDrawerFollowsObject({
    enabled: !!nodeDescribe,
    describeKey: ['cluster', 'nodes', 'describe', name],
    path: '/api/v1/nodes',
    name,
  })

  const { data: nodePods, isError: nodePodsRefused, error: nodePodsError } = useQuery({
    queryKey: ['cluster', 'nodes', 'pods', name],
    queryFn: () => api.getNodePods(name),
    enabled: !!name,
  })

  // The same watch as the node's box in Cluster View: the frames are the table's rows. Allocated Resources add up on the
  // server, so they are read when a frame moves the total and not for every status.
  const allocatedReader = useChangeReader([['cluster', 'nodes', 'describe', name]])
  useKubeWatchList({
    enabled: !!name && !nodePodsRefused,
    queryKey: ['cluster', 'nodes', 'pods', name],
    path: '/api/v1/pods',
    query: `watch=1&fieldSelector=${encodeURIComponent(`spec.nodeName=${name}`)}`,
    applyEvent: (prev, event) => {
      if (changesAllocated(prev, event)) allocatedReader.changed()
      return applyWatchEvent(prev, event)
    },
  })

  const { data: heldEvents, isLoading: eventsLoading, error: eventsError } = useQuery({
    queryKey: ['cluster', 'nodes', 'events', name],
    queryFn: () => api.getNodeEvents(name),
    enabled: !!name,
    // a 503 says the cluster's events were not read in time: asking again by itself would add to the line
    retry: (failures: number, error: Error) => (error as Error & { response?: { status?: number } })?.response?.status !== 503 && retryUnlessRefused(1)(failures, error),
  })

  // events a failed read left behind are not those of a Node made again under this name
  const nodeEvents = eventsAreOf(heldEvents, (nodeDescribe as { uid?: string } | undefined)?.uid) || !eventsError ? heldEvents : undefined

  const { data: drainStatusData, readError: drainStatusError } = useDrainStatusRead(name, drainId)
  // a drain status read that failed is said where the drain's own failure is, not left as a drain still going
  const drainReadError = drainStatusError ? failureText(drainStatusError) : null
  const shownDrainError = drainError ?? drainReadError

  // 플로팅 AI 위젯용 overlay 스냅샷 — 노드 상세 + 이 노드의 Pod 목록 + 이벤트
  // pods 는 사용자가 화면에서 보고 있는 페이지(필터+페이지네이션)와 일치시켜
  // "지금 보이는 그 줄" 에 대한 답변이 가능하게 한다. 전체 통계는 도구 호출로 fallback.
  const aiSnapshot = useMemo(() => {
    if (!name) return null
    const podsArr = Array.isArray(nodePods) ? nodePods : []
    // pods that were not read (on the way, failed or refused) are no "0 pods"
    const podsUnread = !Array.isArray(nodePods)
    // events not read (on the way, or failed) are no "0 events"
    const eventsArr = Array.isArray(nodeEvents) ? nodeEvents : undefined
    const nodeMetric = Array.isArray(metrics)
      ? metrics.find((m: { name: string }) => m.name === name)
      : undefined

    const podsByNs: Record<string, number> = {}
    for (const p of podsArr as Array<{ namespace?: string }>) {
      const ns = p.namespace || 'default'
      podsByNs[ns] = (podsByNs[ns] ?? 0) + 1
    }
    const { notRunning, byPhase: podsByPhase, byStatus: podsByStatus } = podCounts(podsArr)
    const needALook = notRunningPods(podsArr as Array<{ name?: string; namespace?: string; status?: string; phase?: string; ready?: string; restart_count?: number }>, NOT_RUNNING_TOLD)

    const conditions = (nodeDescribe as { conditions?: Array<{ type?: string; status?: string; reason?: string; last_transition_time?: string }> } | undefined)?.conditions
    const taints = (nodeDescribe as { taints?: Array<{ key?: string; value?: string; effect?: string }> } | undefined)?.taints
    const unschedulable = (nodeDescribe as { unschedulable?: boolean } | undefined)?.unschedulable

    const prefix = unschedulable || notRunning > 0 ? '⚠️ ' : ''

    // 화면 페이지네이션과 일치하는 pod 목록만 LLM 에 전달.
    type PodLike = { name: string; namespace: string; phase?: string; status?: string; ready?: string; restart_count?: number }
    const filteredForView = podFilter.trim()
      ? (podsArr as PodLike[]).filter((p) =>
          p.name.toLowerCase().includes(podFilter.toLowerCase()) ||
          p.namespace.toLowerCase().includes(podFilter.toLowerCase()),
        )
      : (podsArr as PodLike[])
    const visibleStart = (podPage - 1) * PAGE_SIZE
    const visibleEnd = visibleStart + PAGE_SIZE
    const visiblePods = filteredForView.slice(visibleStart, visibleEnd)
    const visibleSummary = filteredForView.length === 0
      ? 'none'
      : `${visibleStart + 1}-${Math.min(visibleEnd, filteredForView.length)} / ${filteredForView.length}`

    const podSummary = podsUnread ? '' : `Pod: ${podsArr.length}${notRunning ? ` (NotRunning ${notRunning})` : ''}, `
    const summary = `${prefix}Node ${name} — ${podSummary}on screen ${visibleSummary}, events ${eventsArr ? eventsArr.length : '?'}${eventsArr && eventsError ? ' (read before)' : ''}${unschedulable ? ', cordoned' : ''}`

    return {
      source: 'NodeInfo' as const,
      summary,
      data: {
        kind: 'Node',
        name,
        _link: buildResourceLink('Node', undefined, name),
        unschedulable,
        cpu_percent: nodeMetric?.cpu_percent,
        memory_percent: nodeMetric?.memory_percent,
        drain: drainLayer(drainStatus, { error: drainError, readError: drainReadError, pods: drainPods, cordoned: drainCordoned }),
        allocated: nodeAllocatedView(nodeDescribe),
        ready_changed_at: readyChangedAt(conditions),
        conditions: Array.isArray(conditions)
          ? conditions
              .filter((c) => c.status !== 'False' || c.type === 'Ready')
              .slice(0, 6)
              .map((c) => ({ type: c.type, status: c.status, reason: c.reason }))
          : undefined,
        taints,
        pods_total: podsUnread ? null : podsArr.length,
        // a failure behind pods held is told too: what the layer holds may be older than the node now
        ...(nodePodsError ? { pods_error: failureText(nodePodsError) } : {}),
        pods_not_running: podsUnread ? null : notRunning,
        // which ones, wherever they are in the table: the pages below hold only what is on screen
        pods_not_running_list: needALook.items.length > 0
          ? needALook.items.map((p) => ({ ...p, _link: buildResourceLink('Pod', p.namespace, p.name ?? '') }))
          : undefined,
        pods_not_running_cut: needALook.cut > 0 ? needALook.cut : undefined,
        pods_by_namespace: podsByNs,
        pods_by_phase: podsByPhase,
        pods_by_status: podsByStatus,
        pods_filter: podFilter || undefined,
        pods_page: { current: podPage, size: PAGE_SIZE, filtered_total: filteredForView.length },
        pods_visible: visiblePods.map((p) => ({
          name: p.name,
          namespace: p.namespace,
          status: p.status,
          phase: p.phase || p.status,
          ready: p.ready,
          restart_count: p.restart_count,
          _link: buildResourceLink('Pod', p.namespace, p.name),
        })),
        ...(eventsArr
          ? {
              recent_events: (eventsArr as Array<{ type?: string; reason?: string; message?: string; last_timestamp?: string }>)
                .slice(0, 10)
                .map((e) => ({
                  type: e.type,
                  reason: e.reason,
                  message: e.message,
                  last_timestamp: e.last_timestamp,
                })),
            }
          : {}),
        ...(eventsError ? { events_error: failureText(eventsError) } : {}),
        ...eventsReadBefore(eventsArr, eventsError),
      },
    }
  }, [name, nodePods, nodePodsError, nodeEvents, eventsError, metrics, nodeDescribe, podFilter, podPage, drainStatus, drainError, drainReadError, drainCordoned, drainPods])

  useAIContext(aiSnapshot, [aiSnapshot])

  // A node's events name its UID, or its name in place of it when the kubelet writes them (kubectl describe node lists
  // both); one field selector cannot ask for either, so the frames are kept to them here, as the server keeps the list.
  const nodeUid = (nodeDescribe as { uid?: string } | undefined)?.uid
  const applyNodeEvent = (prev: any[] | undefined, event: { type?: string; object?: any }) => {
    const items = Array.isArray(prev) ? [...prev] : []
    const obj = event?.object
    if (!obj) return items
    if (!nodeEventNamesNode(obj, name, nodeUid)) return prev ?? items
    const key = `${obj?.object?.kind || ''}:${obj?.object?.name || ''}:${obj?.reason || ''}:${obj?.message || ''}`
    const idx = items.findIndex(i => `${i?.object?.kind || ''}:${i?.object?.name || ''}:${i?.reason || ''}:${i?.message || ''}` === key)
    if (event.type === 'DELETED') { if (idx >= 0) items.splice(idx, 1); return items }
    if (idx >= 0) items[idx] = obj; else items.push(obj)
    return items
  }

  useKubeWatchList({
    enabled: !!name && !!nodeUid,
    queryKey: ['cluster', 'nodes', 'events', name],
    path: '/api/v1/events',
    query: `watch=1&fieldSelector=${encodeURIComponent(`involvedObject.kind=Node,involvedObject.name=${name}`)}`,
    applyEvent: applyNodeEvent,
  })

  const send = useWindowWrite()
  const cordonMut = useMutation({
    mutationFn: (n: string) => send((cluster) => api.cordonNode(n, cluster)),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['cluster', 'nodes'] }); await qc.invalidateQueries({ queryKey: ['cluster', 'nodes', 'describe', name] }) },
  })
  const uncordonMut = useMutation({
    mutationFn: (n: string) => send((cluster) => api.uncordonNode(n, cluster)),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['cluster', 'nodes'] }); await qc.invalidateQueries({ queryKey: ['cluster', 'nodes', 'describe', name] }) },
  })
  const drainMut = useMutation({
    mutationFn: (n: string) => send((cluster) => api.drainNode(n, cluster)),
    onSuccess: (data) => { setDrainId(data.drain_id); setDrainStatus('draining'); setDrainError(null) },
    onError: (err: any) => { setDrainStatus('error'); setDrainError(err?.response?.data?.detail || err?.message || t('common.failed.generic', { defaultValue: 'Failed' })) },
  })
  // "Start again" of an interrupted drain: a new drain of the same node through the same route
  const startDrain = () => {
    setDrainStatus('pending'); setDrainError(null); setDrainCordoned(null); setDrainPods(null)
    drainMut.mutate(name)
  }

  useEffect(() => {
    if (!drainStatusData) return
    const view = drainView(drainStatusData)
    setDrainStatus(view.state)
    setDrainPods(view.pods)
    if (!view.ended) return
    setDrainError(view.error)
    setDrainCordoned(view.cordoned)
    setDrainId(null)
    qc.invalidateQueries({ queryKey: ['cluster', 'nodes'] })
    qc.invalidateQueries({ queryKey: ['cluster', 'nodes', 'describe', name] })
    if (view.state === 'success') qc.invalidateQueries({ queryKey: ['cluster', 'nodes', 'pods', name] })
  }, [drainStatusData, qc, name])

  useEffect(() => { setPodPage(1) }, [podFilter, name])

  const nodeShellSettings = useNodeShellSettings()
  const isLinuxNode = (nodeDescribe?.system_info?.operating_system || '').toLowerCase() === 'linux'
  const isSchedulingMut = cordonMut.isPending || uncordonMut.isPending
  const isDrainMut = drainMut.isPending || drainStatus === 'draining' || drainStatus === 'pending'

  const metricForNode = useMemo(() => {
    if (!Array.isArray(metrics)) return undefined
    return metrics.find((m: any) => m.name === name)
  }, [metrics, name])

  const cpuP = metricForNode ? parseFloat(metricForNode.cpu_percent) : 0
  const memP = metricForNode ? parseFloat(metricForNode.memory_percent) : 0

  const nodeRoles = useMemo(() => {
    const labels = nodeDescribe?.labels || {}
    return Object.keys(labels)
      .filter((key) => key.startsWith('node-role.kubernetes.io/'))
      .map((key) => key.split('/')[1])
      .filter(Boolean)
  }, [nodeDescribe?.labels])

  const capacityRows = useMemo(() => {
    const capacity = nodeDescribe?.capacity || {}
    const allocatable = nodeDescribe?.allocatable || {}
    const keys = new Set<string>([
      ...Object.keys(capacity),
      ...Object.keys(allocatable),
    ])
    return [...keys].sort().map((key) => ({
      key,
      capacity: formatCapacity(key, capacity[key]),
      allocatable: formatCapacity(key, allocatable[key]),
    }))
  }, [nodeDescribe?.capacity, nodeDescribe?.allocatable])

  const sortedEvents = useMemo(() => eventsNewestFirst(nodeEvents), [nodeEvents])

  const filteredPods = useMemo(() => {
    if (!Array.isArray(nodePods)) return []
    if (!podFilter.trim()) return nodePods
    const q = podFilter.toLowerCase()
    return nodePods.filter((p: any) => p.name.toLowerCase().includes(q) || p.namespace.toLowerCase().includes(q))
  }, [nodePods, podFilter])

  const totalPages = Math.max(1, Math.ceil(filteredPods.length / PAGE_SIZE))
  const pagedPods = filteredPods.slice((podPage - 1) * PAGE_SIZE, podPage * PAGE_SIZE)

  return {
    nodeDescribe,
    isLoading,
    isError,
    describeError: error,
    forbidden: isForbiddenError(error),
    metricForNode,
    metricsError,
    cpuP,
    memP,
    nodeRoles,
    capacityRows,
    sortedEvents,
    eventsLoading,
    eventsError: eventsError ? ((eventsError as any)?.response?.data?.detail ?? eventsError.message) : undefined,
    podsUnread: !Array.isArray(nodePods),
    podsError: nodePodsError,
    filteredPods,
    pagedPods,
    pageSize: PAGE_SIZE,
    totalPages,
    podFilter,
    setPodFilter,
    podPage,
    setPodPage,
    drainDialogOpen,
    setDrainDialogOpen,
    drainStatus,
    setDrainStatus,
    drainError: shownDrainError,
    setDrainError,
    drainCordoned,
    drainPods,
    startDrain,
    drainId,
    cordonMut,
    uncordonMut,
    drainMut,
    isSchedulingMut,
    isDrainMut,
    nodeShellSettings,
    isLinuxNode,
  }
}
