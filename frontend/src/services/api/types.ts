// ===== Model Config Types =====
export interface ModelConfigCreate {
  name: string
  provider: string
  model: string
  base_url?: string
  api_key_env?: string                // ai-service env var holding the key (never stored)
  api_key_secret_name?: string
  api_key_secret_key?: string
  extra_headers?: Record<string, string>
  tls_verify?: boolean
  ca_cert?: string                    // self-signed CA (PEM) for self-hosted HTTPS
  options?: Record<string, unknown>   // generation options (temperature, top_p, num_ctx ...)
  enabled?: boolean
  is_default?: boolean
  tier?: 'default' | 'economy'        // economy: history summaries and the floating assistant
  context_tokens?: number | null      // the model's context window; null takes it away
}

/** The uses an administrator may choose a model for; the others follow the active and the economy model. */
export type ChosenUse = 'investigation' | 'investigate_now' | 'optimization' | 'cause_conclusion'
export type ModelUse = 'chat' | 'floating' | 'summary' | ChosenUse

/** GET /ai/model-configs/uses: what answers a use now and why (ai-service app/services/model_uses.py). */
export interface ModelUseState {
  use: ChosenUse
  /** this install runs it */
  on: boolean
  choice: { id: number; name: string; enabled: boolean } | null
  /** null: the chart's ai.* values, or no model (problem says so), or with `by` gathering the model that read */
  answers: { id: number; name: string } | null
  /** gathering: the cause conclusion without a choice, written by the model that read (the chat's or the investigation's) */
  by: 'choice' | 'chart' | 'investigation' | 'chat' | 'gathering'
  /** why it would not run, '' when it would */
  problem: string
  /** features.alertInvestigation.model, which decides for the alert investigations while it is set */
  chart_model: string
  /** tokens a UTC day for an investigation's kind (0: none), null for a use with no budget */
  daily_token_budget: number | null
}

export interface ModelConfigResponse {
  id: number
  name: string
  provider: string
  model: string
  base_url: string | null
  api_key_env: string | null
  api_key_secret_name: string | null
  api_key_secret_key: string | null
  extra_headers: Record<string, string>
  tls_verify: boolean
  ca_cert: string | null
  options: Record<string, unknown> | null
  enabled: boolean
  is_default: boolean
  tier: 'default' | 'economy'
  /** the model's context window in tokens, null when not set */
  context_tokens?: number | null
  /** the ids of the configs tried, in order, when this one's provider fails */
  fallbacks?: number[]
  /** what ai-service runs on this config now, by its own rules */
  used_for?: ModelUse[]
  created_at: string
  updated_at: string
}

// ===== Timeline Types =====
export interface TimelineEvent {
  timestamp: string
  type: 'Normal' | 'Warning'
  reason: string
  message: string
  source: string
  resource: { kind: string; name: string; namespace: string; api_version?: string }
  involved_object: { kind: string; name: string; namespace: string; api_version?: string }
  count: number
  first_seen: string
  last_seen: string
}

export interface RolloutRevision {
  kind: string
  name: string
  namespace: string
  revision: number
  change_cause: string | null
  created_at: string
  images: string[]
  replicas: number
}

// The answer of a workload's revisions/diff (features.timelineDiff): a unified diff of two pod templates, empty when
// they are the same or differ only in a masked value (masked_only). An environment variable's value shows as <REDACTED>
// or <REDACTED:changed>.
export interface RevisionDiff {
  kind: string
  name: string
  namespace: string
  from: number
  to: number
  from_created?: string
  to_created?: string
  diff: string
  identical: boolean
  masked_only?: boolean
  truncated?: boolean
  too_large?: boolean
}

/** A timeline the server is still reading: how far it is, when it can say. No list and no counts come with it. */
export interface TimelineReading {
  events_read?: number
  events_of?: number
}

/** What the server answers while it reads. */
export interface TimelineStillReading {
  reading: TimelineReading
}

export interface TimelineResult {
  events: TimelineEvent[]
  rollout_history: RolloutRevision[]
  summary: {
    /** every event in the window; the list holds the newest events_shown of them */
    total_events: number
    events_shown?: number
    /** the events of the type listed (all, Normal or Warning) in the window: events_shown is the newest of them */
    events_matching?: number
    normal_count: number
    warning_count: number
    time_range: { start: string; end: string }
    /** the rollout lists could not be read: why (the rollouts are then none, not zero) */
    rollouts_error?: string
    /** when the earliest kept read in the answer started, or since when a followed list is known; absent from an answer as of the request */
    read_at?: string
    /** a kept read in the answer was past its time and a newer one was not ready (asked with late_ok) */
    newer_not_ready?: boolean
    /** the cluster is marked unreachable: this is what was held, as of read_at */
    cluster_unreachable?: boolean
    /** a limited grant: the parts some of its namespaces did not give, each saying which and why */
    not_read_in?: { events?: string; rollouts?: string }
  }
}

// Types
export interface ClusterOverview {
  total_namespaces: number
  /** null: the caller's identity in the cluster may not list that kind (named in `refused`) */
  total_pods: number | null
  total_services: number | null
  total_deployments: number | null
  total_pvcs: number | null
  total_pvs: number | null
  pod_status: Record<string, number> | null
  node_count: number | null
  /** the resources (pods, services, deployments, persistentvolumeclaims, persistentvolumes, nodes) not counted */
  refused?: string[]
  /** counted within a namespace-scoped grant: cluster-wide numbers (nodes, PVs) are not counted */
  scoped?: boolean
  cluster_version?: string
}

export interface NamespaceInfo {
  name: string
  status: string
  created_at: string
  labels: Record<string, string>
  resource_count?: Record<string, number>
}

export interface NamespaceCondition {
  type?: string
  status?: string
  last_transition_time?: string
  reason?: string
  message?: string
}

export interface NamespaceDescribe {
  name: string
  status?: string
  created_at?: string
  uid?: string
  resource_version?: string
  deletion_timestamp?: string | null
  finalizers?: string[] | null
  owner_references?: Array<{
    kind?: string | null
    name?: string | null
    uid?: string | null
    controller?: boolean | null
  }>
  labels: Record<string, string> | null
  annotations: Record<string, string> | null
  conditions: NamespaceCondition[]
  // absent when the events could not be listed, with the reason in events_error
  events?: Array<{
    type?: string
    reason?: string
    message?: string
    count?: number
    first_timestamp?: string
    last_timestamp?: string
  }>
  events_error?: string
  // The pods counted per phase, and the requests and limits of the summed_pods not Succeeded or Failed added up as the
  // ResourceQuota counts them, on the server a page at a time.
  pod_summary?: {
    total: number
    summed_pods?: number
    phases: Record<string, number> | null
    cpu_requests_millicores: number
    cpu_limits_millicores: number
    memory_requests_bytes: number
    memory_limits_bytes: number
  }
}

export interface NamespaceResourceQuota {
  name: string
  namespace: string
  created_at?: string
  // status.hard and status.used, as kubectl describe quota reads them
  hard: Record<string, string>
  used: Record<string, string>
}

export interface NamespaceLimitRange {
  name: string
  namespace: string
  created_at?: string
  limits: Array<{
    type?: string
    default: Record<string, string>
    default_request: Record<string, string>
    max: Record<string, string>
    min: Record<string, string>
  }>
}

export interface NamespacePod {
  name: string
  namespace: string
  // kubectl's STATUS; phase is the pod's status.phase
  status: string
  phase?: string
  ready: string
  restarts: number
  restart_count?: number
  node?: string
  node_name?: string
  created_at?: string
}

export interface ServiceInfo {
  name: string
  namespace: string
  type: string
  cluster_ip?: string
  // kubectl's EXTERNAL-IP: <none>, <pending> and an ExternalName's name too, so not always an address
  external_ip?: string
  external_ips?: string[]
  load_balancer_ingress?: Array<{ ip?: string | null; hostname?: string | null }>
  ports: Array<{
    name?: string
    port: number
    target_port: string
    node_port?: number | null
    protocol: string
  }>
  selector: Record<string, string> | null
  created_at: string
}

export interface IngressInfo {
  name: string
  uid?: string
  namespace: string
  hosts: string[]
  class?: string | null
  class_source?: 'spec' | 'annotation' | 'default' | null
  class_controller?: string | null
  class_is_default?: boolean | null
  addresses?: Array<{ ip?: string | null; hostname?: string | null }>
  tls?: Array<{ secret_name?: string | null; hosts: string[] }>
  default_backend?: any
  rules?: Array<{
    host?: string | null
    paths: Array<{
      path?: string | null
      path_type?: string | null
      backend?: any
    }>
  }>
  backends: string[]
  labels?: Record<string, string> | null
  annotations?: Record<string, string> | null
  created_at?: string | null
}

export interface IngressClassInfo {
  name: string
  controller?: string | null
  is_default: boolean
  parameters?: {
    api_group?: string | null
    kind?: string | null
    name?: string | null
    scope?: string | null
    namespace?: string | null
  } | null
  labels?: Record<string, string> | null
  annotations?: Record<string, string> | null
  finalizers?: string[] | null
  created_at?: string | null
}

export interface EndpointInfo {
  name: string
  namespace: string
  ready_count: number
  not_ready_count: number
  ready_addresses: string[]
  not_ready_addresses: string[]
  ready_targets?: Array<{
    ip?: string | null
    node_name?: string | null
    target_ref?: {
      kind?: string | null
      name?: string | null
      namespace?: string | null
      uid?: string | null
    } | null
  }>
  not_ready_targets?: Array<{
    ip?: string | null
    node_name?: string | null
    target_ref?: {
      kind?: string | null
      name?: string | null
      namespace?: string | null
      uid?: string | null
    } | null
  }>
  ports: Array<{
    name?: string | null
    port?: number | null
    protocol?: string | null
  }>
  created_at?: string | null
}

export interface EndpointSliceInfo {
  name: string
  namespace: string
  service_name?: string | null
  managed_by?: string | null
  address_type?: string | null
  endpoints_total: number
  endpoints_ready: number
  endpoints_not_ready?: number
  ports: Array<{
    name?: string | null
    port?: number | null
    protocol?: string | null
    app_protocol?: string | null
  }>
  endpoints?: Array<{
    addresses: string[]
    hostname?: string | null
    node_name?: string | null
    zone?: string | null
    conditions?: {
      ready?: boolean | null
      serving?: boolean | null
      terminating?: boolean | null
    }
    hints?: {
      for_zones?: string[]
      for_nodes?: string[]
    } | null
    target_ref?: {
      kind?: string | null
      name?: string | null
      namespace?: string | null
      uid?: string | null
    } | null
  }>
  labels?: Record<string, string> | null
  annotations?: Record<string, string> | null
  created_at?: string | null
}

