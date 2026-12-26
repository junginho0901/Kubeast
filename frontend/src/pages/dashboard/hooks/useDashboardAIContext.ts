import { useMemo } from 'react'
import { useAIContext } from '@/hooks/useAIContext'
import type { PodPage } from '@/services/api'
import { failureText } from '@/utils/failureText'
import { nodeAttention, nodeReadiness } from '@/utils/nodeStatus'

// Floating AI assistant 의 "현재 화면 컨텍스트" snapshot 을 빌드하고
// useAIContext 로 등록하는 hook. Dashboard.tsx 의 80줄 inline useMemo +
// useAIContext call 을 분리.
//
// 반환값 없음 — useAIContext 의 부수효과 (전역 컨텍스트 register) 가 목적.

interface Params {
  overview: any
  // the overview read's error while it is failed: the last answer stays beside it, and the summary cards show "—"
  overviewError?: unknown
  nodes: any
  topResources: any
  problemPods: PodPage | undefined
}

export function useDashboardAIContext({ overview, overviewError, nodes, topResources, problemPods }: Params): void {
  const aiSnapshot = useMemo(() => {
    if (!overview && !overviewError) return null
    // a namespace-limited grant: the scoped overview's 0 nodes and PVs mean "not counted", as the cards' "—" says
    const scoped = overview?.scoped === true
    // unless the node list was read with a grant of its own: then the nodes are known, PVs still not
    const nodesRead = Array.isArray(nodes) && nodes.length > 0
    // the widgets with reads of their own
    const widgets = {
      ...(Array.isArray(nodes) && !(scoped && nodes.length === 0) ? nodePart(nodes) : {}),
      // 화면 우측 위젯: Top 5 Pods / Top 3 Nodes (CPU·Memory 사용량 상위). A part with no rows the cluster refused or
      // failed shows that in their place (DashboardTopResources), so it goes as that with the reason, not as no rows.
      ...topPart('top_pods', topResources?.top_pods, topResources?.pod_metrics_refused, topResources?.pod_metrics_error, 5, (p: any) => ({
        name: p.name,
        namespace: p.namespace,
        cpu: p.cpu,
        memory: p.memory,
        cpu_percent: p.cpu_percent,
        memory_percent: p.memory_percent,
      })),
      ...(topResources?.top_pods?.length ? { top_pods_ranked_by: 'CPU: a pod using much memory and little CPU is not listed' } : {}),
      ...topPart('top_nodes', topResources?.top_nodes, topResources?.node_metrics_refused, topResources?.node_metrics_error, 3, (n: any) => ({
        name: n.name,
        cpu: n.cpu,
        memory: n.memory,
        cpu_percent: n.cpu_percent,
        memory_percent: n.memory_percent,
      })),
      // the problem pods, errors then warnings first (the server's sort=health), and how many there are by
      // card colour — the whole cluster's, not only what a window has loaded
      failed_pods: problemPods
        ? problemPods.items
            .filter((p) => !['Running', 'Completed', 'Succeeded'].includes(p.status))
            .map((p) => ({ name: p.name, namespace: p.namespace, phase: p.phase, status: p.status, restart_count: p.restart_count }))
        : undefined,
      pod_health: problemPods?.stats.health,
    }

    if (overviewError) {
      const notRead = overviewNotRead(overviewError)
      return {
        source: 'base' as const,
        summary: notRead.summary,
        data: { ...(overview?.cluster_version ? { cluster: { version: overview.cluster_version } } : {}), ...notRead.fields, ...widgets },
      }
    }

    const podStatus = overview.pod_status || {}
    const running = podStatus['Running'] ?? 0
    const total = overview.total_pods ?? 0
    // a finished Job's pod is Succeeded, not a problem
    const unhealthy = total - running - (podStatus['Succeeded'] ?? 0)
    const prefix = unhealthy > 0 ? '⚠️ ' : ''
    const nodeLabel = scoped
      ? nodesRead
        ? `nodes: ${nodes.length}, PVs not counted (namespace-limited access)`
        : 'nodes and PVs not counted (namespace-limited access)'
      : typeof overview.node_count === 'number'
        ? `nodes: ${overview.node_count}`
        : 'no node information'
    // pods the caller's identity may not list are not counted (null), not "0 pods"
    const podLabel = overview.total_pods === null ? 'no permission to list Pods' : `Pod ${running}/${total} Running${unhealthy > 0 ? `, problem ${unhealthy}` : ''}`
    const summary = `${prefix}cluster — ${nodeLabel}, ${podLabel}`

    const interpretations: string[] = []
    for (const [phase, count] of Object.entries(podStatus)) {
      if (phase !== 'Running' && phase !== 'Succeeded' && (count as number) > 0) {
        interpretations.push(`⚠️ ${count} Pod(s) in ${phase}`)
      }
    }

    return {
      source: 'base' as const,
      summary,
      data: {
        cluster: {
          version: overview.cluster_version,
          node_count: scoped ? (nodesRead ? nodes.length : null) : overview.node_count,
          total_namespaces: overview.total_namespaces,
          total_pods: overview.total_pods,
          total_services: overview.total_services,
          total_deployments: overview.total_deployments,
          total_pvcs: overview.total_pvcs,
          total_pvs: scoped ? null : overview.total_pvs,
          ...(scoped ? { not_counted: `${nodesRead ? 'total_pvs' : 'node_count and total_pvs'}: cluster-wide kinds are not counted for a namespace-limited grant; they are unknown, not zero` } : {}),
          refused: overview.refused,
        },
        pod_status: podStatus,
        ...widgets,
        ...(interpretations.length > 0 ? { interpretations } : {}),
      },
    }
  }, [overview, overviewError, nodes, topResources, problemPods])

  useAIContext(aiSnapshot, [aiSnapshot])
}

// Ten nodes in the card's order (not Ready first), with how many there are and how many are not Ready.
function nodePart(nodes: Array<{ name: string; status: string }>): Record<string, unknown> {
  return {
    nodes: [...nodes].sort((a, b) => nodeAttention(a.status) - nodeAttention(b.status)).slice(0, 10).map((n) => ({ name: n.name, status: n.status })),
    nodes_total: nodes.length,
    nodes_not_ready: nodes.filter((n) => nodeReadiness(n.status) !== 'Ready').length,
  }
}

// The overview read that did not answer, as the summary cards show it ("—", no number of an earlier answer): a
// refusal (403) with the server's reason, else the status (none when no answer came) and the reason.
export function overviewNotRead(err: unknown): { summary: string; fields: Record<string, unknown> } {
  const status = (err as { response?: { status?: unknown } } | null | undefined)?.response?.status
  const reason = failureText(err)
  if (status === 403) return { summary: `cluster summary — no permission to view: ${reason}`, fields: { cluster_refused: reason } }
  return { summary: `cluster summary — could not load: ${reason}`, fields: { cluster_failed: typeof status === 'number' ? { status, reason } : { reason } } }
}

// One of the top widgets as its card shows it: its rows, else the cluster's refusal (`<key>_refused`) or the read's
// failure (`<key>_error`) with the reason, else no rows.
export function topPart(
  key: 'top_pods' | 'top_nodes',
  rows: unknown,
  refused: boolean | undefined,
  error: string | undefined,
  limit: number,
  pick: (row: any) => Record<string, unknown>,
): Record<string, unknown> {
  if (!Array.isArray(rows)) return {}
  if (rows.length > 0) return { [key]: rows.slice(0, limit).map(pick) }
  if (refused) return { [`${key}_refused`]: { reason: error ?? '' } }
  if (error) return { [`${key}_error`]: { reason: error } }
  return { [key]: [] }
}
