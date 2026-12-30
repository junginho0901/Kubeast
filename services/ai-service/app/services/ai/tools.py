# Kubernetes tool 정의 — Anthropic/OpenAI function-calling 형식의 정적 tool list.
#
# ai_service.py 의 _get_k8s_readonly_tool_definitions / _get_k8s_write_tool_definitions
# 에서 추출. 정적 데이터라 instance 의존 없음. AIService 는 import 해서 그대로
# 사용하거나 _filter_tools_by_role 로 user role 에 맞춰 걸러낸다.
#
# 변경 시 주의: tool 의 name 이 ai_service.py 의 _execute_function_with_context
# (tool dispatch) 의 if-elif chain 과 매칭되어야 함. name 변경 / 추가 / 삭제 시
# dispatch 도 함께 갱신.

from contextlib import contextmanager
from contextvars import ContextVar
from typing import Dict, Iterator, List, NamedTuple, Optional, Sequence, Tuple

from app.services import cause_naming, edge_gap, switch

# resource_graph's call parameters, offered only where the cluster has features.callGraph on (features.PARAM_GATES), and
# in the MCP server's list only with CALL_GRAPH_ENABLED (offer_call_graph).
CALLS_PARAM = "include"
CALLS_SINCE_PARAM = "since"
CALLS_WINDOW_PARAMS = ("since_time", "until_time")
CALLS_PARAMS = (CALLS_PARAM, CALLS_SINCE_PARAM, *CALLS_WINDOW_PARAMS)
CALLS_DESCRIPTION = (
    " With include [\"calls\"] it adds who calls whom over since, or the fixed window since_time to until_time — requests, errors and "
    "p90 latency from the traces, connections and drops from the network — with the failing workloads that call nothing failing first "
    "and the cause → … → symptom paths between them: a caller of a failing service is more often its victim than its cause."
)
# What the calls add with CALL_GRAPH_CLIENT_LATENCY (chart features.callGraph.clientLatency, off by default): the words after
# CALLS_DESCRIPTION, so only where the calls are offered (offer_client_latency).
CALLS_CLIENT_DESCRIPTION = (
    " Read it too when calls are slow and nothing fails: beside p90_ms, the p90 the callee measured, client_p90_ms is the p90 its caller "
    "measured, and time_outside_callee lists the calls whose caller waited much longer than its callee worked — that time is spent outside "
    "the callee's own work, between the two (the network, a proxy, waiting for a connection) or in the caller. It does not show which is at "
    "fault: name both ends as candidates, not as causes, and what would tell them apart (a trace of the call). Ask over a "
    "window no longer than the slow time: a p90 hides what fewer than a tenth of the calls did."
)

# get_node_metrics' view of one node, offered only where the cluster has features.nodeNeighbors on (features.PARAM_GATES),
# and in the MCP server's list only with NODE_NEIGHBORS_ENABLED (offer_node_neighbors).
NODE_PARAMS = ("node", "since_time", "until_time")
NODE_DESCRIPTION = (
    " With node: what used that node's CPU between since_time and until_time (default the last 30 minutes) against the same length "
    "before it — the containers of every namespace on it ranked by cores, with what each grew by, its request, limit, start, throttling "
    "and time spent waiting for a CPU; the node's CPUs one by one, since one full CPU does not show in the average of every node's "
    "usage; and a role: suspected_aggressor, suspected_victim (slowed and not throttled while the node was busy: look at its "
    "neighbours, not at it), own_limit (stopped by its own CPU limit). Use it when several workloads got slow together and none fails "
    "or is throttled: find the node they share (k8s_get_resources pods), then call it with that node and a since_time before they "
    "slowed. A role is a suspicion, not proof; not_run and cannot_say name what was not read, which is not \"normal\". Without "
    "Prometheus it gives current values only and no role."
)

# timeline's changes view, offered to the model only with AI_TIMELINE_CHANGES (chart ai.timelineChanges, off by default):
# off, timeline is offered without the view parameter and without these words (offer_timeline_changes).
TIMELINE_CHANGES_PARAM = "view"
# What the view does not read (k8s-service's timelineChangeSources): an answer without a change is not "nothing changed".
TIMELINE_CHANGES_NOT_LISTED = (
    " It does not list a replica count set without a new revision (kubectl scale, a scale button: only events say it, while they last — "
    "a Deployment's ScalingReplicaSet), a deleted object or a change to any other kind (a Service, a NetworkPolicy …), so an answer without "
    "them is not \"nothing changed\": read the events view too."
)
# The view's further sources (k8s-service's timelineMoreChangeSources), said only with AI_TIMELINE_CHANGES_MORE too (chart
# ai.timelineChangesMore, off by default): in the place of TIMELINE_CHANGES_NOT_LISTED (_timeline_with_more_changes).
TIMELINE_CHANGES_MORE = (
    " In a named namespace it also lists the Jobs made (by which CronJob, other controller or field manager), NetworkPolicy writes, Service writes by a manager "
    "that sets its selector or ports, and replica counts set on a Deployment (kubectl scale or an autoscaler, at the time its ReplicaSet's count was set, or a write; "
    "to is the count now) or by a write on a StatefulSet — when, by which field manager and the names of the fields it sets, never a value."
)
TIMELINE_CHANGES_MORE_NOT_LISTED = (
    " It does not list a StatefulSet's kubectl scale, a replica count set by the write that made a rollout, a deleted object (a finished Job cleaned up too) or a change to "
    "any other kind (an Ingress, a PVC …), so an answer without them is not \"nothing changed\": read the events view too."
)
TIMELINE_CHANGES_DESCRIPTION = (
    " view \"changes\" answers instead what changed from since_time to until_time (default the 4 hours before now, exact), newest first, at most 50: "
    "rollouts compared with the revision before (images, the names of other pod template fields, the keys of env, labels and annotations that were added, "
    "removed or changed — never a value), ConfigMap and Secret last writes and the field manager that wrote them (metadata only), Helm release revisions, "
    "HPA last scales, node creations and condition changes, Argo CD syncs and container restarts with their reason. Each object keeps only its last write, "
    "scale or restart." + TIMELINE_CHANGES_NOT_LISTED + " summary.changes_total and by_source count every change of the window; a source in summary.not_read or summary.skipped is null in by_source: not counted, "
    "not zero (without a namespace, every namespace's restarts need listing pods across the cluster: name a namespace). Use it first for \"why did this break?\", then line the changes up with when the symptom started."
)

# The view's ConfigMap and Secret writes with the running pods that use them, said only with AI_QUIET_CHANGES (chart
# ai.quietChanges, off by default) where the view is offered (offer_quiet_changes): these words after the view's, and
# near_time, which tool-server ranks the writes from.
CONFIG_CHANGES_PARAM = "near_time"
CONFIG_CHANGES_DESCRIPTION = (
    " view \"changes\" also answers config_in_use ahead of the changes: the ConfigMap and Secret writes of the window, those a running pod uses "
    "first, then the nearest to near_time (default the window's end) — when, by which field manager, the data keys that writer sets (never a "
    "value), the managers that wrote it before, and the workloads whose running pods use it (as a volume, through subPath or env; "
    "pods_with_new_data, pods_with_old_data). A ConfigMap or Secret edited in place starts no rollout, no new pod and no event, yet a pod "
    "that mounts it as a volume reads the new data within a minute or two: when nothing rolled out near a symptom's start, read the logs of "
    "the workloads in used_by around the write. In a named namespace it also lists each Deployment's and StatefulSet's replica count changes "
    "over the window from kube-state-metrics (what \"replicas\", by kube-state-metrics: the lowest count of each step), so a scale to 0 and "
    "back shows after its events are gone; summary.notes.replica_history says when there is no Prometheus to read them from."
)
# issues' words with AI_QUIET_CHANGES, whether or not the changes view is offered: tool-server then asks for the Services
# with no ready endpoint (offer_quiet_changes).
ISSUES_SERVICE_ENDPOINTS = (
    " A Service whose selector matches no pod, or no ready one, is a warning too (kind Service, reason NoReadyEndpoints): requests to it find "
    "no endpoint, which is what a workload scaled to 0 leaves, with no pod to fail. That check reads Kubeast's shared cache only: without it "
    "the row service_endpoints (NotChecked, or not_read in a namespace's answer) says it was not run, which is not \"no such Service\"."
)
CONFIG_CHANGES_PARAM_SPEC = {
    "type": "string",
    "description": "With view changes: when the symptom started (an RFC3339 time, or 30m back from the end); config_in_use lists the writes "
                   "nearest it first (default the window's end)",
}

# The last words of two tools: as they answer with AI_TOOL_RESULT_DETAILS off, and on (offer_result_details).
FIND_ONCE = "Call it at most once per name: an empty result means the object is not in this cluster's searched kinds — say so and ask, do not keep guessing."
FIND_ONCE_DETAILS = (
    "Namespace names are searched too. Call it once per name: an empty result says the name is not in the searched kinds, not that there is nothing "
    "to look into — go on with what is known, and ask only when the object itself was asked for."
)
ISSUES_EMPTY = "An empty list means nothing is failing in that scope right now."
ISSUES_EMPTY_DETAILS = ISSUES_EMPTY[:-1] + " unless not_read is there: it names the lists that could not be read, which are not counted."

# Words of the two tools whose answers say from when a failing object's state is known with AI_FAULT_ONSET on, and what
# then follows them (offer_fault_onset).
ISSUES_NUMBERS = "plus counts per severity. "
ISSUES_SINCE = (
    "since, where it is there, is the time from which the record shows the object failing without a gap: it may have begun earlier, "
    "and no since is not known, not new. first_seen is the earliest time the record shows the row. background puts a row after the rest: "
    "stopped (no longer failing), before_symptom (failing since more than 5 minutes before symptom_start), before_window (since before the "
    "event window and an hour more). "
)
ANOMALY_RANK_ORDER = "then the larger ratio, the warnings of the state now last. "
ANOMALY_RANK_SINCE = (
    "since on a failing object is the time from which the record shows it failing (none: not known); already_there says it was failing all "
    "through the window before this one too, an hour and more, and such a finding comes after the rest unless it has worse: another check "
    "found the same pod new or grown in the window. first_seen is the earliest time a finding's reads show it. background ranks a finding "
    "last: stopped, before_symptom (against symptom_start), before_window (already_there and not worse). "
)
# The argument both tools take with AI_FAULT_ONSET on (offer_fault_onset).
SYMPTOM_START_PARAM = "symptom_start"
SYMPTOM_START = {
    "type": "string",
    "description": "When the symptom asked about began, if known (the time the question names, or the first error a result showed): an RFC3339 "
                   "time, or 10m, 2h back from now; an alert can fire minutes after the symptom began. What failed from more than 5 minutes before it is marked background",
}

# What traces_get and k8s_get_resource_yaml say they answer with, and what they answer with AI_TRACE_SPAN_TABLE and
# AI_YAML_SPEC_FIRST on (offer_result_shapes).
TRACE_SPANS = " — service, name, kind, start, duration, status and attributes — errors first, then by start (max 100)."
TRACE_TABLE = (
    ", one line each in call order — start, duration, self time (what none of its child spans covers), of a client span the time outside the "
    "server span it called, service, kind, name and error, without attributes."
)
YAML_AS_PRINTED = "(kubectl get -o yaml)."
YAML_SPEC_FIRST = (
    YAML_AS_PRINTED + " The spec (data, rules …) comes first, then the metadata without managedFields and the last-applied-configuration "
    "annotation, then the status. Of an object with that annotation the last line says which of the fields it set are different now: "
    "\"# differs from last-applied: spec.replicas: 3 → 5\"."
)

