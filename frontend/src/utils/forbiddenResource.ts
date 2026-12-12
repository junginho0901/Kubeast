// Names the resource kind behind a cluster API path, for the "no permission",
// "not installed" and "could not load" notices: /cluster/roles/all → "Role",
// /cluster/namespaces/web/rolebindings → "RoleBinding", /cluster/helm/releases
// → "Helm release". Kubernetes kinds stay English in every locale (the screen
// names do too). Unknown shapes fall back to the first path segment after
// /cluster/.
const KIND_LABELS: Record<string, string> = {
  pods: 'Pod',
  deployments: 'Deployment',
  statefulsets: 'StatefulSet',
  daemonsets: 'DaemonSet',
  replicasets: 'ReplicaSet',
  jobs: 'Job',
  cronjobs: 'CronJob',
  services: 'Service',
  endpoints: 'Endpoints',
  endpointslices: 'EndpointSlice',
  ingresses: 'Ingress',
  ingressclasses: 'IngressClass',
  policyreports: 'PolicyReport',
  networkpolicies: 'NetworkPolicy',
  configmaps: 'ConfigMap',
  secrets: 'Secret',
  hpas: 'HorizontalPodAutoscaler',
  vpas: 'VerticalPodAutoscaler',
  pdbs: 'PodDisruptionBudget',
  priorityclasses: 'PriorityClass',
  runtimeclasses: 'RuntimeClass',
  leases: 'Lease',
  resourcequotas: 'ResourceQuota',
  limitranges: 'LimitRange',
  mutatingwebhookconfigurations: 'MutatingWebhookConfiguration',
  validatingwebhookconfigurations: 'ValidatingWebhookConfiguration',
  validatingadmissionpolicies: 'ValidatingAdmissionPolicy',
  mutatingadmissionpolicies: 'MutatingAdmissionPolicy',
  pvcs: 'PersistentVolumeClaim',
  pvs: 'PersistentVolume',
  storageclasses: 'StorageClass',
  volumeattachments: 'VolumeAttachment',
  serviceaccounts: 'ServiceAccount',
  roles: 'Role',
  rolebindings: 'RoleBinding',
  clusterroles: 'ClusterRole',
  clusterrolebindings: 'ClusterRoleBinding',
  nodes: 'Node',
  namespaces: 'Namespace',
  events: 'Event',
  crds: 'CustomResourceDefinition',
  gateways: 'Gateway',
  gatewayclasses: 'GatewayClass',
  httproutes: 'HTTPRoute',
  grpcroutes: 'GRPCRoute',
  referencegrants: 'ReferenceGrant',
  backendtlspolicies: 'BackendTLSPolicy',
  deviceclasses: 'DeviceClass',
  resourceclaims: 'ResourceClaim',
  resourceclaimtemplates: 'ResourceClaimTemplate',
  resourceslices: 'ResourceSlice',
}

export function forbiddenResourceFromUrl(url: string): string {
  const path = url.replace(/^https?:\/\/[^/]+/, '').split('?')[0]
  const parts = path.replace(/^\/api\/v1/, '').replace(/^\/cluster\//, '').split('/').filter(Boolean)
  if (parts.length === 0) return 'cluster resources'
  if (parts[0] === 'namespaces') {
    // /namespaces/{ns}/{kind}[/...]: the kind follows the namespace; a bare
    // /namespaces list is the namespaces themselves
    return parts.length >= 3 ? label(parts[2]) : 'Namespace'
  }
  if (parts[0] === 'helm') return 'Helm release'
  if (parts[0] === 'custom-resources') return 'custom resources'
  if (parts[0] === 'gateway-policies') return 'gateway policies'
  return label(parts[0])
}

const label = (segment: string) => KIND_LABELS[segment] || segment

// The lists the server answers "not installed" for (ListIfServed) that are Kubernetes' own APIs, not a CRD: a cluster
// without one runs a version before the API or has it turned off (--runtime-config, a feature gate).
const BUILTIN_SEGMENTS = new Set([
  'deviceclasses', 'resourceclaims', 'resourceclaimtemplates', 'resourceslices',
  'validatingadmissionpolicies', 'mutatingadmissionpolicies',
])

/** The list segment is a built-in Kubernetes API that a cluster may not serve (no CRD to install). */
export function isBuiltinApi(segment: string): boolean {
  return BUILTIN_SEGMENTS.has(segment)
}

/** The list's API segment a table keys on: /cluster/vpas/all → "vpas", /cluster/namespaces/web/rolebindings → "rolebindings". */
export function listSegmentFromUrl(url: string): string {
  const path = url.replace(/^https?:\/\/[^/]+/, '').split('?')[0]
  const parts = path.replace(/^\/api\/v1/, '').replace(/^\/cluster\//, '').split('/').filter(Boolean)
  if (parts.length === 0) return ''
  if (parts[0] === 'namespaces') return parts.length >= 3 ? parts[2] : 'namespaces'
  return parts[0]
}

/** The namespace a /namespaces/{ns}/{kind}… path reads, null for a read across the cluster. */
export function listNamespaceFromUrl(url: string): string | null {
  const path = url.replace(/^https?:\/\/[^/]+/, '').split('?')[0]
  const parts = path.replace(/^\/api\/v1/, '').replace(/^\/cluster\//, '').split('/').filter(Boolean)
  return parts[0] === 'namespaces' && parts.length >= 3 ? parts[1] : null
}

// The kinds a watch names otherwise than the REST list it feeds does.
const LIST_OF_KIND: Record<string, string> = {
  customresourcedefinitions: 'crds',
  persistentvolumes: 'pvs',
  persistentvolumeclaims: 'pvcs',
  horizontalpodautoscalers: 'hpas',
  verticalpodautoscalers: 'vpas',
  poddisruptionbudgets: 'pdbs',
}

/** The list segment of the kind a watch path follows: /apis/autoscaling/v2/namespaces/web/horizontalpodautoscalers → "hpas". */
export function listSegmentOfWatchPath(path: string): string {
  const bare = path.split('?')[0]
  const kind = bare.slice(bare.lastIndexOf('/') + 1)
  return LIST_OF_KIND[kind] ?? kind
}

/**
 * The address of the list a watch path follows as the list stores key a read of it, its segment and namespace:
 * /apis/apps/v1/namespaces/web/deployments → /cluster/namespaces/web/deployments, /apis/apps/v1/deployments → /cluster/deployments.
 */
export function listUrlOfWatchPath(path: string): string {
  const parts = path.split('?')[0].split('/').filter(Boolean)
  const segment = listSegmentOfWatchPath(path)
  return parts.length >= 3 && parts[parts.length - 3] === 'namespaces'
    ? `/cluster/namespaces/${parts[parts.length - 2]}/${segment}`
    : `/cluster/${segment}`
}

/** Dedupes and sorts resource names for display: "Role, RoleBinding". */
export function joinResources(names: Iterable<string>): string {
  return Array.from(new Set(names)).sort().join(', ')
}
