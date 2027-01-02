// kube-state-metrics and node-exporter measure other objects, and the scrape adds their own pod, service and container
// to what they measure. Those labels do not name what the series is about when it names an object itself.

const COLLECTORS = ['kube-state-metrics', 'node-exporter']
// the labels that name an object other than a Pod, in the order one is taken for what an alert is about
export const WORKLOAD_LABELS = ['deployment', 'statefulset', 'daemonset', 'job_name', 'cronjob', 'persistentvolumeclaim',
  'horizontalpodautoscaler', 'replicaset', 'poddisruptionbudget', 'resourcequota', 'ingress', 'workload', 'hpa']
const OBJECT_LABELS = [...WORKLOAD_LABELS, 'node', 'persistentvolume', 'customresource_kind']
// those a Pod's own series never carries: `node` and a claim are on Pod metrics too, `workload` and `hpa` may be anyone's
const NEVER_A_PODS = ['deployment', 'statefulset', 'daemonset', 'job_name', 'cronjob', 'horizontalpodautoscaler', 'replicaset',
  'poddisruptionbudget', 'resourcequota', 'ingress', 'customresource_kind']

/** The labels that are the collector's own: none where the Pod may be what the series is about. */
export function scrapeLabels(labels: Record<string, string>): string[] {
  const pod = labels.pod
  // a series about a Pod carries that Pod's uid; the kubelet's own target adds no pod, so its pod is the one measured
  if (!pod || labels.uid || labels.job === 'kubelet') return []
  const named = COLLECTORS.some((c) => pod.includes(c)) && OBJECT_LABELS.some((k) => labels[k])
  // the collector's `container` alone stays on a Pod's own series that has none (kube_pod_info, with uid dropped)
  const byContainer = COLLECTORS.includes(labels.container ?? '') && NEVER_A_PODS.some((k) => labels[k])
  return named || byContainer ? ['pod', 'service', 'container'] : []
}

/** Whether `pod` is certainly the collector's, so that a silence may leave it out: the collector's job and name, an
 *  instance, and an object no Pod's series names. A Pod the object's name begins may be one of its own. */
export function certainlyCollectorPod(labels: Record<string, string>): boolean {
  const { pod, job } = labels
  if (!pod || !job || !COLLECTORS.includes(job) || !pod.includes(job) || !labels.instance || labels.uid) return false
  return NEVER_A_PODS.some((k) => !!labels[k] && !pod.startsWith(`${labels[k]}-`))
}

/** The labels without the collector's own, for reading what a row is about. */
export function measuredLabels(labels: Record<string, string>): Record<string, string> {
  const own = scrapeLabels(labels)
  return own.length ? Object.fromEntries(Object.entries(labels).filter(([k]) => !own.includes(k))) : labels
}
