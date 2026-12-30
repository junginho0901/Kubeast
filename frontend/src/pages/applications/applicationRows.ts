// What the two Applications screens show of the server's answers: nothing is decided here that the server decided.

import type { Tr } from '@/utils/appFilter'
import type { AppKindNotRead, AppObject, AppRow, ApplicationList, AppStatus, AppStoppedWhy, AppObjectRef, ResourceGraphGroupName } from '@/services/api'
import type { StateDef } from '@/pages/workloads/stateCards'
import { appLabels, appSourceText } from '@/utils/appNames'

export type { Tr }

/** The list updates by itself only up to this many objects read, as the other lists do (useWatchChanges LIVE_ROWS_MAX). */
export const APPLICATIONS_LIVE_MAX = 2000
export const APPLICATIONS_EVERY_MS = 60_000

export const refreshEvery = (list: ApplicationList | undefined): number | false =>
  list && list.objects_read <= APPLICATIONS_LIVE_MAX ? APPLICATIONS_EVERY_MS : false

/** The most namespaces a link writes: the address cuts a longer list (useNamespaceParam). */
export const LINK_NAMESPACES_MAX = 20

export function namespaceParam(namespaces: readonly string[]): string {
  return namespaces.length > 0 && namespaces.length <= LINK_NAMESPACES_MAX ? namespaces.join(',') : ''
}

export function appAddress(key: string, namespaces: readonly string[]): string {
  const ns = namespaceParam(namespaces)
  return `/applications/view?app=${encodeURIComponent(key)}${ns ? `&namespace=${encodeURIComponent(ns)}` : ''}`
}

export function graphAddress(namespaces: readonly string[]): string {
  const ns = namespaceParam(namespaces)
  return `/cluster/resource-graph?${ns ? `namespace=${encodeURIComponent(ns)}&` : ''}group=app`
}

// the lists an application's object or the "No application" line leads to, each with the application filter
const LIST_PAGES: Record<string, { name: string; path: string; cluster?: true }> = {
  Pod: { name: 'Pods', path: 'workloads/pods' },
  Deployment: { name: 'Deployments', path: 'workloads/deployments' },
  StatefulSet: { name: 'StatefulSets', path: 'workloads/statefulsets' },
  DaemonSet: { name: 'DaemonSets', path: 'workloads/daemonsets' },
  ReplicaSet: { name: 'ReplicaSets', path: 'workloads/replicasets' },
  Job: { name: 'Jobs', path: 'workloads/jobs' },
  CronJob: { name: 'CronJobs', path: 'workloads/cronjobs' },
  HorizontalPodAutoscaler: { name: 'HPAs', path: 'workloads/hpas' },
  VerticalPodAutoscaler: { name: 'VPAs', path: 'workloads/vpas' },
  PodDisruptionBudget: { name: 'PDBs', path: 'workloads/pdbs' },
  Service: { name: 'Services', path: 'network/services' },
  Endpoints: { name: 'Endpoints', path: 'network/endpoints' },
  EndpointSlice: { name: 'EndpointSlices', path: 'network/endpointslices' },
  Ingress: { name: 'Ingresses', path: 'network/ingresses' },
  IngressClass: { name: 'IngressClasses', path: 'network/ingressclasses', cluster: true },
  NetworkPolicy: { name: 'NetworkPolicies', path: 'network/networkpolicies' },
  Gateway: { name: 'Gateways', path: 'gateway/gateways' },
  GatewayClass: { name: 'GatewayClasses', path: 'gateway/gatewayclasses', cluster: true },
  HTTPRoute: { name: 'HTTPRoutes', path: 'gateway/httproutes' },
  GRPCRoute: { name: 'GRPCRoutes', path: 'gateway/grpcroutes' },
  ReferenceGrant: { name: 'ReferenceGrants', path: 'gateway/referencegrants' },
  BackendTLSPolicy: { name: 'BackendTLSPolicies', path: 'gateway/backendtlspolicies' },
  PersistentVolumeClaim: { name: 'PersistentVolumeClaims', path: 'storage?tab=pvcs' },
  PersistentVolume: { name: 'PersistentVolumes', path: 'storage?tab=pvs', cluster: true },
  StorageClass: { name: 'StorageClasses', path: 'storage?tab=storageclasses', cluster: true },
  ConfigMap: { name: 'ConfigMaps', path: 'configuration/configmaps' },
  Secret: { name: 'Secrets', path: 'configuration/secrets' },
  ServiceAccount: { name: 'ServiceAccounts', path: 'security/serviceaccounts' },
  Role: { name: 'Roles', path: 'security/roles' },
  RoleBinding: { name: 'RoleBindings', path: 'security/rolebindings' },
  ClusterRole: { name: 'ClusterRoles', path: 'security/clusterroles', cluster: true },
  ClusterRoleBinding: { name: 'ClusterRoleBindings', path: 'security/clusterrolebindings', cluster: true },
  ResourceClaim: { name: 'ResourceClaims', path: 'gpu/resourceclaims' },
  ResourceClaimTemplate: { name: 'ResourceClaimTemplates', path: 'gpu/resourceclaimtemplates' },
  ResourceQuota: { name: 'ResourceQuotas', path: 'cluster/resourcequotas' },
  LimitRange: { name: 'LimitRanges', path: 'cluster/limitranges' },
  Lease: { name: 'Leases', path: 'cluster/leases' },
  PriorityClass: { name: 'PriorityClasses', path: 'cluster/priorityclasses', cluster: true },
  RuntimeClass: { name: 'RuntimeClasses', path: 'cluster/runtimeclasses', cluster: true },
  MutatingWebhookConfiguration: { name: 'MutatingWebhookConfigurations', path: 'cluster/mutatingwebhookconfigurations', cluster: true },
  ValidatingWebhookConfiguration: { name: 'ValidatingWebhookConfigurations', path: 'cluster/validatingwebhookconfigurations', cluster: true },
  ValidatingAdmissionPolicy: { name: 'ValidatingAdmissionPolicies', path: 'cluster/validatingadmissionpolicies', cluster: true },
  MutatingAdmissionPolicy: { name: 'MutatingAdmissionPolicies', path: 'cluster/mutatingadmissionpolicies', cluster: true },
  CustomResourceDefinition: { name: 'CustomResourceDefinitions', path: 'custom-resources/groups', cluster: true },
}

