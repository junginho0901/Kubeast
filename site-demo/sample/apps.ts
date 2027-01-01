// Applications, the application filter of the Pods page and the Resource Graph's groups, told from the sample objects the
// way k8s-service tells them from a cluster's: a Helm release's annotations first, then the app.kubernetes.io/ labels, of
// the object or of what it belongs to.
import { all, cardHealth, find, podStatusText } from './cluster'

type Obj = Record<string, any>
interface App { key: string; name: string; namespace: string; source: 'helm' | 'part-of' | 'name' }

const NO_APP = '(none)'
const app = (namespace: string, name: string, source: App['source']): App => ({ key: encodeURIComponent(namespace) + '/' + encodeURIComponent(name), name, namespace, source })
const owner = (o: Obj): Obj | undefined => {
  const ref = (o.metadata.ownerReferences || [])[0]
  return ref ? find(ref.kind, o.metadata.namespace, ref.name) : undefined
}
const setOfClaim = (o: Obj) => all('StatefulSet', o.metadata.namespace).find((s) => (s.spec.volumeClaimTemplates || []).some((t: Obj) => o.metadata.name.startsWith(t.metadata.name + '-' + s.metadata.name + '-')))
const parent = (o: Obj) => owner(o) ?? (o.kind === 'PersistentVolumeClaim' ? setOfClaim(o) : undefined)

function marked(o: Obj): App | undefined {
  const release = o.metadata.annotations?.['meta.helm.sh/release-name']
  if (release) return app(o.metadata.annotations['meta.helm.sh/release-namespace'], release, 'helm')
  const labels = o.metadata.labels || {}
  if (labels['app.kubernetes.io/part-of']) return app(o.metadata.namespace, labels['app.kubernetes.io/part-of'], 'part-of')
  if (labels['app.kubernetes.io/name']) return app(o.metadata.namespace, labels['app.kubernetes.io/name'], 'name')
  return undefined
}
function appOf(o: Obj): App | undefined {
  const above = parent(o)
  return (above && appOf(above)) ?? marked(o)
}
const labelOf = (o: Obj, key: string): string | undefined => {
  const own = o.metadata.labels?.['app.kubernetes.io/' + key]
  const above = own ? undefined : parent(o)
  return own || (above ? labelOf(above, key) : undefined)
}
export const inApp = (key: string) => (p: Obj) => (appOf(p)?.key ?? NO_APP) === key

// ---- The status of an object and of an application (applications_status.go)

type State = 'error' | 'warning' | 'healthy' | 'none'
const WORKLOADS = ['Deployment', 'StatefulSet', 'DaemonSet', 'CronJob', 'Job']
const KINDS = [...WORKLOADS, 'Pod', 'Service', 'Ingress', 'HorizontalPodAutoscaler', 'ConfigMap', 'Secret', 'ServiceAccount', 'PersistentVolumeClaim']
const GROUP: Record<string, string> = { Deployment: 'apps', StatefulSet: 'apps', DaemonSet: 'apps', CronJob: 'batch', Job: 'batch', Ingress: 'networking.k8s.io', HorizontalPodAutoscaler: 'autoscaling' }
const counts = (o: Obj) => o.kind === 'DaemonSet'
  ? { want: o.status.desiredNumberScheduled ?? 0, ready: o.status.numberReady ?? 0 }
  : { want: o.spec.replicas ?? 0, ready: o.status.readyReplicas ?? 0 }

