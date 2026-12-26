// Whose labels are whose. kube-state-metrics and node-exporter measure other objects, and the scrape adds their own pod,
// service and container to what they measure. Those labels do not name what the series is about when it names an object
// itself.

const COLLECTORS = ['kube-state-metrics', 'node-exporter']
// the labels that name an object other than a Pod, in the order one is taken for what an alert is about
export const WORKLOAD_LABELS = ['deployment', 'statefulset', 'daemonset', 'job_name', 'cronjob', 'persistentvolumeclaim',
  'horizontalpodautoscaler', 'replicaset', 'poddisruptionbudget', 'resourcequota', 'ingress', 'workload', 'hpa', 'configmap']
const OBJECT_LABELS = [...WORKLOAD_LABELS, 'node', 'persistentvolume', 'customresource_kind']
// those a Pod's own series never carries: `node` and a claim are on Pod metrics too, `workload` and `hpa` may be anyone's
const NEVER_A_PODS = ['deployment', 'statefulset', 'daemonset', 'job_name', 'cronjob', 'horizontalpodautoscaler', 'replicaset',
  'poddisruptionbudget', 'resourcequota', 'ingress', 'customresource_kind', 'configmap']
// kube-state-metrics' other objects: the console opens none from them, but a `node` beside one is not the object
const OTHER_OBJECT_LABELS = ['secret', 'storageclass', 'endpointslice', 'networkpolicy', 'limitrange', 'lease',
  'volumeattachment', 'mutatingwebhookconfiguration', 'validatingwebhookconfiguration']

const collectorPod = (pod: string) => COLLECTORS.some((c) => pod.includes(c))

/** Whether the series' `service` is a Service it is about, not the one the scrape found kube-state-metrics by. */
function serviceIsObject({ service, pod, job, ...rest }: Record<string, string>): boolean {
  // a Service's series carries its uid; a label of another object, or a Namespace's `phase`, says the series is that one's
  const another = [...(rest.uid ? NEVER_A_PODS : OBJECT_LABELS), ...OTHER_OBJECT_LABELS, 'phase'].some((k) => rest[k])
  return job === 'kube-state-metrics' && !!service && !!pod && collectorPod(pod) && !collectorPod(service) && !pod.startsWith(`${service}-`) && !another
}

/** The labels that are the collector's own: none where the Pod may be what the series is about. */
export function scrapeLabels(labels: Record<string, string>): string[] {
  const pod = labels.pod
  // a Service's series carries a uid as a Pod's does
  if (serviceIsObject(labels)) return ['pod', 'container']
  // a series about a Pod carries that Pod's uid; the kubelet's own target adds no pod, so its pod is the one measured
  if (!pod || labels.uid || labels.job === 'kubelet') return []
  // an aggregated rule's `by (pod, node)` or `by (pod, workload)` keeps no label of a scrape: its Pod is the measured one
  const scrape = ['job', 'instance', 'container', 'service', 'endpoint'].some((k) => labels[k])
  const objects = OBJECT_LABELS.filter((k) => labels[k])
  if (!scrape && objects.every((k) => k === 'node' || k === 'workload')) return []
  const named = collectorPod(pod) && objects.length > 0
  // the collector's `container` alone stays on a Pod's own series that has none (kube_pod_info, with uid dropped)
  const byContainer = COLLECTORS.includes(labels.container ?? '') && NEVER_A_PODS.some((k) => labels[k])
  return named || byContainer ? ['pod', 'service', 'container'] : []
}

/** Whether `pod` is certainly the collector's, so that a silence may leave it out: the collector's job and name, an
 *  instance, and an object no Pod's series names. A Pod the object's name begins may be one of its own. */
export function certainlyCollectorPod(labels: Record<string, string>): boolean {
  const { pod, job } = labels
  if (!pod || !job || !COLLECTORS.includes(job) || !pod.includes(job) || !labels.instance || labels.uid) return false
  return serviceIsObject(labels) || NEVER_A_PODS.some((k) => !!labels[k] && !pod.startsWith(`${labels[k]}-`))
}

/** The `pod` label when it is a collector's own: a silence that asks it ends when that Pod is replaced. */
export function exporterPod(labels: Record<string, string>): string | undefined {
  const { pod, job, service, uid } = labels
  if (!pod || (uid && !serviceIsObject(labels)) || job === 'kubelet' || !collectorPod(pod)) return undefined
  // by the scrape's job or Service: a container of that name alone is what cAdvisor measures of the collector's own Pod
  return COLLECTORS.includes(job ?? '') || collectorPod(service ?? '') ? pod : undefined
}

// the labels a scrape without honorLabels (Prometheus' default) keeps for its target, the series' own moved to exported_*
const MOVED = ['pod', 'service', 'container']

export interface AlertSubject {
  /** the object's labels under their plain names, without those that are not (or may not be) the object's */
  labels: Record<string, string>
  /** the label the alert carries a value of `labels` under */
  actual: (key: string) => string
  /** a `service` that names the object */
  service: boolean
  /** the scrape moved the object's labels to exported_* */
  moved: boolean
}

/** What an alert is about, from its labels. */
export function alertSubject(all: Record<string, string>): AlertSubject {
  const out = { ...all }
  const from = new Map<string, string>()
  const take = (key: string) => {
    const exported = all[`exported_${key}`]
    delete out[key]
    if (exported) { out[key] = exported; from.set(key, `exported_${key}`) }
  }
  const moved = !!all.exported_namespace
  let service = false
  if (moved) {
    take('namespace')
    // the kubelet's target adds no pod or container, so its series' ones were not moved
    for (const key of MOVED) if (key === 'service' || all.job !== 'kubelet' || all[`exported_${key}`]) take(key)
    // what has a namespace is no Node: `node` is the target's
    delete out.node
    service = all.job === 'kube-state-metrics' && !!all.exported_service
  } else if (all.exported_pod) {
    // moved with no namespace beside it: neither the Pod's namespace nor a Node can be told
    for (const key of ['pod', 'namespace', 'node']) delete out[key]
  } else {
    service = serviceIsObject(all)
    for (const key of scrapeLabels(all)) delete out[key]
    // a collector's raw series that names no object (a Namespace's, a Secret's): its Pod is not what it is about
    const collector = !!all.instance && !!exporterPod(all)
    if (collector && !OBJECT_LABELS.some((k) => all[k] && k !== 'node') && !service) delete out.pod
    // a `node` relabel on kube-state-metrics' target puts the collector's Node on every series
    if (collector && all.job === 'kube-state-metrics' && (service || out.configmap || all.phase || OTHER_OBJECT_LABELS.some((k) => all[k]))) delete out.node
  }
  if (all.exported_node) take('node')
  return { labels: out, actual: (key) => from.get(key) ?? key, service, moved }
}

/** The labels without the collector's own, for reading what a row is about. */
export function measuredLabels(labels: Record<string, string>): Record<string, string> {
  const own = scrapeLabels(labels)
  return own.length ? Object.fromEntries(Object.entries(labels).filter(([k]) => !own.includes(k))) : labels
}