export const LIST_KINDS = Object.keys(LIST_PAGES)

/** The screen name of the kind's list, or undefined for a kind with no list that filters. */
export const listName = (kind: string): string | undefined => LIST_PAGES[kind]?.name

/** The kind's list cut to the application. Past 20 namespaces none is written: the list cuts an address at 20. */
export function listAddress(kind: string, app: string, namespaces: readonly string[]): string | undefined {
  const page = LIST_PAGES[kind]
  if (!page) return undefined
  const ns = page.cluster ? '' : namespaceParam(namespaces)
  const params = new URLSearchParams(ns ? { namespace: ns, app } : { app })
  return `/${page.path}${page.path.includes('?') ? '&' : '?'}${params}`
}

export const podsAddress = (app: string, namespaces: readonly string[]): string => listAddress('Pod', app, namespaces)!

/** The name each row is shown by: those sharing a name say which they are, compared over this answer only. */
export function rowLabels(rows: readonly AppRow[]): Record<string, string> {
  const names: Record<string, ResourceGraphGroupName> = {}
  for (const r of rows) names[r.key] = { name: r.name, namespace: r.namespace, source: r.source, installation: r.installation }
  return appLabels(names)
}

export const STATE_IDS = ['error', 'warning', 'healthy', 'nostatus'] as const

const bucket = (status: AppStatus): (typeof STATE_IDS)[number] => (status === 'unknown' || status === 'none' ? 'nostatus' : status)

export const APP_STATES: readonly StateDef<AppRow>[] = STATE_IDS.map((id) => ({ id, matches: (r: AppRow) => bucket(r.status) === id }))

export function statusWord(status: AppStatus | undefined, tr: Tr): string {
  if (status === 'error') return tr('applications.status.error', 'Error')
  if (status === 'warning') return tr('applications.status.warning', 'Warning')
  if (status === 'healthy') return tr('applications.status.healthy', 'Healthy')
  return '–'
}

// with objects in two namespaces or more, two of one name are told apart
function stoppedText(s: AppObjectRef, several: boolean, tr: Tr): string {
  const o = { kind: s.kind, name: several ? `${s.namespace}/${s.name}` : s.name }
  if (s.why === 'suspended') return tr('applications.help.suspended', '{{kind}} {{name}} is suspended.', o)
  if (s.why === 'no_nodes') return tr('applications.help.noNodes', '{{kind}} {{name}} matches no node.', o)
  return tr('applications.help.scaled', '{{kind}} {{name}} is scaled to 0.', o)
}