function stateOf(o: Obj): { state: State; status?: string; stopped?: 'scaled_to_zero' | 'suspended' } {
  if (o.kind === 'Pod') {
    const level = cardHealth(o).level
    return { state: level === 'error' ? 'error' : level === 'warn' ? 'warning' : 'healthy', status: podStatusText(o) }
  }
  if (o.kind === 'Deployment' || o.kind === 'StatefulSet' || o.kind === 'DaemonSet') {
    const { want, ready } = counts(o)
    if (!want) return { state: 'none', stopped: 'scaled_to_zero' }
    return ready >= want ? { state: 'healthy' } : ready ? { state: 'warning', status: 'Degraded' } : { state: 'error', status: 'Unavailable' }
  }
  if (o.kind === 'CronJob') return o.spec.suspend ? { state: 'none', stopped: 'suspended' } : { state: 'healthy' }
  if (o.kind === 'Job') return o.status.failed && !o.status.succeeded ? { state: 'error', status: 'Failed' } : { state: 'healthy' }
  return { state: 'none' }
}
const refOf = (o: Obj) => ({ kind: o.kind, namespace: o.metadata.namespace || '', name: o.metadata.name })
// The head of one application from its objects: the worst workload or Pod says why.
function head(a: App, objects: Obj[]) {
  const told = objects.map((o) => ({ o, ...stateOf(o) })).filter((x) => x.o.kind !== 'Secret')
  const bad = (state: State) => told.find((x) => x.state === state && x.o.kind !== 'Pod') ?? told.find((x) => x.state === state)
  const worst = bad('error') ?? bad('warning')
  const failing = worst && worst.o.kind !== 'Pod' ? objects.find((p) => p.kind === 'Pod' && stateOf(p).state !== 'healthy' && p.metadata.name.startsWith(worst.o.metadata.name + '-')) : undefined
  const stopped = told.filter((x) => x.stopped).map((x) => ({ ...refOf(x.o), why: x.stopped }))
  return {
    key: a.key, name: a.name, namespace: a.namespace, source: a.source, namespaces: [...new Set(objects.map((o) => o.metadata.namespace))].sort(),
    status: worst ? worst.state : told.some((x) => x.state === 'healthy') ? 'healthy' : 'none',
    ...(worst ? { reason: { ...refOf(worst.o), status: worst.status, ...(failing ? { pod_status: podStatusText(failing) } : {}) } } : {}),
    stopped,
  }
}

const inNamespaces = (namespaces: string[]) => (o: Obj) => !namespaces.length || namespaces.includes(o.metadata.namespace)
function told(namespaces: string[]) {
  const apps = new Map<string, { a: App; objects: Obj[] }>(), none: Obj[] = []
  let read = 0
  for (const o of KINDS.flatMap((kind) => all(kind)).filter(inNamespaces(namespaces))) {
    read += 1
    const a = appOf(o)
    if (!a) { none.push(o); continue }
    if (!apps.has(a.key)) apps.set(a.key, { a, objects: [] })
    apps.get(a.key)!.objects.push(o)
  }
  return { apps, none, read }
}
const byKind = (objects: Obj[]) => objects.reduce<Record<string, number>>((n, o) => ({ ...n, [o.kind]: (n[o.kind] || 0) + 1 }), {})
const listOf = (params: URLSearchParams) => (params.get('namespaces') || params.get('namespace') || '').split(',').filter(Boolean)
const readAt = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')

export function applicationList(params: URLSearchParams) {
  const { apps, none, read } = told(listOf(params))
  const applications = [...apps.values()].map(({ a, objects }) => {
    const n = byKind(objects), pods = objects.filter((o) => o.kind === 'Pod' && o.status.phase !== 'Succeeded')
    return {
      ...head(a, objects),
      workloads: Object.fromEntries(WORKLOADS.filter((k) => n[k]).map((k) => [k, n[k]])),
      pods: { ready: pods.filter((p) => stateOf(p).state === 'healthy').length, total: pods.length, error: pods.filter((p) => stateOf(p).state === 'error').length, past_failed: 0 },
      services: n.Service || 0, ingresses: n.Ingress || 0, pvcs: n.PersistentVolumeClaim || 0,
    }
  })
  return { applications, none: byKind(none), not_read: {}, kinds_not_read: [], limited_to_namespaces: false, objects_read: read, read_at: readAt() }
}

