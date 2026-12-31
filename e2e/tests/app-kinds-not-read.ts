// What `kinds_not_read` of the Applications answers may hold for a reader: names of the kinds the screens read and, for a
// reader given some namespaces, those namespaces only.

export const APP_ROUTES = /^\/api\/v1\/cluster\/applications(\/objects)?\?/

const KINDS = new Set([
  'Deployment', 'StatefulSet', 'DaemonSet', 'Rollout', 'CronJob', 'Job', 'ReplicaSet', 'Pod', 'Service', 'Ingress', 'PersistentVolumeClaim',
  'HorizontalPodAutoscaler', 'PodDisruptionBudget', 'NetworkPolicy', 'Gateway', 'HTTPRoute', 'GRPCRoute', 'ConfigMap', 'Secret',
  'ServiceAccount', 'Role', 'RoleBinding', 'PersistentVolume', 'StorageClass', 'IngressClass', 'GatewayClass', 'ClusterRole',
  'ClusterRoleBinding', 'ValidatingWebhookConfiguration', 'MutatingWebhookConfiguration', 'PriorityClass', 'CustomResourceDefinition', 'Namespace',
])

export function badKindsNotRead(json: unknown, given?: string[]): string | undefined {
  const list = ((json ?? {}) as { kinds_not_read?: unknown }).kinds_not_read
  if (list === undefined) return undefined
  if (!Array.isArray(list)) return '$.kinds_not_read is not a list'
  for (const item of list as Record<string, unknown>[]) {
    const { kind, namespaces = [], ...rest } = item ?? {}
    if (Object.keys(rest).length) return '$.kinds_not_read[] holds more than a kind and namespaces'
    if (typeof kind !== 'string' || !KINDS.has(kind)) return '$.kinds_not_read[].kind is not a kind the screens read'
    if (!Array.isArray(namespaces) || !namespaces.every((n) => typeof n === 'string' && (!given || given.includes(n)))) {
      return '$.kinds_not_read[].namespaces holds a namespace the reader was not given'
    }
  }
  return undefined
}