// a long list is cut: three names and how many more
const some = (names: readonly string[]) => (names.length > 3 ? `${names.slice(0, 3).join(', ')} +${names.length - 3}` : names.join(', '))

export function kindNotReadText(k: AppKindNotRead, tr: Tr): string {
  return k.namespaces?.length
    ? tr('applications.notRead.in', '{{kind}} was not read in {{namespaces}}.', { kind: k.kind, namespaces: some(k.namespaces) })
    : tr('applications.notRead.anywhere', '{{kind}} was not read.', { kind: k.kind })
}

/** One line for each set of namespaces, so that twenty refused kinds do not take twenty lines. */
export function kindsNotReadLines(kinds: readonly AppKindNotRead[], tr: Tr): string[] {
  const sets = new Map<string, AppKindNotRead[]>()
  for (const k of kinds) {
    const key = (k.namespaces ?? []).join(',')
    sets.set(key, [...(sets.get(key) ?? []), k])
  }
  return [...sets.values()].map((set) => {
    if (set.length === 1) return kindNotReadText(set[0], tr)
    const names = set.map((k) => k.kind).join(', ')
    const { namespaces } = set[0]
    return namespaces?.length
      ? tr('applications.notRead.kindsIn', 'Not read in {{namespaces}}: {{kinds}}.', { namespaces: some(namespaces), kinds: names })
      : tr('applications.notRead.kinds', 'Not read: {{kinds}}.', { kinds: names })
  })
}

// the server's ending for the status of an object whose owner's kind was not read
const NOT_READ = ' was not read'

// The words of a reason that no list shows are said in words; any other is the status a list shows.
export function reasonWords(status: string, tr: Tr): string {
  if (status === 'LastRunNotSucceeded') return tr('applications.reason.lastRun', 'its last run did not succeed')
  if (status === 'PodsNotReady') return tr('applications.reason.podsNotReady', 'its pods are not ready')
  if (status === 'Pods were not read') return tr('applications.reason.podsNotRead', 'its pods were not read')
  if (status === 'LastRunResultNotKept') return tr('applications.reason.lastRunNotKept', 'the result of its last run may not have been kept')
  if (status === 'PreviousRunResultNotKept') return tr('applications.reason.previousRunNotKept', 'the result of its run before this one may not have been kept')
  if (status.endsWith(NOT_READ)) return tr('applications.reason.notRead', '{{kind}} was not read', { kind: status.slice(0, -NOT_READ.length) })
  // Kubernetes' own words and the list words stay as they are
  return status
}

/** The kinds that, not read, can leave a status unknown. */
export const STATUS_KINDS = ['Deployment', 'StatefulSet', 'DaemonSet', 'Rollout', 'CronJob', 'Job', 'Pod', 'ReplicaSet']

type Told = { status?: AppStatus; reason?: AppObjectRef; stopped?: AppObjectRef[]; stopped_total?: number; namespaces?: readonly string[] }

/**
 * Why the status reads as it does, one sentence each. A "–" says which of the three it is: not known, stopped, or
 * nothing with a status.
 */