export function applicationObjects(params: URLSearchParams) {
  const key = params.get('app') || '', namespaces = listOf(params)
  const found = told(namespaces).apps.get(key)
  const objects = found?.objects ?? []
  return {
    ...(found ? head(found.a, objects) : {}),
    key, namespaces: [...new Set(objects.map((o) => o.metadata.namespace))].sort(),
    objects: objects.map((o) => {
      const s = stateOf(o)
      return { ...(GROUP[o.kind] ? { group: GROUP[o.kind] } : {}), ...refOf(o), state: s.state, ...(s.status ? { status: s.status } : {}), ...(s.stopped ? { stopped: s.stopped } : {}), created: o.metadata.creationTimestamp, ...(o.kind === 'CronJob' ? { last_scheduled: o.status.lastScheduleTime, last_success: o.status.lastSuccessfulTime } : {}) }
    }),
    counts: byKind(objects), total: objects.length, pods_total: objects.filter((o) => o.kind === 'Pod').length,
    searched_namespaces: namespaces, limited_to_namespaces: false, cluster_scoped_read: true, kinds_not_read: [], not_told: 0, read_at: readAt(),
  }
}

// The application filter of the Pods page: the applications to pick from, with their Pods counted.
export function appMembers(params: URLSearchParams) {
  const namespaces = listOf(params)
  const pods = all('Pod').filter(inNamespaces(namespaces))
  const apps = new Map<string, App & { count: number }>()
  let none = 0
  for (const p of pods) {
    const a = appOf(p)
    if (!a) { none += 1; continue }
    apps.set(a.key, { ...a, count: (apps.get(a.key)?.count || 0) + 1 })
  }
  return { apps: [...apps.values()], none, not_read: 0, read_at: readAt() }
}

// ---- Resource Graph: the objects of the chosen namespaces and what joins them, each box with its group

const GRAPH_KINDS = ['Deployment', 'StatefulSet', 'DaemonSet', 'ReplicaSet', 'CronJob', 'Job', 'Pod', 'Service', 'Ingress', 'HorizontalPodAutoscaler', 'ConfigMap', 'Secret', 'ServiceAccount', 'PersistentVolumeClaim']
const idOf = (kind: string, namespace: string, name: string) => kind + '/' + namespace + '/' + name

