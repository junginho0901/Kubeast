# AI Chat session 의 tool dispatch — _execute_function_with_context 추출.
#
# ai_service.py 의 마지막 함수였던 거대한 if-elif chain (~414줄). 분할 패턴은
# prompts.py / tools.py / language.py 와 동일: instance method 본문을 모듈
# 함수로 옮기고, AIService 의 메서드는 wrapper 1줄로 위임. self 의존성
# (k8s_service, user_role, _call_tool_server, _is_tool_allowed, _find_pods,
# _find_services, _locate_resource_for_yaml, _pick_log_container,
# _resolve_single, _coerce_limit) 는 service 인자를 통해 접근.
# 모델·MCP 도구 목록(tools.py)에 없는 옛 이름(get_pods·find_pods 등)의 분기와 옛 _execute_function 은
# 부르는 곳이 없어 10-30 지움.
#
# Mixin / 상속 안 쓴 이유: §0 핵심 원칙 "행동 변화 0, 새 추상화 도입 금지".
# 모듈 함수 패턴이 Phase 0~2 의 모든 분할과 일관 (frontend hook / Go routes /
# api.ts 도메인 / prompts / tools / language 다 함수·상수 추출).
#
# 변경 시 주의: AI Chat session_chat_stream 의 tool 호출 dispatch 가 모두 이
# 함수를 거친다. if-elif chain 의 function_name 은 tools.py 의 K8S_READONLY_TOOLS
# / K8S_WRITE_TOOLS 의 name 과 매칭되어야 한다 (mismatch = silent failure).

import hashlib
import json
from typing import TYPE_CHECKING, Any, Dict, Optional

from app.services.ai import console_links, limits, permissions, resolvers, trace_first, trace_insights
from app.services.ai.tools import CALLS_PARAMS, CONFIG_CHANGES_PARAM, NODE_PARAMS, alert_routing_on, anomaly_rank_on, brief_around, brief_more_on, call_graph_on, changes_view_on, log_read_whole_on, quiet_changes_on, node_neighbors_on
from app.services.ai.debug_dump import log, logged_error, public_error, safe_error

if TYPE_CHECKING:
    from app.services.ai_service import AIService, ToolContext


def _whole_number(value: Any, strip: str = "") -> Optional[int]:
    """A whole number the model gave as a number or as text (after the letters `strip` in front of it), else None."""
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float) and value.is_integer():
        return int(value)
    if isinstance(value, str):
        text = value.strip().lstrip(strip).strip()
        if text.isdigit():
            return int(text)
    return None

def _flag(value) -> bool:
    """A boolean tool argument as the model may send it (True, "true", 1)."""
    if isinstance(value, str):
        return value.strip().lower() == "true"
    return bool(value)


def _wants_calls(value) -> bool:
    """resource_graph's include as the model may send it: ["calls"] or "calls"; anything else is dropped."""
    items = value if isinstance(value, list) else [value]
    return any(isinstance(v, str) and v.strip().lower() == "calls" for v in items)


# Feature tools (tool-server → k8s-service): the string, boolean and integer
# arguments each one declares. Anything else the model sends is dropped.
# Integer arguments that may be zero or negative (a system boot index: 0 current, -1 previous).
SIGNED_INT_ARGS = {"boot"}
# String arguments a model may send as a number (a port: 8080 or http).
NUMERIC_STRING_ARGS = {"port"}

