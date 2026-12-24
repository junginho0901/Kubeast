// Deployments 페이지의 순수 helper 함수 / 타입 모음
//
// frontend/src/pages/workloads/Deployments.tsx 의 상단 4 함수 + rawJson 빌더 + SortKey 추출.
// 모두 순수 함수 (외부 상태 의존 X). watch event 정규화는 deploymentWatchNormalize.ts.

import type { DeploymentInfo } from '@/services/api'
import type { Tone } from '@/components/ui/badgeTone'

export type SortKey = null | 'name' | 'ready' | 'updated' | 'available' | 'status' | 'image' | 'age'

export { ageSeconds as parseAgeSeconds, formatAge } from '@/utils/time'

export function computeDeploymentStatus(replicas: number, readyReplicas: number): string {
  if (readyReplicas === 0) return 'Unavailable'
  if (readyReplicas !== replicas) return 'Degraded'
  return 'Healthy'
}

// A Deployment's status and reason by its conditions, as k8s-service internal/deploystatus reads them: a row that comes
// with its object nested says the word every other row of the list says.
export function deploymentStatusOf(conditions: unknown): { status: string; reason: string } {
  const list: Array<{ type?: string; status?: string; reason?: string }> = Array.isArray(conditions) ? conditions : []
  const progressing = list.find((c) => c?.type === 'Progressing')
  if (progressing?.status === 'False') return { status: 'Failed', reason: progressing.reason ?? '' }
  const available = list.find((c) => c?.type === 'Available')
  return { status: available?.status === 'True' ? 'Available' : 'Progressing', reason: '' }
}

// status 단어 매핑: backend k8s-service-go/internal/k8s/deployments.go 는
// "Available" / "Progressing" / "Failed" 를, frontend 의 computeDeploymentStatus
// fallback 은 "Healthy" / "Degraded" / "Unavailable" 을 만들어내므로 양쪽 모두 매핑.
// "available" 은 "unavailable" 부분문자열이라 검사 순서 주의 (unavailable 먼저).
// A Deployment that wants replicas and has none available is Unavailable whatever its status text: the Progressing
// condition stays True for progressDeadlineSeconds (10 minutes) while no Pod becomes ready.
type ReplicaCounts = { replicas?: number | null; available_replicas?: number | null }
const noneAvailable = (c?: ReplicaCounts) => !!c && (c.replicas ?? 0) > 0 && (c.available_replicas ?? 0) === 0

export function getDeploymentStatusColor(status: string, counts?: ReplicaCounts): Tone {
  if (noneAvailable(counts)) return 'critical'
  const lower = String(status || '').toLowerCase()
  if (lower.includes('unavailable') || lower.includes('failed')) return 'critical'
  if (lower.includes('healthy') || lower.includes('available')) return 'positive'
  if (lower.includes('degraded') || lower.includes('progress')) return 'warning'
  return 'informative'
}

// summary 4 카드 (Total/Healthy/Degraded/Unavailable) 분류.
// getDeploymentStatusColor 와 같은 키워드 매핑 사용.
export function classifyDeploymentStatus(status: string, counts?: ReplicaCounts): 'healthy' | 'degraded' | 'unavailable' {
  if (noneAvailable(counts)) return 'unavailable'
  const lower = String(status || '').toLowerCase()
  if (lower.includes('unavailable') || lower.includes('failed')) return 'unavailable'
  if (lower.includes('healthy') || lower.includes('available')) return 'healthy'
  return 'degraded'
}

export function deploymentToWorkloadRawJson(deployment: DeploymentInfo): Record<string, unknown> {
  return {
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    metadata: {
      name: deployment.name,
      namespace: deployment.namespace,
      labels: deployment.labels || {},
      creationTimestamp: deployment.created_at,
    },
    spec: {
      replicas: deployment.replicas,
      selector: { matchLabels: deployment.selector || {} },
      template: {
        metadata: { labels: deployment.selector || {} },
        spec: {
          containers: deployment.image
            ? [{ name: deployment.name, image: deployment.image }]
            : [],
        },
      },
    },
    status: {
      readyReplicas: deployment.ready_replicas,
      availableReplicas: deployment.available_replicas,
      updatedReplicas: deployment.updated_replicas,
    },
  }
}