export interface NetworkPolicyInfo {
  name: string
  uid?: string
  namespace: string
  pod_selector: {
    match_labels?: Record<string, string>
    match_expressions?: Array<{
      key?: string | null
      operator?: string | null
      values?: string[] | null
    }>
  }
  selects_all_pods?: boolean
  policy_types: string[]
  default_deny_ingress?: boolean
  default_deny_egress?: boolean
  ingress_rules: number
  egress_rules: number
  ingress?: Array<{
    from: Array<{
      ip_block?: { cidr?: string | null; except?: string[] } | null
      namespace_selector?: {
        match_labels?: Record<string, string>
        match_expressions?: Array<{
          key?: string | null
          operator?: string | null
          values?: string[] | null
        }>
      } | null
      pod_selector?: {
        match_labels?: Record<string, string>
        match_expressions?: Array<{
          key?: string | null
          operator?: string | null
          values?: string[] | null
        }>
      } | null
    }>
    ports: Array<{
      protocol?: string | null
      port?: string | null
      end_port?: number | null
    }>
  }>
  egress?: Array<{
    to: Array<{
      ip_block?: { cidr?: string | null; except?: string[] } | null
      namespace_selector?: {
        match_labels?: Record<string, string>
        match_expressions?: Array<{
          key?: string | null
          operator?: string | null
          values?: string[] | null
        }>
      } | null
      pod_selector?: {
        match_labels?: Record<string, string>
        match_expressions?: Array<{
          key?: string | null
          operator?: string | null
          values?: string[] | null
        }>
      } | null
    }>
    ports: Array<{
      protocol?: string | null
      port?: string | null
      end_port?: number | null
    }>
  }>
  labels?: Record<string, string> | null
  annotations?: Record<string, string> | null
  finalizers?: string[] | null
  created_at?: string | null
}

export interface GatewayInfo {
  name: string
  namespace: string
  gateway_class_name?: string | null
  listeners_count: number
  attached_routes: number
  addresses_count: number
  status?: string | null
  programmed?: boolean
  accepted?: boolean
  listeners?: Array<Record<string, any>>
  status_listeners?: Array<Record<string, any>>
  addresses?: Array<Record<string, any>>
  conditions?: Array<Record<string, any>>
  labels?: Record<string, string>
  annotations?: Record<string, string>
  finalizers?: string[]
  created_at?: string | null
  api_version?: string | null
}

export interface GatewayClassInfo {
  name: string
  controller_name?: string | null
  description?: string | null
  accepted?: boolean
  status?: string | null
  parameters_ref?: Record<string, any> | null
  conditions?: Array<Record<string, any>>
  labels?: Record<string, string>
  annotations?: Record<string, string>
  finalizers?: string[]
  created_at?: string | null
  api_version?: string | null
}

export interface HTTPRouteInfo {
  name: string
  namespace: string
  hostnames?: string[]
  parent_refs?: Array<Record<string, any>>
  rules?: Array<Record<string, any>>
  parents?: Array<Record<string, any>>
  rule_count?: number
  parent_refs_count?: number
  backend_refs_count?: number
  status?: string | null
  accepted?: boolean
  resolved_refs?: boolean
  conditions?: Array<Record<string, any>>
  labels?: Record<string, string>
  annotations?: Record<string, string>
  finalizers?: string[]
  created_at?: string | null
  api_version?: string | null
}

export interface GRPCRouteInfo {
  name: string
  namespace: string
  hostnames?: string[]
  parent_refs?: Array<Record<string, any>>
  rules?: Array<Record<string, any>>
  parents?: Array<Record<string, any>>
  rule_count?: number
  parent_refs_count?: number
  backend_refs_count?: number
  status?: string | null
  accepted?: boolean
  resolved_refs?: boolean
  conditions?: Array<Record<string, any>>
  labels?: Record<string, string>
  annotations?: Record<string, string>
  finalizers?: string[]
  created_at?: string | null
  api_version?: string | null
}

export interface ReferenceGrantInfo {
  name: string
  namespace: string
  from?: Array<Record<string, any>>
  to?: Array<Record<string, any>>
  labels?: Record<string, string>
  annotations?: Record<string, string>
  finalizers?: string[]
  created_at?: string | null
  api_version?: string | null
}

export interface BackendTLSPolicyInfo {
  name: string
  namespace: string
  target_refs?: Array<Record<string, any>>
  conditions?: Array<Record<string, any>>
  labels?: Record<string, string>
  annotations?: Record<string, string>
  finalizers?: string[]
  created_at?: string | null
  api_version?: string | null
}

// Gateway → Policies (every implementation's policy kinds in one list)
export interface GatewayPolicyTarget {
  kind: string       // GEP-713 target kind, or "selector" / "host" for Istio-style attachment
  name: string
  namespace?: string
  group?: string
  section?: string
}

export interface GatewayPolicyItem {
  name: string
  namespace: string
  kind: string
  group: string
  version: string
  plural: string
  scope: string
  source: 'label' | 'builtin' | 'configured' | string
  labels?: Record<string, string> | null
  created_at?: string | null
  targets: GatewayPolicyTarget[]
  accepted?: boolean
}

export interface GatewayPolicyKindInfo {
  group: string
  version: string
  plural: string
  kind: string
  scope: string
  source: string
  count: number
  error?: string
}

export interface GatewayPoliciesResponse {
  namespace: string
  kinds: GatewayPolicyKindInfo[]
  items: GatewayPolicyItem[]
  // why the labelled CRDs could not be listed ("forbidden" or the failure): their kinds are not in the answer
  labelled_error?: string
}

// GPU / DRA types
// the companies whose GPUs Kubeast counts (gpu_dashboard.go gpuVendorOf), in the screens' order
export type GPUVendor = 'NVIDIA' | 'AMD' | 'Intel'

// one company's GPUs on a node, with the model, memory and driver its labeller writes
export interface GPUNodeVendor {
  vendor: GPUVendor
  capacity: number
  allocatable: number
  used: number
  model?: string | null
  memory?: string | null
  driver_version?: string | null
}

export interface GPUNodeInfo {
  name: string
  // each company's model, memory and driver joined, in the order of gpu_vendors
  gpu_model?: string | null
  gpu_memory?: string | null
  gpu_capacity: number
  gpu_allocatable: number
  // the GPUs the node's pods not Succeeded or Failed request (kubectl describe node's Allocated resources)
  gpu_used: number
  gpu_vendors?: GPUNodeVendor[]
  // kubectl's STATUS (utils/nodeStatus)
  status: string
  mig_strategy?: string | null
  driver_version?: string | null
}

export interface GPUPodInfo {
  name: string
  namespace: string
  node_name?: string | null
  gpu_requested: number
  gpu_vendors?: { vendor: GPUVendor; requested: number }[]
  // kubectl's STATUS; phase is the pod's status.phase
  status: string
  phase?: string | null
  created_at?: string | null
}

// a company's device plugin DaemonSet, found under one of its names or not
export interface GPUDevicePlugin {
  vendor: GPUVendor
  found: boolean
  // a DaemonSet the server looks for could not be read, and none was found: not the same as not there
  unread?: boolean
  name?: string | null
  namespace?: string | null
  desired?: number
  ready?: number
  available?: number
}

export interface GPUDashboardData {
  total_gpu_capacity: number
  total_gpu_allocatable: number
  total_gpu_used: number
  // requested by pods no node has taken yet (not in total_gpu_used)
  total_gpu_waiting: number
  // each company with GPUs on a node or asked for
  vendors?: { vendor: GPUVendor; capacity: number; allocatable: number; used: number; waiting: number }[]
  gpu_nodes: GPUNodeInfo[]
  gpu_pods: GPUPodInfo[]
  // each company with GPUs or a plugin found
  device_plugins?: GPUDevicePlugin[]
  // the pods an allocated DRA ResourceClaim is reserved for (they hold its devices)
  dra_pods?: { namespace: string; name: string }[]
  // only when there is something to say: DRA pools devices are held from that no ResourceSlice publishes (at most 20 of
  // total), or not_read when the slices could not be read
  dra_publication?: { not_read?: boolean; total?: number; unpublished?: { driver: string; pool: string; devices: number }[] }
  mig_enabled: boolean
  // null: a ConfigMap that could turn it on could not be read, and no node label says
  // (these two and device_plugins are not in the answer to a read without_setup)
  time_slicing_enabled?: boolean | null
  time_slicing_config?: Record<string, any> | null
}

export interface GPUDeviceMetric {
  uuid: string
  // set for a MIG instance: its series carry the whole GPU's uuid
  mig_instance_id?: string
  mig_profile?: string
  gpu: string
  hostname: string
  model_name: string
  // null: the GPU reports no such series, which is not read, not 0
  gpu_util: number | null
  memory_used_mb: number | null
  memory_free_mb: number | null
  // null unless both memory series are there; the percent also while their total is 0
  memory_total_mb: number | null
  memory_util_percent: number | null
  memory_temp: number | null
  exported_pod?: string
  exported_namespace?: string
}

export interface GPUMetricsData {
  available: boolean
  warnings?: string[]
  // left out with available false (no Prometheus or no GPU series)
  gpu_count?: number
  // of the GPUs that have the value; null with none
  avg_gpu_util?: number | null
  avg_memory_util?: number | null
  total_memory_used_mb?: number | null
  total_memory_free_mb?: number | null
  total_memory_mb?: number | null
  gpus: GPUDeviceMetric[]
}

export interface PrometheusQueryResult {
  metric: Record<string, string>
  // null where Prometheus answered NaN or ±Inf (0/0, x/0), which JSON cannot hold
  value: number | null
}

// GET /cluster/prometheus/status — where the cluster's metrics come from.
// One registered store as /cluster/features lists it (the dashboards module on only): the same form for metrics, log, trace and profile stores.
export interface StoreFeature {
  name: string
  kind: string
  default: boolean
  // the store holds other clusters' data too
  shared: boolean
  // a node graph can be drawn from it
  nodeGraph: boolean
  displayName?: string
  install?: boolean
}

export interface PrometheusStatus {
  available: boolean
  // dashboards module on only: the store holds other clusters' series too (absent = not said, read as unknown)
  shared?: boolean
  source?: 'external' | 'proxy' | 'none'
  endpoint?: string
  auth?: boolean
  cluster_label?: string
  label_name?: string
  // proxy: the Service was named in the settings (true) or found by discovery.
  configured?: boolean
  // proxy, found by discovery: it did not answer the last search (absent = not said)
  unanswered?: boolean
  // proxy: the API server refused the health read, so nothing says it answers (absent = it answered)
  unverified?: boolean
  // proxy, found by discovery: how many other Services also looked like a Prometheus (absent = none)
  others?: number
  message?: string
  // source none: why, as a catalog key for message (not_found, discover_off)
  reason?: string
  // what answered: prometheus or victoriametrics
  flavor?: string
}