FEATURE_TOOL_ARGS = {
    # symptom_start is offered with AI_FAULT_ONSET only (tools.offer_fault_onset); tool-server reads it only with the switch
    "issues": ({"namespace", "severity", "symptom_start"}, set(), {"window_minutes"}),
    "metrics_query": ({"promql", "since", "since_time", "until_time"}, {"range"}, {"step"}),
    "metrics_names": ({"pattern", "namespace"}, set(), {"limit"}),
    "metrics_labels": ({"selector", "label", "since"}, set(), {"limit"}),
    "metrics_rules": ({"rule", "rule_type"}, {"active_only"}, set()),
    "metrics_targets": ({"health", "job"}, set(), set()),
    "logsearch": ({"namespace", "text", "pod", "container", "workload_kind", "workload_name", "since"}, {"regex"}, {"limit"}),
    "logs_query": ({"logql", "namespace", "since", "since_time", "until_time"}, set(), {"step", "limit"}),
    "logs_labels": ({"label", "namespace", "since"}, set(), set()),
    "logs_patterns": ({"selector", "namespace", "since", "since_time", "until_time"}, set(), set()),
    # source is offered to a cluster with two or more trace stores only (features.offer_trace_sources)
    # group, slow_trace_id and base_trace_id are offered with AI_TRACE_INSIGHTS only (trace_insights.offer_insights) and dropped without it
    "traces_search": ({"traceql", "namespace", "since", "since_time", "until_time", "group", "source"}, set(), {"limit"}),
    "traces_get": ({"trace_id", "namespace", "source"}, set(), set()),
    "traces_tags": ({"scope", "tag", "namespace", "since", "source"}, set(), set()),
    "traces_metrics": ({"traceql", "namespace", "since", "since_time", "until_time", "source"}, set(), {"step"}),
    "traces_compare": ({"traceql", "namespace", "since", "since_time", "until_time", "slow_trace_id", "base_trace_id", "source"}, set(), {"limit"}),
    "alerts_list": ({"state", "alertname"}, {"silences", "routing"}, set()),
    "clusters_list": (set(), set(), set()),
    "alert_investigate": ({"alert_id", "alertname", "namespace"}, {"status_only"}, set()),
    "alerts_inbox": ({"alert_id", "status", "alert_severity", "search"}, {"mine", "open_only", "with_report"}, {"limit", "offset"}),
    "pod_rbac": ({"namespace", "pod_name"}, {"include_authenticated"}, set()),
    "logfiles": ({"namespace", "pod_name", "container", "path"}, set(), {"lines"}),
    "storage_summary": ({"namespace"}, set(), set()),
    "network_policy_effective": ({"namespace", "pod", "workload_kind", "workload_name"}, set(), set()),
    "limit_range_violations": ({"namespace", "name"}, set(), set()),
    "hygiene": ({"severity", "check"}, set(), set()),
    "gitops_status": ({"tool", "namespace", "name", "project", "destination_namespace"}, {"only_problems"}, {"limit"}),
    "audit_search": ({"audit_action", "service", "actor_email", "target_id", "namespace", "result", "since_time", "until_time"}, {"all_clusters"}, {"limit", "offset"}),
    "nodes_stats_summary": ({"node", "rank_by"}, set(), {"top"}),
    "nodes_log": ({"node", "source", "pattern", "since_time", "until_time"}, set(), {"tail_lines", "boot"}),
    "access_review": ({"review_section", "review_id", "search", "since_time"}, set(), {"limit", "offset"}),
    "ai_usage": ({"usage_group", "since_time", "until_time"}, set(), {"limit", "offset"}),
    "access_requests": ({"status", "search"}, set(), {"limit", "offset"}),
    "audit_integrity": (set(), set(), set()),
    "hygiene_history": ({"review_id", "severity", "check"}, set(), {"limit", "offset"}),
    "investigations": ({"investigation_id", "status", "cluster_id"}, set(), {"limit", "offset"}),
    "ai_models": (set(), {"enabled_only"}, set()),
    "session_recordings": ({"recording_id", "actor_email", "recording_kind", "cluster_id"}, set(), {"limit", "offset"}),
    "policy_reports": ({"view", "namespace", "policy", "policy_source", "kind", "results", "severities", "search", "sort", "dir"}, set(), {"limit", "offset"}),
    "helm_read": ({"what", "namespace", "release", "status", "section"}, set(), {"revision", "from", "to"}),
    "cost": ({"window", "aggregate", "namespace"}, set(), set()),
    "optimization": ({"namespace"}, set(), {"window_hours"}),
    "can_i": ({"verb", "resource", "group", "namespace", "name"}, set(), set()),
    "network_policy_check": ({"src", "dst", "port", "protocol"}, set(), set()),
    "network_flows": ({"namespace", "pod", "workload_kind", "workload_name", "verdict", "since"}, set(), {"limit"}),
    "network_drops": ({"namespace", "pod", "workload_kind", "workload_name", "since"}, set(), set()),
    "network_top_flows": ({"namespace", "pod", "workload_kind", "workload_name", "metric", "destination", "since"}, set(), set()),
    "resource_graph": ({"namespace", "group_by", "since", "since_time", "until_time"}, set(), set()),
    "applications": ({"application", "namespace"}, set(), set()),
    "timeline": ({"view", "namespace", "since_time", "until_time", "event_type", "kind", "name", "near_time"}, set(), {"limit"}),
    "anomaly_rank": ({"namespace", "since_time", "until_time", "workload_kind", "workload_name", "symptom_start"}, set(), set()),
    "gpu": (set(), set(), set()),
    # Query tools (kubectl + jq / columns / count, filtered in tool-server).
    "k8s_jq_query": ({"resource_type", "jq", "namespace", "label_selector", "field_selector"}, set(), {"limit"}),
    "k8s_tabular_query": ({"resource_type", "columns", "namespace", "label_selector", "field_selector", "sort_by"}, set(), {"limit"}),
    "k8s_count": ({"resource_type", "group_by", "namespace", "label_selector", "field_selector"}, set(), set()),
}


