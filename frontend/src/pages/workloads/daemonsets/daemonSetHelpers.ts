// DaemonSets 페이지의 순수 helper 함수 / 타입 모음
//
// frontend/src/pages/workloads/DaemonSets.tsx 의 상단 4 함수 + rawJson 빌더 + SortKey 추출.
// 모두 순수 함수 (외부 상태 의존 X). watch event 정규화는 daemonSetWatchNormalize.ts.

import type { DaemonSetInfo } from '@/services/api'
import type { Tone } from '@/components/ui/badgeTone'

export type SortKey = null | 'name' | 'ready' | 'current' | 'desired' | 'updated' | 'available' | 'status' | 'images' | 'age'

export { ageSeconds as parseAgeSeconds, formatAge } from '@/utils/time'

// The server's rule (replicastatus.Of), for a row it could not convert: Idle with none wanted, Unavailable with none
// available, Degraded with fewer ready than wanted.
export function computeDaemonSetStatus(daemonset: { desired: number; ready: number; available: number }): string {
  const desired = daemonset.desired || 0
  if (desired === 0) return 'Idle'
  if ((daemonset.available || 0) === 0) return 'Unavailable'
  if ((daemonset.ready || 0) < desired) return 'Degraded'
  return 'Healthy'
}

export function getDaemonSetStatusColor(status: string): Tone {
  const lower = String(status || '').toLowerCase()
  if (lower.includes('healthy')) return 'positive'
  if (lower.includes('degraded')) return 'warning'
  if (lower.includes('idle')) return 'neutral'
  if (lower.includes('unavailable') || lower.includes('error') || lower.includes('failed')) return 'critical'
  return 'informative'
}

export function daemonSetToWorkloadRawJson(daemonset: DaemonSetInfo): Record<string, unknown> {
  return {
    apiVersion: 'apps/v1',
    kind: 'DaemonSet',
    metadata: {
      name: daemonset.name,
      namespace: daemonset.namespace,
      creationTimestamp: daemonset.created_at,
    },
    spec: {
      selector: { matchLabels: { app: daemonset.name } },
      template: {
        metadata: { labels: { app: daemonset.name } },
        spec: {
          nodeSelector: daemonset.node_selector || {},
          containers: (daemonset.images || []).map((image, idx) => ({
            name: `container-${idx + 1}`,
            image,
          })),
        },
      },
      updateStrategy: {
        type: 'RollingUpdate',
      },
    },
    status: {
      desiredNumberScheduled: daemonset.desired,
      currentNumberScheduled: daemonset.current,
      numberReady: daemonset.ready,
      updatedNumberScheduled: daemonset.updated,
      numberAvailable: daemonset.available,
      numberMisscheduled: daemonset.misscheduled,
      numberUnavailable: daemonset.unavailable,
    },
  }
}
