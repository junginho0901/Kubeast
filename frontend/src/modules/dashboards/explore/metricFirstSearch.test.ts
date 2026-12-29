import { describe, expect, it } from 'vitest'

import { findMetricNames, type ReadNames } from './metricChips'

// A store with many families, far more names than one read gives: it answers like the server does (the names holding the
// word, sorted, cut at 200).
const family = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}_${String.fromCharCode(97 + (i % 26))}${i}`)
const NEEDED = [
  'kube_pod_container_status_restarts_total', 'kube_pod_status_phase', 'kube_pod_status_ready', 'kube_node_status_condition',
  'kube_deployment_status_replicas_unavailable', 'kube_persistentvolumeclaim_status_phase', 'kube_job_status_failed', 'kube_horizontalpodautoscaler_status_current_replicas',
  'container_cpu_usage_seconds_total', 'container_memory_working_set_bytes', 'container_network_receive_bytes_total', 'container_cpu_cfs_throttled_periods_total',
  'node_cpu_seconds_total', 'node_memory_MemAvailable_bytes', 'node_filesystem_avail_bytes', 'node_load5', 'node_disk_io_time_seconds_total',
  'http_requests_total', 'http_request_duration_seconds_bucket', 'grpc_server_handled_total', 'db_connections_active', 'queue_messages_pending', 'jvm_gc_pause_seconds_sum',
  'go_goroutines', 'process_open_fds', 'coredns_dns_request_duration_seconds_bucket', 'etcd_server_leader_changes_seen_total', 'apiserver_request_total',
]
// the words most names of a big cluster hold: a read of one of them alone is cut long before the name that is meant
const HEAVY = ['memory', 'cpu', 'duration', 'request', 'error', 'total', 'status', 'connection', 'replica', 'pod', 'node', 'container', 'count', 'time']
const ALL = [...new Set([
  ...NEEDED,
  ...HEAVY.flatMap((w) => family(`aaa_operator_${w}`, 210)),
  ...family('observability_agent', 60), ...family('payments_ledger', 60), ...family('performance_not_over_past', 30),
  ...family('apiserver_admission_latency', 120), ...family('apiserver_request', 110), ...family('aaa_exporter_error', 40), ...family('app_cache_count', 60),
  ...family('container_blkio', 80), ...family('container_spec', 80), ...family('etcd_debugging', 80), ...family('go_memstats', 40),
  ...family('kube_configmap', 120), ...family('kube_pod_container_resource', 90), ...family('kube_secret', 80), ...family('node_netstat', 120), ...family('node_vmstat', 80),
  ...family('orders_core_batch', 20), ...family('edge_gateway_upstream', 220), ...family('workqueue_duration', 40), ...family('rest_client_requests', 60),
])].sort()

const NAMESPACES = ['default', 'kube-system', 'orders-core', 'ledger-batch', 'edge-gateway', 'payments', 'observability']

const CASES: [string, string][] = [
  // [the request, the name it needs]
  ['which pods restarted the most in the last 30 minutes', 'kube_pod_container_status_restarts_total'],
  ['어제부터 orders-core에서 재시작이 잦은 것', 'kube_pod_container_status_restarts_total'],
  ['pods by phase across the cluster excluding kube-system', 'kube_pod_status_phase'],
  ['kube-system 빼고 ready 상태가 아닌 pod 수', 'kube_pod_status_ready'],
  ['how many nodes have a bad condition', 'kube_node_status_condition'],
  ['unavailable replicas per deployment in ledger-batch', 'kube_deployment_status_replicas_unavailable'],
  ['persistentvolumeclaim 상태를 phase별로', 'kube_persistentvolumeclaim_status_phase'],
  ['failed jobs in the payments namespace over 24 hours', 'kube_job_status_failed'],
  ['current replicas of each horizontalpodautoscaler', 'kube_horizontalpodautoscaler_status_current_replicas'],
  ['CPU usage rate per pod in edge-gateway', 'container_cpu_usage_seconds_total'],
  ['payments 네임스페이스 컨테이너별 메모리 사용량', 'container_memory_working_set_bytes'],
  ['receive traffic per pod without the observability namespace', 'container_network_receive_bytes_total'],
  ['which containers are being throttled on cpu', 'container_cpu_cfs_throttled_periods_total'],
  ['node별 CPU 사용률, 5분 평균', 'node_cpu_seconds_total'],
  ['available memory on each node right now', 'node_memory_MemAvailable_bytes'],
  ['디스크 남은 공간이 적은 node (tmpfs 제외)', 'node_filesystem_avail_bytes'],
  ['load average of the nodes over the past 3 days', 'node_load5'],
  ['node 디스크 io 시간', 'node_disk_io_time_seconds_total'],
  ['http requests per second for orders-core, excluding health checks', 'http_requests_total'],
  ['edge-gateway의 요청 지연 p99', 'http_request_duration_seconds_bucket'],
  ['gRPC error ratio by method', 'grpc_server_handled_total'],
  ['active database connections per instance', 'db_connections_active'],
  ['대기 중인 queue 메시지 개수, ledger-batch만', 'queue_messages_pending'],
  ['average garbage collection pause of the jvm', 'jvm_gc_pause_seconds_sum'],
  ['goroutines count per job, not the gateway', 'go_goroutines'],
  ['open file descriptors of every process except in default', 'process_open_fds'],
  ['coredns request duration 95th percentile', 'coredns_dns_request_duration_seconds_bucket'],
  ['etcd leader changes during the last 2 weeks', 'etcd_server_leader_changes_seen_total'],
  ['apiserver total requests by verb and code', 'apiserver_request_total'],
  ['요청 총 개수를 apiserver 에서 code 별로', 'apiserver_request_total'],
]

async function first(question: string) {
  let reads = 0
  const read: ReadNames = async (word) => {
    reads++
    const hit = ALL.filter((n) => n.toLowerCase().includes(word))
    return { names: hit.slice(0, 200), truncated: hit.length > 200 }
  }
  const got = await findMetricNames(read, question, { namespaces: NAMESPACES })
  return { names: got.names, words: got.words, reads }
}

describe('the first read of metric names holds the name a request needs', () => {
  it('over thirty requests in two languages, in fewer reads than five each', async () => {
    const rows = await Promise.all(CASES.map(async ([question, need]) => {
      const got = await first(question)
      return { question, ok: got.names.includes(need), reads: got.reads }
    }))
    // two are not found: a thing told only by what it is for (free disk space), and two words written in the other order
    // of the metric's name
    expect(rows.filter((r) => !r.ok).map((r) => r.question)).toEqual(['디스크 남은 공간이 적은 node (tmpfs 제외)', '요청 총 개수를 apiserver 에서 code 별로'])
    expect(Math.max(...rows.map((r) => r.reads))).toBeLessThanOrEqual(5)
    expect(rows.reduce((s, r) => s + r.reads, 0)).toBeLessThanOrEqual(82) // ten name a namespace: one read of its names each
  })
})

it('searches what a request says is missing, leaves unsaid or compares with a number', async () => {
  for (const [question, words] of [
    ['certificates that are not valid', ['certificate', 'valid']],
    ["volumes that aren't attached", ['volume', 'aren', 'attach']],
    ["the broker's backlog where lag = 0", ['broker', 'backlog']],
    ['mailer bounces without a retry', ['mailer', 'bounce']],
    ['graph "outbox depth" over time', ['outbox', 'depth']],
    ['sandbox 아닌 ingress', ['sandbox', 'ingress']],
  ] as const) {
    expect((await first(question)).words.slice(0, words.length), question).toEqual(words)
  }
})

it('reads a namespace written as a place only when more names may be needed', async () => {
  // one word is left beside the place: too few to leave it out
  expect((await first('restarts in orders-core')).words).toEqual(['restart', 'orders_core'])
  // two words are left and their lists are whole
  expect((await first('goroutines leader in payments')).words).toEqual(['goroutine', 'leader'])
  // the list of the one word is cut
  expect((await first('memory in payments')).words).toContain('payments')
  expect((await first('orders-core 어때')).words).toEqual(['orders_core'])
})

it('keeps the read of every name and five reads in all', async () => {
  const asked: string[] = []
  // every word is inside a longer word of many names and never a word of its own
  const read: ReadNames = async (word) => (asked.push(word), { names: word ? [`x${word}y_a`] : ['zzz'], truncated: true })
  await findMetricNames(read, 'pod alpha bravo charlie delta echo', { namespaces: [] })
  expect(asked.length).toBeLessThanOrEqual(5)
  expect(asked).toContain('')
})
