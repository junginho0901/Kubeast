import type { Signal, Via, Workload } from './model'

// What a query looks at, read from its text alone (no read of the store): the signals it speaks of and the workloads it
// names. A reading of text is a guess: a query it cannot place covers nothing, so the map errs toward showing a gap that
// the person can dismiss, never toward calling a workload watched. Where a filter may or may not pick the workload, the
// answer is "unclear": neither a cover nor a gap.

const MATCHER = /([A-Za-z_][\w.]*)\s*(=~|!~|!=|=)\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`([^`]*)`)/g
const STRING = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`/g
const MATCHING_LIST = /\b(?:on|ignoring|group_left|group_right)\s*\([^)]*\)/gi
const BY_CLAUSE =/\b(?:by|without)\s*\(([^)]*)\)/gi
const AGGREGATE = /\b(?:sum|avg|min|max|count|topk|bottomk|quantile|group|stddev|stdvar|count_values)\s*(?:by|without)?\s*\(/i
const RANGE = /\[[^\]]*\]|\b\d+(?:\.\d+)?[smhdwy]\b/g
const IDENT = /[A-Za-z_:][A-Za-z0-9_:]*/g
const REGEX_MAX = 200

export const NAMESPACE_LABELS = ['namespace', 'kubernetes_namespace', 'k8s_namespace_name', 'exported_namespace', 'destination_workload_namespace']
// a label whose value is the workload's name, or a name its pods begin with
const NAME_LABELS = ['deployment', 'statefulset', 'daemonset', 'workload', 'app', 'app_kubernetes_io_name', 'k8s_app', 'container', 'service', 'service_name', 'service.name', 'resource.service.name', 'destination_workload', 'destination_service_name', 'job', 'k8s_deployment_name', 'k8s_statefulset_name', 'k8s_daemonset_name', 'k8s_container_name']
const POD_LABELS = ['pod', 'pod_name', 'kubernetes_pod_name', 'k8s_pod_name']
const WORKLOAD_LABELS = [...NAME_LABELS, ...POD_LABELS]
// a value of these that is not the workload's name does not rule the workload out: a scrape job or a container is often
// named otherwise. The jobs of the cluster's exporters are no workload's at all.
const LOOSE_LABELS = ['job', 'container', 'k8s_container_name']
const EXPORTER_JOB = /^(kube-state-metrics|kubelet|cadvisor)$/

export interface Matcher {
  label: string
  op: '=' | '!=' | '=~' | '!~'
  value: string
}

/** The label matchers written in an expression, a log selector or a TraceQL filter. */
export function matchersOf(expr: string): Matcher[] {
  const out: Matcher[] = []
  for (const m of expr.matchAll(MATCHER)) out.push({ label: m[1], op: m[2] as Matcher['op'], value: m[3] ?? m[4] ?? m[5] ?? '' })
  return out
}

