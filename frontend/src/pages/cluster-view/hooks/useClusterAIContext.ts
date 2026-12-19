import { useMemo } from 'react'
import { useAIContext } from '@/hooks/useAIContext'
import type { PodNodeSummary } from '@/services/api'
import { nodeCordoned, nodeReadiness } from '@/utils/nodeStatus'
import { classifyReadFailure, failureFields } from '@/utils/aiContext/readFailure'

// 플로팅 AI 위젯의 cluster view snapshot. node ready 수 / 주의·오류 pod 수 /
// pod_by_node top 20 를 표현 (노드 지도 요약에서). 검색 중이면 노드 지도는 검색된 pod 만 세므로
// 주의·오류·노드별 수도 검색된 pod 기준 — 전체 수(total_pods)와 함께 검색어·검색된 수를 넘긴다.
// 노드 수·Ready·SchedulingDisabled 는 화면이 칸·상자에 표시하는 것과 같은 live 노드 목록(watch)에서 센다.

interface Params {
  nodes: any[] | undefined
  summary: PodNodeSummary | undefined
  selectedNamespace: string
  search?: string
  // the node map's read, when it failed with nothing held: told with its reason, not as a cluster with no pods
  summaryError?: unknown
  // the node list's read, when it failed: the map's numbers are still sent, with the nodes said not read
  nodesError?: unknown
}

export function buildClusterViewSnapshot({ nodes, summary, selectedNamespace, search = '', summaryError, nodesError }: Params) {
  if (!summary && summaryError) {
    return { source: 'base' as const, summary: `cluster view · the read ${classifyReadFailure(summaryError).refused ? 'was refused' : 'could not be made'}`, data: failureFields('map', summaryError) }
  }
  if (!summary) return null
  const nodesRead = Array.isArray(nodes)
  if (!nodesRead && !nodesError) return null
  const totalNodes = nodesRead ? nodes.length : 0
  const totalPods = summary.all
  const list = (nodesRead ? nodes : []) as Array<{ name: string; status: string }>
  const nodeReady = list.filter((n) => nodeReadiness(n.status) === 'Ready').length
  const notReady = list.filter((n) => nodeReadiness(n.status) !== 'Ready').map((n) => n.name)
  const cordoned = list.filter((n) => nodeCordoned(n.status)).map((n) => n.name)
  const warn = summary.nodes.reduce((n, c) => n + c.warn, 0)
  const error = summary.nodes.reduce((n, c) => n + c.error, 0)
  const prefix = error > 0 ? '⚠️ ' : ''
  const alert = [error ? `errors ${error}` : '', warn ? `warnings ${warn}` : ''].filter(Boolean).join(', ')
  const searched = search ? ` · search '${search}' matches: ${summary.total}` : ''
  return {
    source: 'base' as const,
    summary: `${prefix}cluster view · nodes: ${nodesRead ? `${totalNodes} (Ready ${nodeReady}${cordoned.length ? `, SchedulingDisabled ${cordoned.length}` : ''})` : 'not read'}, Pod: ${totalPods}${searched}${alert ? ` (${alert})` : ''}`,
    data: {
      filters: search ? { namespace: selectedNamespace, search } : { namespace: selectedNamespace },
      stats: {
        ...(nodesRead ? { total_nodes: totalNodes, ready_nodes: nodeReady, cordoned_nodes: cordoned.length } : {}),
        total_pods: totalPods,
        ...(search ? { matched_pods: summary.total } : {}),
        warning_pods: warn,
        error_pods: error,
      },
      ...(nodesRead ? {} : failureFields('nodes', nodesError)),
      ...(notReady.length ? { nodes_not_ready: notReady.slice(0, 20) } : {}),
      ...(cordoned.length ? { nodes_cordoned: cordoned.slice(0, 20) } : {}),
      pods_by_node: Object.fromEntries(
        [...summary.nodes].sort((a, b) => b.total - a.total).slice(0, 20).map((c) => [c.node || 'unscheduled', c.total]),
      ),
      problem_pods_by_node: Object.fromEntries(
        summary.nodes.filter((c) => c.error + c.warn > 0).sort((a, b) => b.error - a.error || b.warn - a.warn).slice(0, 20)
          .map((c) => [c.node || 'unscheduled', { error: c.error, warn: c.warn }]),
      ),
    },
  }
}

export function useClusterAIContext({ nodes, summary, selectedNamespace, search = '', summaryError, nodesError }: Params) {
  const aiSnapshot = useMemo(
    () => buildClusterViewSnapshot({ nodes, summary, selectedNamespace, search, summaryError, nodesError }),
    [nodes, summary, selectedNamespace, search, summaryError, nodesError],
  )

  useAIContext(aiSnapshot, [aiSnapshot])
}