export interface PrometheusQueryResponse {
  available: boolean
  results: PrometheusQueryResult[]
  // the store's words about an answer that holds part of the data, and the series left out past the server's limit
  warnings?: string[]
  more?: number
}

// GET /cluster/namespaces/{ns}/services/{name}/backend-usage — the Service drawer's three sums, added up on the server
// over as many queries as the pods behind it take; a sum with no series is null.
export interface ServiceBackendUsage {
  warnings?: string[]
  available: boolean
  pods: number
  queries: number
  past_queries?: boolean
  cpu_millicores: number | null
  memory_bytes: number | null
  pod_count: number | null
}

// GET /cluster/logsearch/status — where the cluster's log search reads from.
export interface LogSearchStatus {
  available: boolean
  source?: 'cluster' | 'global' | 'none'
  endpoint?: string
  auth?: boolean
  tenant?: string
  cluster_label?: string
  label_name?: string
  message?: string
  // 'service': a Loki Service read through the cluster's API server (endpoint names it); busy: every turn of that
  // cluster was taken, so the store was not asked
  via?: 'service'
  busy?: boolean
}

// Range query — one (t, v) per sample, points ordered chronologically.
export interface PrometheusRangePoint {
  t: number // unix seconds
  v: number
}

/**
 * A native histogram bucket as the query routes answer it: rule is the Prometheus API's boundary rule (0 open left,
 * 1 open right, 2 open both, 3 closed both), a boundary that is infinite is null.
 */
export interface HistogramBucket {
  rule: number
  lower: number | null
  upper: number | null
  count: number
}

/** A native histogram sample (the API's "histogram"/"histograms"): t in Unix seconds. */
export interface HistogramSample {
  t: number
  count: number | null
  sum: number | null
  buckets: HistogramBucket[]
}

export interface PrometheusRangeSeries {
  metric: Record<string, string>
  points: PrometheusRangePoint[]
  // the series' native histogram samples, in time order, when it is a native histogram
  histograms?: HistogramSample[]
}

export interface PrometheusRangeResponse {
  available: boolean
  results: PrometheusRangeSeries[]
  warnings?: string[]
}

// /api/v1/cluster/features — operator-opt-in toggles, read once at boot
// and cached on the React Query client. See helm values.yaml `features.*`.
// Chart ai.attachments as /cluster/features reports it with the switch on.
export interface AttachmentLimits {
  maxImages: number
  maxImageMB: number
  imageMaxEdge: number
  maxTextFiles: number
  maxTextFileMB: number
  maxTextChars: number
  maxRequestMB: number
  resendTurns: number
}

/** GET /service-context: the text the authors of a workload and of its SLO resources declared; a field left out was not declared. */
export interface ServiceContext {
  found: boolean
  /** the workload the values are declared on: a pod's is found from the pod */
  target?: { resource_type: string; namespace: string; name: string }
  owner?: { value: string; source: string }
  tier?: { value: string; source: string }
  lifecycle?: { value: string; source: string }
  runbook?: { value: string; source: string }
  slo?: { name?: string; target: string; window?: string; source: string; resource?: string }[]
  slo_mismatch?: boolean
  slo_truncated?: boolean
  slo_unread?: string[]
  invalid?: string[]
  /** the annotation or label name each field is read from */
  keys?: Record<string, string>
}

export interface ClusterAlertingFeature {
  writeTarget: string
  amTarget: string
  prAvailable: boolean
  ruleDefaults: { namespace: string; labelKey: string; labelValue: string }
}

export interface ClusterFeatures {
  // Where this caller's writes are refused whatever its permissions say (services/pkg/protectedns).
  writeGuardedNamespaces?: string[]
  // namespaceLimited: the caller's grant on this cluster is limited to namespaces, and the cluster's Prometheus,
  // which answers for the whole cluster, refuses it
  // scrapeIntervals: how often the metrics stores are scraped, by the source a query names ('' for none); absent while none is set
  prometheus: { enabled: boolean; namespaceLimited?: boolean; stores?: StoreFeature[]; scrapeIntervals?: Record<string, string> }
  gitops?: {
    argocd: { enabled: boolean; mode: 'warn' | 'block'; url: string; trackingAnnotation: string; instanceLabel: string }
  }
  issues?: { eventWindowMinutes: number }
  optimization?: { windowHours: number }
  // Log files inside containers; namespaces empty = every namespace.
  logFiles?: { enabled: boolean; maxLines: number; namespaces: string[] }
  // Chart podDebug: a debug container can be added to a pod, from these images (the first is the default); the key is absent while it is off.
  podDebug?: { enabled: boolean; images: string[] }
  // Chart nodeShell; absent from a server older than this key.
  nodeShell?: { enabled: boolean }
  // Log store search (Loki): the clusters it is configured for, and its limits.
  // labels: the namespace, pod and container label names of this cluster's log store (names only, dashboards module on; "" = none a selector may use).
  logSearch?: { enabled: boolean; clusters: string[]; clustersUnread?: boolean; logql?: boolean; backend?: 'loki' | 'victorialogs'; defaultBackend?: 'victorialogs'; defaultRangeMinutes?: number; maxRangeMinutes?: number; maxLines?: number; stores?: StoreFeature[]; labels?: { namespace: string; pod: string; container: string; pod_metadata?: string } }
  // Trace store reads (Tempo, Jaeger, VictoriaTraces): the clusters it is configured for; backend only for a cluster whose store is not Tempo.
  traceStore?: { enabled: boolean; clusters: string[]; clustersUnread?: boolean; backend?: 'jaeger' | 'victoriatraces'; stores?: StoreFeature[]; namespaceAttribute?: string }
  // Chart features.profileStore (dashboards module): the clusters whose profiles are read; the key is absent with the module or the store off.
  profileStore?: { enabled: boolean; clusters: string[]; clustersUnread?: boolean; stores?: StoreFeature[] }
  // Chart features.callGraph: a node graph can be drawn from the cluster's traces.
  callGraph?: { enabled: boolean }
  // The most clusters one dashboard panel reads at a time, and Fleet's Resources tab where there is one, each counted
  // on its own (not Fleet's overview), sent with the module off too, and, with the module and its query pool on, a
  // person's metrics reads a minute on a query pod.
  multiCluster?: { maxClustersPerPanel: number; perPersonPerMinute?: number }
  // Trace links: URL templates with {{traceId}} {{cluster}} {{namespace}} {{pod}} {{container}} {{service}}.
  tracing?: { enabled: boolean; traceUrl?: string; searchUrl?: string }
  // Optimization → apply without restart (pod resize subresource, server 1.35+).
  inPlaceResize?: { enabled: boolean; serverSupports: boolean }
  // Validating/Mutating admission policies and bindings: YAML apply (and the AI write tools) refused while on.
  admissionPolicies?: { readOnly: boolean }
  // Chart ai.enabled: off = no AI services in the installation; the screens hide the AI entry points.
  // attachments: chart ai.attachments, present only when on (files in a chat question and their limits).
  ai?: { enabled: boolean; attachments?: AttachmentLimits }
  // Cost page and the optimization table's cost columns (OpenCost in the cluster, features.cost).
  cost?: { enabled: boolean }
  // Compare two revisions of a workload (features.timelineDiff, alpha): present only when on.
  timelineDiff?: { enabled: boolean }
  // Chart serviceKnowledge.enabled: a workload's and a pod's window show what was declared about the service; only when on.
  serviceKnowledge?: { enabled: boolean; keys?: Record<string, string> }
  // Security → Policy Reports and the drawer's "Policy violations" section (wgpolicyk8s.io, features.policyReports).
  policyReports?: { enabled: boolean }
  // Admin → Investigations: alert → AI investigation reports (ai-service, features.alertInvestigation, needs AI).
  alertInvestigation?: { enabled: boolean }
  // Chart features.alertStore: the clusters whose alerts and silences an Alertmanager-compatible store holds.
  alertStore?: { enabled: boolean; clusters: string[]; clusterLabel?: string; silences?: boolean; silenceMaxHours?: number }
  // Chart features.networkFlows: the clusters whose flows Kubeast reads, and what serves each (a Hubble Relay or Calico's Whisker).
  networkFlows?: { enabled: boolean; clusters: string[]; providers?: Record<string, 'hubble' | 'calico'> }
  // Chart features.networkFlowMonitor: the clusters with an Amazon CloudWatch Network Flow Monitor monitor.
  networkFlowMonitor?: { enabled: boolean; clusters: string[] }
  // Chart modules.<name>.enabled: the modules on, console first, the same on every cluster (modules/useModulesOn).
  modules?: { enabled?: string[] }
  // Chart features.networkPath.enabled (alpha): present only when on (Network Path).
  networkPath?: { enabled: boolean }
  // Chart features.sharedWatch.firstRows (with listReads): a shared list's first rows come over its watch's socket (services/firstRows).
  sharedWatch?: { firstRows?: boolean }
  // Chart alerting.mode: present only in mode b or c.
  // clusters: mode b, the requested cluster only; absent where the settings could not be read.
  alerting?: { mode: 'b' | 'c'; clusters?: Record<string, ClusterAlertingFeature> }
}

// Policy reports (wgpolicyk8s.io/v1alpha2 PolicyReport / ClusterPolicyReport as Kyverno and others write them).
export type PolicyReportResultValue = 'pass' | 'fail' | 'warn' | 'error' | 'skip'

export interface PolicyReportCounts {
  pass: number
  fail: number
  warn: number
  error: number
  skip: number
}

// One row of a report: what one policy rule said about one resource.
export interface PolicyReportResult {
  namespace: string
  kind: string
  name: string
  policy: string
  rule?: string
  result: PolicyReportResultValue
  severity?: string
  category?: string
  message?: string
  source?: string
  timestamp?: string
  report: string
  /** the resource's apiVersion (the result's resources, else the report's scope) */
  api_version?: string
  /** a result that picks its resources by label instead of naming them, as kubectl writes a selector */
  selector?: string
}

export interface PolicyReportPolicyRow extends PolicyReportCounts {
  policy: string
  category?: string
  severity?: string
  source?: string
  namespaces: string[]
}

export interface PolicyReportNamespaceRow extends PolicyReportCounts {
  namespace: string
  policies: number
}