# A refusal is a few sentences, so a long answer costs no parsing here.
_REFUSAL_MAX_CHARS = 8192


def _is_refusal(result) -> bool:
    from app.services.ai.streaming import tool_outcome

    return isinstance(result, str) and len(result) <= _REFUSAL_MAX_CHARS and tool_outcome(result)[0] != "success"


def _grant_print(token) -> Optional[str]:
    """What the token grants in every cluster (clusters_list reads them all), the same for any order of its lists; None
    when it cannot be read."""
    try:
        held = [token.role, sorted(token.permissions), sorted(token.roles.items()),
                sorted((cid, sorted(perms)) for cid, perms in token.matrix.items()),
                sorted((cid, sorted(names)) for cid, names in token.namespaces.items())]
        return hashlib.sha256(json.dumps(held).encode()).hexdigest()[:16]
    except (AttributeError, TypeError):
        return None


def _writes(tool_context) -> int:
    return getattr(tool_context, "writes", 0)


def _forget(tool_context) -> None:
    tool_context.writes = _writes(tool_context) + 1
    tool_context.cache.clear()


def _wrote(tool_context) -> None:
    """A write ran, or failed part of the way: what this turn and the others of its conversation keep may be old."""
    _forget(tool_context)
    if (session_id := getattr(tool_context, "session_id", None)) is not None:
        wrote_in(session_id, but=tool_context)


def wrote_in(session_id: str, but=None) -> None:
    """A write approved from its card, which does not come through here: what this pod keeps of its conversation."""
    from app.services.ai_service import ToolContext

    for tool_context in list(ToolContext.live):
        if tool_context.session_id == session_id and tool_context is not but:
            _forget(tool_context)


def approved_write(messages) -> int:
    """The id of the newest message an approved write left in the conversation as it ended, 0 without one. The ids are the
    database's, the messages' times the pods'."""
    ended = [m.id for m in messages if isinstance(calls := getattr(m, "tool_calls", None), list)
             and any(isinstance(c, dict) and c.get("approval_status") in ("executed", "failed") for c in calls)]
    return max(ended, default=0)