export function statusHelp(a: Told, kindsNotRead: readonly AppKindNotRead[], tr: Tr): string[] {
  const out: string[] = []
  const reason = a.reason
  if (a.status === 'unknown') {
    let why: string
    if (reason?.status === 'LastRunResultNotKept') why = tr('applications.help.resultNotKept', 'The result of the last run of CronJob {{name}} may not have been kept.', { name: reason.name })
    else if (reason?.status === 'PreviousRunResultNotKept') why = tr('applications.help.previousNotKept', 'The result of the run of CronJob {{name}} before this one may not have been kept.', { name: reason.name })
    else if (reason?.status?.endsWith(NOT_READ)) why = tr('applications.help.ownerNotRead', 'The {{owner}} that owns {{kind}} {{name}} was not read.', { owner: reason.status.slice(0, -NOT_READ.length), kind: reason.kind, name: reason.name })
    else if (reason) why = tr('applications.help.noKnownStatus', '{{kind}} {{name}} does not say a status that is known.', { kind: reason.kind, name: reason.name })
    else why = kindsNotReadLines(kindsNotRead.filter((k) => STATUS_KINDS.includes(k.kind)), tr).join(' ')
    out.push(why ? tr('applications.help.unknown', 'Status not known: {{why}}', { why }) : tr('applications.help.unknownPlain', 'Status not known.'))
  } else if ((a.status === 'error' || a.status === 'warning') && reason) {
    out.push(reason.status
      ? tr('applications.help.reason', '{{kind}} {{name}}: {{why}}.', { kind: reason.kind, name: reason.name, why: reasonWords(reason.status, tr) })
      : `${reason.kind} ${reason.name}`)
    // a workload's own word may be only "Failed": the server gives the word of a failing Pod it owns
    if (reason.pod_status) out.push(tr('applications.help.podReason', 'Pod reason: {{why}}.', { why: reasonWords(reason.pod_status, tr) }))
  }
  const stopped = a.stopped ?? []
  if (a.status === 'none') {
    out.push(stopped.length ? tr('applications.help.stoppedAll', 'Stopped.') : tr('applications.help.nothing', 'Nothing here has a status.'))
  }
  for (const s of stopped) out.push(stoppedText(s, (a.namespaces?.length ?? 0) > 1, tr))
  const more = (a.stopped_total ?? stopped.length) - stopped.length
  if (more > 0) out.push(tr('applications.help.moreStopped', 'Stopped objects not named here: {{count}}.', { count: more }))
  return out
}

// problems first; within "–" what is not known, then what is stopped, then what has no status
function rank(r: AppRow): number {
  if (r.status === 'error') return 0
  if (r.status === 'warning') return 1
  if (r.status === 'unknown') return 2
  if (r.status === 'none') return r.stopped.length ? 3 : 4
  return 5
}

export const workloadCount = (r: AppRow): number => Object.values(r.workloads).reduce((a, b) => a + b, 0)

export type SortKey = 'name' | 'source' | 'namespace' | 'status' | 'workloads' | 'pods' | 'services' | 'ingresses' | 'pvcs'

export function sortRows(rows: readonly AppRow[], labels: Record<string, string>, key: SortKey | null, dir: 'asc' | 'desc'): AppRow[] {
  const name = (r: AppRow) => labels[r.key] ?? r.name
  const problems = (a: AppRow, b: AppRow) => rank(a) - rank(b) || b.pods.error - a.pods.error || name(a).localeCompare(name(b))
  if (!key) return [...rows].sort(problems)
  const value = (r: AppRow): string | number => {
    switch (key) {
      case 'name': return name(r)
      case 'source': return r.source
      case 'namespace': return r.namespaces.join(',')
      case 'status': return rank(r)
      case 'workloads': return workloadCount(r)
      case 'pods': return r.pods.total ? r.pods.ready / r.pods.total : -1
      default: return r[key]
    }
  }
  const sign = dir === 'asc' ? 1 : -1
  return [...rows].sort((a, b) => {
    const x = value(a)
    const y = value(b)
    const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))
    return c * sign || name(a).localeCompare(name(b))
  })
}

export function searchRows(rows: readonly AppRow[], labels: Record<string, string>, search: string): AppRow[] {
  const q = search.trim().toLowerCase()
  if (!q) return [...rows]
  return rows.filter((r) => (labels[r.key] ?? r.name).toLowerCase().includes(q) || r.namespaces.some((n) => n.toLowerCase().includes(q)))
}

/**
 * Whether a kind has no count for an application in `namespaces`: read nowhere (no namespaces told), or refused in every
 * one of the application's. Its cell is "–", not 0.
 */
export const unreadFor = (kinds: readonly AppKindNotRead[], kind: string, namespaces: readonly string[]): boolean =>
  kinds.some((k) => k.kind === kind && (!k.namespaces?.length || (namespaces.length > 0 && namespaces.every((n) => k.namespaces!.includes(n)))))

// the kinds every cluster has that a status is decided from
const CORE_STATUS_KINDS = ['Deployment', 'StatefulSet', 'DaemonSet', 'CronJob', 'Job', 'Pod']

/** An answer with no application and something not read: an empty list and a 0 would say there are none. */
export const emptyUnread = (list: ApplicationList): boolean => list.applications.length === 0 && list.kinds_not_read.length > 0