// GET /api/v1/cluster/policyreports/summary?namespace= — scoped says the caller's grant narrowed it.
export interface PolicyReportSummary {
  generated_at: string
  namespace?: string
  reports: number
  truncated: boolean
  scoped: boolean
  totals: PolicyReportCounts
  policies: PolicyReportPolicyRow[]
  namespaces: PolicyReportNamespaceRow[]
  // why rows the ClusterPolicyReports hold may be missing
  cluster_reports_error?: string
}

// GET /api/v1/cluster/policyreports/results — one page (offset, limit) of the matches; total counts them all.
// truncated: the cluster held more reports than one read takes, as the summary's.
export interface PolicyReportResults {
  generated_at: string
  truncated: boolean
  scoped: boolean
  total: number
  rows: PolicyReportResult[]
  cluster_reports_error?: string
}

// GET /api/v1/cluster/namespaces/{ns}/networkpolicies/effective?kind=&name= — the NetworkPolicies that
// select a pod or a workload's pods. A selector is label-selector text: "" selects everything,
// absent means the peer does not use it.
export interface NetpolPeerSummary {
  pod_selector?: string
  namespace_selector?: string
  cidr?: string
  except?: string[]
}

export interface NetpolPortSummary {
  protocol: string
  port?: string
  end_port?: number
}

export interface NetpolDirection {
  isolated: boolean
  policies: { name: string; rules: { peers: NetpolPeerSummary[]; ports: NetpolPortSummary[] }[] }[]
}

// Policy kinds of a plugin (Cilium, Calico) or of network-policy-api that the check does not evaluate;
// count -1 when they could not be listed.
export interface NetpolUnevaluated {
  kind: string
  group: string
  count: number
}

export interface NetpolEffective {
  kind: string
  namespace: string
  name: string
  host_network: boolean
  ingress: NetpolDirection
  egress: NetpolDirection
  unevaluated: NetpolUnevaluated[]
}

// GET /api/v1/cluster/namespaces/{ns}/networkflows?kind=&name=&since=&verdict=&limit= — recent flows from the
// cluster's Hubble Relay. A peer outside a namespace-limited reader's namespaces has its namespace and address only.
export interface NetflowEnd {
  namespace?: string
  pod?: string
  workload?: { kind: string; name: string }
  ip?: string
  port?: number
  names?: string[]
  service?: string
  // the node the pod runs on, named only when the read asked for nodes (?nodes=1) and only for a pod of the reader's namespaces
  node?: string
}

export interface NetflowPolicyRef {
  kind?: string
  namespace?: string
  name: string
}

// One connection: its flows from source to destination (count), the replies, where they were seen.
export interface NetflowGroup {
  source: NetflowEnd
  destination: NetflowEnd
  protocol?: string
  observed: string[]
  verdict: string
  drop_reason?: string
  policies?: { egress_allowed_by?: NetflowPolicyRef[]; ingress_allowed_by?: NetflowPolicyRef[]; egress_denied_by?: NetflowPolicyRef[]; ingress_denied_by?: NetflowPolicyRef[] }
  count: number
  replies: number
  first: string
  last: string
}

export interface NetflowResult {
  cluster: string
  mode: string
  provider?: 'hubble' | 'calico'
  // not given to a grant limited to namespaces
  relay?: string
  namespace: string
  kind?: string
  name?: string
  since: string
  groups: NetflowGroup[]
  flows: unknown[]
  lost_events?: number
  truncated: boolean
  redacted?: boolean
  // a workload read: its Pods could not be listed, or this many were not asked for by name
  pods_unread?: boolean
  pods_left_out?: number
}

// GET /api/v1/cluster/namespaces/{ns}/networkdrops?kind=&name=&range= — drops counted by the Hubble agents
// (Prometheus hubble_drop_total). incoming: the target is the destination; outgoing: the source.
// GET /cluster/namespaces/{ns}/networktopflows: the top contributors of the cluster's Network Flow Monitor
// monitor with the namespace, a pod or a workload at either end. local is where NFM's agent measured.
export interface NfmEnd {
  namespace?: string
  pod?: string
  workload?: { kind: string; name: string }
  service?: string
  // the address is the Service's own cluster IP: a connection's receiving end at a pod on the same node
  service_address?: boolean
  ip?: string
  az?: string
  vpc?: string
  instance?: string
}

export interface NfmRow {
  local: NfmEnd
  remote: NfmEnd
  port?: number
  value: number
  category: string
}

export type NfmMetric = 'DATA_TRANSFERRED' | 'RETRANSMISSIONS' | 'TIMEOUTS'
export type NfmView = 'cluster' | 'aws' | 'external'

export interface NfmResult {
  cluster: string
  monitor: string
  namespace: string
  kind?: string
  name?: string
  metric: NfmMetric
  unit?: string
  view: NfmView
  range: string
  rows: NfmRow[]
  truncated: boolean
  redacted?: boolean
}

export interface NetdropPeer {
  namespace?: string
  workload?: string
  kind?: string
  pod?: string
  reason: string
  count: number
}

export interface NetdropSide {
  total: number
  reasons: { reason: string; count: number }[] | null
  peers: NetdropPeer[] | null
}

export interface NetdropResult {
  warnings?: string[]
  available: boolean
  reason?: 'no_prometheus' | 'no_metrics' | 'no_context_labels'
  source?: string
  style?: 'labels' | 'pod'
  namespace: string
  kind?: string
  name?: string
  workload?: { kind: string; name: string }
  range: string
  incoming: NetdropSide
  outgoing: NetdropSide
  notes?: string[]
  redacted?: boolean
}

// GET /api/v1/cluster/networktraffic?namespaces=a,b&source=relay|metrics&since=&range= — the Resource Graph's
// traffic lines. An end is a workload or pod (kind empty when a metric named it "namespace/name" only), a
// namespace alone (outside a namespace-limited reader's namespaces), outside the cluster's pods, or a peer a
// metric that names pods only left unnamed (Retina without remote context names one side of a drop).
export interface TrafficEnd {
  namespace?: string
  kind?: string
  name?: string
  outside?: string
  unnamed?: boolean
}

// allowed/dropped: flows (relay — both ways, at each end seen) or TCP connections opened / packets dropped (metrics).
export interface TrafficLine {
  from: TrafficEnd
  to: TrafficEnd
  allowed: number
  dropped: number
  // the busiest destination ports (relay), each with the line's counts to it
  ports?: { protocol?: string; port?: number; allowed?: number; dropped?: number }[]
  reasons?: { reason: string; count: number }[]
  denied_by?: NetflowPolicyRef[]
  last?: string
  connections?: NetflowGroup[]
}

export interface TrafficResult {
  warnings?: string[]
  available: boolean
  reason?: 'no_prometheus' | 'no_metrics' | 'no_context_labels'
  source: 'relay' | 'metrics'
  style?: 'labels' | 'pod'
  namespaces: string[]
  since?: string
  range?: string
  lines: TrafficLine[]
  lines_truncated?: boolean
  // metrics naming pods only (Retina): drops in the range naming no pod at either end, cluster-wide
  unplaced_drops?: number
  flows?: number
  truncated?: boolean
  lost_events?: number
  redacted?: boolean
  notes?: string[]
  provider?: 'hubble' | 'calico'
}

// GET /api/v1/cluster/networkpolicies/check?src=&dst=&port=&protocol= — an end is
// <kind>/<namespace>/<name> or an IP address; dst may be service/<namespace>/<name>.
export type NetpolResult = 'allowed' | 'denied' | 'unknown'

export interface NetpolRuleMiss {
  policy: string
  rule: number
  reason: string
}

export interface NetpolSide {
  isolated: boolean
  policies: string[]
  result: NetpolResult
  allowed_by: { policy: string; rule: number }[]
  undecided: NetpolRuleMiss[]
  misses: NetpolRuleMiss[]
}

export interface NetpolCheck {
  pods?: string[]
  address?: string // the endpoint address, for a Service without a selector
  port: number
  protocol: string
  service_port?: string
  result: NetpolResult
  egress?: NetpolSide
  ingress?: NetpolSide
  notes: string[]
}

export interface NetpolEnd {
  ref: string
  kind: string
  namespace?: string
  name?: string
  ips: string[]
  pods?: string[]
  namespace_labels_known: boolean
}

export interface NetpolCheckResult {
  source: NetpolEnd
  destination: NetpolEnd
  result: NetpolResult | 'mixed'
  checks: NetpolCheck[]
  unevaluated: NetpolUnevaluated[]
  notes: string[]
  truncated?: boolean
}

// GET /api/v1/cluster/namespaces/{ns}/policyreports/resource?kind=&name= — a workload includes its pods;
// GET /api/v1/cluster/policyreports/resource?kind=&name= — a cluster-scoped resource (namespace "").
// A result naming several resources is a row of each, named after it.
export interface PolicyReportResource {
  generated_at: string
  kind: string
  name: string
  namespace: string
  totals: PolicyReportCounts
  rows: PolicyReportResult[]
  /** why the results that pick by label could not be held to this resource */
  selector_error?: string
  // why rows the ClusterPolicyReports hold about the resource may be missing
  cluster_reports_error?: string
}

export interface PolicyReportStatus {
  enabled: boolean
  installed: boolean
  group: string
}

// POST /api/v1/cluster/namespaces/{ns}/optimization/resize — one optimization
// row's values applied to the workload's running pods, outcome per pod.
export interface ResizeRequest {
  kind: string
  name: string
  container: string
  cpu_request_m?: number
  mem_request_bytes?: number
  // the row's workload's: only the pods of an owner of that group (an owner of another group may share Kind and name)
  api_version?: string
}

export interface PodResizeResult {
  pod: string
  result: 'resized' | 'pending' | 'unconfirmed' | 'skipped' | 'error'
  reason?: string
}

export interface ResizeResult {
  kind: string
  namespace: string
  name: string
  container: string
  pods: PodResizeResult[]
  resized: number
  pending: number
  skipped: number
  failed: number
  unconfirmed?: number
  api_version?: string
}

// admissionregistration.k8s.io/v1 ValidatingAdmissionPolicy / MutatingAdmissionPolicy list row
export interface AdmissionPolicyInfo {
  name: string
  failure_policy: string
  param_kind: string
  bindings_count: number
  bindings: string[]
  labels?: Record<string, string>
  created_at: string
  validations_count?: number
  mutations_count?: number
  reinvocation_policy?: string
}

// /api/v1/namespaces/{ns}/pods/{name}/logfiles — files only, no content.
export interface LogFileList {
  files: Array<{ path: string }>
  patterns: string[]
  max_lines: number
}

// …/logfiles/content — the last `lines` lines of one file.
export interface LogFileContent {
  container: string
  path: string
  lines: number
  content: string
  truncated: boolean
}

