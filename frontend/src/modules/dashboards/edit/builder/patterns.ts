// Queries to start from: the common shapes of a Prometheus query for the builder's empty form (GR-G12), and one short
// list of example queries per store for Explore's "Preset queries" menu (SZ-G1). Fixed text; nothing is read from a store.
// The metric names are the ones kube-state-metrics, cAdvisor and the usual HTTP instrumentation write.

import { PLAIN_LOG_NAMES, type LogNames } from '@/utils/logNames'
import type { QueryStore } from '../../explore/completion'

export interface Example {
  // dashboards.builder.pattern.<id>.name and .hint
  id: string
  expr: string
}

export const START_PATTERNS: readonly Example[] = [
  { id: 'cpuByPod', expr: 'sum by (pod) (rate(container_cpu_usage_seconds_total[$__rate_interval]))' },
  { id: 'memoryByPod', expr: 'sum by (pod) (container_memory_working_set_bytes)' },
  { id: 'requestRate', expr: 'sum by (job) (rate(http_requests_total[$__rate_interval]))' },
  { id: 'errorRatio', expr: 'sum(rate(http_requests_total{code=~"5.."}[$__rate_interval])) / sum(rate(http_requests_total[$__rate_interval]))' },
  { id: 'latencyP95', expr: 'histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket[$__rate_interval])))' },
  { id: 'restarts', expr: 'sum by (pod) (increase(kube_pod_container_status_restarts_total[1h]))' },
]

// every Loki selector needs a label: with no name for the namespace there is no example that is right
const logExamples = (namespace: string): readonly Example[] => (namespace ? [
  { id: 'logErrors', expr: `{${namespace}=~".+"} |= "error"` },
  { id: 'logRateByNamespace', expr: `sum by (${namespace}) (rate({${namespace}=~".+"}[5m]))` },
  { id: 'logCountByLevel', expr: `sum by (level) (count_over_time({${namespace}=~".+"} [5m]))` },
] : [])

const VLOGS_EXAMPLES: readonly Example[] = [
  { id: 'vlogErrors', expr: '_time:5m error' },
  { id: 'vlogCount', expr: '_time:5m | stats count()' },
  { id: 'vlogByStream', expr: '_time:5m | stats by (_stream) count() as lines | sort by (lines desc) | limit 10' },
]

const TRACE_EXAMPLES: readonly Example[] = [
  { id: 'traceErrors', expr: '{ status = error }' },
  { id: 'traceSlow', expr: '{ duration > 1s }' },
  { id: 'traceServerErrors', expr: '{ span.http.status_code >= 500 }' },
]

/** The example queries of a store, for the menu in the head row of Explore's query card. */
export function examplesFor(store: QueryStore, names: LogNames = PLAIN_LOG_NAMES): readonly Example[] {
  if (store === 'prometheus') return START_PATTERNS
  if (store === 'loki') return logExamples(names.namespace)
  if (store === 'victorialogs') return VLOGS_EXAMPLES
  return TRACE_EXAMPLES
}