def heard_of_writes(tool_context, messages) -> None:
    """A turn reads its conversation anyway, so it knows of an approved write another pod ran: what the turns running
    beside it in this pod read before that write is not given to them again."""
    from app.services.ai_service import ToolContext

    newest = approved_write(messages)
    for beside in list(ToolContext.live):
        if beside is not tool_context and beside.session_id == tool_context.session_id and beside.after < newest:
            beside.after = newest
            _forget(beside)
    tool_context.after = max(tool_context.after, newest)


async def execute_function_with_context(
    service: "AIService",
    function_name: str,
    function_args: Dict,
    tool_context: "ToolContext",
) -> str:
    """Function 실행 (Tool Context 포함). ai_service.py 의
    _execute_function_with_context 본문 그대로 — `self.*` → `service.*` 치환만."""
    """Function 실행 (Tool Context 포함)"""

    try:
        log.debug("[DEBUG] Executing %s with context, state keys: %s", function_name, list(tool_context.state.keys()))
        if not service._is_tool_allowed(function_name):
            return json.dumps(
                {"error": f"forbidden: '{function_name}' is not available to the {service.user_role} role."},
                ensure_ascii=False,
            )
        
        # 캐시 확인
        # A session can be called for another cluster: an answer serves only the cluster it came from.
        cluster = permissions.effective_cluster(service)
        cache_key = f"{cluster}|{function_name}_{json.dumps(function_args, sort_keys=True)}"
        # ai.causeMode: issues in a request that looks for a cause is told how much of it the model reads, and answers in
        # the cause mode's shape within it (tool-server issues_shape.go) — an answer made for another length is not given.
        result_chars = limits.tool_result_chars(service) if function_name == "issues" and limits.in_cause_call(service) else None
        if result_chars is not None:
            cache_key = f"{cache_key}|result_chars={result_chars}"
        # ai.causeMode: the incident brief reads the changes view with what a model's call of the same words does not get
        # (the view with ai.timelineChanges off, the further sources with ai.timelineChangesMore off), so its answer is
        # kept apart from the model's calls.
        if function_name == "timeline" and function_args.get("view") == "changes" and brief_more_on():
            cache_key = f"{cache_key}|brief"
        # likewise its graph, whose cut keeps the lines of the objects the brief is for
        if function_name == "resource_graph" and (around := brief_around()):
            cache_key = f"{cache_key}|around={json.dumps(around)}"
        # An answer is given again only under the grant it was read with.
        if (token := getattr(service, "token", None)) is not None:
            cache_key = f"{cache_key}|grant={_grant_print(token)}"
        # Named by the newest approved write too, so what a turn that does not know of it keeps or saves is not given after it.
        if after := getattr(tool_context, "after", 0):
            cache_key = f"{after}|{cache_key}"
        # A grant can shrink while an answer is cached: outside it the call goes on to where the refusal is made.
        in_grant = permissions.namespace_scope_error(getattr(service, "token", None), cluster, function_name, function_args) is None
        from app.services.ai import module_ai_tools

        # An answer is given again only under the same grant. A module's tool is read each time: whether this person may
        # see the object it names (a dashboard's visibility) is in no permission list.
        grant = _grant_print(getattr(service, "token", None))
        keeps = grant is not None and module_ai_tools.get(function_name) is None
        cache_key = f"{cache_key}|grant={grant}"
        if keeps and in_grant and cache_key in tool_context.cache:
            log.debug("[DEBUG] Cache hit for %s", cache_key)
            # The answer keeps the identity it was read as, so the screens know which cluster it is of. No cluster
            # request was made now: that list stays empty.
            service.answered_from_cache = True  # the call's audit row says so
            if f"{cache_key}|access" in tool_context.cache:
                service.tool_server.last_access = tool_context.cache[f"{cache_key}|access"]
            return tool_context.cache[cache_key]

        from app.services.tool_whitelists import is_write_tool

        if is_write_tool(function_name):
            try:
                return await service._call_tool_server(function_name, function_args)
            finally:
                _wrote(tool_context)
        began = _writes(tool_context)

        # 함수 실행
        if module_ai_tools.get(function_name) is not None:
            # A turned-on module's read: its route through the gateway (AIService._call_tool_server sends it there).
            result = await service._call_tool_server(function_name, function_args)

        elif function_name == "get_cluster_overview":
            result = await service._call_tool_server(function_name, function_args)

        elif function_name == "k8s_get_resources":
            resource_type = function_args.get("resource_type", "")
            resource_name = function_args.get("resource_name")
            namespace = function_args.get("namespace")
            all_namespaces_raw = function_args.get("all_namespaces", False)
            output = function_args.get("output", "wide")

            if isinstance(all_namespaces_raw, str):
                all_namespaces = all_namespaces_raw.strip().lower() == "true"
            else:
                all_namespaces = bool(all_namespaces_raw)
            if not isinstance(namespace, str) or not namespace.strip():
                all_namespaces = True
            if isinstance(output, str) and output.strip().lower() == "yaml":
                output = "json"

            tool_args = {
                "resource_type": resource_type,
                "resource_name": resource_name,
                "namespace": namespace if isinstance(namespace, str) else None,
                "all_namespaces": all_namespaces,
                "output": output if isinstance(output, str) else "wide",
            }
            if function_args.get("offset") is not None:
                tool_args["offset"] = resolvers._coerce_limit(service, function_args.get("offset"), default=0, max_value=1_000_000)
            result = await service._call_tool_server(function_name, tool_args)

        elif function_name == "k8s_get_resource_yaml":
            namespace = function_args.get("namespace")
            resource_type = function_args.get("resource_type", "")
            resource_name = function_args.get("resource_name", "")

            # Support "pods/foo" style resource_name if resource_type is missing.
            if isinstance(resource_name, str) and "/" in resource_name:
                prefix, name = resource_name.split("/", 1)
                if prefix and name and not (isinstance(resource_type, str) and resource_type.strip()):
                    resource_type = prefix
                    resource_name = name

            resource_type = str(resource_type or "").strip()
            resource_name = str(resource_name or "").strip()
            ns = namespace if isinstance(namespace, str) and namespace.strip() else None

            if not resource_name:
                raise Exception("resource_name is required for k8s_get_resource_yaml")

            resolved = None
            if not resource_type or ns is None:
                resolved = await resolvers._locate_resource_for_yaml(service, 
                    resource_name=resource_name,
                    namespace=ns,
                    preferred_type=resource_type or None,
                )
                resource_type = str(resolved.get("resource_type") or resource_type)
                resource_name = str(resolved.get("resource_name") or resource_name)
                ns = resolved.get("namespace") or ns

            try:
                result = await service._call_tool_server(
                    function_name,
                    {
                        "resource_type": resource_type,
                        "resource_name": resource_name,
                        "namespace": ns,
                    },
                )
            except Exception:
                if resolved is None:
                    resolved = await resolvers._locate_resource_for_yaml(service, 
                        resource_name=resource_name,
                        namespace=ns,
                        preferred_type=resource_type or None,
                    )
                    resource_type = str(resolved.get("resource_type") or resource_type)
                    resource_name = str(resolved.get("resource_name") or resource_name)
                    ns = resolved.get("namespace") or ns
                    result = await service._call_tool_server(
                        function_name,
                        {
                            "resource_type": resource_type,
                            "resource_name": resource_name,
                            "namespace": ns,
                        },
                    )
                else:
                    raise

        elif function_name == "k8s_describe_resource":
            namespace = function_args.get("namespace")
            result = await service._call_tool_server(
                function_name,
                {
                    "resource_type": function_args.get("resource_type", ""),
                    "resource_name": function_args.get("resource_name", ""),
                    "namespace": namespace if isinstance(namespace, str) else None,
                },
            )

        elif function_name == "k8s_get_pod_logs":
            namespace = function_args.get("namespace")
            pod_name = function_args.get("pod_name", "")
            if isinstance(pod_name, str) and "/" in pod_name:
                pod_name = pod_name.split("/")[-1]
            tail_lines = resolvers._coerce_limit(service, function_args.get("tail_lines", 50), default=50, max_value=2000)
            requested_container = function_args.get("container")
            every_container = _flag(function_args.get("all_containers"))

            if not isinstance(namespace, str) or not namespace.strip():
                matches = await resolvers._find_pods(service, str(pod_name), namespace=None, limit=20)
                if matches:
                    chosen = await resolvers._resolve_single(service, "pods", str(pod_name), matches)
                    namespace = str(chosen.get("namespace", ""))
                    pod_name = str(chosen.get("name", pod_name))
                else:
                    # Nothing matched here: tool-server answers not_found with
                    # the similar names across the namespaces the user may see.
                    namespace = ""

            chosen_container, all_containers = None, None
            if namespace and not every_container:
                chosen_container, all_containers = await resolvers._pick_log_container(service,
                    namespace,
                    pod_name,
                    explicit_container=requested_container,
                )

            if chosen_container is None and all_containers:
                result = json.dumps(
                    {
                        "status": "container_required",
                        "pod": pod_name,
                        "namespace": namespace,
                        "containers": all_containers,
                        "hint": "The pod has several containers. Call again with container=<one of containers>, or all_containers=true.",
                    },
                    ensure_ascii=False,
                )
            elif log_read_whole_on():
                # tool-server reads the whole log (AI_LOG_READ_WHOLE): it is told how much the model reads of a result, and
                # tail_lines only when the model gave it
                tool_args = {"namespace": namespace or None, "pod_name": pod_name, "container": chosen_container}
                for key in ("tail_lines", "head_lines"):
                    if function_args.get(key) is not None:
                        tool_args[key] = resolvers._coerce_limit(service, function_args.get(key), default=50, max_value=2000)
                # the lines around one line number (pod_log_answer.go): L123 or 123, sent only as a whole number from 1,
                # with around from 0 (the line alone) to 100 when it is one
                if (line := _whole_number(function_args.get("around_line"), strip="Ll")) is not None and line >= 1:
                    tool_args["around_line"] = min(line, 1_000_000)
                    if (around := _whole_number(function_args.get("around"))) is not None and around >= 0:
                        tool_args["around"] = min(around, 100)
                for key in ("previous", "all_containers", "summary"):
                    if _flag(function_args.get(key)):
                        tool_args[key] = True
                for key in ("since", "grep", "since_time", "until_time"):
                    value = function_args.get(key)
                    if isinstance(value, str) and value.strip():
                        tool_args[key] = value.strip()
                tool_args["result_chars"] = limits.tool_result_chars(service)
                result = await service._call_tool_server(function_name, tool_args)
                tool_context.state["last_log_pod"] = pod_name
            else:
                tool_args = {
                    "namespace": namespace or None,
                    "pod_name": pod_name,
                    "tail_lines": tail_lines,
                    "container": chosen_container,
                }
                for key in ("previous", "all_containers"):
                    if _flag(function_args.get(key)):
                        tool_args[key] = True
                for key in ("since", "grep"):
                    value = function_args.get(key)
                    if isinstance(value, str) and value.strip():
                        tool_args[key] = value.strip()
                result = await service._call_tool_server(function_name, tool_args)
                tool_context.state["last_log_pod"] = pod_name

        elif function_name == "k8s_get_events":
            namespace = function_args.get("namespace")
            ns = namespace if isinstance(namespace, str) and namespace.strip() else None
            tool_args = {"namespace": ns}
            if _flag(function_args.get("all_namespaces")):
                tool_args["all_namespaces"] = True
            for key in ("kind", "name", "field_selector"):
                value = function_args.get(key)
                if isinstance(value, str) and value.strip():
                    tool_args[key] = value.strip()
            limit = function_args.get("limit")
            if isinstance(limit, int) and not isinstance(limit, bool) and limit > 0:
                tool_args["limit"] = limit
            result = await service._call_tool_server(function_name, tool_args)

        elif function_name == "k8s_find_resource":
            tool_args = {"query": str(function_args.get("query", "")).strip()}
            kinds = function_args.get("kinds")
            if isinstance(kinds, list) and kinds:
                tool_args["kinds"] = [str(k).strip() for k in kinds if str(k).strip()]
            elif isinstance(kinds, str) and kinds.strip():
                tool_args["kinds"] = kinds.strip()
            namespace = function_args.get("namespace")
            if isinstance(namespace, str) and namespace.strip():
                tool_args["namespace"] = namespace.strip()
            if function_args.get("limit") is not None:
                tool_args["limit"] = resolvers._coerce_limit(service, function_args.get("limit"), default=20, max_value=50)
            result = await service._call_tool_server(function_name, tool_args)

        elif function_name == "k8s_explain":
            tool_args = {"resource": str(function_args.get("resource", "")).strip()}
            api_version = function_args.get("api_version")
            if isinstance(api_version, str) and api_version.strip():
                tool_args["api_version"] = api_version.strip()
            if _flag(function_args.get("recursive")):
                tool_args["recursive"] = True
            result = await service._call_tool_server(function_name, tool_args)

        elif function_name == "k8s_diff":
            # A write preview: the manifest travels like apply's, nothing is applied.
            tool_args = {}
            for key in ("yaml_content", "manifest", "namespace"):
                value = function_args.get(key)
                if isinstance(value, str) and value.strip():
                    tool_args[key] = value.strip() if key == "namespace" else value
            if isinstance(function_args.get("resource_manifest"), (dict, str)):
                tool_args["resource_manifest"] = function_args["resource_manifest"]
            result = await service._call_tool_server(function_name, tool_args)

        elif function_name in FEATURE_TOOL_ARGS and not (function_name == "anomaly_rank" and not anomaly_rank_on()):
            # Feature tools: tool-server calls k8s-service as the user; only the
            # declared arguments travel, booleans and integers normalised.
            spec = FEATURE_TOOL_ARGS[function_name]
            tool_args = {}
            for key in spec[0]:
                value = function_args.get(key)
                if isinstance(value, str) and value.strip():
                    tool_args[key] = value.strip()
                elif key in NUMERIC_STRING_ARGS and isinstance(value, (int, float)) and not isinstance(value, bool):
                    tool_args[key] = str(int(value))
            for key in spec[1]:
                if _flag(function_args.get(key)):
                    tool_args[key] = True
            for key in spec[2]:
                if function_args.get(key) is None:
                    continue
                if key in SIGNED_INT_ARGS:
                    try:
                        tool_args[key] = int(function_args.get(key))  # type: ignore[arg-type]
                    except (TypeError, ValueError):
                        pass
                    continue
                tool_args[key] = resolvers._coerce_limit(service, function_args.get(key), default=0, max_value=1_000_000)
            if function_name == "metrics_query" and _flag(function_args.get("chart")):
                tool_args["range"] = True  # a graph needs points; chart/title/unit stay here (app/services/ai/charts.py)
            if function_name == "resource_graph" and _wants_calls(function_args.get("include")):
                tool_args["include"] = ["calls"]
            if function_name == "timeline" and not changes_view_on(getattr(tool_context, "session_id", None)):
                tool_args.pop("view", None)  # the changes view is reachable only with its switch (or step 0's)
            if function_name == "timeline" and tool_args.get("view") == "changes" and tool_args.get("namespace") and brief_more_on():
                tool_args["more"] = True  # the brief's read of a named namespace asks for the further sources
            if function_name == "timeline" and not (quiet_changes_on() and tool_args.get("view") == "changes"):
                tool_args.pop(CONFIG_CHANGES_PARAM, None)  # near_time reaches tool-server only with its switch, beside the view
            if function_name in ("traces_search", "traces_compare") and tool_args.get("traceql") and trace_first.on():
                tool_args["traceql"] = trace_first.tidy(tool_args["traceql"])  # ai.causeTraceFirst: common slips put right
            if function_name in trace_insights.INSIGHT_ARGS and not trace_insights.on():
                for key in trace_insights.INSIGHT_ARGS[function_name]:
                    tool_args.pop(key, None)  # offered and read with AI_TRACE_INSIGHTS only
            if function_name == "resource_graph" and not call_graph_on():
                for key in CALLS_PARAMS:  # the calls arguments reach tool-server only with the switch, as before them
                    tool_args.pop(key, None)
            if function_name == "resource_graph" and (around := brief_around()):
                tool_args["around"] = around  # the brief's read only: not declared to the model
            if function_name == "alerts_list" and not alert_routing_on():
                tool_args.pop("routing", None)  # the routing read reaches tool-server only with its switch
            labels = function_args.get("alert_labels")
            if function_name in ("alerts_list", "alert_investigate") and isinstance(labels, dict):
                tool_args["alert_labels"] = {str(k): str(v) for k, v in list(labels.items())[:10] if isinstance(v, (str, int, float))}
            if result_chars is not None:
                tool_args["result_chars"] = result_chars
            result = await service._call_tool_server(function_name, tool_args)

        elif function_name == "k8s_get_available_api_resources":
            result = await service._call_tool_server(function_name, {})

        elif function_name == "k8s_get_cluster_configuration":
            result = await service._call_tool_server(function_name, {})

        elif function_name == "k8s_check_service_connectivity":
            namespace = function_args.get("namespace")
            service_name = function_args.get("service_name") or function_args.get("name") or function_args.get("service")
            port = function_args.get("port")

            if not service_name:
                raise Exception("service_name is required")

            if not isinstance(namespace, str) or not namespace.strip():
                matches = await resolvers._find_services(service, str(service_name), namespace=None, limit=20)
                chosen = await resolvers._resolve_single(service, "services", str(service_name), matches)
                namespace = str(chosen.get("namespace", ""))
                service_name = str(chosen.get("name", service_name))

            result = await service._call_tool_server(
                function_name,
                {
                    "namespace": str(namespace),
                    "service_name": str(service_name),
                    "port": str(port) if port is not None else None,
                },
            )

        elif function_name == "get_pod_metrics":
            namespace = function_args.get("namespace")
            result = await service._call_tool_server(
                function_name,
                {"namespace": namespace} if namespace else {},
            )
        
        elif function_name == "get_node_metrics":
            tool_args = {}
            if node_neighbors_on():  # the node arguments reach tool-server only with the switch, as before them
                for key in NODE_PARAMS:
                    value = function_args.get(key)
                    if isinstance(value, str) and value.strip():
                        tool_args[key] = value.strip()
            result = await service._call_tool_server(function_name, tool_args)
        
        else:
            return json.dumps({"error": f"Unknown function: {function_name}"})
        
        # 캐시에 저장 (5분 TTL). A refusal is not kept: the grant or the state behind it may change before it would expire.
        if not _is_refusal(result):
            # AI_TOOL_RESULT_DETAILS: the console screens of what the call and its result name (off: the result as it came)
            result = console_links.add(function_name, function_args, result, cluster)
            # A write that ran meanwhile (Claude Code may call tools at once): this read may hold what was there before it.
            if keeps and _writes(tool_context) == began:
                tool_context.cache[cache_key] = result
                for client in (getattr(service, "tool_server", None), getattr(service, "k8s_service", None)):
                    if isinstance(getattr(client, "last_access", None), dict):
                        tool_context.cache[f"{cache_key}|access"] = client.last_access
                        break

        log.debug("[DEBUG] Function result cached: %s", cache_key)
        return result
    
    except Exception as e:
        error_msg = f"Error in {function_name}: {public_error(e)}"
        log.warning("Error in %s: %s", function_name, logged_error(e))
        return json.dumps({"error": error_msg}, ensure_ascii=False)