// /api/v1/cluster/namespaces/{ns}/logsearch — lines from the log store, newest first.
export interface LogSearchLine {
  ts: string
  namespace: string
  pod: string
  container: string
  line: string
  // OpenTelemetry service name and trace ID, when the store has them (trace ID only with features.tracing).
  service?: string
  traceId?: string
  // only where the read asked for sources. level: the level the store's labels name, as written. stream: the line's place
  // in that answer's streams, which the screen turns into streamLabels as the answer comes. fields: what is not a stream label.
  level?: string
  stream?: number
  fields?: Record<string, string>
  streamLabels?: Record<string, string>
  // the answer the line came in left some labels out
  labelsCut?: boolean
}

// Where Loki got the console's fixed rows (namespace, pod, container, service, traceId) and which keys the query's parser
// extracted: one per answer, no value in it; only where the read asked for sources and Loki answered with categorized labels.
export type LogFieldSource = 'label' | 'metadata' | 'parsed'
export interface LogFieldSources {
  rows?: Record<string, LogFieldSource>
  parsed?: string[]
}

export interface LogSearchResult {
  lines: LogSearchLine[]
  // More lines in the range: ask again with end = oldest.
  truncated: boolean
  oldest?: string
  newest?: string
  bytes: number
  // A LogQL query as sent: the one written with the cluster and namespace matchers added.
  effectiveQuery?: string
  fieldSources?: LogFieldSources
  streams?: Record<string, string>[]
  labelsCut?: boolean
  // what the store said about its answer (a part of it left out)
  warnings?: string[]
}

// GET /cluster/namespaces/{ns}/logsearch/query — LogQL written by hand (features.logSearch.logql).
export interface LogQLParams {
  namespace: string
  q: string
  since?: string
  start?: string
  end?: string
  limit?: number
}

export interface LogSearchParams {
  namespace: string
  q?: string
  match?: 'contains' | 'regex'
  ignore_case?: boolean
  pod?: string
  container?: string
  workload_kind?: string
  workload_name?: string
  since?: string
  start?: string
  end?: string
  limit?: number
}

// /api/v1/cluster/issues — the dashboard's "Check issues": pods, workloads,
// nodes, PVCs and the Warning events of the last window, one row per object.
export interface ClusterIssue {
  id: string
  kind: string
  namespace?: string
  name: string
  severity: 'critical' | 'warning' | 'info'
  reason?: string
  message?: string
  last_seen?: string
  /** a pod's restarts (kubectl's RESTARTS) */
  restarts?: number
  /** a Job's failed pods */
  failed?: number
  /** how many times the issue's newest Warning event happened (kubectl get events' COUNT) */
  events?: number
  /** the event's object's apiVersion, on a row an event made */
  api_version?: string
  /** what the row is about (scheduling, missing_ref, condition, storage, node, autoscaling, workload), with the wider check only */
  topic?: string
}

export interface ClusterIssuesResponse {
  window_minutes: number
  generated_at: string
  issues: ClusterIssue[]
}

// /api/v1/cluster/optimization — requests and limits of each workload
// container against its usage over the window; recommendations are CPU p95
// and memory peak + 15%. Usage fields are absent when source is "none".
export interface OptimizationRow {
  kind: string
  /** the workload's apiVersion */
  api_version?: string
  namespace: string
  name: string
  container: string
  pods: number
  cpu_request_m: number
  cpu_limit_m: number
  cpu_usage_m?: number
  cpu_recommend_m?: number
  mem_request_bytes: number
  mem_limit_bytes: number
  mem_usage_bytes?: number
  mem_recommend_bytes?: number
  flags: string[]
  // With an OpenCost in the cluster (response.pricing): the row's requests a month, and what its recommendation saves.
  cost_month_usd?: number
  saving_month_usd?: number
}

// Hourly unit prices read back from OpenCost's allocation (cost ÷ hours over every namespace).
export interface CostUnitPrices {
  cpu_core_hour_usd: number
  ram_byte_hour_usd: number
  window: string
  source: 'opencost'
  // absent = US dollars; the *_usd amounts are in this currency
  currency?: string
}

// GET /api/v1/cluster/cost/status
export interface CostStatus {
  available: boolean
  source: 'proxy' | 'none'
  endpoint?: string
  message?: string
  // the cluster could not be searched (a list failed or was refused, /healthz did not answer): not "not installed"
  check_failed?: boolean
  refused?: boolean
  reason?: string
  // cost is turned off on this install: nothing was looked for
  disabled?: boolean
}

export type CostWindow = '1h' | '6h' | '12h' | '24h' | '48h' | '7d' | '14d' | '30d'
export type CostAggregate = 'namespace' | 'controller'

// One allocation: a namespace, or a workload (controller) inside one. Costs are the window's total.
export interface CostRow {
  name: string
  namespace: string
  kind?: string
  cpu_cost: number
  ram_cost: number
  gpu_cost: number
  pv_cost: number
  network_cost: number
  load_balancer_cost: number
  total_cost: number
  cpu_core_hours: number
  ram_byte_hours: number
  cpu_efficiency: number
  ram_efficiency: number
  total_efficiency: number
  minutes: number
}

// GET /api/v1/cluster/cost?window=&aggregate= — scoped says the caller's namespace grant narrowed rows and totals.
export interface CostResponse {
  window: CostWindow
  aggregate: CostAggregate
  currency: string
  start?: string
  end?: string
  source: { namespace: string; service: string; port: number }
  scoped: boolean
  generated_at: string
  rows: CostRow[]
  totals: {
    cpu_cost: number
    ram_cost: number
    gpu_cost: number
    pv_cost: number
    network_cost: number
    load_balancer_cost: number
    total_cost: number
    cpu_core_hours: number
    ram_byte_hours: number
  }
}

export interface OptimizationResponse {
  namespace: string
  window_hours: number
  source: 'prometheus' | 'metrics-server' | 'none'
  store_refused?: boolean // the metrics store is not read for this person
  store_failed?: boolean // the metrics store could not be read: usage is metrics-server's, or none
  store_failed_reason?: string
  // the store holds several clusters and this one has no cluster value, so the usage may be another's
  store_mixes_clusters?: boolean
  generated_at: string
  rows: OptimizationRow[]
  totals: {
    pods: number
    cpu_request_m: number
    cpu_recommend_m: number
    mem_request_bytes: number
    mem_recommend_bytes: number
    // Rows without usage: the recommended totals count them at their requests.
    unmeasured_rows: number
    cost_month_usd?: number
    saving_month_usd?: number
  }
  // Set when the cluster has an OpenCost: the rows then carry cost_month_usd / saving_month_usd.
  pricing?: CostUnitPrices
  // an OpenCost is there but its prices could not be read
  pricing_unread?: boolean
  // The row kinds "Apply without restart" takes (k8s ResizeKindAllowed).
  resize_kinds?: string[]
}

// kubelet_volume_stats_* via Prometheus; null when the driver reports no
// stats or Prometheus does not scrape the kubelet.
export interface PVCUsage {
  used_bytes: number
  capacity_bytes: number
  percent: number
  fills_in_days?: number
  source: string
}

// The DRA rows the list API and the live updates send alike (k8s-service internal/drarow, resource.k8s.io/v1).
export interface DeviceClassItem {
  name: string
  labels?: Record<string, string>
  created_at?: string | null
  selector_count?: number
}

export interface ResourceClaimItem {
  name: string
  namespace: string
  labels?: Record<string, string>
  created_at?: string | null
  request_count?: number
  /** kubectl's STATE: pending, allocated, allocated,reserved, with deleted first while it is deleted */
  state?: string
}

export interface ResourceClaimTemplateItem {
  name: string
  namespace: string
  labels?: Record<string, string>
  created_at?: string | null
  request_count?: number
}

export interface ResourceSliceItem {
  name: string
  labels?: Record<string, string>
  created_at?: string | null
  /** kubectl's NODE: spec.nodeName, empty for a slice of all nodes or a node selector */
  node_name?: string | null
  driver_name?: string | null
  pool_name?: string | null
  device_count?: number
  all_nodes?: boolean
}

export interface DeploymentInfo {
  name: string
  namespace: string
  replicas: number
  // status.replicas: the pods its ReplicaSets hold, kubectl describe's "total"
  current_replicas?: number
  ready_replicas: number
  available_replicas: number
  updated_replicas: number
  unavailable_replicas?: number
  image: string
  images?: string[]
  labels: Record<string, string> | null
  selector: Record<string, string>
  created_at: string
  status: string
  progressing_reason?: string
}

export interface ReplicaSetInfo {
  name: string
  namespace: string
  current_replicas: number
  replicas: number
  ready_replicas: number
  available_replicas: number
  image: string
  images?: string[]
  containers?: string[]
  owner_deployment?: string
  owner_references?: Array<{
    kind?: string | null
    name?: string | null
    uid?: string | null
    controller?: boolean | null
  }>
  // the list row leaves labels out: no list shows them, and the drawer reads them from its describe answer
  labels?: Record<string, string>
  selector: Record<string, string>
  created_at: string
  status: string
}

export interface StatefulSetInfo {
  name: string
  namespace: string
  replicas: number
  ready_replicas: number
  current_replicas: number
  updated_replicas: number
  available_replicas: number
  service_name?: string | null
  images?: string[]
  status: string
  created_at?: string | null
}

export interface DaemonSetInfo {
  name: string
  namespace: string
  desired: number
  current: number
  ready: number
  updated: number
  available: number
  misscheduled: number
  unavailable: number
  node_selector?: Record<string, string> | null
  images?: string[]
  status: string
  created_at?: string | null
}

export interface JobInfo {
  name: string
  namespace: string
  completions?: number | null
  // kubectl's COMPLETIONS as the server prints it: "0/1 of 3"
  completions_text?: string | null
  parallelism?: number | null
  active: number
  succeeded: number
  failed: number
  status: string
  containers?: string[]
  images?: string[]
  start_time?: string | null
  completion_time?: string | null
  // list rows carry a Go duration string ("3s", "1m30s"); the describe view carries seconds
  duration?: string | null
  duration_seconds?: number | null
  created_at?: string | null
  owner_references?: Array<{
    kind?: string | null
    name?: string | null
    uid?: string | null
    controller?: boolean | null
  }>
}

export interface CronJobInfo {
  name: string
  namespace: string
  schedule: string
  suspend: boolean
  concurrency_policy?: string | null
  active: number
  last_schedule_time?: string | null
  last_successful_time?: string | null
  /** spec.timeZone (IANA name); absent = the kube-controller-manager's zone */
  time_zone?: string | null
  containers?: string[]
  images?: string[]
  created_at?: string | null
}

