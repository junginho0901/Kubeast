import { useMemo } from 'react'
import { useAIContext } from '@/hooks/useAIContext'
import type { PodNodeSummary } from '@/services/api'
import { nodeCordoned, nodeReadiness } from '@/utils/nodeStatus'
import { isForbiddenError } from '@/services/api'
import { forbiddenResourceFromUrl } from '@/utils/forbiddenResource'
import { failureText } from '@/utils/failureText'
import { failureFields } from '@/utils/aiContext/readFailure'

// 플로팅 AI 위젯의 cluster view snapshot. node ready 수 / 주의·오류 pod 수 /
// pod_by_node top 20 를 표현 (노드 지도 요약에서). 검색 중이면 노드 지도는 검색된 pod 만 세므로
// 주의·오류·노드별 수도 검색된 pod 기준 — 전체 수(total_pods)와 함께 검색어·검색된 수를 넘긴다.
// 노드 수·Ready·SchedulingDisabled 는 화면이 칸·상자에 표시하는 것과 같은 live 노드 목록(watch)에서 센다.

interface Params {
  nodes: any[] | undefined
  summary: PodNodeSummary | undefined
  selectedNamespace: string
  search?: string
  /** the map's read failed and none is held (useClusterPodsQuery) */
  readError?: unknown
}

type Say = (key: string, fallback: string, options?: Record<string, unknown>) => string

/** What the page says in place of the boxes when the map could not be read: a refusal, or the failure with its reason. */
export function clusterViewReadText(error: unknown, say: Say, path = '/cluster/pods/nodes'): string {
  if (isForbiddenError(error)) return say('common.forbiddenEmpty', 'You do not have permission to view {{resource}} in this cluster.', { resource: forbiddenResourceFromUrl(path) })
  // the node list's failure names the list: the page holds the pods' map beside it
  return path === '/cluster/nodes'
    ? say('clusterView.nodesReadFailed', 'Could not read the node list: {{reason}}', { reason: failureText(error) })
    : say('common.readFailed', 'Could not read the list: {{reason}}', { reason: failureText(error) })
}

/** The layer when the map could not be read and none is held: what the page says, with the reason. */
export function clusterViewUnreadSnapshot(readError: unknown, unreadText: string, selectedNamespace: string, search = '') {
  return {
    source: 'base' as const,
    summary: `cluster view · ${unreadText}`,
    data: { filters: search ? { namespace: selectedNamespace, search } : { namespace: selectedNamespace }, ...failureFields('', readError) },
  }
}

/** The layer when the pods' map was read but the node list was not: the pod counts, and the node list's failure as the page says it. */
export function clusterViewNodesUnreadSnapshot(summary: PodNodeSummary, nodesError: unknown, unreadText: string, selectedNamespace: string, search = '') {
  return {
    source: 'base' as const,
    summary: `cluster view · Pod: ${summary.all}${search ? ` · search '${search}' matches: ${summary.total}` : ''} · nodes: ${unreadText}`,
    data: {
      filters: search ? { namespace: selectedNamespace, search } : { namespace: selectedNamespace },
      stats: {
        total_pods: summary.all,
        ...(search ? { matched_pods: summary.total } : {}),
        // the pod counts the boxes show without the node list
        warning_pods: summary.nodes.reduce((n, c) => n + c.warn, 0),
        error_pods: summary.nodes.reduce((n, c) => n + c.error, 0),
      },
      ...failureFields('nodes', nodesError),
    },
  }
}

export function buildClusterViewSnapshot({ nodes, summary, selectedNamespace, search = '' }: Params) {
  if (!Array.isArray(nodes) || !summary) return null
  const totalNodes = nodes.length
  const totalPods = summary.all
  const list = nodes as Array<{ name: string; status: string }>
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
    summary: `${prefix}cluster view · nodes: ${totalNodes} (Ready ${nodeReady}${cordoned.length ? `, SchedulingDisabled ${cordoned.length}` : ''}), Pod: ${totalPods}${searched}${alert ? ` (${alert})` : ''}`,
    data: {
      filters: search ? { namespace: selectedNamespace, search } : { namespace: selectedNamespace },
      stats: {
        total_nodes: totalNodes,
        ready_nodes: nodeReady,
        cordoned_nodes: cordoned.length,
        total_pods: totalPods,
        ...(search ? { matched_pods: summary.total } : {}),
        warning_pods: warn,
        error_pods: error,
      },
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

export function useClusterAIContext({ nodes, summary, selectedNamespace, search = '', readError, nodesError, say }: Params & { say: Say; nodesError?: unknown }) {
  const unreadText = readError && !summary ? clusterViewReadText(readError, say) : undefined
  const aiSnapshot = useMemo(
    () => (readError && !summary && unreadText
      ? clusterViewUnreadSnapshot(readError, unreadText, selectedNamespace, search)
      : nodesError && summary && !Array.isArray(nodes)
        ? clusterViewNodesUnreadSnapshot(summary, nodesError, clusterViewReadText(nodesError, say, '/cluster/nodes'), selectedNamespace, search)
        : buildClusterViewSnapshot({ nodes, summary, selectedNamespace, search })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [nodes, summary, selectedNamespace, search, readError, unreadText, nodesError],
  )

  useAIContext(aiSnapshot, [aiSnapshot])
}