K8S_READONLY_TOOLS: List[Dict] = [
    {
        "type": "function",
        "function": {
            "name": "k8s_get_resources",
            "description": (
                "Kubernetes 리소스를 조회합니다 (kubectl get). 출력 형식(wide/json) 요청 시 우선 사용. "
                "A named object that does not exist answers {\"status\":\"not_found\",\"namespace_exists\":…,\"similar\":[...]} — "
                "pick from similar or call k8s_find_resource once; do not retry the name in other namespaces. "
                "An unknown resource_type answers {\"status\":\"unknown_kind\",\"similar_kinds\":[...]}. "
                "Pods without resource_name, when more than 25: the counts over all of them (total, by phase, status, "
                "namespace, node) and 25 pods in order of need — errors and warnings first — with next_offset to read on."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "resource_type": {
                        "type": "string",
                        "description": "리소스 타입 (pods, deployments, services 등)",
                    },
                    "resource_name": {
                        "type": "string",
                        "description": "리소스 이름 (선택)",
                    },
                    "namespace": {
                        "type": "string",
                        "description": "네임스페이스 (선택)",
                    },
                    "all_namespaces": {
                        "type": "boolean",
                        "description": "모든 네임스페이스 조회",
                    },
                    "output": {
                        "type": "string",
                        "description": "출력 포맷 (json, wide). 기본값: wide",
                    },
                    "offset": {
                        "type": "integer",
                        "description": "Pods only: where the next 25 start, the next_offset of the last answer",
                    },
                },
                "required": ["resource_type"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "k8s_get_resource_yaml",
            "description": "단일 리소스의 YAML을 조회합니다 (kubectl get -o yaml).",
            "parameters": {
                "type": "object",
                "properties": {
                    "resource_type": {"type": "string", "description": "리소스 타입"},
                    "resource_name": {"type": "string", "description": "리소스 이름"},
                    "namespace": {"type": "string", "description": "네임스페이스 (선택)"},
                },
                "required": ["resource_type", "resource_name"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "k8s_get_pod_logs",
            "description": (
                "Pod 로그를 조회합니다 (kubectl logs). Returns the last tail_lines lines of one container. "
                "For a crashed or restarting container set previous=true to read the log of the terminated run — "
                "that is where the crash reason is; the current log only shows the restart. "
                "since narrows to a time window (5m, 2h), all_containers reads every container with a [pod/container] prefix, "
                "and grep keeps only lines containing a text (case-insensitive) while scanning up to 2000 lines. "
                "A missing pod comes back as {\"status\":\"not_found\",\"similar\":[...]}; a pod with several containers and no "
                "container as {\"status\":\"container_required\",\"containers\":[...]}; previous=true without a restart as "
                "{\"status\":\"no_previous\"}. Act on those results instead of retrying the same name."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "pod_name": {"type": "string", "description": "Pod 이름"},
                    "namespace": {"type": "string", "description": "네임스페이스 (기본: default)"},
                    "container": {"type": "string", "description": "컨테이너 이름 (선택)"},
                    "tail_lines": {"type": "integer", "description": "마지막 N줄 (기본: 50, 최대 2000)"},
                    "previous": {"type": "boolean", "description": "Read the previous (terminated) container's log — use for CrashLoopBackOff"},
                    "since": {"type": "string", "description": "Only lines newer than this relative duration, e.g. 5m, 2h, 1h30m (max 7d)"},
                    "all_containers": {"type": "boolean", "description": "Read every container of the pod, each line prefixed with [pod/container]"},
                    "grep": {"type": "string", "description": "Keep only lines containing this text (case-insensitive substring, not a regex)"},
                },
                "required": ["pod_name"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "k8s_get_events",
            "description": (
                "이벤트 조회. Returns the newest events (newest first, limit, default 200) of one namespace, or of every "
                "namespace when none is given or all_namespaces=true. Narrow to one object with kind and name (the events of "
                "pod web-1: kind=Pod, name=web-1) or with field_selector (type=Warning, reason=BackOff, involvedObject.name=web-1). "
                "When more events match than are listed the answer is {events, total, shown, note}."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "namespace": {"type": "string", "description": "네임스페이스 (비우면 모든 네임스페이스)"},
                    "all_namespaces": {"type": "boolean", "description": "Every namespace, ignoring namespace"},
                    "kind": {"type": "string", "description": "Only events about objects of this kind (Pod, Deployment, Node …)"},
                    "name": {"type": "string", "description": "Only events about the object with this name"},
                    "field_selector": {
                        "type": "string",
                        "description": "Events field selector, comma-separated: type=Warning, reason=BackOff, involvedObject.kind/name/namespace, source, reportingComponent",
                    },
                    "limit": {"type": "integer", "description": "The newest events to list (default 200, at most 1000)"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "k8s_get_available_api_resources",
            "description": "사용 가능한 API 리소스 목록 조회 (kubectl api-resources).",
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "k8s_get_cluster_configuration",
            "description": "클러스터 구성 정보 조회 (kubectl config view -o json 유사).",
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "k8s_check_service_connectivity",
            "description": "Service/Endpoint 연결성 확인 (서비스에 Ready 엔드포인트가 있는지 점검).",
            "parameters": {
                "type": "object",
                "properties": {
                    "service_name": {"type": "string", "description": "서비스 이름"},
                    "namespace": {"type": "string", "description": "네임스페이스 (선택)"},
                    "port": {"type": "string", "description": "서비스 포트(이름 또는 번호, 선택)"},
                },
                "required": ["service_name"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "k8s_describe_resource",
            "description": (
                "리소스 상세 조회 (kubectl describe) — conditions, events and container states of one object. "
                "A missing object answers {\"status\":\"not_found\",\"similar\":[...]}: use similar or k8s_find_resource instead of guessing namespaces."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "resource_type": {"type": "string", "description": "리소스 타입"},
                    "resource_name": {"type": "string", "description": "리소스 이름"},
                    "namespace": {"type": "string", "description": "네임스페이스 (선택)"},
                },
                "required": ["resource_type", "resource_name"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "k8s_find_resource",
            "description": (
                "Find resources by a name fragment or a label across several kinds and namespaces in one call "
                "(web → pods, deployments and services whose name or labels contain 'web'; app=web → objects carrying that label). "
                "Use it when the user names something loosely, when another tool answered {\"status\":\"not_found\"} with an empty similar list, "
                "or to learn the namespace before calling describe/logs. Searches pods, deployments, statefulsets, daemonsets, services, "
                "ingresses, configmaps, jobs and cronjobs unless kinds is given; a namespace-scoped grant searches only its namespaces. "
                "Returns matches (kind, namespace, name), what was searched, and notes for kinds the cluster does not serve. "
                + FIND_ONCE
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "Name fragment (2+ characters) or label key=value"},
                    "kinds": {"type": "array", "items": {"type": "string"}, "description": "Resource types to search (default: common workload kinds), at most 12"},
                    "namespace": {"type": "string", "description": "Limit the search to one namespace"},
                    "limit": {"type": "integer", "description": "Maximum matches (default 20, max 50)"},
                },
                "required": ["query"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "k8s_explain",
            "description": (
                "Explain a resource type or one of its fields from this cluster's API schema (kubectl explain): "
                "deployments, deployments.spec.strategy, pods.spec.containers.resources. Use it before writing or patching a manifest "
                "and whenever you are unsure which fields a kind — including a CRD — actually has, instead of guessing field names. "
                "api_version picks a version (apps/v1, autoscaling/v2); recursive=true lists every nested field (long). "
                "An unknown type answers {\"status\":\"unknown_kind\",\"similar_kinds\":[...]}, an unknown field {\"status\":\"unknown_field\"}."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "resource": {"type": "string", "description": "Type with optional field path, e.g. deployments or deployments.spec.strategy"},
                    "api_version": {"type": "string", "description": "API version such as apps/v1 (optional)"},
                    "recursive": {"type": "boolean", "description": "List all nested fields"},
                },
                "required": ["resource"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "issues",
            "description": (
                "Kubeast's issue check for the cluster in one call: failing or pending pods (CrashLoopBackOff, ImagePullBackOff, OOMKilled, "
                "unschedulable), workloads below their desired replicas, failed Jobs, unhealthy nodes (pressure, NotReady), unbound PVCs and the "
                "Warning events of the last window — each with kind, namespace, name, severity (critical | warning | info), reason, message, last_seen and "
                "its numbers, each its own: restarts (a pod's), failed (a Job's failed pods), events (how many times its newest Warning event happened), "
                "plus counts per severity. Call it FIRST when the user asks what is wrong, whether something is failing, or for a health check, and only then "
                "describe/logs on the objects it names. namespace narrows to one namespace, severity to one level, window_minutes changes the event window. "
                + ISSUES_EMPTY
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "namespace": {"type": "string", "description": "Only issues in this namespace (default: every namespace the user may see)"},
                    "severity": {"type": "string", "description": "Only this severity: critical, warning or info"},
                    "window_minutes": {"type": "integer", "description": "How far back Warning events are read (default: server setting)"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "anomaly_rank",
            "description": (
                "What differs in one namespace between a window (default the last hour) and the window of the same length right before it, ranked "
                "by the server before you look around: failing objects now (the issue check), container terminations by reason (OOMKilled, Error), "
                "restarts, CPU throttling and memory against the limit (Prometheus), error log shapes and error line counts per container (the log "
                "store), each service's requests, failed share and p90 from its server spans (the trace store), the conditions of the nodes its pods run on "
                "(NotReady, memory, disk or PID pressure, no network; not how busy their CPU is). Each finding has check, "
                "target, verdict, a one-line summary, before / now / ratio (new: the window before has data and none of it; \"no earlier data\" in the summary: "
                "that window has none, so whether it is new is not known) and up to 3 examples; at most 10: the new and what is critical now first, then what has "
                "no earlier data, then the larger ratio, the warnings of the state now last. normal lists the checks that found nothing; not_run the checks that could not run and why (no "
                "Prometheus, log or trace store, no series, nothing to read in the window, no pod or node to look at, a grant limited to namespaces, no permission "
                "to read pod logs, logs too large to read): "
                "not run is not normal, say so. With call_order the call graph has put a failing workload whose callees are all well before "
                "the workloads that call it (features.callGraph), else the order is by the counts. Read the objects it names: a finding is a "
                "lead, not a cause, check it."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "namespace": {"type": "string", "description": "The namespace to compare"},
                    "since_time": {"type": "string", "description": "Start: 1h, 30m or an RFC3339 time (default an hour before the end); the window is 5 minutes to 24 hours"},
                    "until_time": {"type": "string", "description": "End as an RFC3339 time (default now)"},
                    "workload_kind": {"type": "string", "enum": ["Deployment", "StatefulSet", "DaemonSet", "ReplicaSet", "Job", "CronJob"], "description": "Only this workload's pods, with workload_name"},
                    "workload_name": {"type": "string", "description": "The workload's name, with workload_kind"},
                },
                "required": ["namespace"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "metrics_query",
            "description": (
                "Run a PromQL expression against the Prometheus Kubeast reads for this cluster (its own Prometheus Service, or the external store "
                "registered for it — Kubeast adds the cluster matcher). Instant by default (one moment: put a period to total or average over "
                "in the expression, e.g. increase(m[24h])); range=true, since or since_time–until_time return points over a window "
                "(default 1h, at most 168h; since alone is one value where the expression already looks back that far). Do not guess metric or label names: find "
                "them first with metrics_names and metrics_labels. Aggregate when many series may match (sum by (namespace), topk(10, …)): "
                "results are capped at 100 series and 120 points each, and a result marked truncated must not be answered from — narrow it and query "
                "again. {\"status\":\"unavailable\"} means no Prometheus reaches this cluster: use get_pod_metrics / get_node_metrics for current "
                "values and say that history is unavailable. To show the "
                "user a trend, set chart=true with a short title and the unit: the user sees that range result as a graph under your answer — "
                "at most 2 graphs per answer, aggregated to a few series (topk) first."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "promql": {"type": "string", "description": "PromQL expression, e.g. sum(rate(container_cpu_usage_seconds_total{namespace=\"shop\"}[5m])) by (pod)"},
                    "range": {"type": "boolean", "description": "Return a series of points over since instead of one value"},
                    "since": {"type": "string", "description": "Range window back from now, e.g. 30m, 6h, 48h (default 1h, max 168h)"},
                    "since_time": {"type": "string", "description": "Start of a fixed window: 2d, 24h or an RFC3339 time"},
                    "until_time": {"type": "string", "description": "End of that window, an RFC3339 time (default now)"},
                    "step": {"type": "integer", "description": "Seconds between points (default: window/120, at least 15)"},
                    "chart": {"type": "boolean", "description": "Also show this range result to the user as a graph under your answer (makes it a range query)"},
                    "title": {"type": "string", "description": "Short title of that graph, in the user's language"},
                    "unit": {"type": "string", "description": "Unit of the values for the graph: bytes, percent, cores, seconds, count or rate"},
                },
                "required": ["promql"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "metrics_names",
            "description": (
                "Find metric names in this cluster's Prometheus (seen in the last hour) whose name contains pattern (singular or plural). "
                "Call it before writing PromQL for a metric you have not seen in a result; for a "
                "question about a namespace pass it: that namespace's names come first. Node metrics are node_* (node-exporter) or system_* (OpenTelemetry hostmetrics, node in the k8s_node_name label): "
                "check which one is there. Returns total and up to limit names; truncated means narrow the pattern."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "pattern": {"type": "string", "description": "Part of the metric name, any case, e.g. memory, http_request"},
                    "namespace": {"type": "string", "description": "Namespace the question is about"},
                    "limit": {"type": "integer", "description": "Names to return (default 50, max 200)"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "metrics_labels",
            "description": (
                "List the label names on the series a selector matches, or the values of one label (label=namespace, pod, job, …), within since "
                "(default 1h). Use it to learn how series are labelled before filtering — e.g. which namespaces or pods report "
                "container_memory_working_set_bytes. selector is a plain series selector such as up{job=\"kubelet\"}, not an expression."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "selector": {"type": "string", "description": "Series selector, e.g. container_cpu_usage_seconds_total{namespace=\"shop\"} (empty = every series)"},
                    "label": {"type": "string", "description": "Return this label's values instead of the label names"},
                    "since": {"type": "string", "description": "Window back from now, e.g. 1h, 24h (default 1h, max 168h)"},
                    "limit": {"type": "integer", "description": "Maximum names or values (default and max 200)"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "metrics_rules",
            "description": (
                "List the alerting and recording rules of this cluster's Prometheus with their expression, for duration, labels, annotations, state "
                "(firing, pending, inactive) and active alerts. When investigating an alert, call this first with rule=<alert name> and check the same "
                "expression with metrics_query. On a store shared by several clusters only the rules labelled for this cluster are shown with their "
                "definition (a rule without a cluster label is counted, and listed by name and state while it alerts here). unavailable = the store serves no rules."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "rule": {"type": "string", "description": "Part of the rule name, case-insensitive, e.g. KubePodCrashLooping"},
                    "rule_type": {"type": "string", "description": "alert or record (default both)"},
                    "active_only": {"type": "boolean", "description": "Only rules that are firing or pending"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "alerts_list",
            "description": (
                "This cluster's alerts in its alert store (Alertmanager, or Grafana alerting): name, severity, state (firing, silenced, "
                "inhibited), since when, summary, labels and receivers, firing first; the silences on silenced alerts (who, why, until when); "
                "counts by state and by name. Default state firing; state=all or silenced answers 'why did no alert come' (a silence or an "
                "inhibition). The rule behind an alert (expression, threshold) is metrics_rules. An empty store does not mean nothing fires: "
                "Prometheus rules can fire without reaching it, so check metrics_rules active_only=true before saying so. unavailable = no alert store here. "
                "silences=true answers the Alerts page's Silences tab instead of the alerts: every active and pending silence on this cluster's alerts, one that "
                "matches no alert now too (state, scope: cluster, all or pattern; matchers, createdBy, comment, startsAt, endsAt), with this_cluster and other_scopes counts."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "state": {"type": "string", "description": "firing (default), silenced, inhibited or all"},
                    "alertname": {"type": "string", "description": "Exact alert name, e.g. KubePodCrashLooping"},
                    "alert_labels": {
                        "type": "object",
                        "description": "Exact label values to match, e.g. {\"severity\": \"critical\", \"namespace\": \"shop\"}",
                        "additionalProperties": {"type": "string"},
                    },
                    "silences": {"type": "boolean", "description": "true: list the silences of the Silences tab; state, alertname and alert_labels do not apply"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "clusters_list",
            "description": (
                "The clusters this user can see in Kubeast and their connection status, as the cluster picker lists them: id, display_name, mode, "
                "is_self_cluster, health_status (the last connection check, at last_healthcheck_at: k8s-service probes each cluster every 60 seconds "
                "unless multicluster.healthcheckIntervalSec changes or stops it, giving healthy or disconnected, and a person's Test in Admin → Clusters "
                "also writes it, giving unreachable when it fails; unknown = never checked, or health checks are off), current (the cluster this conversation reads) and namespaces "
                "when the grant there is limited to them. Someone with admin.clusters.list gets every registered cluster, with reachable and the "
                "API server, Prometheus and log store settings of Admin → Clusters. Never a kubeconfig or credential. Use it for \"which cluster "
                "is not connected\" and \"which clusters do I have\"; every other tool reads the current cluster only."
            ),
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "alerts_inbox",
            "description": (
                "The Alerts inbox: every alert Alertmanager sent to Kubeast for this cluster, firing or resolved, with who acknowledged it, who it is "
                "assigned to and whether it is done, and its investigation. Without alert_id a page of the list with counts by status; with alert_id "
                "one alert as its window opens, which adds the note (and who wrote it), annotations, receiver and investigate_now, and with_report the "
                "investigation's report as investigation_report, which is recorded as ai.investigation.view (report_error says why there is none). Use it "
                "for \"who is on this alert\", \"what is unassigned\", \"what did someone note\", \"what did the investigation find\"; alerts_list reads the "
                "alert store and has none of these marks. Reading only: changing a mark stays on the screen. For whoever reads the whole cluster "
                "(resource.pod.read, no namespace limit)."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "alert_id": {"type": "string", "description": "One alert's id from the list, for its window with the note"},
                    "with_report": {"type": "boolean", "description": "With alert_id: also read the report of its investigation"},
                    "status": {"type": "string", "description": "firing, stale (no word from Alertmanager for a while) or resolved"},
                    "alert_severity": {"type": "string", "description": "The severity the alert carries; the answer's severities lists them"},
                    "mine": {"type": "boolean", "description": "Only alerts assigned to the signed-in user"},
                    "open_only": {"type": "boolean", "description": "Only alerts not marked done"},
                    "search": {"type": "string", "description": "Text in the alert name, namespace, assignee, labels or annotations"},
                    "limit": {"type": "integer", "description": "Rows per page (default 50, at most 200)"},
                    "offset": {"type": "integer", "description": "Rows to skip, for the next page; total says how many there are"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "pod_rbac",
            "description": (
                "What a pod may do in the cluster: its service account, each RoleBinding in its namespace and ClusterRoleBinding that applies to the "
                "account (by name or through a group it belongs to), and what each role allows (resolved_role.rules). can_i asks about the signed-in "
                "user, not the pod. What the cluster refused the caller is named in errors, not left empty. secrets are names only."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "namespace": {"type": "string", "description": "The pod's namespace"},
                    "pod_name": {"type": "string", "description": "The pod's name"},
                    "include_authenticated": {
                        "type": "boolean",
                        "description": "Also the bindings of system:authenticated, which every signed-in subject has; off by default as on the screen",
                    },
                },
                "required": ["namespace", "pod_name"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "logfiles",
            "description": (
                "Log files inside a container, for an app that writes its logs to files instead of stdout, as a pod's Log files tab reads them "
                "(permission resource.pod.logfile). Without path it lists the files the configured patterns cover; with path it reads the last lines "
                "of one file and records the read in the audit log. Only covered paths can be read. Use k8s_get_pod_logs for stdout. "
                "code on a refusal: path (not covered), namespace (not enabled there), no_file, tool_missing (no tail or ls in the image), unreadable."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "namespace": {"type": "string", "description": "The pod's namespace"},
                    "pod_name": {"type": "string", "description": "The pod's name"},
                    "container": {"type": "string", "description": "The container; the pod's default when not given"},
                    "path": {"type": "string", "description": "Absolute path of one file from the list; leave out to list"},
                    "lines": {"type": "integer", "description": "How many of the last lines to read (default 50, at most 2000)"},
                },
                "required": ["namespace", "pod_name"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "storage_summary",
            "description": (
                "What the Storage window computes: every PVC with its usage (used, capacity, percent and days until full, where Prometheus has them) "
                "and every PV, counted by status with what needs a person first (Pending, Lost, Failed, Released), and the claim-to-volume topology. "
                "namespace narrows the claims and the volumes claimed from it. Use it for \"any storage problems\" and \"which volume is nearly "
                "full\". There is no total capacity here. A list the user may not read is named in pvs_error or topology_error; the rest stands."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "namespace": {"type": "string", "description": "Only this namespace; all the user may read when not given"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "network_policy_effective",
            "description": (
                "The NetworkPolicies that select a pod or a workload's pods, per direction (ingress, egress), with what their rules allow, as a "
                "drawer's Network Policies section shows them. Use it for \"what limits this pod\"; network_policy_check decides one connection. "
                "isolated false: nothing limits that direction. unevaluated lists other policy kinds (Cilium, Calico) that can change the answer."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "namespace": {"type": "string", "description": "The namespace"},
                    "pod": {"type": "string", "description": "A pod; or give workload_kind and workload_name"},
                    "workload_kind": {"type": "string", "description": "Deployment, StatefulSet, DaemonSet, ReplicaSet, Job or CronJob"},
                    "workload_name": {"type": "string", "description": "The workload's name"},
                },
                "required": ["namespace"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "limit_range_violations",
            "description": (
                "The containers outside a LimitRange's bounds, one row per field (field, actual, limit), as its window's Violating Pods lists them: "
                "pods made before the LimitRange existed can be out of bounds. Name the LimitRange; k8s_get_resources lists them."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "namespace": {"type": "string", "description": "The LimitRange's namespace"},
                    "name": {"type": "string", "description": "The LimitRange's name"},
                },
                "required": ["namespace", "name"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "metrics_targets",
            "description": (
                "Scrape targets of this cluster's Prometheus and whether the last scrape worked (health up/down, last error), the down ones first. "
                "Use it when a metric is missing or a graph is empty: a down target explains it. On a shared store or one without a targets API the "
                "health comes from the up series."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "health": {"type": "string", "description": "Only targets with this health: up, down or unknown"},
                    "job": {"type": "string", "description": "Only jobs whose name contains this, case-insensitive"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "logsearch",
            "description": (
                "Search the cluster's log store (Loki) through Kubeast — lines from pods that have restarted, been rescheduled or deleted, across many pods "
                "at once — filtered by text (case-insensitive substring; regex=true for a pattern), namespace, pod, container or workload (workload_kind + "
                "workload_name, e.g. Deployment web), within since (default 1h) and up to limit lines (default 100, max 200). Use it when k8s_get_pod_logs "
                "cannot help: the pod is gone, lines predate the last restart, or you need every pod of a workload. Returns lines with ts, namespace, pod, "
                "container and line. {\"status\":\"unavailable\"} = no log store for this cluster; {\"status\":\"forbidden\"} = the cluster does not let the user "
                "read pod logs there. A grant limited to namespaces must name one of them. Only offered when the cluster has log search."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "namespace": {"type": "string", "description": "Namespace to search (empty = every namespace, for an unscoped grant)"},
                    "text": {"type": "string", "description": "Text the line must contain (case-insensitive), or a regex with regex=true"},
                    "regex": {"type": "boolean", "description": "Treat text as a regular expression"},
                    "pod": {"type": "string", "description": "Only this pod"},
                    "container": {"type": "string", "description": "Only this container"},
                    "workload_kind": {"type": "string", "description": "Only pods of this workload kind (Deployment, StatefulSet, DaemonSet, Job, CronJob)"},
                    "workload_name": {"type": "string", "description": "Only pods of this workload"},
                    "since": {"type": "string", "description": "Window, e.g. 15m, 2h, 24h (default 1h)"},
                    "limit": {"type": "integer", "description": "Maximum lines (default 100, max 200)"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "logs_query",
            "description": (
                "LogQL on the cluster's log store. A log query ({…} with line filters |= \"x\", |~ \"re\", parsers | json, | logfmt and label "
                "filters | <label>=\"<value>\") returns the newest lines (limit, default 100, max 200); a metric query returns one series per label "
                "set, e.g. sum by (<label>) (count_over_time({<label>=\"<value>\"} <level filter> [5m])) for errors per label value over time, "
                "rate(...) for lines per second, topk(5, ...) to keep the largest. Kubeast adds the cluster and namespace matchers to every selector "
                "(effective_query shows what ran). Find label names and values with logs_labels first instead of guessing; for errors or warnings "
                "append the level filter logs_labels gives, not a search for the word in the line (when that finds 0 and not every level form of the store is known, search the words too). A pod name you do not have "
                "in full is a regex (<pod label>=~\"<start>.*\"), and a full name works for pods that no longer exist. Start with a short window. "
                "To show the user a metric query's trend, set chart=true with a short title and unit (same rules as metrics_query's graph). "
                "For simple text search in known pods, logsearch is enough. {\"status\":\"unavailable\"} = no log store for this cluster; "
                "{\"status\":\"forbidden\"} = the cluster does not let the user read pod logs there; a cut result says truncated — do not answer "
                "from it. A grant limited to namespaces must name one of them. Only offered when the cluster has log search."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "logql": {"type": "string", "description": "The LogQL query"},
                    "namespace": {"type": "string", "description": "Namespace the query is limited to (empty = every namespace, for an unscoped grant)"},
                    "since": {"type": "string", "description": "Window back from now, e.g. 15m, 2h, 24h (default 1h)"},
                    "since_time": {"type": "string", "description": "Start of a fixed window: RFC3339 time, or 24h / 2d back from now"},
                    "until_time": {"type": "string", "description": "End of a fixed window, RFC3339 (default now)"},
                    "step": {"type": "integer", "description": "Metric query: seconds between points (default: the window / 120, at least 15)"},
                    "limit": {"type": "integer", "description": "Log query: maximum lines (default 100, max 200)"},
                    "chart": {"type": "boolean", "description": "Metric query: also show the series to the user as a graph under your answer"},
                    "title": {"type": "string", "description": "Short title of that graph, in the user's language"},
                    "unit": {"type": "string", "description": "Unit of the values for the graph: count, rate, bytes, seconds or percent"},
                },
                "required": ["logql"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "logs_labels",
            "description": (
                "Label names on the cluster's log streams, or the values of one label (label=…), within since (default 1h) — only the streams "
                "of this cluster and of namespace when given. Call it before writing LogQL so the matchers use names and values that exist. "
                "Without label it also answers `level`: the field that holds the level of the newest lines, the values seen and the filters "
                "to append (or that no line has one), and metadata_names, which are filtered after the selector, never inside {}. "
                "Only offered when the cluster has log search."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "label": {"type": "string", "description": "List this label's values (empty = list the label names)"},
                    "namespace": {"type": "string", "description": "Only this namespace's streams (empty = every namespace, for an unscoped grant)"},
                    "since": {"type": "string", "description": "Window, e.g. 1h, 6h, 24h (default 1h)"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "logs_patterns",
            "description": (
                "Log patterns of the streams a selector picks (Loki's pattern ingester): each line shape with its variable parts as <_>, how many "
                "lines had it, and when it was first and last seen — the kinds of errors at a glance, most frequent first (top 20; Loki lists a pattern only once 30 lines in the window have it). selector is a "
                "stream selector only, e.g. {<label>=\"<value>\"}; Kubeast adds the cluster and namespace matchers. To read the lines of "
                "one pattern, run logs_query with a line filter on its fixed text. {\"status\":\"unavailable\"} = this store keeps no patterns: "
                "count with logs_query instead. Only offered when the cluster has log search."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "selector": {"type": "string", "description": "Stream selector, e.g. {<label>=~\"<start>.*\"}"},
                    "namespace": {"type": "string", "description": "Namespace the selector is limited to (empty = every namespace, for an unscoped grant)"},
                    "since": {"type": "string", "description": "Window, e.g. 1h, 3h (default 1h; the ingester keeps recent lines only)"},
                    "since_time": {"type": "string", "description": "Start of a fixed window: RFC3339 time, or 24h / 2d back from now"},
                    "until_time": {"type": "string", "description": "End of a fixed window, RFC3339 (default now)"},
                },
                "required": ["selector"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "traces_search",
            "description": (
                "TraceQL search on the cluster's trace store (Tempo): matching traces (limit, max 20; not always the newest) with the spans that matched. "
                "TraceQL: spanset filters { … } joined by && || and structural operators (>> descendant, > child, ~ sibling), conditions on "
                "resource.<attr> (resource.service.name, resource.k8s.namespace.name, resource.k8s.pod.name), span.<attr> (span.http.route, "
                "span.http.response.status_code, span.db.system) and intrinsics (name, status = error, kind = server, duration > 500ms), "
                "e.g. { resource.service.name = \"cart\" && status = error } or { span.http.route = \"/checkout\" && duration > 2s } >> "
                "{ span.db.system = \"postgresql\" }. Find attribute names and values with traces_tags first instead of guessing. For \"slow\" "
                "requests do not guess a threshold: get the distribution with traces_compare (or a search without a duration filter) first. "
                "Kubeast adds the cluster and namespace to every { } (effective_query shows what ran); queries reading the parent span (parent.), "
                "the root span (rootName, rootServiceName, trace:rootService) or the whole trace's duration (traceDuration, trace:duration) are "
                "refused — they can sit outside your scope. {\"status\":\"unavailable\"} = no trace store for this cluster. A grant limited to "
                "namespaces must name one of them. Only offered where the cluster has a trace store."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "traceql": {"type": "string", "description": "The TraceQL query"},
                    "namespace": {"type": "string", "description": "Namespace the query is limited to (empty = every namespace, for an unscoped grant)"},
                    "since": {"type": "string", "description": "Window back from now, e.g. 15m, 2h, 24h (default 1h)"},
                    "since_time": {"type": "string", "description": "Start of a fixed window: RFC3339 time, or 24h / 2d back from now"},
                    "until_time": {"type": "string", "description": "End of a fixed window, RFC3339 (default now)"},
                    "limit": {"type": "integer", "description": "Maximum traces (default and max 20)"},
                },
                "required": ["traceql"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "traces_get",
            "description": (
                "One trace by its ID (up to 32 hex digits, e.g. from traces_search or a log line's trace ID): its spans in your cluster and "
                "namespace — service, name, kind, start, duration, status and attributes — errors first, then by start (max 100). Spans of the "
                "trace in another cluster or namespace are not shown (hidden counts them). Use it to see where a slow or failed request spent "
                "its time. Only offered where the cluster has a trace store."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "trace_id": {"type": "string", "description": "The trace ID"},
                    "namespace": {"type": "string", "description": "Namespace the spans are limited to (empty = every namespace, for an unscoped grant)"},
                },
                "required": ["trace_id"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "traces_tags",
            "description": (
                "Span attribute names on the cluster's traces grouped by scope (resource, span, intrinsic …; scope= to keep one), or the values "
                "of one attribute (tag=resource.service.name, tag=span.http.route), within since (default 1h) — only your cluster's and "
                "namespace's spans. Call it before writing TraceQL so names and values exist. Only offered where the cluster has a trace store."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "scope": {"type": "string", "description": "resource, span, intrinsic, event, link or instrumentation (empty = all)"},
                    "tag": {"type": "string", "description": "List this attribute's values, with its scope (resource.service.name)"},
                    "namespace": {"type": "string", "description": "Only this namespace's spans (empty = every namespace, for an unscoped grant)"},
                    "since": {"type": "string", "description": "Window, e.g. 1h, 6h, 24h (default 1h)"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "traces_metrics",
            "description": (
                "TraceQL metrics over time, one series per group: a filter then a function — rate() (spans per second), count_over_time(), "
                "quantile_over_time(duration, .95), avg_over_time(duration) — with by (…), e.g. { resource.service.name = \"cart\" && "
                "status = error } | rate() by (span.http.route) for errors per route, or { kind = server } | quantile_over_time(duration, .95) "
                "by (resource.service.name) for p95 latency per service. Same scope rules as traces_search. To show the trend to the user, set "
                "chart=true with a short title and unit (rate, seconds, count). Only offered where the cluster has a trace store."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "traceql": {"type": "string", "description": "The TraceQL metrics query"},
                    "namespace": {"type": "string", "description": "Namespace the query is limited to (empty = every namespace, for an unscoped grant)"},
                    "since": {"type": "string", "description": "Window back from now, e.g. 30m, 6h (default 1h)"},
                    "since_time": {"type": "string", "description": "Start of a fixed window: RFC3339 time, or 24h / 2d back from now"},
                    "until_time": {"type": "string", "description": "End of a fixed window, RFC3339 (default now)"},
                    "step": {"type": "integer", "description": "Seconds between points (default: the window / 120, at least 15)"},
                    "chart": {"type": "boolean", "description": "Also show the series to the user as a graph under your answer"},
                    "title": {"type": "string", "description": "Short title of that graph, in the user's language"},
                    "unit": {"type": "string", "description": "Unit of the values for the graph: rate, seconds, count or percent"},
                },
                "required": ["traceql"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "traces_compare",
            "description": (
                "How long matching requests take: over a sample of the matching traces (limit, default 50), the p50 / p90 / min / max of each "
                "trace's slowest matched span and the fastest, typical and slowest samples with their trace IDs — the baseline to set a "
                "\"slow\" threshold and the traces to open with traces_get. traceql picks the spans, e.g. { resource.service.name = "
                "\"cart\" && kind = server }. Same scope rules as traces_search. Only offered where the cluster has a trace store."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "traceql": {"type": "string", "description": "The TraceQL filter for the spans to compare"},
                    "namespace": {"type": "string", "description": "Namespace the query is limited to (empty = every namespace, for an unscoped grant)"},
                    "since": {"type": "string", "description": "Window back from now, e.g. 30m, 6h (default 1h)"},
                    "since_time": {"type": "string", "description": "Start of a fixed window: RFC3339 time, or 24h / 2d back from now"},
                    "until_time": {"type": "string", "description": "End of a fixed window, RFC3339 (default now)"},
                    "limit": {"type": "integer", "description": "Traces to sample (default 50)"},
                },
                "required": ["traceql"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "policy_reports",
            "description": (
                "Policy results from PolicyReport / ClusterPolicyReport (wgpolicyk8s.io — Kyverno, Trivy Operator and others write them). "
                "view=summary (default) gives totals per policy and per namespace (pass, fail, warn, error, skip); view=results lists the "
                "rows — each with namespace, kind, name, policy, rule, result, severity, message, source — filtered by namespace, policy, the engine "
                "that wrote it (policy_source), kind, results (e.g. fail,warn), severities (e.g. high,critical) or a search text, one page at a time: "
                "total counts every match, next_offset is where the next page starts, truncated means the cluster held more reports than one read "
                "takes. cluster_reports_error says why rows the ClusterPolicyReports hold may be missing from either view (the cluster refused them, "
                "a grant limited to namespaces, or too many to read): the counts are then not the whole, so say so. "
                "Two engines can name a policy alike; source tells them apart. Use it for "
                "\"which workloads violate policy X\", \"what fails in namespace Y\" or a compliance overview. {\"status\":\"unavailable\"} means the "
                "cluster has no PolicyReport source. Only offered where the policy reports feature is on and the user may read them."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "view": {"type": "string", "description": "summary (default) or results"},
                    "namespace": {"type": "string", "description": "Only this namespace"},
                    "policy": {"type": "string", "description": "results: only this policy"},
                    "policy_source": {"type": "string", "description": "results: only this engine, as a row's source says (kyverno, Trivy …)"},
                    "kind": {"type": "string", "description": "results: only objects of this kind (Pod, Deployment …)"},
                    "results": {"type": "string", "description": "results: comma-separated result kinds to keep: pass,fail,warn,error,skip (default fail,warn,error)"},
                    "severities": {"type": "string", "description": "results: comma-separated severities to keep, e.g. critical,high"},
                    "search": {"type": "string", "description": "results: text to match in object name, policy or message"},
                    "sort": {"type": "string", "description": "results: result, policy, namespace or name (default worst first)"},
                    "dir": {"type": "string", "description": "results: asc (default) or desc"},
                    "offset": {"type": "integer", "description": "results: rows to skip, next_offset of the page before"},
                    "limit": {"type": "integer", "description": "results: rows in the page (default 100, max 200)"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "helm_read",
            "description": (
                "Read Helm releases — never change them (no tool upgrades, rolls back or uninstalls a release: the person does that on the Helm screen). "
                "what=list (default; optional namespace, status) lists releases with chart, version, revision, status and updated time. "
                "For one release (namespace + release): what=get (summary, description, notes, values up to 32 KB), what=values / manifest / notes / hooks "
                "(that section as text), what=history (every revision with status and description), what=resources (the objects the release owns), "
                "what=images (container images), what=revision with revision=N and section (that revision's values or manifest), "
                "what=diff with from=N and to=M and section (manifest by default) — the unified diff between two revisions. Text is cut at 64 KB; "
                "secret values are redacted. A missing release answers {\"status\":\"not_found\"}: list first instead of guessing. "
                "Use it for \"what changed in the last upgrade\", \"which image does release X run\", \"what values is X deployed with\"."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "what": {"type": "string", "description": "list, get, values, manifest, notes, hooks, history, resources, images, revision or diff"},
                    "namespace": {"type": "string", "description": "Release namespace (list: optional filter)"},
                    "release": {"type": "string", "description": "Release name (everything but list)"},
                    "status": {"type": "string", "description": "list: only releases in this status, e.g. deployed, failed"},
                    "revision": {"type": "integer", "description": "revision: the revision number"},
                    "from": {"type": "integer", "description": "diff: older revision"},
                    "to": {"type": "integer", "description": "diff: newer revision"},
                    "section": {"type": "string", "description": "revision/diff: manifest, values, notes or hooks"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "cost",
            "description": (
                "Cost allocation from the cluster's OpenCost: per namespace (aggregate=namespace, default) or per workload (aggregate=controller) over a "
                "window (1h, 6h, 12h, 24h — default —, 48h, 7d, 14d, 30d), each row with cpu_cost, ram_cost, gpu_cost, pv_cost, network_cost and the total in "
                "the cluster's currency, plus the hours the cost covers; totals add up the rows answered. namespace narrows the rows and the totals to one namespace. Use it for \"what does namespace X cost\", "
                "\"the most expensive workloads this week\". {\"status\":\"unavailable\"} means no OpenCost is reachable; then use optimization "
                "(requests vs usage) for sizing without prices. Only offered where the cost feature is on and the user may read costs."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "window": {"type": "string", "description": "1h, 6h, 12h, 24h (default), 48h, 7d, 14d or 30d"},
                    "aggregate": {"type": "string", "description": "namespace (default) or controller (per workload)"},
                    "namespace": {"type": "string", "description": "Only this namespace"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "optimization",
            "description": (
                "Requests versus actual usage per container of one namespace, with a recommendation: rows carry kind, name, container, pods, "
                "cpu_request_m, cpu_usage_m, cpu_recommend_m, mem_request_bytes, mem_usage_bytes, mem_recommend_bytes and flags (over-provisioned, "
                "no requests, near limit …), plus totals and — with OpenCost — the monthly cost and saving. Usage comes from Prometheus or "
                "metrics-server over window_hours (default from settings). With Prometheus, memory peaks count the workload's earlier Pods too; CPU is of Pods running now only: less after a rollout, except for a StatefulSet. store_mixes_clusters: the usage may be another cluster's, and earlier Pods are not counted. The *_usd amounts are in pricing.currency when it is set. store_failed or store_refused: the metrics store's history was not read, not that there is none. Use it for \"is namespace X over-provisioned\", \"what should the requests "
                "of deployment Y be\". Rows with a recommendation come first."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "namespace": {"type": "string", "description": "The namespace to analyse"},
                    "window_hours": {"type": "integer", "description": "Usage window in hours (default: server setting, max 720)"},
                },
                "required": ["namespace"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "can_i",
            "description": (
                "Ask the cluster whether the signed-in user may do verb on resource (SelfSubjectAccessReview as that user — their RBAC, not "
                "Kubeast's). verb: get, list, watch, create, update, patch, delete …; resource: the plural type (pods, deployments, secrets); group for a "
                "non-core API (apps, batch, networking.k8s.io); namespace for a namespaced check (empty = cluster scope); name for one object, since an "
                "RBAC rule with resourceNames allows that object and not the kind, as a drawer's Delete button asks. Returns allowed true/false. "
                "Use it before suggesting an action the user may not be allowed to do, or to explain a 403."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "verb": {"type": "string", "description": "Kubernetes verb, e.g. delete"},
                    "resource": {"type": "string", "description": "Plural resource type, e.g. pods"},
                    "group": {"type": "string", "description": "API group, e.g. apps (empty for core)"},
                    "namespace": {"type": "string", "description": "Namespace (empty = cluster scope)"},
                    "name": {"type": "string", "description": "One object's name (empty = the kind as a whole)"},
                },
                "required": ["verb", "resource"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "network_policy_check",
            "description": (
                "Whether Kubernetes NetworkPolicy allows a connection from src to dst, and the policy and rule that decide (read as the signed-in "
                "user). src and dst are <kind>/<namespace>/<name> — pod, deployment, statefulset, daemonset, replicaset, job, cronjob; dst may also "
                "be service/<namespace>/<name> — or an IP address. port is the destination port (a Service port for a Service, a number or a "
                "container port name); leave it out to check every port the destination declares. Each check says egress (from src) and ingress "
                "(into dst): isolated or not, allowed_by rules, and misses with the reason (peer, port, named_port, no_rules). result unknown means "
                "the plugin decides (pod_ip_block, host_network) or namespace labels could not be read (namespace_labels_unknown); notes dns_egress_denied = the source cannot resolve a Service name. Use it for "
                "\"why can't A reach B\", \"who may connect to this pod\", before blaming DNS or the app."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "src": {"type": "string", "description": "Source: <kind>/<namespace>/<name> or an IP address, e.g. deployment/shop/frontend"},
                    "dst": {"type": "string", "description": "Destination: <kind>/<namespace>/<name> (service allowed) or an IP address, e.g. service/shop/db"},
                    "port": {"type": "string", "description": "Destination port number or name (empty = every declared port)"},
                    "protocol": {"type": "string", "enum": ["TCP", "UDP", "SCTP"], "description": "Protocol (default TCP)"},
                },
                "required": ["src", "dst"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "network_flows",
            "description": (
                "Recent network flows from the cluster's Hubble Relay (Cilium, or Retina's Hubble) or Calico's Whisker, read as the signed-in "
                "user: the flows with the namespace, a pod (pod) or a workload (workload_kind + workload_name) on either side. groups fold one "
                "connection's flows: source, destination, port, protocol, verdict (FORWARDED, DROPPED …), drop_reason (POLICY_DENIED = a network "
                "policy blocked it), policies that allowed or denied it when the plugin reports them, count and last time. The result's provider "
                "says which: on calico the counts are packets and a pod is named with the other pods of its ReplicaSet or Job (<generateName>*). "
                "verdict filters (e.g. DROPPED), since is a window up to the server's maximum (default 15m). Use it for \"is anything being "
                "blocked\", \"who talks to this pod\"; for a drop, call network_policy_check with the same ends and port to name the NetworkPolicy rule."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "namespace": {"type": "string", "description": "Namespace of the pod or workload"},
                    "pod": {"type": "string", "description": "Pod name (or use workload_kind + workload_name)"},
                    "workload_kind": {"type": "string", "description": "Deployment, StatefulSet, DaemonSet, ReplicaSet, Job or CronJob"},
                    "workload_name": {"type": "string", "description": "Workload name"},
                    "verdict": {"type": "string", "description": "Verdicts to keep, comma-separated, e.g. DROPPED"},
                    "since": {"type": "string", "description": "Window, e.g. 15m (default from settings)"},
                    "limit": {"type": "integer", "description": "Most recent flows to read (capped by the server)"},
                },
                "required": ["namespace"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "network_drops",
            "description": (
                "Network drops counted by the Hubble agents (Cilium, or Retina's Hubble), read from the cluster's Prometheus "
                "(hubble_drop_total) as the signed-in user, for the namespace, a pod (pod) or a workload (workload_kind + workload_name): "
                "incoming (the target is the destination) and outgoing totals over since (1m to 24h, default 1h), the drop reasons "
                "(POLICY_DENIED = a network policy dropped it) and the peers they came from or went to. Use it for \"is anything being "
                "dropped\", \"how much and since when\"; for POLICY_DENIED, call network_policy_check with that peer to name the rule, and "
                "network_flows for the connections themselves. available false says why (no Prometheus, no Hubble drop metric, no workload labels)."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "namespace": {"type": "string", "description": "Namespace of the pod or workload"},
                    "pod": {"type": "string", "description": "Pod name (or use workload_kind + workload_name)"},
                    "workload_kind": {"type": "string", "description": "Deployment, StatefulSet, DaemonSet, ReplicaSet, Job or CronJob"},
                    "workload_name": {"type": "string", "description": "Workload name"},
                    "since": {"type": "string", "description": "Range, e.g. 1h, 6h or 24h (default 1h)"},
                },
                "required": ["namespace"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "network_top_flows",
            "description": (
                "Top contributors from the cluster's Amazon CloudWatch Network Flow Monitor (EKS Container Network Observability), read "
                "with Kubeast's AWS identity for a user who may list the namespace's pods: the rows with the namespace, a pod (pod) or a "
                "workload (workload_kind + workload_name) at either end, largest first, ranked by metric — data_transferred (bytes, "
                "default), retransmissions or timeouts (retransmission timeouts) — over since (1m to the server's maximum, default 1h). "
                "destination picks the EKS console's view: cluster (within the cluster, INTRA_AZ and INTER_AZ, default), aws (Amazon S3 "
                "and DynamoDB) or external (internet or on-premises). Each row has local (where the agent measured) and remote: pod, "
                "workload, Service, IP, zone, port, value, category. Use it for \"who does this talk to the most\", \"where do "
                "retransmissions come from\", \"how much crosses zones\"; a connection measured at both ends is listed once."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "namespace": {"type": "string", "description": "Namespace of the pod or workload"},
                    "pod": {"type": "string", "description": "Pod name (or use workload_kind + workload_name)"},
                    "workload_kind": {"type": "string", "description": "Deployment, StatefulSet, DaemonSet, ReplicaSet, Job or CronJob"},
                    "workload_name": {"type": "string", "description": "Workload name"},
                    "metric": {"type": "string", "enum": ["data_transferred", "retransmissions", "timeouts"], "description": "What to rank by (default data_transferred)"},
                    "destination": {"type": "string", "enum": ["cluster", "aws", "external"], "description": "Which flows: within the cluster (default), to AWS services, or outside AWS"},
                    "since": {"type": "string", "description": "Range, e.g. 15m, 1h or 2h (default 1h)"},
                },
                "required": ["namespace"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "resource_graph",
            "description": (
                "The objects of one namespace and the edges between them — owner (Deployment → ReplicaSet → Pod), selector (Service → Pod), "
                "volume and config references (Pod → ConfigMap/Secret/PVC), Ingress → Service — as nodes and edges plus counts by kind. "
                "Use it to answer \"what depends on Service X\", \"which pods does this ConfigMap feed\", \"what would break if I delete Y\". "
                "Large namespaces are cut at 200 nodes and 400 edges; narrow with k8s_get_resources when the answer needs one object's neighbours."
                + CALLS_DESCRIPTION
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "namespace": {"type": "string", "description": "The namespace to map"},
                    "group_by": {
                        "type": "string",
                        "enum": ["app"],
                        "description": (
                            "app adds each object's application and a summary per application: what was deployed together (an Argo CD app, "
                            "a Helm release, or app.kubernetes.io/ labels). Read from marks on the objects, not proof of who deployed them. "
                            "An object with no application has no such mark, unless it says application_unknown: then it could not be told"
                        ),
                    },
                    CALLS_PARAM: {
                        "type": "array",
                        "items": {"type": "string", "enum": ["calls"]},
                        "description": "[\"calls\"] adds the calls between the workloads (traces and network) over since",
                    },
                    CALLS_SINCE_PARAM: {"type": "string", "description": "With include calls: the range back from now, e.g. 15m, 1h or 6h (1m to 24h, default 1h)"},
                    CALLS_WINDOW_PARAMS[0]: {"type": "string", "description": "With include calls: the window's start, 30m, 1h or an RFC3339 time (instead of since; the window is 1m to 24h)"},
                    CALLS_WINDOW_PARAMS[1]: {"type": "string", "description": "With include calls: the window's end as an RFC3339 time (default now)"},
                },
                "required": ["namespace"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "timeline",
            "description": (
                "Change history, as the Timeline screen shows it: events and rollout revisions (each Deployment's ReplicaSets, each StatefulSet's and DaemonSet's "
                "ControllerRevisions) of one namespace, one object or every namespace the user reads. Use it for \"what changed before this broke?\", then read one object with k8s_describe_resource. "
                "summary counts every event of the window; events holds the newest (events_shown of events_matching, said in events_note when cut), so do not count from the rows. "
                "summary.read_at, when there, is when it was read (a list read shortly before may answer), and time_range ends there. "
                "rollouts_total is null with rollouts_note when the rollouts could not be read: not counted, not zero. With until_time or a kind without a name, narrowed.events_matching is null when the "
                "list stopped before reaching them: not counted, not zero. Events typically live about an hour in the cluster."
                + TIMELINE_CHANGES_DESCRIPTION
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    TIMELINE_CHANGES_PARAM: {
                        "type": "string", "enum": ["events", "changes"],
                        "description": "events (default): events and rollout revisions; changes: what changed in the window. changes takes namespace, since_time "
                                       "(default 4h before the end, not rounded), until_time and limit (default and at most 50) only",
                    },
                    "namespace": {"type": "string", "description": "One namespace; empty for every namespace the user reads"},
                    "since_time": {"type": "string", "description": "Start: 24h, 7d or an RFC3339 time (default 24h before the end). Rounded out to a whole hour back from now"},
                    "until_time": {"type": "string", "description": "End as an RFC3339 time (default now)"},
                    "event_type": {"type": "string", "enum": ["Normal", "Warning"], "description": "Only events of this type, the newest of that type; the counts stay of every event"},
                    "kind": {"type": "string", "description": "An object's kind (Deployment, Pod …). With name, that object's history; alone, that kind among the rows read"},
                    "name": {"type": "string", "description": "An object's name; needs kind and namespace (a Node's events are in namespace default)"},
                    "limit": {"type": "integer", "description": "The newest events to list (default 200, at most 500, the screen's)"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "gpu",
            "description": (
                "GPUs and DRA, as the GPU screens show them: capacity, allocatable, in use (kubectl describe node's Allocated resources), free and waiting, in total, per company (NVIDIA, AMD, Intel) "
                "and per node; each pod's request and status; device plugins, MIG and time-slicing; DeviceClasses and ResourceClaimTemplates; utilization, memory and temperature from DCGM where the "
                "cluster's Prometheus has it. free is allocatable minus in use on each node, whatever the node's status. Use the counts here instead of adding up rows. A number a source could not give is null and the source is named in \"refused\" (the user's grant does not "
                "reach it), \"not_read\" or \"not_served\", and utilization says why: it is not counted, not zero. ResourceClaims and ResourceSlices are k8s_get_resources."
            ),
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "k8s_jq_query",
            "description": (
                "kubectl get -o json for a resource type, filtered by a jq expression — the way to read a large list without pulling it "
                "all into the conversation. The expression receives the list object, so start from .items[]: "
                ".items[] | select(.status.phase != \"Running\") | .metadata.name, or .items[] | {name: .metadata.name, image: .spec.containers[0].image}. "
                "Narrow with namespace (or every namespace), label_selector and field_selector so the server does the filtering. "
                "Returns total_items_processed, matches_found and results (at most limit, default 50, max 200; 256 KB). The program runs here with "
                "no environment or file access and a 5 s limit; a syntax or runtime error comes back as a bad request to fix. "
                "Prefer this over k8s_get_resources whenever you only need a few fields of many objects."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "resource_type": {"type": "string", "description": "Resource type (pods, deployments, nodes, events …)"},
                    "jq": {"type": "string", "description": "jq expression applied to the list object, e.g. .items[] | select(.status.phase == \"Pending\") | .metadata.name"},
                    "namespace": {"type": "string", "description": "One namespace (empty = every namespace)"},
                    "label_selector": {"type": "string", "description": "Server-side label selector, e.g. app=web,tier!=db"},
                    "field_selector": {"type": "string", "description": "Server-side field selector, e.g. status.phase!=Running or spec.nodeName=node-1"},
                    "limit": {"type": "integer", "description": "Maximum results (default 50, max 200)"},
                },
                "required": ["resource_type", "jq"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "k8s_tabular_query",
            "description": (
                "kubectl get as a table with exactly the columns you name — HEADER:.json.path pairs separated by commas, e.g. "
                "NAME:.metadata.name,NODE:.spec.nodeName,RESTARTS:.status.containerStatuses[0].restartCount — optionally sorted by a field "
                "(sort_by=.metadata.creationTimestamp) and capped at limit rows (default 100, max 200). Cheaper than -o wide or json when you need "
                "a few fields of many objects, and the first line says how many rows there were in total. Default columns: NAMESPACE and NAME."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "resource_type": {"type": "string", "description": "Resource type (pods, nodes, deployments …)"},
                    "columns": {"type": "string", "description": "HEADER:.path pairs, comma-separated (default NAMESPACE:.metadata.namespace,NAME:.metadata.name)"},
                    "namespace": {"type": "string", "description": "One namespace (empty = every namespace)"},
                    "label_selector": {"type": "string", "description": "Server-side label selector"},
                    "field_selector": {"type": "string", "description": "Server-side field selector"},
                    "sort_by": {"type": "string", "description": "Field path to sort by, e.g. .metadata.creationTimestamp"},
                    "limit": {"type": "integer", "description": "Maximum rows (default 100, max 200)"},
                },
                "required": ["resource_type"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "k8s_count",
            "description": (
                "How many objects of a type match, optionally grouped by one field: group_by=.status.phase (pods per phase), "
                ".metadata.namespace (per namespace), .spec.nodeName (pods per node), .status.conditions[0].type. One call answers "
                "\"how many pods are Pending\", \"which node runs the most pods\", \"deployments per namespace\" without listing anything. "
                "Narrow with namespace, label_selector and field_selector. Groups are sorted by count, at most 100."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "resource_type": {"type": "string", "description": "Resource type (pods, deployments, nodes …)"},
                    "group_by": {"type": "string", "description": "Field path to group by, e.g. .status.phase"},
                    "namespace": {"type": "string", "description": "One namespace (empty = every namespace)"},
                    "label_selector": {"type": "string", "description": "Server-side label selector"},
                    "field_selector": {"type": "string", "description": "Server-side field selector"},
                },
                "required": ["resource_type"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "gitops_status",
            "description": (
                "GitOps status in this cluster, read as the user. tool=argocd (default) is Argo CD Application status: per application the sync status (Synced, OutOfSync, Unknown) "
                "and revision, the health (Healthy, Progressing, Degraded, Suspended, Missing, Unknown) with its message, the last operation "
                "(phase, message, times), error conditions, automated-sync settings and the resources that are out of sync or unhealthy "
                "(at most 10), plus counts by sync and health status. Filter with namespace (the Application's own namespace, usually argocd), "
                "name (needs namespace), project, destination_namespace, and only_problems=true to skip Synced+Healthy applications; problems "
                "are listed first, at most limit (default 50, max 100). Use it for \"is the deploy in sync\", \"why is the app Degraded\", "
                "\"what did the last sync fail on\". tool=flux (Kustomizations, HelmReleases, sources) and tool=rollouts (Argo Rollouts) answer items with a stage "
                "(ok, warning, critical, unknown), counts by stage and the kinds that could not be read, problems first. {\"status\":\"unavailable\"} means this "
                "cluster lacks that tool's kinds (for Argo CD, applications.argoproj.io), so nothing was read here; do not suggest installing or connecting it."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "tool": {"type": "string", "enum": ["argocd", "flux", "rollouts"], "description": "Which GitOps tool (default argocd); name needs argocd"},
                    "namespace": {"type": "string", "description": "The Application's own namespace (usually argocd); empty = every namespace"},
                    "name": {"type": "string", "description": "One Application (needs namespace)"},
                    "project": {"type": "string", "description": "Only this Argo CD project"},
                    "destination_namespace": {"type": "string", "description": "Only applications deploying into this namespace"},
                    "only_problems": {"type": "boolean", "description": "Skip applications that are Synced and Healthy"},
                    "limit": {"type": "integer", "description": "Applications to return (default 50, max 100)"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "applications",
            "description": (
                "The applications of this cluster with each one's status, read as the user. An application is what was deployed together "
                "(an Argo CD app, a Helm release, or app.kubernetes.io/ labels), read from marks on the objects, not proof of who deployed them. "
                "status is that of its objects now; Argo CD's own sync and health are in gitops_status. "
                "Without application: counts and at most 50 applications that have a workload, Pod, Service, Ingress or PersistentVolumeClaim, "
                "problems first. With application: that one's objects, at most 200. "
                "status unknown is one that could not be read; none is one that is stopped (see stopped) or has nothing with a status; "
                "neither means healthy. application_not_read counts objects whose application could not be told, and kinds_not_read "
                "were not read, so more may exist than is listed."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "application": {"type": "string", "description": "One application's name or key; a name that fits several is answered with the candidates"},
                    "namespace": {"type": "string", "description": "Only this namespace (default every namespace the user may read)"},
                },
            },
        },
    },
]

# Preview of a write, for users who may write: the server dry-runs the apply (the same RBAC as
# the write, so Read users are not offered it — features.py REQUIRED_PERMISSIONS), nothing is
# applied, no approval card. Not part of the Read role's seed.
WRITE_PREVIEW_TOOLS: List[Dict] = [
    {
        "type": "function",
        "function": {
            "name": "k8s_diff",
            "description": (
                "Preview what applying a manifest would change, without applying it: the API server dry-runs the apply (defaults, "
                "validation and admission all run) and the result is diffed against the live object as JSON, ignoring server-owned fields "
                "and status. Returns status created | changed | unchanged, lines_added, lines_removed and the unified diff. One object per call. "
                "Use it before k8s_apply_manifest or k8s_patch_resource so the user sees exactly what will change, and to check a manifest "
                "the user wrote. {\"status\":\"forbidden\"} means the user lacks the write permission (a dry run needs the same RBAC as the write)."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "yaml_content": {"type": "string", "description": "The manifest (YAML or JSON), one object"},
                    "resource_manifest": {"type": "object", "description": "The manifest as a JSON object (alternative to yaml_content)"},
                    "namespace": {"type": "string", "description": "Namespace when the manifest has none"},
                },
            },
        },
    },
]

# Starts something in Kubeast; the cluster does not change, so no approval card (tool_whitelists.ACTION_TOOL_NAMES).
# Offered when the token holds what the screen's button asks. Not part of the Read role's seed.
ACTION_TOOLS: List[Dict] = [
    {
        "type": "function",
        "function": {
            "name": "alert_investigate",
            "description": (
                "Start Kubeast's formal investigation of one alert in the Alerts inbox, the same as the alert window's \"Investigate now\" "
                "button (permission resource.alert.investigate, and reading the whole cluster): it runs in the background as kubeast:investigator "
                "with read-only tools, its report is stored in Alerts and Admin → Investigations, and it costs model tokens, counted in the "
                "day's budget of asked-for investigations. Call it only when the user asks to start an investigation; for a quick look use the "
                "read tools yourself. Name the alert with alert_id, or with alertname and, when several match, namespace or alert_labels; "
                "{\"status\":\"ambiguous\"} lists the matches, so ask the user which one. Answers started, investigation (id, status), "
                "report_link (give it to the user), alert_link and investigate_now (the window's state: allowed, reason, until, budget, used). "
                "Nothing new starts while this firing's investigation is queued, running or done; a finished one answers its report, which you "
                "summarize. status_only=true starts nothing and reads how it went: use that to look again, because a call without it starts a "
                "new run after a failed or skipped one. Refusals keep the button's reason: forbidden (code forbidden, manual_off), rate_limited "
                "(code manual_budget, provider_paused, with until). not_found = not in the inbox; unavailable = investigations are off."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "alert_id": {"type": "string", "description": "The alert's id in the Alerts inbox, from an earlier answer of this tool"},
                    "alertname": {"type": "string", "description": "Exact alert name, e.g. KubePodCrashLooping"},
                    "namespace": {"type": "string", "description": "The alert's namespace label, to tell alerts of one name apart"},
                    "alert_labels": {
                        "type": "object",
                        "description": "Exact label values to tell alerts of one name apart, e.g. {\"pod\": \"web-1\"}",
                        "additionalProperties": {"type": "string"},
                    },
                    "status_only": {"type": "boolean", "description": "Read how the investigation went; start nothing"},
                },
            },
        },
    },
]

# Read tools for Admin only: offered when the token holds the permission k8s-service asks for
# (app/services/ai/features.py REQUIRED_PERMISSIONS). Not part of the Read role's seed.
ADMIN_READ_TOOLS: List[Dict] = [
    {
        "type": "function",
        "function": {
            "name": "hygiene",
            "description": (
                "The cluster hygiene report (Cluster → Cluster Hygiene; permission resource.hygiene.scan on the cluster, which an Admin grant holds, or admin.hygiene.read): Pod Security Standards level per namespace, "
                "containers running as root or privileged, images by mutable tag (latest), TLS certificates about to expire, deprecated APIs and "
                "other upgrade-readiness checks against the next Kubernetes minor, with counts per severity, the list of checks and the findings "
                "(check, severity, kind, namespace, name, message, exempt). The upgrade checks' ids start with upgrade. and server_version and "
                "target_version say what they judge against. Filter with severity (critical, warning, info) or check (one check's id). "
                "Use it for \"is this cluster ready for the upgrade\", \"what breaks Pod Security\", a periodic review. The report also says when it "
                "was last signed off and whether a review is due. {\"status\":\"unavailable\"} means the report is off (features.hygiene.enabled)."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "severity": {"type": "string", "description": "Only findings of this severity: critical, warning or info"},
                    "check": {"type": "string", "description": "Only findings of this check id (from the report's checks list)"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "audit_search",
            "description": (
                "Kubeast's own audit log (Admin → Audit; permission admin.audit.read): who did what, when, with which result. Filters: "
                "audit_action (the exact action, e.g. k8s.pod.delete, helm.release.rollback, ai.tool.execute, auth.login), service (auth, k8s, "
                "helm, ai, admin), actor_email, target_id (the object or user the action targeted), namespace, result (success, failure or unknown), "
                "since_time (a window such as 24h or 7d, at most 90d, or an RFC3339 time), until_time (RFC3339), limit (default 50, max 200) and offset; "
                "the current cluster unless all_clusters=true (Kubeast-wide actions — auth.*, admin.*, user and role changes — carry no cluster, "
                "so pass all_clusters=true for those). Each entry carries at, service, action, actor, target, cluster, namespace, "
                "result, error and the before/after details cut to 500 characters. Use it for \"who deleted this\", \"what changed yesterday\", "
                "\"which AI tool calls failed\". The read itself is recorded as admin.audit.read."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "audit_action": {"type": "string", "description": "Exact audit action, e.g. k8s.pod.delete"},
                    "service": {"type": "string", "description": "auth, k8s, helm, ai or admin"},
                    "actor_email": {"type": "string", "description": "Who acted"},
                    "target_id": {"type": "string", "description": "What was acted on (object name, user id)"},
                    "namespace": {"type": "string", "description": "Kubernetes namespace the action targeted"},
                    "result": {"type": "string", "description": "success, failure or unknown (the entry does not say how the action ended: its outcome was lost, or it is the entry a Helm write leaves before it runs, phase started. The entry with the same request_id and phase finished has that write's outcome: count the two as one action, and only a started entry with no finished one is without a known outcome. A search filtered by result leaves the finished entries out: search again without the result filter first)"},
                    "since_time": {"type": "string", "description": "Window such as 24h or 7d (max 90d), or an RFC3339 time"},
                    "until_time": {"type": "string", "description": "RFC3339 end time"},
                    "limit": {"type": "integer", "description": "Entries to return (default 50, max 200)"},
                    "offset": {"type": "integer", "description": "Skip this many entries (paging)"},
                    "all_clusters": {"type": "boolean", "description": "Every cluster instead of the current one"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "nodes_stats_summary",
            "description": (
                "The kubelet Summary API of a node through the API server proxy (Admin; permission admin.nodes.read, cluster RBAC nodes/proxy): "
                "cpu cores used, memory working set / available / rss in MiB, root and image filesystem usage, network bytes and errors, "
                "pressure stall information (PSI) for cpu, memory and io, swap, process count and the kubelet/runtime/pods system containers. "
                "With node=<name> it adds the node's pods ranked by rank_by (memory, cpu or ephemeral_storage; top at most 20, default 10); "
                "without node it reads every node (at most 20) at node level. Use it for \"what is eating memory on this node\", \"is the node "
                "under pressure\", \"which pod fills ephemeral storage\". {\"status\":\"unavailable\"} means the API server could not reach the kubelet."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "node": {"type": "string", "description": "Node name; empty = every node at node level"},
                    "top": {"type": "integer", "description": "Pods to list for the node (default 10, max 20)"},
                    "rank_by": {"type": "string", "description": "memory (default), cpu or ephemeral_storage"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "nodes_log",
            "description": (
                "Node-level logs through the kubelet log query (Admin; permission admin.nodes.read, cluster RBAC nodes/proxy): source is a "
                "service unit such as kubelet or containerd, or a file path under the node's log root such as /var/log/kubelet.log; narrow with "
                "pattern (a regular expression), tail_lines (default 200, max 1000), since_time (24h, 7d or RFC3339), until_time (RFC3339) and boot (0 current, "
                "-1 previous). Returns the raw lines (at most 64 KB). Use it when a node is NotReady, pods on one node fail to start, or the "
                "kubelet reports image or volume errors. {\"status\":\"unavailable\"} means the kubelet does not answer log queries "
                "(enableSystemLogQuery off); then fall back to k8s_get_events and nodes_stats_summary."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "node": {"type": "string", "description": "Node name"},
                    "source": {"type": "string", "description": "Service unit (kubelet, containerd) or a log file path; default kubelet"},
                    "pattern": {"type": "string", "description": "Regular expression the lines must match"},
                    "tail_lines": {"type": "integer", "description": "Last N lines (default 200, max 1000)"},
                    "since_time": {"type": "string", "description": "Window such as 1h, or an RFC3339 time"},
                    "until_time": {"type": "string", "description": "RFC3339 end time"},
                    "boot": {"type": "integer", "description": "System boot: 0 current, -1 previous"},
                },
                "required": ["node"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "access_review",
            "description": (
                "Who has what in Kubeast (Admin → Access review; permission admin.review.read). Kubeast-wide: the same answer from any cluster. "
                "review_section: summary (default: the cards, when the last review was and when the next is due, each tab's count), users (accounts, "
                "global role, last sign-in, flags such as dormant or never_logged_in), cluster_roles (who holds which role on which cluster, the "
                "namespaces it is limited to, temporary grants and when they end), api_keys (owner, name, key_prefix, clusters, role ceiling, expiry, "
                "last use), access_requests (temporary grants requested since the last review), roles (each role's permissions and how many hold it), "
                "history (past sign-offs). search looks in what the screen's search box looks in, for example a cluster name in cluster_roles. "
                "review_id opens a past sign-off's stored report. Rows come a page at a time: total, returned, next_offset; pass offset for the next page "
                "(limit default 25, max 200). since_time widens the requests' window of the live report. A key's value and password hashes are never "
                "in the answer: key_prefix is only the first characters a list shows. {\"status\":\"unavailable\"} means the report is off "
                "(auth.accessReview.enabled). The read is recorded as admin.review.read; signing off stays on the screen."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "review_section": {"type": "string", "enum": ["summary", "users", "cluster_roles", "api_keys", "access_requests", "roles", "history"], "description": "Which part of the report (default summary)"},
                    "review_id": {"type": "string", "description": "Id of a past sign-off (from review_section=history): read its stored report"},
                    "search": {"type": "string", "description": "Text to find in a section's rows"},
                    "since_time": {"type": "string", "description": "Start of the requests' window, live report only: a window such as 30d (max 90d) or an RFC3339 time"},
                    "limit": {"type": "integer", "description": "Rows to return (default 25, max 200)"},
                    "offset": {"type": "integer", "description": "Skip this many rows (paging)"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "ai_usage",
            "description": (
                "Who used the AI how much (Admin → AI Usage; permission admin.audit.read). Kubeast-wide: the same answer from any cluster. usage_group "
                "adds up by user (default), model or cluster, most tokens first, with chat and Optimization (source chat) and alert investigations "
                "(source investigation) in rows of their own: requests, failures, prompt, cached, completion and total tokens, tool calls, average "
                "duration, last use. totals counts every group, also those past the listing limit, which cuts names per source; use totals for "
                "\"how many tokens in all\", never the rows added up. partial_tokens means some requests recorded no token count. since_time (a window "
                "such as 7d, at most 90d, or an RFC3339 time; default the last 30 days) and until_time (RFC3339) set the period. Rows come a page at a "
                "time: total, returned, next_offset (limit default 25, max 200). The read is recorded as admin.audit.read."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "usage_group": {"type": "string", "enum": ["user", "model", "cluster"], "description": "Add up by user (default), model or cluster"},
                    "since_time": {"type": "string", "description": "Window such as 7d (max 90d), or an RFC3339 time; default the last 30 days"},
                    "until_time": {"type": "string", "description": "RFC3339 end time; default now"},
                    "limit": {"type": "integer", "description": "Rows to return (default 25, max 200)"},
                    "offset": {"type": "integer", "description": "Skip this many rows (paging)"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "access_requests",
            "description": (
                "Requests for a temporary higher role on a cluster (Admin → Access requests; permission admin.users.update). Kubeast-wide: the same answer "
                "from any cluster. status: pending (default, those waiting for a decision), decided (every request no longer pending), or one of approved, "
                "rejected, cancelled, expired. search looks in the requester, cluster, role, reason and decider. Each row has who asked, the cluster, the "
                "role, how long, the reason and the decision. total counts every match; next_offset gives the next page (limit default 25, max 200). "
                "enabled false means requests are off on this installation. Read only: Approving or rejecting is done by a person on the screen; no tool does it."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "status": {"type": "string", "enum": ["pending", "decided", "approved", "rejected", "cancelled", "expired"], "description": "Which requests (default pending)"},
                    "search": {"type": "string", "description": "Text in the requester, cluster, role, reason or decider"},
                    "limit": {"type": "integer", "description": "Rows to return (default 25, max 200)"},
                    "offset": {"type": "integer", "description": "Skip this many rows (paging)"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "audit_integrity",
            "description": (
                "The audit log's hash chain as Admin → Audit Logs shows it (permission admin.audit.read). Kubeast-wide: the same answer from any cluster. "
                "How far the rows are sealed (sealed_through_seq), how many are not yet (unsealed_rows), and the last digest anchored outside the database "
                "(last_anchor, null when none yet). enabled false means the chain is off. This does not check the chain, so it cannot say that no row was "
                "changed: the Verify button on that screen recomputes it. Say so when asked whether the log is intact."
            ),
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "hygiene_history",
            "description": (
                "This cluster's hygiene sign-offs (Cluster → Cluster Hygiene → Past sign-offs; permission resource.hygiene.scan on the cluster or admin.hygiene.read), newest first: who "
                "signed, when, the note and the counts per severity. They come a page at a time, as on the tab: total, returned, next_offset; pass offset for the next page "
                "(limit default and max 100). review_id opens the report one stored, with severity and check filtering its findings as "
                "in hygiene. The list also says enabled and interval_days, how often a sign-off is due. The hygiene tool answers the report as it is now. "
                "{\"status\":\"unavailable\"} means the report is off (features.hygiene.enabled)."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "review_id": {"type": "string", "description": "Id of a sign-off: read the report it stored"},
                    "severity": {"type": "string", "description": "With review_id: only findings of this severity (critical, warning or info)"},
                    "check": {"type": "string", "description": "With review_id: only findings of this check id"},
                    "limit": {"type": "integer", "description": "Sign-offs to return (default and max 100)"},
                    "offset": {"type": "integer", "description": "Skip this many sign-offs (paging)"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "investigations",
            "description": (
                "The reports the alert investigator wrote (Admin → Investigations; permission admin.investigations.read), newest first and of every cluster unless "
                "cluster_id names one: alert, severity, namespace, status (queued, running, done, failed, skipped), skip_reason, times, repeat_count, requested_by, model, "
                "tokens, tool_call_count. investigation_id opens one report with its text, error, the tool calls it made, labels and annotations, which is recorded as "
                "ai.investigation.view because a report can quote pod logs. Reports stay listed after features.alertInvestigation is turned off. Reading only: "
                "alert_investigate starts one. {\"status\":\"audit_unavailable\"} means nothing was read because the audit log cannot take the record."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "investigation_id": {"type": "string", "description": "A report's id from the list, to open it"},
                    "status": {"type": "string", "description": "Only this status: queued, running, done, failed or skipped"},
                    "cluster_id": {"type": "string", "description": "Only this cluster's, an id from clusters_list"},
                    "limit": {"type": "integer", "description": "Rows per page (default 25, at most 200)"},
                    "offset": {"type": "integer", "description": "Rows to skip, for the next page; total says how many there are"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "ai_models",
            "description": (
                "The models set up for the AI (Admin → AI Models; permission admin.ai_models.*): name, provider, model, enabled, is_default, tier, used_for (what runs on it now: "
                "chat, floating, summary, investigation), and its limits max_tokens and tool_result_chars. null limit = the call's default: 4096 tokens for a chat answer, 2048 for an "
                "investigation step, 6000 characters of a tool result. key_env_set says only whether a key variable is named: false is the card's \"No key env\" warning, null a provider that asks for "
                "no key. active names the model the chat runs on and providers what this install cannot run, with why. "
                "It never answers an API key, the name of the variable holding one, a header, a certificate or an address, which stay on the screen, as do adding, changing and testing a model."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "enabled_only": {"type": "boolean", "description": "Only the models that are switched on (default every model)"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "session_recordings",
            "description": (
                "That a terminal session was recorded and its details (Admin → Session recordings; permission admin.sessions.read), newest first and of every cluster unless "
                "cluster_id names one: kind (exec or node-shell), user_email, cluster, namespace, target, container, started_at, ended_at, kept_bytes (the size the screen shows: what is kept of it), "
                "bytes (what was recorded), uploaded_bytes, parts, status (recording, uploading, uploaded, interrupted), truncated and last_error. enabled says whether terminals are recorded now. Its details, never what the terminal "
                "showed: that opens only on the screen, where each view is audited. Rows come a page at a time, as on the screen: total (every match), returned, next_offset."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "recording_id": {"type": "string", "description": "A recording's id from the list, for its details alone"},
                    "actor_email": {"type": "string", "description": "Part of the mail address of the person who opened the terminal"},
                    "recording_kind": {"type": "string", "enum": ["exec", "node-shell"], "description": "Pod exec or node shell"},
                    "cluster_id": {"type": "string", "description": "Only this cluster's, an id from clusters_list"},
                    "limit": {"type": "integer", "description": "Rows per page (default 25, at most 200)"},
                    "offset": {"type": "integer", "description": "Rows to skip, for the next page"},
                },
            },
        },
    },
]

# A write never picks a namespace (write_namespace.py).
_WRITE_NAMESPACE = "네임스페이스. 네임스페이스에 속한 종류면 반드시 주세요 — 비우면 실행하지 않습니다. 모르면 추측하지 말고 사용자에게 물으세요. 클러스터 범위 종류만 생략합니다."
_MANIFEST_NAMESPACE = "네임스페이스에 속한 객체는 문서마다 metadata.namespace를 적으세요 — 빠진 문서가 있으면 실행하지 않습니다. 모르면 사용자에게 물으세요."

K8S_WRITE_TOOLS: List[Dict] = [
    {
        "type": "function",
        "function": {
            "name": "k8s_apply_manifest",
            "description": "매니페스트 적용 (kubectl apply -f -). " + _MANIFEST_NAMESPACE,
            "parameters": {
                "type": "object",
                "properties": {
                    "yaml_content": {"type": "string", "description": "YAML 매니페스트 문자열"},
                    "resource_manifest": {
                        "type": "object",
                        "description": "매니페스트 JSON 객체 (선택)",
                    },
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "k8s_create_resource",
            "description": "리소스 생성 (kubectl create -f -). " + _MANIFEST_NAMESPACE,
            "parameters": {
                "type": "object",
                "properties": {
                    "yaml_content": {"type": "string", "description": "YAML 매니페스트 문자열"},
                    "resource_manifest": {
                        "type": "object",
                        "description": "매니페스트 JSON 객체 (선택)",
                    },
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "k8s_delete_resource",
            "description": "리소스 삭제 (kubectl delete).",
            "parameters": {
                "type": "object",
                "properties": {
                    "resource_type": {"type": "string", "description": "리소스 타입"},
                    "resource_name": {"type": "string", "description": "리소스 이름 (all=true일 때 생략 가능)"},
                    "namespace": {"type": "string", "description": _WRITE_NAMESPACE},
                    "all": {"type": "boolean", "description": "모두 삭제"},
                    "force": {"type": "boolean", "description": "강제 삭제"},
                    "grace_period": {"type": "integer", "description": "grace period(초)"},
                    "wait": {"type": "boolean", "description": "삭제 완료 대기"},
                    "ignore_not_found": {"type": "boolean", "description": "없으면 무시"},
                },
                "required": ["resource_type"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "k8s_patch_resource",
            "description": "리소스 패치 (kubectl patch).",
            "parameters": {
                "type": "object",
                "properties": {
                    "resource_type": {"type": "string", "description": "리소스 타입"},
                    "resource_name": {"type": "string", "description": "리소스 이름"},
                    "namespace": {"type": "string", "description": _WRITE_NAMESPACE},
                    "patch": {"type": "object", "description": "패치 JSON 객체 또는 문자열"},
                    "patch_type": {
                        "type": "string",
                        "description": "패치 타입 (strategic, merge, json)",
                    },
                },
                "required": ["resource_type", "resource_name", "patch"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "k8s_annotate_resource",
            "description": "리소스 어노테이션 추가/수정 (kubectl annotate).",
            "parameters": {
                "type": "object",
                "properties": {
                    "resource_type": {"type": "string", "description": "리소스 타입"},
                    "resource_name": {"type": "string", "description": "리소스 이름"},
                    "namespace": {"type": "string", "description": _WRITE_NAMESPACE},
                    "annotations": {"type": "object", "description": "추가할 annotations"},
                    "overwrite": {"type": "boolean", "description": "기존 값 덮어쓰기"},
                },
                "required": ["resource_type", "resource_name", "annotations"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "k8s_remove_annotation",
            "description": "리소스 어노테이션 제거 (kubectl annotate key-).",
            "parameters": {
                "type": "object",
                "properties": {
                    "resource_type": {"type": "string", "description": "리소스 타입"},
                    "resource_name": {"type": "string", "description": "리소스 이름"},
                    "namespace": {"type": "string", "description": _WRITE_NAMESPACE},
                    "keys": {"type": "array", "items": {"type": "string"}, "description": "제거할 키 목록"},
                    "overwrite": {"type": "boolean", "description": "기존 값 덮어쓰기"},
                },
                "required": ["resource_type", "resource_name", "keys"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "k8s_label_resource",
            "description": "리소스 라벨 추가/수정 (kubectl label).",
            "parameters": {
                "type": "object",
                "properties": {
                    "resource_type": {"type": "string", "description": "리소스 타입"},
                    "resource_name": {"type": "string", "description": "리소스 이름"},
                    "namespace": {"type": "string", "description": _WRITE_NAMESPACE},
                    "labels": {"type": "object", "description": "추가할 labels"},
                    "overwrite": {"type": "boolean", "description": "기존 값 덮어쓰기"},
                },
                "required": ["resource_type", "resource_name", "labels"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "k8s_remove_label",
            "description": "리소스 라벨 제거 (kubectl label key-).",
            "parameters": {
                "type": "object",
                "properties": {
                    "resource_type": {"type": "string", "description": "리소스 타입"},
                    "resource_name": {"type": "string", "description": "리소스 이름"},
                    "namespace": {"type": "string", "description": _WRITE_NAMESPACE},
                    "keys": {"type": "array", "items": {"type": "string"}, "description": "제거할 키 목록"},
                    "overwrite": {"type": "boolean", "description": "기존 값 덮어쓰기"},
                },
                "required": ["resource_type", "resource_name", "keys"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "k8s_scale",
            "description": "리소스 스케일 조정 (kubectl scale).",
            "parameters": {
                "type": "object",
                "properties": {
                    "resource_type": {"type": "string", "description": "리소스 타입"},
                    "resource_name": {"type": "string", "description": "리소스 이름"},
                    "namespace": {"type": "string", "description": _WRITE_NAMESPACE},
                    "replicas": {"type": "integer", "description": "replica 수"},
                },
                "required": ["resource_type", "resource_name", "replicas"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "k8s_rollout",
            "description": "롤아웃 작업 (restart/undo/pause/resume/status).",
            "parameters": {
                "type": "object",
                "properties": {
                    "action": {"type": "string", "description": "restart/undo/pause/resume/status"},
                    "resource_type": {"type": "string", "description": "리소스 타입"},
                    "resource_name": {"type": "string", "description": "리소스 이름"},
                    "namespace": {"type": "string", "description": _WRITE_NAMESPACE},
                    "revision": {"type": "integer", "description": "undo revision"},
                    "timeout": {"type": "string", "description": "timeout (예: 60s)"},
                },
                "required": ["action", "resource_type", "resource_name"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "k8s_execute_command",
            "description": "Pod 내 명령 실행 (kubectl exec).",
            "parameters": {
                "type": "object",
                "properties": {
                    "pod_name": {"type": "string", "description": "Pod 이름"},
                    "namespace": {"type": "string", "description": "Pod의 네임스페이스. 비우면 실행하지 않습니다. 모르면 추측하지 말고 사용자에게 물으세요."},
                    "container": {"type": "string", "description": "컨테이너 이름 (선택)"},
                    "command": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "실행할 명령 배열 (예: [\"ls\", \"/\"])",
                    },
                },
                "required": ["pod_name", "namespace", "command"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "k8s_cordon_node",
            "description": (
                "Cordon a node so nothing new is scheduled on it, or uncordon it: the Cordon button of the Node window (permission resource.node.cordon). "
                "It evicts nothing; draining stays on the screen."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "resource_name": {"type": "string", "description": "Node name"},
                    "uncordon": {"type": "boolean", "description": "true lets the node take pods again (default false: cordon)"},
                },
                "required": ["resource_name"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "k8s_cronjob_suspend",
            "description": "Suspend a CronJob or let it run again: the Suspend button of the CronJob window (permission resource.cronjob.suspend). Jobs already running go on.",
            "parameters": {
                "type": "object",
                "properties": {
                    "resource_name": {"type": "string", "description": "CronJob name"},
                    "namespace": {"type": "string", "description": "Namespace of the CronJob"},
                    "suspend": {"type": "boolean", "description": "true suspends it, false lets it run again"},
                },
                "required": ["resource_name", "namespace", "suspend"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "k8s_cronjob_trigger",
            "description": "Run a CronJob now as a new Job, whatever its schedule says: the Run now button of the CronJob window (permission resource.cronjob.trigger). Answers the Job's name.",
            "parameters": {
                "type": "object",
                "properties": {
                    "resource_name": {"type": "string", "description": "CronJob name"},
                    "namespace": {"type": "string", "description": "Namespace of the CronJob"},
                },
                "required": ["resource_name", "namespace"],
            },
        },
    },
]


# Cluster-wide read tools (overview, kubectl top). Module-level so the MCP
# server (app/mcp_server.py) offers the same read tools the chat does.
CLUSTER_METRICS_TOOLS: List[Dict] = [
        {
            "type": "function",
            "function": {
                "name": "get_cluster_overview",
                "description": """Get a comprehensive overview of the Kubernetes cluster health: the numbers of the Dashboard's cards.

                    Returns:
                    - Total counts: namespaces, pods, services, deployments, PVCs, PVs
                    - Pod status breakdown (Running, Pending, Failed, etc.)
                    - Node count and cluster version
                    A count the user's identity in the cluster may not list is null and its resource is named in
                    "refused": it is not counted, not zero.
                    For a grant limited to namespaces "scoped" is true and the counts are of the grant's "namespaces" only;
                    nodes and PVs, which belong to no namespace, are null and named in "not_counted".
                    {"status":"forbidden"}: the identity may not list namespaces, so no overview is shown, as on the Dashboard.

                    Use this FIRST when user asks about cluster health or wants a general status check.""",
                "parameters": {"type": "object", "properties": {}}
            }
        },
        {
            "type": "function",
            "function": {
                "name": "get_pod_metrics",
                "description": """Get pod resource usage (CPU and memory) - equivalent to 'kubectl top pods'.
                    
                    Use this to:
                    - Check which pods are consuming the most resources
                    - Identify resource-heavy workloads
                    - Diagnose performance issues
                    - Monitor resource utilization""",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "namespace": {"type": "string", "description": "Optional namespace filter. If not provided, shows all pods across all namespaces."}
                    }
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "get_node_metrics",
                "description": """Get node resource usage (CPU and memory) - equivalent to 'kubectl top nodes'.
                    
                    Use this to:
                    - Check node resource utilization
                    - Identify nodes under heavy load
                    - Monitor cluster capacity
                    - Diagnose node-level performance issues""" + NODE_DESCRIPTION,
                "parameters": {"type": "object", "properties": {
                    "node": {"type": "string", "description": "Node name, for that node's neighbours; leave out for every node's current usage."},
                    "since_time": {"type": "string", "description": "With node: the start, as 30m, 2h or an RFC3339 time (default 30 minutes before until_time)."},
                    "until_time": {"type": "string", "description": "With node: the end, an RFC3339 time (default now)."},
                }}
            }
        }
]


class ModuleTools(NamedTuple):
    """A module's AI tools by kind, each kind in the order a model reads it."""
    metrics: List[Dict]
    reads: List[Dict]
    admin_reads: List[Dict]
    previews: List[Dict]
    actions: List[Dict]
    writes: List[Dict]


# The AI tools of each module (docs/core-and-modules.md, rule 5): console's, which tool-server runs. Another module's
# tools come from its contract (aiTools, which the chart gives as MODULE_AI_TOOLS while it is on: module_ai_tools), as
# reads and writes, and ai-service calls their routes through the gateway.
MODULE_TOOLS: Dict[str, ModuleTools] = {
    "console": ModuleTools(CLUSTER_METRICS_TOOLS, K8S_READONLY_TOOLS, ADMIN_READ_TOOLS, WRITE_PREVIEW_TOOLS, ACTION_TOOLS,
                           K8S_WRITE_TOOLS),
}

CONSOLE = ("console",)


def turned_on_modules() -> Tuple[str, ...]:
    """The modules whose tools a model is offered: console, which is always on, then each module MODULES_ON names whose
    contract gives ai-service tools (module_ai_tools), in that order."""
    from app.services.ai import module_ai_tools

    return (*CONSOLE, *module_ai_tools.turned_on())


def _kind_of(module: str, kind: str) -> List[Dict]:
    if module in MODULE_TOOLS:
        return getattr(MODULE_TOOLS[module], kind)
    from app.services.ai import module_ai_tools

    if kind in ("reads", "writes"):
        return module_ai_tools.definitions(module, writes=kind == "writes")
    return []


def module_tools(*kinds: str, modules: Optional[Sequence[str]] = None) -> List[Dict]:
    """The tools of the turned-on modules (or of the modules named), module by module, of the kinds named (every kind
    when none), in that order."""
    tools: List[Dict] = []
    for module in turned_on_modules() if modules is None else modules:
        for kind in kinds or ModuleTools._fields:
            tools.extend(_kind_of(module, kind))
    return tools


def get_tools_definition(service) -> List[Dict]:
    """Tools 정의 반환 (상세한 설명 포함).

    ai_service.AIService._get_tools_definition 에서 추출. role 기반 필터링은
    service._filter_tools_by_role 에 위임 (해당 메서드는 self._role_allows_*
    프로퍼티에 의존하므로 AIService 에 잔존)."""
    return service._filter_tools_by_role(module_tools())


def timeline_changes_on() -> bool:
    """AI_TIMELINE_CHANGES (chart ai.timelineChanges, default off): the model is offered timeline's changes view."""
    return switch.env_on("AI_TIMELINE_CHANGES")


def timeline_changes_more_on() -> bool:
    """AI_TIMELINE_CHANGES_MORE (chart ai.timelineChangesMore, default off): k8s-service's changes view has its further
    sources, and the view, where it is offered, says so."""
    return switch.env_on("AI_TIMELINE_CHANGES_MORE")


def quiet_changes_on() -> bool:
    """AI_QUIET_CHANGES (chart ai.quietChanges, default off; in the ConfigMap every service reads): k8s-service's changes
    view answers the users of ConfigMap and Secret writes and the replica counts, and where the view is offered
    (AI_TIMELINE_CHANGES) the model is told so and offered near_time; issues answers the Services with no ready endpoint and
    says so."""
    return switch.env_on("AI_QUIET_CHANGES")


# Set while the chat's incident brief makes its own reads (streaming._incident_brief, brief_reads), never for a model's call.
_BRIEF_READ: ContextVar[bool] = ContextVar("kubeast_incident_brief_read", default=False)


# The objects the brief's resource_graph read is for (cause_brief.Plan.around_of).
_BRIEF_AROUND: ContextVar[tuple] = ContextVar("kubeast_incident_brief_around", default=())


def brief_around() -> list:
    return list(_BRIEF_AROUND.get())


@contextmanager
def brief_reads(around: Sequence[str] = ()) -> Iterator[None]:
    """Around one read of the incident brief (cause_brief), made by the server before the first model call: its timeline
    calls may keep the changes view with AI_CAUSE_MODE (changes_view_on)."""
    token, named = _BRIEF_READ.set(True), _BRIEF_AROUND.set(tuple(around))
    try:
        yield
    finally:
        _BRIEF_READ.reset(token)
        _BRIEF_AROUND.reset(named)


def brief_changes_view_on() -> bool:
    """Whether the incident brief reads the changes view: with AI_TIMELINE_CHANGES or AI_CAUSE_MODE (chart ai.causeMode,
    off by default, whose brief it is), as an alert investigation's step 0 reads it with its own switch. The model is offered the view
    only with AI_TIMELINE_CHANGES (offer_timeline_changes)."""
    return timeline_changes_on() or switch.env_on("AI_CAUSE_MODE")


def brief_more_on() -> bool:
    """Whether a timeline call asks k8s-service for the changes view's further sources itself (`more`, k8s-service's
    `with_more`): only a read of the chat's incident brief (brief_reads) with AI_CAUSE_MODE, so the brief sees a scale, a
    NetworkPolicy write and a Service write in a named namespace with ai.timelineChangesMore off. The model's calls,
    MCP's and an investigation's get them only with AI_TIMELINE_CHANGES_MORE, which k8s-service reads itself."""
    return _BRIEF_READ.get() and switch.env_on("AI_CAUSE_MODE")


def changes_view_on(session_id: object = None) -> bool:
    """Whether a timeline call of this session may keep the changes view: with AI_TIMELINE_CHANGES, in an alert
    investigation (its session id starts "investigation:") with ALERT_INVESTIGATION_CHANGES_FIRST, whose step 0 reads it,
    or in a read of the chat's incident brief (brief_reads) with AI_CAUSE_MODE. Otherwise dispatch drops view, as before
    the view: a chat's model keeps none with only the investigation's switch or the cause mode on."""
    if timeline_changes_on():
        return True
    if _BRIEF_READ.get() and switch.env_on("AI_CAUSE_MODE"):
        return True
    return str(session_id or "").startswith("investigation:") and switch.env_on("ALERT_INVESTIGATION_CHANGES_FIRST")


def anomaly_rank_on() -> bool:
    """ANOMALY_RANK_ENABLED (chart features.anomalyRank.enabled, default on; in the ConfigMap every service reads): the
    chat prompt names anomaly_rank and the MCP server lists it. The chat's and an investigation's tool lists follow the
    cluster's features (features.GATES); while it is off dispatch answers it as an unknown function and an investigation as a
    tool outside its read-only list (investigation.runner), as before the tool."""
    return switch.env_on("ANOMALY_RANK_ENABLED")


def _timeline_without_changes(tool: Dict) -> Dict:
    fn = dict(tool.get("function") or {})
    parameters = dict(fn.get("parameters") or {})
    parameters["properties"] = {k: v for k, v in (parameters.get("properties") or {}).items() if k != TIMELINE_CHANGES_PARAM}
    fn["parameters"] = parameters
    if isinstance(fn.get("description"), str):
        fn["description"] = fn["description"].replace(TIMELINE_CHANGES_DESCRIPTION, "")
    return {**tool, "function": fn}


# With anomaly_rank on too, the chat's one order rule calls it first (prompts.ANOMALY_RANK_RULE_WITH_CHANGES): the changes
# view's description then does not say "first".
TIMELINE_FIRST = " Use it first for \"why did this break?\", then line the changes up with when the symptom started."
TIMELINE_AFTER_ANOMALY_RANK = " For \"why did this break?\", line the changes up with when the symptom started."


def _timeline_after_anomaly_rank(tool: Dict) -> Dict:
    fn = dict(tool.get("function") or {})
    if isinstance(fn.get("description"), str):
        fn["description"] = fn["description"].replace(TIMELINE_FIRST, TIMELINE_AFTER_ANOMALY_RANK)
    return {**tool, "function": fn}


def _timeline_with_more_changes(tool: Dict) -> Dict:
    fn = dict(tool.get("function") or {})
    if isinstance(fn.get("description"), str):
        fn["description"] = fn["description"].replace(TIMELINE_CHANGES_NOT_LISTED, TIMELINE_CHANGES_MORE + TIMELINE_CHANGES_MORE_NOT_LISTED)
    return {**tool, "function": fn}


def offer_timeline_changes(tools: List[Dict]) -> List[Dict]:
    """tools as the model is offered them: with AI_TIMELINE_CHANGES off, timeline without its changes view; with it and
    AI_TIMELINE_CHANGES_MORE on, the view's description with its further sources; with it and ANOMALY_RANK_ENABLED on,
    the view's description without "first"."""
    def timeline(t: Dict) -> bool:
        return ((t or {}).get("function") or {}).get("name") == "timeline"

    if timeline_changes_on():
        if timeline_changes_more_on():
            tools = [_timeline_with_more_changes(t) if timeline(t) else t for t in tools]
        if anomaly_rank_on():
            return [_timeline_after_anomaly_rank(t) if timeline(t) else t for t in tools]
        return tools
    return [_timeline_without_changes(t) if timeline(t) else t for t in tools]


def _timeline_with_config_changes(tool: Dict) -> Dict:
    fn = dict(tool.get("function") or {})
    parameters = dict(fn.get("parameters") or {})
    parameters["properties"] = {**(parameters.get("properties") or {}), CONFIG_CHANGES_PARAM: CONFIG_CHANGES_PARAM_SPEC}
    fn["parameters"] = parameters
    if isinstance(fn.get("description"), str):
        fn["description"] = fn["description"] + CONFIG_CHANGES_DESCRIPTION
    return {**tool, "function": fn}


def _issues_with_service_endpoints(tool: Dict) -> Dict:
    fn = dict(tool.get("function") or {})
    if isinstance(fn.get("description"), str):
        fn["description"] = fn["description"] + ISSUES_SERVICE_ENDPOINTS
    return {**tool, "function": fn}


def offer_quiet_changes(tools: List[Dict]) -> List[Dict]:
    """tools as the model is offered them: with AI_QUIET_CHANGES on, issues with the words of its Service rows, and with
    AI_TIMELINE_CHANGES on too, timeline with near_time and the words of config_in_use; otherwise as they are (so after
    offer_timeline_changes)."""
    if not quiet_changes_on():
        return tools
    view = timeline_changes_on()

    def offered(t: Dict) -> Dict:
        name = ((t or {}).get("function") or {}).get("name")
        if name == "issues":
            return _issues_with_service_endpoints(t)
        if name == "timeline" and view:
            return _timeline_with_config_changes(t)
        return t

    return [offered(t) for t in tools]


def issues_ended_by_object_on() -> bool:
    """AI_ISSUES_ENDED_BY_OBJECT (chart ai.issuesEndedByObject, default off): a row only an event made, about an object that is
    gone or replaced, says ended_because and is not failing now."""
    return switch.env_on("AI_ISSUES_ENDED_BY_OBJECT")


def silence_scope_all_on() -> bool:
    """AI_SILENCE_SCOPE_ALL (chart ai.silenceScopeAll, default off): tool-server counts a silence of scope all as this cluster's."""
    return switch.env_on("AI_SILENCE_SCOPE_ALL")


ALERTS_SILENCE_SCOPE_WORDS = " (a silence scoped all or pattern applies to this cluster too)"
ALERTS_SILENCE_SCOPE_ANCHOR = "other_scopes counts"
ISSUES_ENDED_WORDS = " still=no with ended_because means the object is gone, replaced or scaled to zero, so what it shows is an earlier event."


def anomaly_workload_peaks_on() -> bool:
    """AI_ANOMALY_WORKLOAD_PEAKS (chart ai.anomalyWorkloadPeaks, default off): anomaly_rank compares the metric checks by workload and
    puts the highest values of the checks that found nothing, and the limits that changed, in its answer (tool-server asks with_peaks)."""
    return switch.env_on("AI_ANOMALY_WORKLOAD_PEAKS")


ANOMALY_PEAKS_WORDS = " A check under normal also carries its highest values (highest), and limit_changes names a workload whose CPU or memory limit changed. A pod is worse when its own value grew, even if the check it grew in is under normal."


def ended_across_tools_on() -> bool:
    """AI_ENDED_ACROSS_TOOLS (chart ai.endedAcrossTools, default off): anomaly_rank's findings and the timeline's event rows say
    ended_because as issues does; it means something only with AI_ISSUES_ENDED_BY_OBJECT and AI_CAUSE_DISCOVERY on too."""
    return switch.env_on("AI_ENDED_ACROSS_TOOLS")


ENDED_ACROSS_WORDS = " ended_because on a row or finding means its object is gone, replaced or scaled to zero; what it shows is an earlier event."


def _described_with(tools: List[Dict], name: str, words: str, after: str = "") -> List[Dict]:
    """tools with `words` added to the description of `name`: right after `after` where the description has it, else at its end."""
    out = []
    for t in tools:
        fn = (t or {}).get("function") or {}
        described = fn.get("description")
        if fn.get("name") == name and isinstance(described, str):
            described = described.replace(after, after + words, 1) if after and after in described else described + words
            t = {**t, "function": {**fn, "description": described}}
        out.append(t)
    return out


def offer_ended_and_silence_scope(tools: List[Dict]) -> List[Dict]:
    """tools as the model is offered them: with AI_ISSUES_ENDED_BY_OBJECT on, issues says what ended_because means; with
    AI_SILENCE_SCOPE_ALL on, alerts_list says a silence of scope all or pattern applies here; otherwise as they are. issues
    says it only where the timing it speaks of is asked for too (AI_CAUSE_DISCOVERY)."""
    if issues_ended_by_object_on() and cause_discovery_on():
        tools = _described_with(tools, "issues", ISSUES_ENDED_WORDS)
        if ended_across_tools_on():
            tools = _described_with(_described_with(tools, "anomaly_rank", ENDED_ACROSS_WORDS), "timeline", ENDED_ACROSS_WORDS)
    if silence_scope_all_on():
        tools = _described_with(tools, "alerts_list", ALERTS_SILENCE_SCOPE_WORDS, ALERTS_SILENCE_SCOPE_ANCHOR)
    if anomaly_workload_peaks_on():
        tools = _described_with(tools, "anomaly_rank", ANOMALY_PEAKS_WORDS)
    return tools


_RESULT_DETAILS = {"k8s_find_resource": (FIND_ONCE, FIND_ONCE_DETAILS), "issues": (ISSUES_EMPTY, ISSUES_EMPTY_DETAILS)}


def offer_result_details(tools: List[Dict]) -> List[Dict]:
    """tools as the model is offered them: with AI_TOOL_RESULT_DETAILS on (chart ai.toolResultDetails, default off), the
    tools of _RESULT_DETAILS with the words of the answers they then give (issues names a list it could not read in
    not_read whatever the switch)."""
    if not switch.env_on("AI_TOOL_RESULT_DETAILS"):
        return tools
    out = []
    for t in tools:
        fn = (t or {}).get("function") or {}
        words = _RESULT_DETAILS.get(fn.get("name"))
        out.append({**t, "function": {**fn, "description": fn["description"].replace(*words)}} if words else t)
    return out


_FAULT_ONSET = {"issues": (ISSUES_NUMBERS, ISSUES_SINCE), "anomaly_rank": (ANOMALY_RANK_ORDER, ANOMALY_RANK_SINCE)}


def fault_onset_on() -> bool:
    """AI_FAULT_ONSET (chart ai.faultOnset, default off; in the ConfigMap every service reads), read with the one switch
    rule (app/services/switch.py)."""
    return switch.env_on("AI_FAULT_ONSET")


def offer_fault_onset(tools: List[Dict]) -> List[Dict]:
    """tools as the model is offered them: with AI_FAULT_ONSET on, the tools of _FAULT_ONSET with the words of what
    tool-server then asks for (since, already_there, worse, first_seen, background) and symptom_start among their
    parameters."""
    if not fault_onset_on():
        return tools
    out = []
    for t in tools:
        fn = (t or {}).get("function") or {}
        words = _FAULT_ONSET.get(fn.get("name"))
        if not words:
            out.append(t)
            continue
        params = fn.get("parameters") or {}
        params = {**params, "properties": {**(params.get("properties") or {}), SYMPTOM_START_PARAM: SYMPTOM_START}}
        out.append({**t, "function": {**fn, "description": fn["description"].replace(words[0], words[0] + words[1]), "parameters": params}})
    return out


# Words of the tools whose answers carry more with AI_CAUSE_DISCOVERY on (chart ai.causeDiscovery, off by default), after
# each one's own (offer_cause_discovery): tool-server then asks k8s-service for the Services' wiring.
ISSUES_WIRING = (
    " Service rows say where traffic goes wrong while the pods look healthy: MixedBackends (its selector matches the pods of several apps; two "
    "workloads running one image with one command, or sharing app.kubernetes.io/name or instance, are one app, so a canary is not one), "
    "TargetPortNotExposed (some selected pods do not declare the port it sends to) and SelectorNotAsApplied (its selector is not the one last "
    "applied with kubectl and matches other pods); wiring_note says what they mean. A row service_wiring says the Services could not be listed."
)
ANOMALY_RANK_WIRING = (
    " The failing objects include the issue check's Service rows MixedBackends, TargetPortNotExposed and SelectorNotAsApplied (traffic sent to "
    "the pods of several apps, to pods without its target port, or by a selector not as last applied), with wiring_note."
)
ISSUES_TIMING = (
    " Each row has timing: count (count_of events or restarts), first and last time, after_start_seconds (a pod's: from its start to the first), "
    "still (yes, no, unknown) and at_start_only (began within a minute of its pod's start, ended within two, not since: start-up, not a failure "
    "now unless the question asks about that time). It is a mark only: a row keeps its severity, and a pod whose restarts keep coming is still: yes."
)
ANOMALY_RANK_TIMING = " A failing object's finding has the issue check's timing (count, first, last, after_start_seconds, still, at_start_only)."
ISSUES_CHANGES = (
    " With namespace, a row may have changed_near: spec changes around when it began of its object, the workload that made its pods, the "
    "ConfigMaps and Secrets they use and the Services and NetworkPolicies that select them (relation, from_start), at most 3; a change is a "
    "candidate to check, not a cause by itself, and its time is its manager's last write."
)
LOG_SHAPES = (
    " Ahead of the lines, shapes groups the lines returned by shape (numbers, IDs and addresses as <_>), the most first: count, first and last "
    "time, pods, after_start_seconds (from its container's start to the first line), still (a line in the window's last 5 minutes) and "
    "at_start_only (within a minute of its container's start and not after two: start-up, not a failure now unless the question asks about "
    "that time); counted over the lines returned."
)
SERVICE_PATH = (
    " It also answers path, read without sending anything to the pods: the pods its selector matches by app (pods, ready; one image with one "
    "command is one app, so a canary is not two), ports_not_declared, and hops in order (selector, one_app, ready_pods, target_port, endpoints) "
    "with broken_at, the first that is not ok."
)
_CAUSE_DISCOVERY = {
    "k8s_check_service_connectivity": SERVICE_PATH,
    "issues": ISSUES_WIRING + ISSUES_TIMING + ISSUES_CHANGES,
    "anomaly_rank": ANOMALY_RANK_WIRING + ANOMALY_RANK_TIMING,
    "logsearch": LOG_SHAPES,
    "logs_query": LOG_SHAPES,
}


def cause_discovery_on() -> bool:
    """AI_CAUSE_DISCOVERY (chart ai.causeDiscovery, default off; in the ConfigMap every service reads), read with the one
    switch rule (app/services/switch.py)."""
    return switch.env_on("AI_CAUSE_DISCOVERY")


def decisive_lines_on() -> bool:
    """AI_DECISIVE_LINES (chart ai.decisiveLines, default off; in the ConfigMap every service reads), read with the one
    switch rule (app/services/switch.py). It changes the chat's prompt only."""
    return switch.env_on("AI_DECISIVE_LINES")


def offer_cause_discovery(tools: List[Dict]) -> List[Dict]:
    """tools as the model is offered them: with AI_CAUSE_DISCOVERY on, the tools of _CAUSE_DISCOVERY with the words of
    what their answers then carry; otherwise as they are."""
    if not cause_discovery_on():
        return tools
    out = []
    for t in tools:
        fn = (t or {}).get("function") or {}
        words = _CAUSE_DISCOVERY.get(fn.get("name"))
        out.append({**t, "function": {**fn, "description": fn["description"] + words}} if words else t)
    return out


# tool -> its switch, and the words of its description off and on
_RESULT_SHAPES = {
    "traces_get": ("AI_TRACE_SPAN_TABLE", TRACE_SPANS, TRACE_TABLE),
    "k8s_get_resource_yaml": ("AI_YAML_SPEC_FIRST", YAML_AS_PRINTED, YAML_SPEC_FIRST),
}


def offer_result_shapes(tools: List[Dict]) -> List[Dict]:
    """tools as the model is offered them: with AI_TRACE_SPAN_TABLE (chart ai.traceSpanTable) and AI_YAML_SPEC_FIRST (chart
    ai.yamlSpecFirst, or ai.causeNaming, which turns that answer on too: cause_naming.yaml_spec_first), all off by default,
    traces_get and k8s_get_resource_yaml say the shape of the answers they then give."""
    on = {name: words for name, (env, *words) in _RESULT_SHAPES.items()
          if (cause_naming.yaml_spec_first() if env == "AI_YAML_SPEC_FIRST" else switch.env_on(env))}
    if not on:
        return tools
    out = []
    for t in tools:
        fn = (t or {}).get("function") or {}
        words = on.get(fn.get("name"))
        out.append({**t, "function": {**fn, "description": fn["description"].replace(*words)}} if words else t)
    return out


LOG_READ_WHOLE = "AI_LOG_READ_WHOLE"

# What tool-server's whole-log answer says of the order of its lines (pod_log_answer.go), and around_line.
POD_LOGS_FLOW = (
    "Errors, then warnings, come each in the order they first came, then the shapes of at most 3 lines in the log's order; each shape "
    "gives its first→last line number and, in brackets, the numbers its first and last line differ in (a shape's line shows its "
    "first values). Lines that start with a space or a tab after a line that does not are its stack: its shape says how many "
    "and the last. The earliest error comes with the lines around it, and a log stamped within seconds is counted by line "
    "number. around_line reads the lines around one line number of an answer (around on each side), each up to 600 "
    "characters, a longer one as its start and its end. Line numbers are those of a read with the same previous, container, "
    "all_containers, since and since_time. "
)
# What k8s_get_pod_logs reads and answers with AI_LOG_READ_WHOLE on (tool-server pod_log_whole.go), in place of its
# description's first sentences, and its parameters then.
POD_LOGS_TAIL = "Pod 로그를 조회합니다 (kubectl logs). Returns the last tail_lines lines of one container. "
POD_LOGS_WHOLE = (
    "Pod 로그를 조회합니다 (kubectl logs). Reads the whole log kubectl gives of one container, the kubelet's newest log file, "
    "from its first line (at most 64 MiB, 1,000,000 "
    "lines or 20 s; past that the newest lines are read too, and the answer says what was not read). The answer starts with what "
    "was read: lines, size, the time span and when the container started"
    " and how its run before ended"
    ", and whether earlier lines may have been rotated out"
    ". "
    "For a container that restarted, a read of its run now then gives the run before's end: its last lines and its first "
    "error and warning shapes. "
    "By default it then gives the line shapes of the whole "
    "log — numbers, IDs, addresses and quoted values as <_>, errors, then warnings, each in the order they first came, then the rare "
    "ones in the log's order, then the most lines — each with its count, "
    "the number of its first line, its first and last time, the seconds after the container started, still (seen in the last 5m read) "
    "or ended, start-up (only in the container's first 2m) and its first line, then the newest tail_lines lines. summary=true gives "
    "only the shapes, more of them; head_lines gives the first lines instead of the newest; since (5m, 2h) or since_time and "
    "until_time read one time range. grep searches the whole log and answers how many lines match, the first and the last match's "
    "time, the matches by shape, and the first and the last matching lines with their line numbers. "
    + POD_LOGS_FLOW
)
POD_LOGS_GREP_TAIL = ", and grep keeps only lines containing a text (case-insensitive) while scanning up to 2000 lines. "
POD_LOGS_WHOLE_PARAMS = {
    "tail_lines": {"type": "integer", "description": "The newest N lines after the shapes (default 50; as many as fit)"},
    "head_lines": {"type": "integer", "description": "The first N lines of what is read, instead of the newest"},
    "summary": {"type": "boolean", "description": "Only the line shapes of the whole log, more of them, and no lines"},
    "since_time": {"type": "string", "description": "Read from this time: RFC3339, or 30m, 6h, 2d back from now (in place of since)"},
    "until_time": {"type": "string", "description": "Read up to this time (RFC3339)"},
    "grep": {"type": "string", "description": "Search the whole log for lines containing this text (case-insensitive, not a regex; a|b matches either)"},
    "around_line": {"type": "integer", "description": "Read the lines around this line number of an earlier answer (L123: 123), alone"},
    "around": {"type": "integer", "description": "With around_line: the lines before and after it (default 10, at most 100)"},
}


def log_read_whole_on() -> bool:
    """AI_LOG_READ_WHOLE (chart ai.logReadWhole, off by default; in the ConfigMap every service reads), read with the one
    switch rule (app/services/switch.py)."""
    return switch.env_on(LOG_READ_WHOLE)


def offer_log_read_whole(tools: List[Dict]) -> List[Dict]:
    """tools as the model is offered them: with AI_LOG_READ_WHOLE on, k8s_get_pod_logs says that it reads the whole log and
    what its answer holds, and takes head_lines, summary, since_time and until_time; off, the tools as they are."""
    if not log_read_whole_on():
        return tools
    out = []
    for t in tools:
        fn = (t or {}).get("function") or {}
        if fn.get("name") != "k8s_get_pod_logs":
            out.append(t)
            continue
        description = fn["description"].replace(POD_LOGS_TAIL, POD_LOGS_WHOLE).replace(POD_LOGS_GREP_TAIL, ". ")
        parameters = dict(fn.get("parameters") or {})
        parameters["properties"] = {**(parameters.get("properties") or {}), **POD_LOGS_WHOLE_PARAMS}
        out.append({**t, "function": {**fn, "description": description, "parameters": parameters}})
    return out


ALERT_ROUTING = "AI_ALERT_ROUTING"

# What alerts_list says and takes with AI_ALERT_ROUTING on (tool-server handlers_alert_routing.go), after its own words.
ALERT_ROUTING_DESCRIPTION = (
    " routing=true answers where the alert store sends alerts instead of the alerts: the route tree (matchers, group_by, continue, "
    "time intervals, with time_hold on a route that has any; in the tree a route's group_by is the grouping it works with, its own or its parent's, [] meaning all in one group, "
    "with group_by_unknown as below, while its group_wait, group_interval and repeat_interval are only the ones it sets itself, so never say "
    "a route set a group_by because the tree shows it), the receivers by name and kind (slack, webhook, email, pagerduty) with their settings: in values a fixed list of non-secret fields "
    "(a channel, a mail address), in set the other configured fields without a value: from inline or file (with the file's path), and why where a value of that field is given only in some form; and auth, the way its HTTP client authenticates. written_in "
    "\"receiver or global.<field>\" (values_written_in for values) means the answer cannot tell which of the two holds it: say both, and that a change in global reaches every receiver that leaves the field out; without it a field in set is the receiver's own; hello, require_tls, force_implicit_tls and send_resolved in values may also be global's or a default. settings_omitted counts a receiver's integrations left out. "
    "A password, token, key or URL value is never given and is not to be read from elsewhere: asked for one, do not stop at refusing, say which field is set and how. "
    "They come in receiver_settings, last, as far as the answer has room; with alertname and alert_labels, in explain, for the receivers the alert reaches. "
    "With alertname and alert_labels it adds explain: the routes such an alert takes and the "
    "receivers it reaches, matched with the cluster label; give every label the alert carries (from alerts_list) for a sure answer. "
    "explain also gives, for each route taken, group_by and group_wait, group_interval and repeat_interval as the route inherits them "
    "(timing_defaults names those no route set, which show Alertmanager's defaults; group_by [\"...\"] means alerts are not grouped; group_by_unknown true means the grouping is not certain: the store's configuration is "
    "rewritten and drops a route's group_by: [], so a route showing none under one that groups either inherits it or is one group; say both; "
    "time_hold, on a route taken that has time intervals, says whether they hold its notifications now: held, not_held or unknown, by which intervals, "
    "as the configuration reads them (source configuration) or, only where it gives no answer, as Alertmanager marked the group (source store; "
    "before 0.35 that mark is from the group's last flush); not_held says only that no time interval holds it, not that it was sent, "
    "and a held route still takes the alert and sends nothing while held); intervals, "
    "each of those intervals with its definition as configured (location and local_time give the zone and the clock there), now in or out of it "
    "at evaluated_at, next_change, and never_again for one that cannot be true any more (active intervals send only inside, mute intervals hold inside); inhibit, the inhibit rules whose "
    "target conditions the labels meet, each with whether an alert of this cluster in the store would inhibit it now (source_alerts, each with its state: a silenced or inhibited alert inhibits too; equal_labels_not_given names the rule's equal labels you did not give: they are compared as absent, as Alertmanager does for an alert without them, so if the alert carries one, give its value); silences, the running "
    "silences that cover the labels (both lists hold at most 4, what mutes these labels now; an inhibit rule among them names at most 2 source_alerts, source_alerts_left_out the rest; the other rules are in inhibit_other, and the pending silences and those that cover only if a label not given holds, "
    "depends_on_labels_not_given, in silences_other, with further muting ones after the first 4; inhibit_total and silences_total count all); and store, "
    "what the store itself decided for the alerts with these labels: it lists at most 5, the firing ones first, while store_total and store_states "
    "count all of them, so never say all are silenced or inhibited from the list alone; silences_blocking is how many silences mute these labels now. A route that names no receiver says receiver_inherited and, in receiver_from, the route it takes it from. "
    "ended_silences (with silences=true: recently_ended) are silences that ended, which block nothing now: total counts those of the last 120 hours and at most the latest 5 are listed, so an earlier one is not shown. The store's decision is the answer, but its state of an alert says nothing of time intervals (read time_hold for those); the rest is a reading of the "
    "configuration, and notes say where they differ. config_hash (of the text the store gives back, not of a ConfigMap or Secret) and read_at tell which configuration and when (it is kept 30 seconds). "
    "With the Prometheus operator the configuration may differ from what the user wrote (it adds a namespace condition to the routes "
    "and inhibit rules of an AlertmanagerConfig). "
    "Use it for \"where does this alert go\", \"why was it inhibited or silenced\" and \"why did it not reach Slack\"."
)
ALERT_ROUTING_PARAMS = {
    "routing": {"type": "boolean", "description": "true: read the alert store's routing (route tree, receivers by name and kind) and, with alertname and alert_labels, where such an alert goes; state and silences do not apply"},
}


def alert_routing_on() -> bool:
    """AI_ALERT_ROUTING (chart ai.alertRouting, on by default; in the ConfigMap every service reads), read with the one
    switch rule (app/services/switch.py)."""
    return switch.env_on(ALERT_ROUTING)


def alert_routing_offered(tools) -> bool:
    """Whether alerts_list is among tools with the `routing` argument (what offer_alert_routing gives it)."""
    for t in tools or []:
        fn = (t or {}).get("function") or {}
        if fn.get("name") == "alerts_list" and "routing" in ((fn.get("parameters") or {}).get("properties") or {}):
            return True
    return False


def offer_alert_routing(tools: List[Dict]) -> List[Dict]:
    """tools as the model is offered them: with AI_ALERT_ROUTING on, alerts_list takes routing and says what it answers;
    off, the tools as they are."""
    if not alert_routing_on():
        return tools
    out = []
    for t in tools:
        fn = (t or {}).get("function") or {}
        if fn.get("name") != "alerts_list":
            out.append(t)
            continue
        parameters = dict(fn.get("parameters") or {})
        parameters["properties"] = {**(parameters.get("properties") or {}), **ALERT_ROUTING_PARAMS}
        out.append({**t, "function": {**fn, "description": fn["description"] + ALERT_ROUTING_DESCRIPTION, "parameters": parameters}})
    return out


def without_params(tool: Dict, params: tuple, words: str) -> Dict:
    """tool without these parameters and the words of its description about them."""
    fn = dict(tool.get("function") or {})
    parameters = dict(fn.get("parameters") or {})
    parameters["properties"] = {k: v for k, v in (parameters.get("properties") or {}).items() if k not in params}
    fn["parameters"] = parameters
    if words and isinstance(fn.get("description"), str):
        fn["description"] = fn["description"].replace(words, "")
    return {**tool, "function": fn}


def call_graph_on() -> bool:
    """CALL_GRAPH_ENABLED (chart features.callGraph.enabled, default off; in the ConfigMap every service reads), read with
    the one switch rule (app/services/switch.py)."""
    return switch.env_on("CALL_GRAPH_ENABLED")


def node_neighbors_on() -> bool:
    """NODE_NEIGHBORS_ENABLED (chart features.nodeNeighbors.enabled, default off; in the ConfigMap every service reads), read
    with the one switch rule (app/services/switch.py)."""
    return switch.env_on("NODE_NEIGHBORS_ENABLED")


def offer_node_neighbors(tools: List[Dict]) -> List[Dict]:
    """tools for a list that names no cluster (the MCP server's read tools): with NODE_NEIGHBORS_ENABLED off, get_node_metrics
    without its node parameters and their words, as features.PARAM_GATES gives a cluster without nodeNeighbors."""
    if node_neighbors_on():
        return tools
    return [without_params(t, NODE_PARAMS, NODE_DESCRIPTION) if ((t or {}).get("function") or {}).get("name") == "get_node_metrics" else t
            for t in tools]


def client_latency_on() -> bool:
    """CALL_GRAPH_CLIENT_LATENCY (chart features.callGraph.clientLatency, default off; in the ConfigMap every service reads),
    read with the one switch rule (app/services/switch.py)."""
    return switch.env_on("CALL_GRAPH_CLIENT_LATENCY")


def offer_client_latency(tools: List[Dict]) -> List[Dict]:
    """tools as the gates leave them: with CALL_GRAPH_CLIENT_LATENCY on, resource_graph's words about its calls go on to the
    callers' p90, where the calls are offered; off, the same list."""
    if not client_latency_on():
        return tools
    out = []
    for t in tools:
        fn = (t or {}).get("function") or {}
        if fn.get("name") == "resource_graph" and CALLS_DESCRIPTION in fn.get("description", ""):
            t = {**t, "function": {**fn, "description": fn["description"].replace(CALLS_DESCRIPTION, CALLS_DESCRIPTION + CALLS_CLIENT_DESCRIPTION)}}
        out.append(t)
    return out


# traces_get's words after which AI_EDGE_GAP says what its edges are.
TRACES_EDGES_ANCHOR = "spent its time."


def offer_edge_gap(tools: List[Dict]) -> List[Dict]:
    """tools as the gates leave them: with AI_EDGE_GAP (chart ai.edgeGap, off by default) on, resource_graph's words about its
    calls go on to edge_gaps where the calls are offered, its client-side words leave the two ends to them, and traces_get
    says what its edges are; off, the same list."""
    if not edge_gap.on():
        return tools
    out = []
    for t in tools:
        fn = (t or {}).get("function") or {}
        words = fn.get("description", "")
        if fn.get("name") == "resource_graph" and CALLS_DESCRIPTION in words:
            words = words.replace(CALLS_DESCRIPTION, CALLS_DESCRIPTION + edge_gap.EDGE_CALLS_DESCRIPTION)
            words = words.replace(edge_gap.CLIENT_CANDIDATES, edge_gap.CLIENT_WITH_GAPS)
            t = {**t, "function": {**fn, "description": words}}
        elif fn.get("name") == "traces_get" and TRACES_EDGES_ANCHOR in words:
            t = {**t, "function": {**fn, "description": words.replace(TRACES_EDGES_ANCHOR, TRACES_EDGES_ANCHOR + edge_gap.EDGE_TRACES_DESCRIPTION, 1)}}
        out.append(t)
    return out


def offer_call_graph(tools: List[Dict]) -> List[Dict]:
    """tools for a list that names no cluster (the MCP server's read tools): with CALL_GRAPH_ENABLED off, resource_graph
    without its call parameters and their words, as features.PARAM_GATES gives a cluster without callGraph."""
    if call_graph_on():
        return tools
    return [without_params(t, CALLS_PARAMS, CALLS_DESCRIPTION) if ((t or {}).get("function") or {}).get("name") == "resource_graph" else t
            for t in tools]