export interface HPAInfo {
  name: string
  namespace: string
  target_ref: string
  target_ref_kind?: string
  target_ref_name?: string
  labels?: Record<string, string> | null
  min_replicas?: number | null
  max_replicas: number
  current_replicas?: number | null
  desired_replicas?: number | null
  scaling_active?: boolean
  metrics: Array<Record<string, any>>
  conditions?: Array<Record<string, any>>
  last_scale_time?: string | null
  created_at: string
}

export interface VPAInfo {
  name: string
  namespace: string
  target_ref: string
  target_ref_kind: string
  target_ref_name: string
  update_mode: string
  container_policies?: Array<Record<string, any>> | null
  conditions?: Array<Record<string, any>> | null
  recommendations?: Array<Record<string, any>> | null
  cpu_target: string
  memory_target: string
  provided: string
  labels?: Record<string, string>
  created_at: string
  // spec.updatePolicy.minReplicas / evictAfterOOMSeconds (the CRD's wide columns MinReplicas, OOMSeconds) and
  // spec.startupBoost, as written; null when the VPA leaves them out
  min_replicas?: number | null
  evict_after_oom_seconds?: number | null
  startup_boost?: Record<string, Record<string, unknown>> | null
}

export interface PDBInfo {
  name: string
  namespace: string
  min_available?: string | null
  max_unavailable?: string | null
  current_healthy: number
  desired_healthy: number
  disruptions_allowed: number
  expected_pods: number
  selector: Record<string, string>
  labels?: Record<string, string> | null
  created_at: string
}

export interface PriorityClassInfo {
  name: string
  value: number
  global_default: boolean
  preemption_policy: string
  description: string
  labels?: Record<string, string>
  created_at: string
}

export interface RuntimeClassInfo {
  name: string
  handler: string
  overhead?: Record<string, string>
  scheduling?: Record<string, unknown>
  labels?: Record<string, string>
  created_at: string
}

export interface LeaseInfo {
  name: string
  namespace: string
  holder_identity?: string
  lease_duration_seconds?: number
  lease_transitions?: number
  renew_time?: string
  acquire_time?: string
  labels?: Record<string, string> | null
  created_at: string
}

export interface ResourceQuotaInfo {
  name: string
  namespace: string
  status_hard: Record<string, string>
  status_used: Record<string, string>
  labels?: Record<string, string> | null
  created_at: string
}

export interface LimitRangeInfo {
  name: string
  namespace: string
  limits: Array<{
    type?: string
    default?: Record<string, string>
    default_request?: Record<string, string>
    max?: Record<string, string>
    min?: Record<string, string>
  }>
  labels?: Record<string, string> | null
  created_at: string
}

export interface WebhookConfigInfo {
  name: string
  webhooks_count: number
  labels?: Record<string, string>
  created_at: string
}

export interface WebhookConfigInfo {
  name: string
  webhooks_count: number
  labels?: Record<string, string>
  created_at: string
}

export interface PodInfo {
  name: string
  namespace: string
  status: string
  phase: string
  status_reason?: string | null
  status_message?: string | null
  node_name?: string
  pod_ip?: string
  containers: Array<any>
  init_containers?: Array<any>
  labels: Record<string, string> | null
  created_at: string
  restart_count: number
  ready: string
  owner_references?: Array<{
    kind?: string | null
    name?: string | null
    uid?: string | null
    controller?: boolean | null
  }>
  deletion_timestamp?: string | null
  service_account_name?: string
  config_map_refs?: string[]
  secret_refs?: string[]
  priority_class_name?: string
  runtime_class_name?: string
  resource_claims?: string[]
  resource_claim_templates?: string[]
}

/** One row of the Pods list as k8s-service pages it (`/cluster/pods/page`); `status` is the Status column. */
export interface PodListRow {
  name: string
  namespace: string
  status: string
  phase: string
  ready: string
  restart_count: number
  node_name: string
  pod_ip: string
  created_at: string
  deletion_timestamp?: string
  service_account_name?: string
  /** the card colour, in a passive page only */
  health?: 'ok' | 'warn' | 'error'
}

/** One row of deployments/page, statefulsets/page and daemonsets/page. */
export interface WorkloadListRow {
  name: string
  namespace: string
  status: string
  /** why a Deployment's rollout stopped */
  reason?: string
  desired: number
  ready: number
  updated: number
  available: number
  /** the first container's, with how many containers more */
  image: string
  images_more?: number
  /** the later image the search matched, when nothing else of the row did */
  image_match?: string
  created_at: string
  health: 'ok' | 'warn' | 'error'
}

export interface WorkloadPage {
  items: WorkloadListRow[]
  /** rows the search and the state matched, of which items are the first */
  total: number
  passive: boolean
  namespaces_read?: number
  namespaces_refused?: string[]
}

export interface WorkloadPageParams {
  cluster?: string
  namespace?: string
  q?: string
  state?: string
  sort?: string
  dir?: 'asc' | 'desc'
  limit: number
}

/** The Pods list's summary cards, over the namespaces, the search and the label selector, before the state a pressed card keeps. */
export interface PodListStats {
  total: number
  ready: number
  not_ready: number
  pending: number
  terminating: number
  error: number
  restarted: number
  completed: number
  top_reasons: Array<{ reason: string; count: number }>
  // by the Cluster View card colour
  health?: { ok: number; warn: number; error: number }
}

export interface PodPage {
  items: PodListRow[]
  /** rows the search matched */
  total: number
  /** of those, the ones whose Status (the phase without one) is not Running, Completed or Succeeded; a server from before it sends none */
  not_running?: number
  stats: PodListStats
  /** changes when a row could show something new; "" when the server listed the cluster */
  revision: string
  /** the revision sent is current: no rows came */
  unchanged?: boolean
  source: 'index' | 'list'
  /** when the rows were last heard to be kept up; only while the server's watch is not keeping them up */
  read_at?: string
  /** the server understood `passive=1`; a server from before it sends none */
  passive?: boolean
  /** a passive page of every namespace for a grant limited to namespaces: how many were read, and which the cluster refused */
  namespaces_read?: number
  namespaces_refused?: string[]
  /** with `groups`: the matched pods per namespace, largest first, the rest as "(other)" */
  by_namespace?: { name: string; count: number }[]
  /** a drawer table's conditions as the server applied them; a server from before them sends none */
  filters?: { namespace?: string; namespaces?: string[]; state?: string; config_map?: string; secret?: string; service_account?: string; label_selector?: string; owner?: string; app?: string }
  /** 202 while the application filter's table is read: ask again; the rows beside it are the ones held, if any */
  reading?: boolean
}

/** One node on the Cluster View node map: its pods by the cards' colour (getPodHealth); node "" = not scheduled. */
export interface PodNodeCount {
  node: string
  total: number
  ok: number
  warn: number
  error: number
}

/** A pod as a Cluster View node box draws it (k8s-service nodeBoxPod): the full row's fields of the same names, and the
 * card colour the server gives it (podHealth, the page's getPodHealth). No containers: the pod's window reads the pod.
 * The labels are for the menu's Delete, which asks for the name of a pod Helm manages (systemObject). */
export interface NodeBoxPod {
  name: string
  namespace: string
  node_name: string
  pod_ip: string
  status: string
  phase: string
  restart_count: number
  created_at: string
  labels: Record<string, string> | null
  health: 'ok' | 'warn' | 'error'
  health_reason: string
}

/** A box's rows: its read's NodeBoxPods, and the full rows its live watch sends in their place as they change. */
export type NodeBoxRow = NodeBoxPod | PodInfo

export interface PodNodeSummary {
  /** nodes with at least one pod the search matched, by name */
  nodes: PodNodeCount[]
  /** pods the search matched */
  total: number
  /** pods of the namespace choice before the search */
  all: number
  revision: string
  unchanged?: boolean
  source: 'index' | 'list'
}

/** One pod of the Infra Map: name, namespace, node, owner and label set (places in PodMap's lists, -1 = none), health (0 ok, 1 warn, 2 error), reason (a place), restarts and ended (1 = Succeeded or Failed). */
export type PodMapRow = [name: string, namespace: number, node: number, owner: number, labels: number, health: 0 | 1 | 2, reason: number, restarts: number, ended: 0 | 1]

export interface PodMap {
  /** "" is the pods not yet scheduled */
  nodes: string[]
  namespaces: string[]
  owners: Array<{ kind: string; name: string }>
  labels: Array<Record<string, string>>
  reasons: string[]
  pods: PodMapRow[]
  /** the namespaces whose pods were read, null = every namespace */
  read_namespaces: string[] | null
  total: number
  limit: number
  /** more pods than `limit`: only `total` is sent */
  over: boolean
  revision: string
  unchanged?: boolean
  source: 'index' | 'list'
}

export interface PodPageParams {
  /** one application's pods: its key, "(none)" or "(not read)" */
  app?: string
  /** '1' on the request of a pressed Refresh with app=, and on no other */
  refresh?: '1'
  namespace?: string
  q?: string
  sort?: string
  dir?: 'asc' | 'desc'
  offset: number
  limit: number
  revision?: string
  /** one owner's pods, `<kind>/<name>` */
  owner?: string
  health?: 'ok' | 'warn' | 'error'
  phase?: string
  runtime_class?: string
  priority_class?: string
  /** `<namespace>/<name>,…`: pods running as any of these service accounts */
  service_account?: string
  /** pods naming this ConfigMap or Secret of `namespace` (a volume, the environment, an image pull secret) */
  config_map?: string
  secret?: string
  /** pods whose labels this selector selects, as the API server reads one */
  label_selector?: string
  /** 1: also count the matched pods per namespace, node and phase (`by_namespace` …) */
  groups?: 1
  /** how many of each group before "(other)" (server default 20, at most 1000) */
  group_top?: number
  /** `a,b`: pods of any of these namespaces (at most 20; not with `namespace`) */
  namespaces?: string
  /** one of the card states: ready, not_ready, pending, completed, terminating, error, restarted */
  state?: string
  /** the cluster to read, in place of the selected one */
  cluster?: string
  /** 1: a read that starts no watch (the table of several clusters) */
  passive?: 1
}

export interface PodRbacRule {
  verbs: string[]
  api_groups: string[]
  resources: string[]
  resource_names: string[]
  non_resource_urls: string[]
}

export interface PodRbacSubject {
  kind?: string | null
  api_group?: string | null
  name?: string | null
  namespace?: string | null
}

export interface PodRbacRoleRef {
  api_group?: string | null
  kind?: string | null
  name?: string | null
}

