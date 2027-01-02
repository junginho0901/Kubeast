// Dashboard data fetching — every useQuery the page consumes plus
// metricsUnavailable, read from the top-resources query's last answer
// (the cluster serves no metrics.k8s.io; asked again after a minute,
// topResourcesPace). Extracted from Dashboard.tsx so the page
// no longer has to declare 12 useQuery calls inline; one hook call
// returns everything it needs.
//
// `enabled` flags depend on which modal is open / which stat card is
// selected — those are passed in as plain booleans so the hook stays
// pure (no UI state of its own).

import { useHeldRead } from '@/hooks/useHeldRead'
import { useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import {
  api,
  TopResources,
  isMetricsUnavailableError,
} from '@/services/api'
import { readPodPageSince } from '@/services/podPageRead'
import { everyUntilRefused } from '@/services/queryDefaults'
import { useCluster } from '@/contexts/ClusterContext'
import { keepSameRead } from '@/utils/keepSameRead'

import type { ResourceType } from '../types'
import { readTopResources, topResourcesPace, type TopRefusals } from '../topResourcesRead'

export const DASHBOARD_POD_PAGE = 50
// the server's most groups (PodGroupTopMax): past it the rest is one "(other)" and those namespaces get no pod count
const NAMESPACE_POD_GROUPS = 1000

interface Args {
  selectedResourceType: ResourceType | null
  selectedPodStatus: string | null
  isIssuesModalOpen: boolean
  issuesWindowMinutes: number | null // null = server default
  includeRestartHistory: boolean
  isStorageModalOpen: boolean
  isOptimizationModalOpen: boolean
  optimizationNamespace: string
  storageActiveTab: 'pvcs' | 'pvs' | 'topology'
  // the Pods window's search (after a pause) and page; the server filters and cuts it
  podQuery: { q: string; page: number }
}

export function useDashboardQueries({
  selectedResourceType,
  selectedPodStatus,
  isIssuesModalOpen,
  issuesWindowMinutes,
  includeRestartHistory,
  isStorageModalOpen,
  isOptimizationModalOpen,
  optimizationNamespace,
  storageActiveTab,
  podQuery,
}: Args) {
  const queryClient = useQueryClient()
  const { currentCluster } = useCluster()
  // Scope every dashboard query to the selected cluster. Without this the keys
  // are shared across clusters: a switch shows the previous cluster's cached
  // totals (and `placeholderData` queries keep them) until a background refetch.
  // Appended as a suffix so existing prefix-based invalidate/removeQueries that
  // reference e.g. ['cluster-overview'] still match. 'default' mirrors the server fallback.
  const ck = currentCluster || 'default'
  // what the cluster refused of the top pods and nodes since this page opened
  const topRefusals = useRef<TopRefusals>({ ck })

  const overviewQuery = useQuery({
    queryKey: ['cluster-overview', ck],
    queryFn: () => api.getClusterOverview(false), // 자동 갱신은 캐시 사용
    // k8s-service answers from its informer store (no API listing per poll); a refused read is not asked again
    staleTime: 10000,
    refetchInterval: everyUntilRefused(15000),
  })
  const { isLoading, isError: isOverviewError, error: overviewError } = overviewQuery
  // a refusal after numbers were read takes them down; another failure keeps them with a failure line
  const overviewRead = useHeldRead(overviewQuery, ['cluster-overview', ck])
  const overview = overviewRead.data

  // 네임스페이스 목록
  const { data: namespaces, isLoading: isLoadingNamespaces, error: namespacesError } = useQuery({
    queryKey: ['namespaces', ck],
    queryFn: () => api.getNamespaceRows(),
    enabled: selectedResourceType === 'namespaces',
  })

  // The Pods window: a page of 50 from the Pods list's server page, the phase the chart picked and the search
  // worked out on the server — not every pod of the cluster. The rows stay while another page loads; another phase,
  // search or cluster waits for its own answer.
  const podPageKey = ['dashboard-pods-page', ck, podQuery.q, selectedPodStatus, podQuery.page]
  const { data: podPage, isLoading: isLoadingPods, error: podPageError } = useQuery({
    queryKey: podPageKey,
    queryFn: () => readPodPageSince(queryClient, podPageKey, {
      q: podQuery.q || undefined, phase: selectedPodStatus ?? undefined, offset: (podQuery.page - 1) * DASHBOARD_POD_PAGE, limit: DASHBOARD_POD_PAGE,
    }),
    enabled: selectedResourceType === 'pods' || selectedPodStatus !== null,
    placeholderData: keepSameRead(podPageKey, [4]),
    refetchInterval: everyUntilRefused(15000),
  })
  // The problem pods the floating chat is told about: errors, then warnings, first (sort=health), with the counts.
  const { data: problemPods } = useQuery({
    queryKey: ['dashboard-problem-pods', ck],
    queryFn: () => readPodPageSince(queryClient, ['dashboard-problem-pods', ck], { sort: 'health', offset: 0, limit: 10 }),
    staleTime: 15000,
    refetchInterval: everyUntilRefused(30000),
  })

  // Issues 모달 — k8s-service 가 파드·워크로드·노드·PVC·Warning 이벤트를 집계.
  const { data: clusterIssues, isLoading: isLoadingIssues, error: issuesError } = useQuery({
    queryKey: ['cluster-issues', ck, issuesWindowMinutes ?? 'default', includeRestartHistory],
    queryFn: () => api.getClusterIssues({ windowMinutes: issuesWindowMinutes ?? undefined, includeRestartHistory }),
    enabled: isIssuesModalOpen,
    staleTime: 10000,
    retry: false,
  })

  // Optimization 모달의 표 — requests/limits 대비 사용량 (window 는 서버 기본값).
  const { data: optimizationTable, isLoading: isLoadingOptimizationTable, error: optimizationTableError } = useQuery({
    queryKey: ['cluster-optimization', ck, optimizationNamespace],
    queryFn: () => api.getClusterOptimization(optimizationNamespace),
    enabled: isOptimizationModalOpen && !!optimizationNamespace,
    staleTime: 30000,
    retry: false,
  })

  // 전체 Services 목록 (모든 네임스페이스)
  const { data: allNamespaces, isLoading: isLoadingAllNamespaces } = useQuery({
    queryKey: ['all-namespaces', ck],
    queryFn: () => api.getNamespaces(),
    enabled:
      selectedResourceType === 'services' ||
      selectedResourceType === 'deployments' ||
      isIssuesModalOpen ||
      isStorageModalOpen ||
      isOptimizationModalOpen,
  })

  // Every namespace's Services and Deployments in one request each (the server lists them as the caller, per
  // namespace for a grant limited to namespaces); the Namespaces window counts them per namespace.
  const { data: allServices, isLoading: isLoadingServices, isError: isServicesError, error: servicesError } = useQuery({
    queryKey: ['all-services', ck],
    queryFn: () => api.getAllServices(),
    enabled: selectedResourceType === 'services' || selectedResourceType === 'namespaces',
    retry: false,
  })

  // 전체 Deployments 목록
  const { data: allDeployments, isLoading: isLoadingDeployments, isError: isDeploymentsError, error: deploymentsError } = useQuery({
    queryKey: ['all-deployments', ck],
    queryFn: () => api.getAllDeployments(),
    enabled: selectedResourceType === 'deployments' || selectedResourceType === 'namespaces' || isStorageModalOpen,
    retry: false,
  })

  // The Namespaces window's pod counts: the pods the caller may see, counted per namespace by the server.
  const { data: namespacePods, isError: isNamespacePodsError } = useQuery({
    queryKey: ['dashboard-namespace-pods', ck],
    queryFn: () => readPodPageSince(queryClient, ['dashboard-namespace-pods', ck], { offset: 0, limit: 1, groups: 1, group_top: NAMESPACE_POD_GROUPS }),
    enabled: selectedResourceType === 'namespaces',
    retry: false,
  })

  // 전체 PVC 목록 — Storage 모달이 열려 있을 때는 사용률(Prometheus)까지.
  const { data: allPVCs, isLoading: isLoadingPVCs, error: pvcsError } = useQuery({
    queryKey: ['all-pvcs', ck, isStorageModalOpen ? 'usage' : 'plain'],
    queryFn: () => api.getPVCs(undefined, false, isStorageModalOpen),
    enabled: selectedResourceType === 'pvcs' || isStorageModalOpen,
  })

  // 전체 PV 목록 (스토리지 분석용)
  const { data: allPVs, isLoading: isLoadingPVs, error: pvsError } = useQuery({
    queryKey: ['all-pvs', ck],
    queryFn: () => api.getPVs(),
    enabled: isStorageModalOpen,
  })

  // 스토리지 토폴로지 (선택 탭에서만 로드)
  const {
    data: storageTopology,
    isLoading: isLoadingStorageTopology,
    isError: isStorageTopologyError,
    error: storageTopologyError,
  } = useQuery({
    queryKey: ['storage-topology', ck],
    queryFn: () => api.getStorageTopology(),
    enabled: isStorageModalOpen && storageActiveTab === 'topology',
    retry: false,
    staleTime: 30000,
    refetchOnWindowFocus: false,
  })

  // 노드 목록 (차트 표시용 - 항상 가져오기); a refused list stops its timer (services/queryDefaults)
  const { data: nodes } = useQuery({
    queryKey: ['nodes', ck],
    queryFn: () => api.getNodes(false), // 자동 갱신은 캐시 사용
    staleTime: 30000,
    refetchInterval: everyUntilRefused(60000),
  })

  // Top 리소스 사용 파드/노드 (5초마다 갱신)
  const {
    data: topResources,
    isLoading: isLoadingTopResources,
    isError: isTopResourcesError,
    error: topResourcesError,
  } = useQuery<TopResources>({
    queryKey: ['top-resources', ck],
    // a part the cluster refused is kept and not asked again until the page opens again (topResourcesRead)
    queryFn: () => readTopResources(ck, (skip) => api.getTopResources(5, 3, skip), topRefusals),
    staleTime: 5000, // 5초간 fresh 상태 유지
    // every 5 s; a cluster without metrics-server once a minute, so a metrics-server installed since shows
    ...topResourcesPace(() => topRefusals.current, ck),
    placeholderData: (previousData, previousQuery) => {
      // Keep the prior frame to avoid flicker on the 5s refetch — but ONLY within
      // the same cluster. The key's 2nd segment is the cluster; if it differs,
      // this is a cluster switch and the previous cluster's top-N must NOT bleed
      // onto the new one (which may not even run metrics-server).
      if (previousQuery && previousQuery.queryKey?.[1] !== ck) return undefined
      if (previousData && (
        (previousData.top_pods && previousData.top_pods.length > 0) ||
        (previousData.top_nodes && previousData.top_nodes.length > 0)
      )) {
        return previousData
      }
      return undefined
    },
    gcTime: 60000,
  })
  // its last answer says the cluster serves no metrics.k8s.io, until an answer with rows
  const metricsUnavailable = isMetricsUnavailableError(topResourcesError)

  // 노드 목록 (모달용)
  const { data: modalNodes, isLoading: isLoadingNodes, error: modalNodesError } = useQuery({
    queryKey: ['modal-nodes', ck],
    queryFn: () => api.getNodes(false), // 자동 갱신은 캐시 사용
    enabled: selectedResourceType === 'nodes',
  })

  return {
    overview,
    // a read again that fails while the last answer is held keeps the numbers: the page's failure line says it
    isOverviewError: isOverviewError && !overview,
    overviewError: isOverviewError && !overview ? overviewError : undefined,
    overviewReadAgainFailed: overviewRead.failure,
    isLoading,
    namespaces,
    isLoadingNamespaces,
    podPage,
    problemPods,
    isLoadingPods,
    clusterIssues,
    isLoadingIssues,
    issuesError,
    optimizationTable,
    isLoadingOptimizationTable,
    optimizationTableError,
    allNamespaces,
    isLoadingAllNamespaces,
    allServices,
    isLoadingServices,
    isServicesError,
    allDeployments,
    isLoadingDeployments,
    isDeploymentsError,
    namespacePods: isNamespacePodsError ? undefined : namespacePods?.by_namespace,
    allPVCs,
    isLoadingPVCs,
    allPVs,
    isLoadingPVs,
    storageTopology,
    isLoadingStorageTopology,
    isStorageTopologyError,
    storageTopologyError,
    nodes,
    topResources,
    isLoadingTopResources,
    isTopResourcesError,
    topResourcesError,
    modalNodes,
    isLoadingNodes,
    // each window's list that was not read, refused or failed, with the error saying why (none while its rows show)
    windowListErrors: {
      namespaces: Array.isArray(namespaces) ? null : namespacesError,
      pods: podPage ? null : podPageError,
      services: Array.isArray(allServices) ? null : servicesError,
      deployments: Array.isArray(allDeployments) ? null : deploymentsError,
      pvcs: Array.isArray(allPVCs) ? null : pvcsError,
      nodes: Array.isArray(modalNodes) ? null : modalNodesError,
    } satisfies Record<ResourceType, unknown>,
    // the Storage window's lists that were not read (none while their rows show)
    storageListErrors: { pvcs: Array.isArray(allPVCs) ? null : pvcsError, pvs: Array.isArray(allPVs) ? null : pvsError },
    metricsUnavailable,
  }
}
