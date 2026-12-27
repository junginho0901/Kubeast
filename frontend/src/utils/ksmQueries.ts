// PromQL over kube-state-metrics and ingress-nginx series as installs scrape them.

import { promString } from './promString'

/**
 * One series per object: two kube-state-metrics (or one scraped twice) give two. exported_* stay apart, where a scrape
 * without honor_labels keeps the object's own labels.
 */
export function oncePerObject(selector: string, ...labels: string[]): string {
  const by = [...labels, ...labels.map((l) => `exported_${l}`)]
  return `max by (${by.join(', ')}) (${selector})`
}

// Without honor_labels the pod's name and namespace are in exported_pod and exported_namespace (pod is kube-state-metrics')
function ownNames(q: string): string {
  return `label_replace(label_replace(${q}, "namespace", "$1", "exported_namespace", "(.+)"), "pod", "$1", "exported_pod", "(.+)")`
}

/**
 * One namespace's series of a kube-state-metrics metric with the object's own namespace, pod and container in those
 * labels, with honor_labels or without. pods is a `pod=…` matcher.
 */
export function ksmOfNamespace(metric: string, namespace: string, pods = ''): string {
  const ns = promString(namespace)
  const more = pods ? `,${pods}` : ''
  const moreExported = pods ? `,exported_${pods}` : ''
  // a target that carries namespace and no pod renames only the namespace
  const namespaceOnly = pods ? ` or ${metric}{exported_namespace=${ns},exported_pod=""${more}}` : ''
  const both = `${metric}{namespace=${ns},exported_namespace=""${more}} or ${metric}{exported_namespace=${ns}${moreExported}}${namespaceOnly}`
  return `label_replace(${ownNames(both)}, "container", "$1", "exported_container", "(.+)")`
}

/** The pods holding a node's pod slot, placed on a node and not finished (kubectl describe node's Non-terminated Pods). */
export const POD_COUNT_QUERY = `count(count by (namespace, pod) (${ownNames('kube_pod_status_phase{phase=~"Pending|Running"}')} == 1) and on (namespace, pod) ${ownNames('kube_pod_info{node!=""}')})`

/** One line across kube-state-metrics pods: a restart of it starts a new series. */
export function hpaReplicasQuery(name: string, namespace: string): string {
  return `max(kube_horizontalpodautoscaler_status_current_replicas{horizontalpodautoscaler=${promString(name)},namespace=${promString(namespace)}})`
}

/**
 * ingress-nginx names the ingress's namespace "namespace", which a scrape without honorLabels renames to
 * exported_namespace (the controller's namespace takes its place).
 */
export function ingressLatencyQuery(quantile: number, name: string, namespace: string): string {
  const series = (matchers: string) => `rate(nginx_ingress_controller_request_duration_seconds_bucket{ingress=${promString(name)},${matchers}}[5m])`
  const ns = promString(namespace)
  return `histogram_quantile(${quantile}, sum(${series(`exported_namespace=${ns}`)} or ${series(`namespace=${ns},exported_namespace=""`)}) by (le))`
}