export interface PodRbacResolvedRole {
  api_group?: string | null
  kind?: string | null
  name?: string | null
  rules: PodRbacRule[]
  error?: string | null
}

export interface PodRbacBinding {
  name: string
  namespace?: string | null
  subjects: PodRbacSubject[]
  matched_by?: Array<{
    reason?: string | null
    broad?: boolean | null
    subject?: PodRbacSubject | null
  }>
  is_broad?: boolean | null
  role_ref: PodRbacRoleRef
  resolved_role: PodRbacResolvedRole
  created_at?: string | null
}

export interface PodRbacResponse {
  pod_name: string
  namespace: string
  service_account_name: string
  service_account_labels?: Record<string, string> | null
  secrets?: string[]
  bindings: Array<{ binding_type: string; binding_name: string; role_kind: string; role_name: string }>
  pod: { name: string; namespace: string }
  service_account: { name: string; namespace: string }
  service_account_error?: string
  include_authenticated: boolean
  // A list the cluster refused has no key here and its reason in *_error: it is not empty.
  role_bindings?: PodRbacBinding[]
  role_bindings_error?: string
  cluster_role_bindings?: PodRbacBinding[]
  cluster_role_bindings_error?: string
  errors: string[]
}

export interface PVCInfo {
  name: string
  namespace: string
  status: string
  volume_name?: string
  storage_class?: string
  capacity?: string
  requested?: string
  // the volume's modes once bound (kubectl's ACCESS MODES), and what the claim asks for
  access_modes: string[]
  requested_access_modes?: string[]
  created_at: string
  usage?: PVCUsage | null // only with getPVCs(..., usage = true)
  usage_blocked?: boolean // the metrics store is not read for this person
  usage_unread?: 'refused' | 'failed' | 'off' // the usage was not read: refused, the read failed, or no Prometheus to read
  usage_trend_unread?: boolean // the growth trend behind "Full in" could not be read
  usage_store_warning?: string // what the metrics store's registration leaves out of the usage
}

export interface PVInfo {
  name: string
  status: string
  capacity: string
  access_modes: string[]
  storage_class?: string
  reclaim_policy: string
  claim_ref?: {
    namespace?: string
    name?: string
  } | null
  volume_mode?: string | null
  source?: string | null
  driver?: string | null
  volume_handle?: string | null
  node_affinity?: string | null
  reason?: string | null
  message?: string | null
  created_at: string
}

export interface StorageClassInfo {
  name: string
  provisioner: string
  reclaim_policy?: string | null
  volume_binding_mode?: string | null
  allow_volume_expansion?: boolean | null
  is_default: boolean
  parameters: Record<string, any> | null
  mount_options?: string[] | null
  // the describe answer's topology terms (k8s storage_class.go)
  allowed_topologies?: Array<{ match_label_expressions: Array<{ key: string; values: string[] | null }> }> | null
  labels?: Record<string, string> | null
  annotations?: Record<string, string> | null
  finalizers?: string[] | null
  created_at?: string | null
}

export interface VolumeAttachmentInfo {
  name: string
  attacher?: string | null
  node_name?: string | null
  persistent_volume_name?: string | null
  attached?: boolean | null
  attach_error?: { time?: string | null; message?: string | null } | null
  detach_error?: { time?: string | null; message?: string | null } | null
  created_at?: string | null
}

export interface ServiceAccountInfo {
  name: string
  namespace: string
  secrets: number
  secrets_list?: string[]
  image_pull_secrets?: string[]
  created_at?: string | null
  labels?: Record<string, string> | null
  annotations?: Record<string, string> | null
}

export interface RoleInfo {
  name: string
  namespace: string
  rules_count: number
  created_at?: string | null
  labels?: Record<string, string> | null
  annotations?: Record<string, string> | null
}

export interface RoleBindingSubject {
  kind?: string | null
  name?: string | null
  namespace?: string | null
  apiGroup?: string | null
}

export interface RoleBindingInfo {
  name: string
  namespace: string
  role_ref_kind: string
  role_ref_name: string
  subjects_count: number
  subjects?: RoleBindingSubject[]
  created_at?: string | null
  labels?: Record<string, string> | null
  annotations?: Record<string, string> | null
}

export interface ClusterRoleInfo {
  name: string
  rules_count: number
  created_at?: string | null
  labels?: Record<string, string> | null
  annotations?: Record<string, string> | null
}

export interface ClusterRoleBindingInfo {
  name: string
  role_ref_kind: string
  role_ref_name: string
  subjects_count: number
  subjects?: RoleBindingSubject[]
  created_at?: string | null
  labels?: Record<string, string> | null
  annotations?: Record<string, string> | null
}

export interface ConfigMapInfo {
  name: string
  namespace: string
  data_count: number
  data_keys?: string[] | null
  binary_keys?: string[] | null
  labels?: Record<string, string> | null
  created_at?: string | null
}

export interface SecretInfo {
  name: string
  namespace: string
  type: string
  data_count: number
  data_keys?: string[] | null
  labels?: Record<string, string> | null
  created_at?: string | null
}

export interface CRDInfo {
  name: string
  group: string
  // the storage version, which the instance pages ask the API for
  version: string
  // the versions the API serves, sorted (kubectl's VERSIONS)
  served_versions?: string[]
  scope: string
  kind: string
  created_at?: string | null
  labels?: Record<string, string> | null
  annotations?: Record<string, string> | null
}

export interface CustomResourceInstanceInfo {
  name: string
  namespace: string
  kind: string
  group: string
  version: string
  scope: string
  crd_name: string
  created_at?: string | null
  labels?: Record<string, string> | null
}

// /custom-resources/all: the instances the caller may list, the kinds the cluster refused it (403) and the kinds
// whose list failed otherwise (code 0: no answer)
export interface CustomResourceListFailure {
  kind: string
  code: number
  error: string
}

export interface CustomResourceInstanceList {
  items: CustomResourceInstanceInfo[]
  forbidden_kinds?: string[]
  failed_kinds?: CustomResourceListFailure[]
}

export interface TopologyGraph {
  nodes: Array<{
    id: string
    type: string
    name: string
    namespace?: string
    status: string
    metadata: Record<string, any>
  }>
  edges: Array<{
    id: string
    source: string
    target: string
    type: string
    label?: string
  }>
  metadata: Record<string, any>
}

// Resource Graph types
export type ResourceGraphEdgeType =
  | 'owns' | 'selects' | 'mounts' | 'routes' | 'binds'
  | 'bound_to' | 'provisions' | 'hpa_targets' | 'network_policy'
  | 'endpoint_of' | 'sa_used_by' | 'tls'

export interface ResourceGraphNode {
  id: string
  kind: string
  name: string
  namespace: string
  status: string
  // how the lists draw that status (a pod's Pods-list colour, a workload's summary status); absent for kinds the lists
  // give no colour
  health?: 'ok' | 'warn' | 'error'
  ready?: string
  labels?: Record<string, string>
  nodeName?: string
  ownerKind?: string
  instanceLabel?: string
  // with group_by app, part-of, instance or name: the box's application or label value; neither of the two says it has
  // none, groupNotRead that what would say was not read
  groupKey?: string
  groupNotRead?: boolean
  // a group of pods (or their per-pod PVCs and PVs) drawn as one box, asked with group_pods: the kind stays
  // the members' kind, members are their names
  group?: boolean
  count?: number
  members?: string[]
  ownerName?: string
  restarted?: number
  // a pod on its node's network: whether a NetworkPolicy applies to it depends on the network plugin
  hostNetwork?: boolean
}

export interface ResourceGraphEdge {
  source: string
  target: string
  type: ResourceGraphEdgeType
  // how many edges an edge of a group stands for
  count?: number
}

export interface ResourceGraphOptions {
  groupPods?: boolean
  groupBy?: 'none' | 'node' | 'app' | 'part-of' | 'instance' | 'name'
  expand?: string[]
}

export interface ResourceGraphGroupName {
  name: string
  source: 'argocd' | 'helm' | 'part-of' | 'instance' | 'name'
  namespace?: string
  installation?: string
}

export interface ResourceGraphResponse {
  nodes: ResourceGraphNode[]
  edges: ResourceGraphEdge[]
  // with group_by=app: what each groupKey stands for
  group_names?: Record<string, ResourceGraphGroupName>
  // kinds the user may not list in this cluster, left out of the graph
  forbidden_kinds?: string[]
}

export interface TopResources {
  // set by k8s-service when the metrics API call failed (e.g. no metrics-server), the cluster's reason
  pod_metrics_error?: string
  node_metrics_error?: string
  // the cluster refused that read (403); the dashboard keeps it and asks it no more (pages/dashboard/topResourcesRead)
  pod_metrics_refused?: boolean
  node_metrics_refused?: boolean
  top_pods: Array<{
    namespace: string
    name: string
    cpu: string
    memory: string
  }>
  top_nodes: Array<{
    name: string
    cpu: string
    cpu_percent: string
    memory: string
    memory_percent: string
  }>
}


export type UserRole = 'admin' | 'read' | 'write' | 'pending'

export interface AuthRoleInfo {
  id: number
  name: string
  permissions: string[] | null
}

export interface RoleWithDetails {
  id: number
  name: string
  description: string
  is_system: boolean
  permissions: string[]
  created_at: string
  updated_at: string
  // The chart binds this custom role's group: only a global admin or an Admin of the cluster gives it.
  chart_bound?: boolean
  // Another role this custom role acts as on a cluster: its name, stored before such names were refused, differs only
  // in letter case, spaces or punctuation (a built-in named first).
  same_group_as?: string
}

export interface Member {
  id: string
  name: string
  email?: string
  team?: string | null
  role: AuthRoleInfo | null
  created_at: string
  updated_at: string
  // GET /auth/me only: the per-cluster permission matrix the session token
  // carries ("*" = global), the cluster role names, and the token lifetime the
  // client paces its refresh on. The browser cannot read the HttpOnly cookie.
  permissions_matrix?: Record<string, string[]>
  cluster_roles?: Record<string, string>
  // Namespace-scoped grants: cluster id → the namespaces the grant there is limited to (absent = whole cluster).
  cluster_namespaces?: Record<string, string[]>
  // GET /auth/me only: cluster id → the grant's stored addons; absent for an API key's token and on older servers.
  cluster_addons?: Record<string, string[] | null>
  token_ttl_minutes?: number
  // How the account was created: 'password' (form/admin) or 'oidc' (single
  // sign-on, no password).
  auth_source?: 'password' | 'oidc'
  // Account state on the admin list: last successful sign-in, the temporary
  // password lock and the dormant lock (absent when not locked).
  last_login_at?: string | null
  locked_until?: string
  dormant_locked_at?: string
  // the chart's admin account while admin.enabled is false
  builtin_admin_off?: boolean
  // a temporary password: the next sign-in asks for a new one; its end (absent = none) and whether it has passed
  must_change_password?: boolean
  temp_password_expires_at?: string
  temp_password_expired?: boolean
}