/**
 * Such an answer where none of those kinds was read anywhere chosen. With nothing chosen a kind refused in some
 * namespaces cannot be told to be refused in all of them.
 */
export const nothingRead = (list: ApplicationList, chosen: readonly string[]): boolean =>
  emptyUnread(list) && CORE_STATUS_KINDS.every((kind) => list.kinds_not_read.some((k) =>
    k.kind === kind && (!k.namespaces?.length || (chosen.length > 0 && chosen.every((ns) => k.namespaces?.includes(ns))))))

export const WORKLOAD_KINDS = ['Deployment', 'StatefulSet', 'DaemonSet', 'Rollout', 'CronJob', 'Job']

export const countsText = (counts: Record<string, number>): string =>
  Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)).map(([k, n]) => `${k} ${n}`).join(', ')

export const countsTotal = (counts: Record<string, number>): number => Object.values(counts).reduce((a, b) => a + b, 0)

export const OBJECT_GROUPS = [
  { id: 'workloads', label: 'Workloads', kinds: ['Deployment', 'StatefulSet', 'DaemonSet', 'CronJob', 'Job', 'Rollout', 'HorizontalPodAutoscaler', 'PodDisruptionBudget'] },
  { id: 'pods', label: 'Pods', kinds: ['Pod'] },
  { id: 'network', label: 'Network', kinds: ['Service', 'Ingress', 'NetworkPolicy', 'Gateway', 'HTTPRoute', 'GRPCRoute', 'IngressClass', 'GatewayClass'] },
  { id: 'configuration', label: 'Configuration', kinds: ['ConfigMap', 'Secret'] },
  { id: 'storage', label: 'Storage', kinds: ['PersistentVolumeClaim', 'PersistentVolume', 'StorageClass'] },
  { id: 'access', label: 'Access and others', kinds: [] as string[] },
] as const

/** The six groups with their objects, by kind, namespace and name; a kind of none of the five goes to the last. */
// A kind the server cut (counts says more than are here) keeps the server's order.
export function groupObjects(objects: readonly AppObject[], counts: Readonly<Record<string, number>> = {}) {
  const last = OBJECT_GROUPS[OBJECT_GROUPS.length - 1].id
  const of = (kind: string) => OBJECT_GROUPS.find((g) => (g.kinds as readonly string[]).includes(kind))?.id ?? last
  const listed = new Map<string, number>()
  for (const o of objects) listed.set(o.kind, (listed.get(o.kind) ?? 0) + 1)
  const cut = (o: AppObject) => (counts[o.kind] ?? 0) > listed.get(o.kind)!
  const order = (a: AppObject, b: AppObject) =>
    a.kind.localeCompare(b.kind) || (cut(a) ? 0 : (a.namespace ?? '').localeCompare(b.namespace ?? '') || a.name.localeCompare(b.name))
  return OBJECT_GROUPS.map((g) => ({ ...g, objects: objects.filter((o) => of(o.kind) === g.id).sort(order) })).filter((g) => g.objects.length > 0)
}

/** The word beside a "–" that tells it apart on screen: not known, stopped, or (none) nothing with a status. */
export function dashWord(a: Told, tr: Tr): string {
  if (a.status === 'unknown') return tr('applications.dash.unknown', 'Not known')
  if (a.status === 'none' && a.stopped?.length) return tr('applications.dash.stopped', 'Stopped')
  return ''
}

/** The source with what tells this application from another of its name: the answer's own values only. */
export function sourceText(a: { source: ResourceGraphGroupName['source']; namespace?: string; installation?: string }, tr: Tr): string {
  const source = appSourceText(a.source)
  if (a.source === 'argocd') return a.installation ? `${source} (${a.installation})` : source
  if (!a.namespace) return source
  return a.source === 'helm'
    ? tr('applications.releaseNamespace', '{{source}}, release namespace {{namespace}}', { source, namespace: a.namespace })
    : tr('applications.sourceNamespace', '{{source}}, namespace {{namespace}}', { source, namespace: a.namespace })
}

export function stoppedWord(why: AppStoppedWhy, tr: Tr): string {
  if (why === 'suspended') return tr('applications.stopped.suspended', 'Suspended')
  if (why === 'no_nodes') return tr('applications.stopped.noNodes', 'No matching node')
  return tr('applications.stopped.scaled', 'Scaled to 0')
}