export function resourceGraph(params: URLSearchParams) {
  const namespaces = listOf(params), by = params.get('group_by') || 'none'
  const objects = GRAPH_KINDS.flatMap((kind) => all(kind)).filter(inNamespaces(namespaces))
    // a ReplicaSet an earlier revision left empty is not drawn, nor the account every Pod has without asking for one
    .filter((o) => !(o.kind === 'ReplicaSet' && !o.spec.replicas) && !(o.kind === 'ServiceAccount' && o.metadata.name === 'default'))
  const volumes = new Set(objects.filter((o) => o.kind === 'PersistentVolumeClaim' && o.spec.volumeName).map((o) => o.spec.volumeName))
  objects.push(...all('PersistentVolume').filter((v) => volumes.has(v.metadata.name)))
  const drawn = new Set(objects.map((o) => idOf(o.kind, o.metadata.namespace || '', o.metadata.name)))
  const edges: Obj[] = []
  const join = (source: string, target: string, type: string) => {
    if (drawn.has(source) && drawn.has(target) && !edges.some((e) => e.source === source && e.target === target && e.type === type)) edges.push({ source, target, type })
  }
  for (const o of objects) {
    const ns = o.metadata.namespace || '', id = idOf(o.kind, ns, o.metadata.name)
    for (const r of o.metadata.ownerReferences || []) join(idOf(r.kind, ns, r.name), id, 'owns')
    if (o.kind === 'Service' && o.spec.selector) {
      for (const p of all('Pod', ns)) if (Object.entries(o.spec.selector).every(([k, v]) => p.metadata.labels?.[k] === v)) join(id, idOf('Pod', ns, p.metadata.name), 'selects')
    }
    if (o.kind === 'Pod') {
      for (const v of o.spec.volumes || []) {
        if (v.persistentVolumeClaim) join(id, idOf('PersistentVolumeClaim', ns, v.persistentVolumeClaim.claimName), 'mounts')
        if (v.configMap) join(id, idOf('ConfigMap', ns, v.configMap.name), 'mounts')
        if (v.secret) join(id, idOf('Secret', ns, v.secret.secretName), 'mounts')
      }
      for (const c of o.spec.containers) {
        for (const e of c.envFrom || []) {
          if (e.configMapRef) join(id, idOf('ConfigMap', ns, e.configMapRef.name), 'mounts')
          if (e.secretRef) join(id, idOf('Secret', ns, e.secretRef.name), 'mounts')
        }
        for (const e of c.env || []) if (e.valueFrom?.secretKeyRef) join(id, idOf('Secret', ns, e.valueFrom.secretKeyRef.name), 'mounts')
      }
      if (o.spec.serviceAccountName) join(idOf('ServiceAccount', ns, o.spec.serviceAccountName), id, 'sa_used_by')
    }
    if (o.kind === 'Ingress') {
      for (const rule of o.spec.rules || []) for (const path of rule.http?.paths || []) join(id, idOf('Service', ns, path.backend.service.name), 'routes')
      for (const t of o.spec.tls || []) join(id, idOf('Secret', ns, t.secretName), 'tls')
    }
    if (o.kind === 'PersistentVolumeClaim' && o.spec.volumeName) join(id, idOf('PersistentVolume', '', o.spec.volumeName), 'bound_to')
    if (o.kind === 'HorizontalPodAutoscaler') join(id, idOf(o.spec.scaleTargetRef.kind, ns, o.spec.scaleTargetRef.name), 'hpa_targets')
  }
  const groupNames: Record<string, Obj> = {}
  const nodes = objects.map((o) => {
    const ns = o.metadata.namespace || ''
    let groupKey: string | undefined
    if (by === 'app') {
      const a = appOf(o.kind === 'PersistentVolume' ? find('PersistentVolumeClaim', o.spec.claimRef.namespace, o.spec.claimRef.name) ?? o : o)
      if (a) { groupKey = a.key; groupNames[a.key] = { name: a.name, namespace: a.namespace, source: a.source } }
    } else if (by === 'instance' || by === 'name' || by === 'part-of') groupKey = labelOf(o, by)
    const s = stateOf(o)
    const workload = o.kind === 'Deployment' || o.kind === 'StatefulSet' || o.kind === 'DaemonSet'
    const ready = workload ? counts(o) : o.kind === 'Pod' ? { ready: (o.status.containerStatuses || []).filter((c: Obj) => c.ready).length, want: o.spec.containers.length } : undefined
    return {
      id: idOf(o.kind, ns, o.metadata.name), kind: o.kind, name: o.metadata.name, namespace: ns,
      status: o.kind === 'Pod' ? s.status : workload ? s.status ?? (s.state === 'none' ? 'Idle' : 'Healthy') : o.status?.phase || '',
      ...(workload || o.kind === 'Pod' ? { health: s.state === 'error' ? 'error' : s.state === 'warning' ? 'warn' : 'ok' } : {}),
      ...(ready ? { ready: ready.ready + '/' + ready.want } : {}),
      labels: o.metadata.labels || {},
      ...(o.kind === 'Pod' ? { nodeName: o.spec.nodeName || '', ownerKind: o.metadata.ownerReferences?.[0]?.kind, instanceLabel: o.metadata.labels?.['app.kubernetes.io/instance'] } : {}),
      ...(groupKey ? { groupKey } : {}),
    }
  })
  return { nodes, edges, ...(by === 'app' ? { group_names: groupNames } : {}) }
}
