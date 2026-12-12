import { useMemo } from 'react'
import { useAIContext } from '@/hooks/useAIContext'
import type { PodPage } from '@/services/api'
import { failureText } from '@/utils/failureText'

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
    // the widgets with reads of their own
    const widgets = {
      nodes: Array.isArray(nodes)
        ? (nodes as Array<{ name: string; status: string }>).slice(0, 10).map((n) => ({
            name: n.name,
            status: n.status,
          }))
        : undefined,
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
    const unhealthy = total - running
    const prefix = unhealthy > 0 ? '⚠️ ' : ''
    const nodeLabel = typeof overview.node_count === 'number'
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
          node_count: overview.node_count,
          total_namespaces: overview.total_namespaces,
          total_pods: overview.total_pods,
          total_services: overview.total_services,
          total_deployments: overview.total_deployments,
          total_pvcs: overview.total_pvcs,
          total_pvs: overview.total_pvs,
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