// GET /auth/dormant-accounts/config — whether the dormant-account sweeper is
// on (Admin → Users shows "sweep now" and the lock badges either way).
export interface DormantAccountsConfig {
  enabled: boolean
  days: number
  exempt_admins: boolean
}

// GET /auth/admin/audit/integrity — the audit hash chain: how far it is
// sealed and the last digest anchored in the S3 sink (null = none yet).
export interface AuditAnchor {
  id: number
  created_at: string
  from_seq: number
  to_seq: number
  rows: number
  anchor_hash: string
  sink: string
  object_key: string
  actor: string
}

export interface AuditIntegrityStatus {
  enabled: boolean
  seal_seconds?: number
  anchor_sink?: string
  anchor_hours?: number
  oldest_seq: number
  sealed_through_seq: number
  unsealed_rows: number
  last_anchor: AuditAnchor | null
}

export interface AuditAnchorCheck {
  id: number
  to_seq: number
  object_key: string
  head_ok: boolean
  object_ok?: boolean
  reviews_ok?: boolean
  error?: string
}

// POST /auth/admin/audit/integrity/verify — one recomputation of a range.
export interface AuditVerifyReport {
  from_seq: number
  to_seq: number
  rows: number
  ok: boolean
  first_bad_seq?: number
  reason?: string // hash_mismatch | chain_break | gap | anchor_mismatch
  anchors: AuditAnchorCheck[]
}

// GET /auth/oidc/config — what the login page renders: the SSO button (when a
// provider is configured) and whether the password form is shown.
export interface OIDCLoginConfig {
  enabled: boolean
  display_name: string
  password_login: 'on' | 'admin-only' | 'off'
  /** self-service registration (ALLOW_REGISTRATION); absent on older servers = unknown, keep the link */
  registration?: boolean
  /** each sign-in takes the role from the provider's groups (syncRoles): an admin's role in Kubeast does not last */
  roles_from_groups?: boolean
  /** single sign-on groups also decide the cluster addons at each sign-in */
  addons_from_groups?: boolean
}

// One account a bulk role change left as it was.
export interface BulkRoleFailure {
  user_id: string
  email?: string
  reason: 'failed' | 'not_found' | 'self' | 'last_admin'
}

export interface BulkRoleAnswer {
  updated: Member[]
  failed: BulkRoleFailure[]
}

// AdminResetPassword 응답: Member 필드 + 1회용 평문 비밀번호
export interface AdminResetPasswordResponse extends Member {
  temporary_password: string
  // while the built-in admin is off: the admins who can still get in and the newest single sign-on among them
  remaining_admins?: number
  latest_admin_sso_login_at?: string
}

// One account a bulk creation left out; detail is what the reason's words cannot say.
// The text a YAML window's edit began from, as what it does not share with the text saved: `head` lines from the start and
// `tail` from the end are the saved text's, `lines` lie between.
export interface YamlOpened {
  head: number
  tail: number
  lines: string[]
}

// What a YAML window's apply answers (k8s-service applyResourceYAML): the object, the line kubectl would print and
// whether the patch wrote nothing.
export interface YamlApplied {
  name: string
  namespace?: string
  kind: string
  api_version: string
  message: string
  unchanged?: boolean
}

// What a YAML window's Preview changes answers (k8s-service PreviewResourceYAML): the lines a save would change, as the
// cluster worked them out without saving. `unchanged` is missing for a Secret whose values the caller may not reveal
// and who wrote a value: the masks would say the same whether it moved or not. The two name lists are keys only.
export interface YamlPreviewAnswer {
  diff: string
  lines_added: number
  lines_removed: number
  unchanged?: boolean
  // too many changed lines for a line by line comparison: no diff and no counts, only how many lines lie between what the two keep
  too_large?: boolean
  changed_from?: number
  changed_to?: number
  kept_masked?: string[]
  changed_masked?: string[]
}

export interface BulkCreateFailure {
  email: string
  // cluster_role: said by the screen before anything is sent, the rest by the server too
  reason: 'missing_fields' | 'name' | 'name_length' | 'password' | 'role' | 'cluster_role' | 'ceiling' | 'team' | 'exists' | 'failed'
  detail?: string
  // a password the rules refused: the rule of `detail` (utils/passwordRule)
  code?: string
  values?: Record<string, string | number>
}

export interface BulkCreateAnswer {
  created: Member[]
  failed: BulkCreateFailure[]
}

export interface Organization {
  id: number
  type: 'team'
  name: string
  created_at: string
}

// A row of the admin Teams list (GET /auth/admin/organizations?type=all): a team made by hand, or an SSO team a
// sign-in group made (its group's value in external_id, which only this answer carries).
export interface AdminOrganization {
  id: number
  type: 'team' | 'oidc_team'
  name: string
  external_id?: string
  members: number
  last_synced_at?: string
  created_at: string
}

export interface TeamMember {
  id: string
  name: string
  email: string
  role?: { name: string } | null
}

// Audit log types — mirror services/pkg/audit/types.go Entry & Filter.
export interface AuditLogEntry {
  ID: number
  CreatedAt: string
  Service: string
  Action: string
  ActorUserID: string
  ActorEmail: string
  TargetID: string
  TargetType: string
  TargetEmail: string
  Cluster: string
  Namespace: string
  Result: 'success' | 'failure' | string
  Error: string
  RequestIP: string
  UserAgent: string
  RequestID: string
  Path: string
  Before?: unknown
  After?: unknown
}

export interface AuditLogFilter {
  service?: string
  action?: string
  actor_email?: string
  target_id?: string
  cluster?: string
  namespace?: string
  result?: 'success' | 'failure' | 'unknown'
  since?: string  // RFC3339
  until?: string  // RFC3339
  limit?: number
  offset?: number
  as_of?: number  // the first page's as_of: later pages and the CSV keep its rows
}

export interface AuditLogListResponse {
  total: number
  items: AuditLogEntry[]
  as_of?: number  // the highest id this read counted
  export_limit?: number  // rows one CSV export holds at most
}

// Admin AI usage — ai.chat.complete (chat turns, Optimization explanations) and
// ai.investigation.run (alert investigations) audit records aggregated per
// user/model/cluster, each source in rows of its own.
export type AIUsageGroup = 'user' | 'model' | 'cluster'
export type AIUsageSource = 'chat' | 'investigation'

export interface AIUsageQuery {
  since?: string // RFC3339
  until?: string // RFC3339
  group?: AIUsageGroup
}

export interface AIUsageRow {
  source: AIUsageSource
  key: string
  requests: number
  failures: number
  prompt_tokens: number
  cached_tokens: number | null // null: the source's records do not carry it
  prompt_chars: number | null
  completion_tokens: number
  total_tokens: number
  token_requests: number
  tool_calls: number
  avg_duration_ms: number
  last_at: string
}

// Every group of a source in the period, also the ones past the limit; rows = listed.
export interface AIUsageTotals {
  groups: number
  rows: number
  requests: number
  failures: number
  prompt_tokens: number
  completion_tokens: number
  total_tokens: number
  token_requests: number
  tool_calls: number
  truncated: boolean
}

export interface AIUsageResponse {
  since: string
  until: string
  group: AIUsageGroup
  rows: AIUsageRow[]
  limit: number | null
  truncated: boolean
  totals: { chat: AIUsageTotals; investigation: AIUsageTotals; all: AIUsageTotals } | null
  // people's good and bad marks on answers by model, sent only when grouped by model and only when there are marks
  feedback?: Array<{ model: string; up: number; down: number }>
  /** the marks could not be read; the usage stands */
  feedback_failed?: boolean
}

export interface AuthResponse {
  member?: Member
  user?: Member
}

export type OptimizationStreamHandlers = {
  onObserved?: (content: string) => void
  onContent?: (chunk: string) => void
  onUsage?: (usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number }) => void
  onMeta?: (meta: { finish_reason?: string | null; max_tokens?: number | null }) => void
  // key and args: a refusal the server writes for the screen (aiChat.error.<key>), as in the chat
  onError?: (message: string, key?: string | null, args?: Record<string, unknown> | null) => void
  onDone?: () => void
  signal?: AbortSignal
}

export interface Session {
  id: string
  title: string
  created_at: string
  updated_at: string
  message_count: number
}

export interface SessionDetail {
  id: string
  title: string
  created_at: string
  updated_at: string
  messages: Array<{
    id: number
    role: string
    content: string
    tool_calls?: any
    usage?: { prompt_tokens?: number; completion_tokens?: number; cached_tokens?: number; model_calls?: number; model?: string | null; stopped?: boolean; failed?: boolean } | null
    created_at: string
  }>
  // the conversation's messages older than `messages`, which holds its newest page
  messages_before?: number
  // the cluster the conversation was started on ("" for none)
  cluster_id?: string
}

// GET /cluster/nodes/{name}/drain/status. Any server answers it from the database: `interrupted` is a drain whose
// server stopped before it ended, `cordoned_nodes` the drain's nodes the cluster still has cordoned once it failed or
// was interrupted ([] when none is, null when they could not be read).
export interface DrainStatusAnswer {
  id: string
  node: string
  status: string
  message?: string | null
  pods_total?: number | null
  pods_done?: number | null
  cordoned_nodes?: string[] | null
}

// GET /api/v1/cluster/networkpath?start=<kind>/<namespace>/<name>&port=&from= — the static route of a request through
// the objects the signed-in user can read (Network Path).
export type PathStatus = 'ok' | 'broken' | 'blocked' | 'unknown' | 'not_visible'

export interface PathHop {
  kind: string
  namespace?: string
  name?: string
  status: PathStatus
  code?: string
  params?: Record<string, string>
  pods?: string[]
}

export interface PathLeg {
  match: string
  hops: PathHop[]
  result: 'reachable' | 'broken' | 'unknown'
  first_issue: number
}

export interface NetworkPathResult {
  start: string
  from?: string
  legs: PathLeg[]
  notes: { code: string; params?: Record<string, string> }[]
  truncated?: boolean
  unevaluated?: NetpolUnevaluated[]
}

/** GET /cluster/pods/labels: `ready` false while the server has no pod rows to count, and then nothing else. */
export interface PodLabelNames {
  ready: boolean
  names?: { key: string; pods: number; values: number }[]
  total?: number
}

export interface PodLabelValues {
  ready: boolean
  key?: string
  values?: { value: string; pods: number }[]
  total?: number
}
