// Gateways 페이지의 helper 함수 및 type
//
// frontend/src/pages/gateway/Gateways.tsx 의 parseAgeSeconds / formatAge /
// inferGatewayStatus / gatewayToRawJson + SortKey 타입 추출.
// inferGatewayStatus 는 목록·드로어가 같이 쓰는 conditionSummary 로 결정.

import type { GatewayInfo } from '@/services/api'
import { conditionSummary } from '@/components/resource-detail/gatewayDetail'

export type SortKey =
  | null
  | 'name'
  | 'namespace'
  | 'class'
  | 'status'
  | 'listeners'
  | 'routes'
  | 'addresses'
  | 'age'

export { ageSeconds as parseAgeSeconds, formatAge } from '@/utils/time'

export function inferGatewayStatus(conditions: any[]): string {
  return conditionSummary(conditions, 'Programmed', 'Accepted')
}

export function gatewayToRawJson(gateway: GatewayInfo): Record<string, unknown> {
  return {
    apiVersion: gateway.api_version || 'gateway.networking.k8s.io/v1',
    kind: 'Gateway',
    metadata: {
      name: gateway.name,
      namespace: gateway.namespace,
      labels: gateway.labels || {},
      annotations: gateway.annotations || {},
      finalizers: gateway.finalizers || [],
      creationTimestamp: gateway.created_at,
    },
    spec: {
      gatewayClassName: gateway.gateway_class_name || undefined,
      listeners: gateway.listeners || [],
    },
    status: {
      addresses: gateway.addresses || [],
      listeners: gateway.status_listeners || [],
      conditions: gateway.conditions || [],
    },
  }
}
