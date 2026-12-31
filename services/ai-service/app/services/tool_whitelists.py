"""Tool whitelist definitions for restricted AI contexts.

플로팅 AI 위젯처럼 쓰기 작업이 허용되지 않는 컨텍스트에서 AIService 의
전체 tool 목록 중 조회 전용만 통과시키기 위한 allowlist 와 filter 헬퍼.

allowlist 방식 — 신규 tool 이 추가돼도 명시적으로 여기 넣기 전까지는
자동 차단되어 의도치 않은 write 노출을 방지한다.
"""
from typing import Any, Dict, List


# The same names are the Read role's ai.tool.* permissions
# (auth-service repository.ReadAIToolPermissions) — tests/test_read_tool_lists.py holds the two lists the same.
# The Admin-only read tool (hygiene, tools.ADMIN_READ_TOOLS) and the write preview
# (k8s_diff, tools.WRITE_PREVIEW_TOOLS — needs the write's RBAC) are deliberately not here.
READONLY_TOOL_NAMES: frozenset[str] = frozenset(
    {
        "get_cluster_overview",
        "get_pod_metrics",
        "get_node_metrics",
        "k8s_get_resources",
        "k8s_get_resource_yaml",
        "k8s_get_pod_logs",
        "k8s_get_events",
        "k8s_get_available_api_resources",
        "k8s_get_cluster_configuration",
        "k8s_check_service_connectivity",
        "k8s_describe_resource",
        "k8s_find_resource",
        "k8s_explain",
        # Feature tools: Kubeast's own APIs through tool-server (app/services/ai/features.py gates them by cluster).
        "issues",
        "metrics_query",
        "metrics_names",
        "metrics_labels",
        "metrics_rules",
        "metrics_targets",
        "logsearch",
        "logs_query",
        "logs_labels",
        "logs_patterns",
        "traces_search",
        "traces_get",
        "traces_tags",
        "traces_metrics",
        "traces_compare",
        "alerts_list",
        "policy_reports",
        "helm_read",
        "cost",
        "optimization",
        "can_i",
        "network_policy_check",
        "network_flows",
        "network_drops",
        "network_top_flows",
        "resource_graph",
        "applications",
        "timeline",
        "gpu",
        "anomaly_rank",
        "k8s_jq_query",
        "k8s_tabular_query",
        "k8s_count",
        "gitops_status",
        "clusters_list",
        "pod_rbac",
        "logfiles",
        "storage_summary",
        "network_policy_effective",
        "limit_range_violations",
        "alerts_inbox",
    }
)


# Tools that start something in Kubeast without changing a cluster, so they take no approval card; the permission of the
# screen's button and the feature's own limits stand in front of them, as they do for the button. In no read-only list:
# a read-only widget and an investigation do not start one.
ACTION_TOOL_NAMES: frozenset[str] = frozenset({"alert_investigate"})


# Tools that change cluster state. They are never executed straight from the
# model's tool call: the stream records an approval request and the user
# approves or rejects it (H2, OWASP LLM06). Keep in sync with tool_dispatch.
WRITE_TOOL_NAMES: frozenset[str] = frozenset(
    {
        "k8s_apply_manifest",
        "k8s_create_resource",
        "k8s_delete_resource",
        "k8s_patch_resource",
        "k8s_annotate_resource",
        "k8s_remove_annotation",
        "k8s_label_resource",
        "k8s_remove_label",
        "k8s_scale",
        "k8s_rollout",
        "k8s_execute_command",
        "k8s_cordon_node",
        "k8s_cronjob_suspend",
        "k8s_cronjob_trigger",
    }
)


def is_write_tool(name: object) -> bool:
    """A tool that changes something, so it waits for the user's approval: console's WRITE_TOOL_NAMES, and a turned-on
    module's tool whose contract says it writes (app/services/ai/module_ai_tools.py)."""
    if not isinstance(name, str):
        return False
    if name in WRITE_TOOL_NAMES:
        return True
    from app.services.ai import module_ai_tools

    return module_ai_tools.is_write(name)


def write_approval_required() -> bool:
    """AI_WRITE_APPROVAL (default on): write tools wait for the user's approval
    instead of running straight from the model's call. Off is for local dev only."""
    import os

    return os.getenv("AI_WRITE_APPROVAL", "true").strip().lower() != "false"


def readonly_tool_filter(tools: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """AIService 의 전체 tool 목록에서 READONLY 만 통과시키는 필터.

    `AIService.session_chat_stream(..., tool_filter=readonly_tool_filter)` 로
    주입된다. 이름 기반 매칭이라 tool 스펙(arguments 등) 이 바뀌어도 영향 없음.
    """
    return [
        t for t in tools if t.get("function", {}).get("name") in READONLY_TOOL_NAMES
    ]


def floating_tool_filter(tools: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """The floating chat's tools: readonly_tool_filter's, and the reads of the turned-on modules
    (app/services/ai/module_ai_tools.py), since what a screen of a module reads the chat beside it reads too. A module's
    write stays out, and so does everything of a module that is off (module_ai_tools.get is None then). The
    investigator keeps readonly_tool_filter: its tools do not grow with a module."""
    from app.services.ai import module_ai_tools

    def module_read(name: Any) -> bool:
        tool = module_ai_tools.get(name)
        return tool is not None and not tool.writes

    return [
        t for t in tools
        if t.get("function", {}).get("name") in READONLY_TOOL_NAMES or module_read(t.get("function", {}).get("name"))
    ]