const isVariable = (v: string) => /\$\{?[A-Za-z_]/.test(v) || /\[\[[A-Za-z_]/.test(v)

function regexAccepts(pattern: string, samples: string[]): boolean {
  if (pattern.length > REGEX_MAX) return false
  try {
    const re = new RegExp(`^(?:${pattern})$`)
    return samples.some((s) => re.test(s))
  } catch {
    return false
  }
}

const podSample = (name: string) => `${name}-5d9f7c8b6d-x7k2p`

/** Whether one matcher lets the value through (a negative matcher lets it through when the positive form would not). */
function accepts(m: Matcher, samples: string[], prefix?: string): boolean {
  if (isVariable(m.value)) return true
  const positive = m.op === '=' || m.op === '=~'
  const hit = m.op === '=' || m.op === '!='
    ? samples.includes(m.value) || (prefix !== undefined && m.value.startsWith(`${prefix}-`))
    : regexAccepts(m.value, samples)
  return positive ? hit : !hit
}

/**
 * Whether the answer of the expression holds a series for each workload or pod: it groups by a workload label (sum by
 * (pod), without (…)), or it aggregates nothing and a matcher of a workload label shows the metric carries that label. An
 * expression with no aggregate and no workload label (a node metric, a bare counter) says nothing of any workload.
 */
function groupsByWorkload(expr: string, onWorkload: Matcher[]): boolean {
  if (!AGGREGATE.test(expr)) return onWorkload.length > 0
  for (const m of expr.matchAll(BY_CLAUSE)) {
    const labels = m[1].split(',').map((x) => x.trim())
    if (labels.some((l) => WORKLOAD_LABELS.includes(l))) return true
  }
  return false
}

const MATCH_ALL = /^(\.\*|\.\+|\.\*\?|\.\+\?)$/

function workloadAccepts(m: Matcher, w: Workload): boolean {
  const pod = POD_LABELS.includes(m.label)
  return accepts(m, pod ? [podSample(w.name)] : [w.name], pod ? w.name : undefined)
}

const exporterJob = (m: Matcher) => m.label === 'job' && (m.op === '=' || m.op === '=~') && EXPORTER_JOB.test(m.value.replace(/^\.\*|\.\*$/g, ''))

/**
 * Whether the expression looks at the workload, and how. The namespace matchers must let its namespace through and every
 * matcher on a workload label must let it through, but a job or container matcher that misses only makes the answer
 * "unclear" (an exporter's job is left out altogether when the rest still places the query). Then a positive one that picks workloads by name (not ".*", not ".+")
 * is "named", or "variable" when a dashboard variable stands in its place; with none an expression that groups by a
 * workload label draws every workload of the namespaces it keeps ("grouped", which is a hint and not a cover); anything else is not a reading of it.
 */
export function looksAt(expr: string, w: Workload): Via | 'unclear' | null {
  const ms = matchersOf(expr)
  if (!ms.filter((m) => NAMESPACE_LABELS.includes(m.label)).every((m) => accepts(m, [w.namespace]))) return null
  const onWorkload = ms.filter((m) => WORKLOAD_LABELS.includes(m.label))
  const missed = onWorkload.filter((m) => !workloadAccepts(m, w))
  if (missed.some((m) => !LOOSE_LABELS.includes(m.label))) return null
  const read = onWorkload.filter((m) => !missed.includes(m))
  const picking = read.filter((m) => (m.op === '=' && m.value !== '') || (m.op === '=~' && !MATCH_ALL.test(m.value) && m.value !== ''))
  if (picking.length > 0) return picking.every((m) => isVariable(m.value)) ? 'variable' : 'named'
  // an exporter's job says nothing of a workload, so a total over it looks at none; its bare series may be this one's
  if (missed.length > 0 && !(missed.every(exporterJob) && (AGGREGATE.test(expr) || read.length > 0))) return 'unclear'
  return groupsByWorkload(expr, read) ? 'grouped' : null
}

const ERROR_NAME = /(error|errors|failed|failure|failures|fail_|5xx|restarts?|oom|crashloop|exception|panic|reject|timeout|timed_out|unavailable)/i
const ERROR_LABELS = ['code', 'status', 'status_code', 'response_code', 'grpc_code', 'grpc_status', 'http_status_code', 'http_response_status_code', 'result', 'outcome', 'level', 'severity']
const ERROR_VALUE = /^(5\d\d|5\.\.|5xx|5\.\*|error|err|fail(ed|ure)?|critical|fatal|unavailable|internal)$/i
const LATENCY_NAME = /(duration|latency|_bucket|response_time|request_time|rtt|_time_seconds|histogram_quantile)/i
const REQUEST_NAME = /(requests?_total|request_count|requests_count|_requests$|http_requests|rq_total|rps|hits|invocations|calls_total|http_server_request|_rate$|requests_per)/i
const NOT_REQUEST = /(resource_requests|resource_limits|requests_cpu|requests_memory|requests_bytes|request_size|request_bytes)/i
const SATURATION_NAME = /(cpu|memory|working_set|throttl|resource_limits|resource_requests|disk|filesystem|fs_usage|network_(receive|transmit)|connections|queue|pool|saturation|utilization|hpa|horizontalpodautoscaler|fd_|file_descriptors|goroutines|threads)/i
const DEPENDENCY_NAME = /(upstream|downstream|outbound|egress|service_graph|dependency|dependencies|_client_|^client_|_client$|grpc_client|db_client|redis|postgres|mysql|kafka|rabbitmq|mongo|elasticsearch|opensearch)/i
const DEPENDENCY_LABELS = ['destination_workload', 'destination_service_name', 'destination_service', 'upstream_cluster', 'peer_service', 'server_address', 'db_system']

const FUNCTIONS = new Set(['sum', 'avg', 'min', 'max', 'count', 'rate', 'irate', 'increase', 'delta', 'idelta', 'deriv', 'topk', 'bottomk', 'quantile', 'stddev', 'stdvar', 'group', 'by', 'without', 'on', 'ignoring', 'and', 'or', 'unless', 'bool', 'offset', 'histogram_quantile', 'label_replace', 'label_join', 'clamp_max', 'clamp_min', 'abs', 'ceil', 'floor', 'round', 'sort', 'sort_desc', 'time', 'vector', 'scalar', 'absent', 'avg_over_time', 'sum_over_time', 'max_over_time', 'min_over_time', 'count_over_time', 'quantile_over_time', 'last_over_time', 'predict_linear', 'changes', 'resets', 'timestamp', 'group_left', 'group_right', 'inf', 'nan', 'count_values'])

/** The metric names an expression reads: the words with a name's shape that are not a function, a keyword or a label. */
export function metricNamesOf(expr: string): string[] {
  const labels = new Set(matchersOf(expr).map((m) => m.label))
  // matchers, then any string left (a function's text argument) and the label lists of on(…), ignoring(…), group_left(…), group_right(…)
  const bare = expr.replace(MATCHER, ' ').replace(STRING, ' ').replace(MATCHING_LIST, ' ').replace(RANGE, ' ')
  const names = new Set<string>()
  for (const m of bare.matchAll(IDENT)) {
    const w = m[0]
    if (FUNCTIONS.has(w.toLowerCase()) || labels.has(w) || /^\d/.test(w)) continue
    // a word before `(` is a function; a label list is inside by (…) or on (…)
    const at = (m.index ?? 0) + w.length
    if (/^\s*\(/.test(bare.slice(at))) continue
    names.add(w)
  }
  const byLists = [...bare.matchAll(BY_CLAUSE)].flatMap((m) => m[1].split(',').map((x) => x.trim()))
  return [...names].filter((n) => !byLists.includes(n))
}

/** The signals one query speaks of. A query of a log store is "logs"; one of a trace store speaks of dependencies. */
export function signalsOf(store: string, expr: string, kind = ''): Signal[] {
  const out = new Set<Signal>()
  if (kind === 'logs' || store === 'loki' || store === 'victorialogs') out.add('logs')
  if (kind === 'nodeGraph') out.add('dependencies')
  if (store === 'tempo' || store === 'jaeger' || store === 'victoriatraces') {
    out.add('dependencies')
    const ms = matchersOf(expr)
    if (/status\s*=\s*error/i.test(expr) || ms.some((m) => /status/i.test(m.label) && /error/i.test(m.value))) out.add('errors')
    if (/\bduration\b/i.test(expr)) out.add('latency')
  }
  if (store === '' || store === 'prometheus') {
    const ms = matchersOf(expr)
    const errorMatcher = ms.some((m) => ERROR_LABELS.includes(m.label) && (m.op === '=' || m.op === '=~') && m.value.split('|').some((v) => ERROR_VALUE.test(v.trim())))
    for (const n of metricNamesOf(expr)) {
      const error = ERROR_NAME.test(n) || errorMatcher
      if (error) out.add('errors')
      // the _count of a duration histogram counts requests: it times nothing
      if ((LATENCY_NAME.test(n) && !n.endsWith('_count')) || /histogram_quantile\s*\(/.test(expr)) out.add('latency')
      if (REQUEST_NAME.test(n) && !NOT_REQUEST.test(n) && !errorMatcher) out.add('requests')
      if (SATURATION_NAME.test(n) && !/oom/i.test(n)) out.add('saturation')
      if (DEPENDENCY_NAME.test(n)) out.add('dependencies')
    }
    if (ms.some((m) => DEPENDENCY_LABELS.includes(m.label))) out.add('dependencies')
    // a requests metric read for its error codes is the error signal alone
    if (errorMatcher) out.delete('requests')
  }
  return [...out]
}
