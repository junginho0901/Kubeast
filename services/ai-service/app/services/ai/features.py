"""Feature tools are offered only where the cluster can serve them.

A tool that reads Prometheus or the log store through k8s-service is left out
of the tool list when the cluster has no such feature (k8s-service GET
/features), so the model is not handed a tool that can only answer
"unavailable" and the tool definitions do not cost tokens for nothing. The
chat, the floating widget, alert investigations and the MCP server's
list_clusters all go through here. Features are cached a minute per cluster.
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
from typing import Any, Callable, Dict, Iterable, List, Optional

from app.services.ai import screen_permissions
from app.services.ai.log_store_words import vl_tools
from app.services.ai.tools import ALERT_ROUTING_DESCRIPTION, ALERT_ROUTING_PARAMS, CALLS_DESCRIPTION, CALLS_PARAMS, NODE_DESCRIPTION, NODE_PARAMS, offer_alert_routing, offer_cause_discovery, offer_client_latency, offer_edge_gap, offer_ended_and_silence_scope, offer_quiet_changes, offer_fault_onset, offer_log_read_whole, offer_result_details, offer_result_shapes, offer_timeline_changes, without_params
from app.services.investigation import settings as investigation_settings
from app.services.tool_whitelists import WRITE_TOOL_NAMES

log = logging.getLogger(__name__)

TTL_SECONDS = 60.0
# a store that can be registered here but is not yet: kept short so a store added in the edit dialog is seen at once
TTL_MISSING_STORE_SECONDS = 5.0


def _store_registrable(features: Dict[str, Any], cluster: str) -> bool:
    if not cluster:
        return False
    for key in ("logSearch", "traceStore"):
        f = features.get(key) or {}
        if f.get("enabled") and cluster not in (f.get("clusters") or []):
            return True
    return False


def _prometheus_on(features: Dict[str, Any], cluster: str) -> bool:
    return bool((features.get("prometheus") or {}).get("enabled"))


def _logsearch_on(features: Dict[str, Any], cluster: str) -> bool:
    ls = features.get("logSearch") or {}
    if not ls.get("enabled"):
        return False
    clusters = ls.get("clusters") or []
    return not cluster or cluster in clusters


def _trace_store_on(features: Dict[str, Any], cluster: str) -> bool:
    ts = features.get("traceStore") or {}
    if not ts.get("enabled"):
        return False
    return not cluster or cluster in (ts.get("clusters") or [])


def _profile_store_on(features: Dict[str, Any], cluster: str) -> bool:
    """The dashboards module's profile store (features.profileStore, absent with the module or the store off) reads this cluster."""
    ps = features.get("profileStore") or {}
    if not ps.get("enabled"):
        return False
    return not cluster or cluster in (ps.get("clusters") or [])


def _alert_store_on(features: Dict[str, Any], cluster: str) -> bool:
    al = features.get("alertStore") or {}
    if not al.get("enabled"):
        return False
    return not cluster or cluster in (al.get("clusters") or [])


def _alert_routing_served(features: Dict[str, Any], cluster: str) -> bool:
    """The alert store serves its status (k8s-service names routing only with AI_ALERT_ROUTING and a store that does)."""
    return _alert_store_on(features, cluster) and bool((features.get("alertStore") or {}).get("routing"))


def _network_flows_on(features: Dict[str, Any], cluster: str) -> bool:
    nf = features.get("networkFlows") or {}
    if not nf.get("enabled"):
        return False
    return not cluster or cluster in (nf.get("clusters") or [])


def _network_flow_monitor_on(features: Dict[str, Any], cluster: str) -> bool:
    nfm = features.get("networkFlowMonitor") or {}
    if not nfm.get("enabled"):
        return False
    return not cluster or cluster in (nfm.get("clusters") or [])


def _cost_on(features: Dict[str, Any], cluster: str) -> bool:
    return bool((features.get("cost") or {}).get("enabled"))


def _policy_reports_on(features: Dict[str, Any], cluster: str) -> bool:
    return bool((features.get("policyReports") or {}).get("enabled"))


def _investigate_now_on(features: Dict[str, Any], cluster: str) -> bool:
    return bool((features.get("alertInvestigation") or {}).get("enabled")) and investigation_settings.load().manual


def _alert_inbox_on(features: Dict[str, Any], cluster: str) -> bool:
    return bool((features.get("alertInvestigation") or {}).get("enabled"))


def _log_files_on(features: Dict[str, Any], cluster: str) -> bool:
    return bool((features.get("logFiles") or {}).get("enabled"))


def _anomaly_rank_on(features: Dict[str, Any], cluster: str) -> bool:
    return bool((features.get("anomalyRank") or {}).get("enabled"))


def _call_graph_on(features: Dict[str, Any], cluster: str) -> bool:
    return bool((features.get("callGraph") or {}).get("enabled"))


def _node_neighbors_on(features: Dict[str, Any], cluster: str) -> bool:
    return bool((features.get("nodeNeighbors") or {}).get("enabled"))


# tool name → does this cluster serve it. Tools not listed are always offered.
GATES: Dict[str, Callable[[Dict[str, Any], str], bool]] = {
    "metrics_query": _prometheus_on,
    "metrics_names": _prometheus_on,
    "metrics_labels": _prometheus_on,
    "metrics_rules": _prometheus_on,
    "metrics_targets": _prometheus_on,
    "logsearch": _logsearch_on,
    "logs_query": _logsearch_on,
    "logs_labels": _logsearch_on,
    "logs_patterns": _logsearch_on,
    "traces_search": _trace_store_on,
    "traces_get": _trace_store_on,
    "traces_tags": _trace_store_on,
    "traces_metrics": _trace_store_on,
    "traces_compare": _trace_store_on,
    "dashboards_profiles": _profile_store_on,
    "alerts_list": _alert_store_on,
    "network_flows": _network_flows_on,
    "network_drops": _prometheus_on,
    "network_top_flows": _network_flow_monitor_on,
    "cost": _cost_on,
    "policy_reports": _policy_reports_on,
    "alert_investigate": _investigate_now_on,
    "alerts_inbox": _alert_inbox_on,
    "logfiles": _log_files_on,
    "anomaly_rank": _anomaly_rank_on,
}

# tool name → (its parameters, the words of its description about them, does this cluster serve them): a cluster that
# does not, or features unknown, gets the definition without them — the model is not handed what can only answer "off".
PARAM_GATES: Dict[str, tuple[tuple[str, ...], str, Callable[[Dict[str, Any], str], bool]]] = {
    "resource_graph": (CALLS_PARAMS, CALLS_DESCRIPTION, _call_graph_on),
    "get_node_metrics": (NODE_PARAMS, NODE_DESCRIPTION, _node_neighbors_on),
    "alerts_list": (tuple(ALERT_ROUTING_PARAMS), ALERT_ROUTING_DESCRIPTION, _alert_routing_served),
}

# tool name → (scope, the permission that names it) of the screen's route. Without what the route asks the call could
# only answer forbidden, so the tool is not offered. screen_permissions decides, every permission of the tool together.
# "global" = the all-cluster entry (admin.*), "cluster" = granted in the active cluster.
REQUIRED_PERMISSIONS: Dict[str, tuple[str, str]] = {
    **{tool: ("global" if permission.startswith("admin.") else "cluster", permission)
       for tool, permission in screen_permissions.fixed_permissions().items() if tool not in WRITE_TOOL_NAMES},
    # A server dry run needs the write's RBAC; edit on the kind a manifest names stands for it, as the call asks.
    "k8s_diff": ("cluster", "resource.*.edit"),
}


def _holds(perm: str, token, cluster: Optional[str]) -> bool:
    global_key = screen_permissions.ALSO_GLOBAL.get(perm)
    if global_key and token.has_permission(global_key):
        return True
    if perm.startswith("admin."):
        return bool(token.has_permission(perm))
    return bool(token.has_permission_for_cluster(perm, cluster))


def permitted(name: str, token, cluster: Optional[str]) -> bool:
    """The token holds what k8s-service will ask for; no token (legacy role mode) keeps the tool."""
    if name not in REQUIRED_PERMISSIONS or token is None:
        return True
    return screen_permissions.may_be_called(lambda perm: _holds(perm, token, cluster), name)


def permitted_anywhere(name: str, token) -> bool:
    """For a cluster-agnostic list (MCP tools/list): a global requirement must be
    held; a per-cluster one in at least one cluster of the token's matrix, all of
    the tool's in that one (list_clusters then decides per cluster)."""
    if name not in REQUIRED_PERMISSIONS or token is None:
        return True
    clusters = [c for c in (getattr(token, "matrix", None) or {}) if c != "*"]
    if not clusters:
        return permitted(name, token, None)
    return any(permitted(name, token, c) for c in clusters)

_cache: Dict[str, tuple[float, Dict[str, Any]]] = {}


def clear_cache() -> None:
    _cache.clear()


async def fetch_features(k8s_client, cluster: Optional[str]) -> Optional[Dict[str, Any]]:
    """The cluster's features, cached; None when k8s-service did not answer."""
    key = cluster or ""
    now = time.monotonic()
    hit = _cache.get(key)
    if hit and hit[0] > now:
        return hit[1]
    try:
        features = await k8s_client.get_features()
    except Exception as e:  # the tool list must still be built
        log.warning("cluster features for %r unavailable: %s", key, e)
        return None
    if not isinstance(features, dict):
        features = {}
    ttl = TTL_MISSING_STORE_SECONDS if _store_registrable(features, key) else TTL_SECONDS
    _cache[key] = (now + ttl, features)
    return features


async def scrape_intervals(k8s_client, cluster: Optional[str], seconds: float, doc: Any) -> Dict[str, str]:
    """How often the cluster's metrics stores are scraped, by source (features.prometheus.scrapeIntervals), for a document
    that uses $__rate_interval or $__interval, or reads a function over a window of its own; empty when none is set or the features were not read in time."""
    text = "" if k8s_client is None else json.dumps(doc, default=str)
    if not any(used in text for used in ("__rate_interval", "__interval", "rate(", "increase(", "delta(", "deriv(",
                                   "predict_linear(", "changes(", "resets(", "_over_time(")):
        return {}
    try:
        found = await asyncio.wait_for(fetch_features(k8s_client, cluster), max(0.0, seconds))
    except Exception:
        return {}
    prometheus = found.get("prometheus") if isinstance(found, dict) else None
    every = prometheus.get("scrapeIntervals") if isinstance(prometheus, dict) else None
    return {k: v for k, v in every.items() if isinstance(v, str)} if isinstance(every, dict) else {}


def gated(name: str) -> bool:
    return name in GATES or name in REQUIRED_PERMISSIONS


def gated_names(names: Iterable[str], features: Optional[Dict[str, Any]], cluster: Optional[str], token=None) -> List[str]:
    """names without the feature tools this cluster cannot serve or the token
    may not use. Unknown features (k8s-service unreachable) keep the gated tools out."""
    out: List[str] = []
    for name in names:
        if not permitted(name, token, cluster):
            continue
        check = GATES.get(name)
        if check is None:
            out.append(name)
        elif features is not None and check(features, cluster or ""):
            out.append(name)
    return out


def filter_tools(tools: List[Dict], features: Optional[Dict[str, Any]], cluster: Optional[str], token=None) -> List[Dict]:
    kept: List[Dict] = []
    for tool in tools:
        fn = (tool or {}).get("function", {})
        name = fn.get("name") if isinstance(fn, dict) else None
        if isinstance(name, str) and gated(name) and not gated_names([name], features, cluster, token):
            continue
        gate = PARAM_GATES.get(name) if isinstance(name, str) else None
        if gate is not None and (features is None or not gate[2](features, cluster or "")):
            tool = without_params(tool, gate[0], gate[1])
        kept.append(tool)
    return kept


def _names(tools: List[Dict]) -> List[str]:
    return [str((t or {}).get("function", {}).get("name") or "") for t in tools]


# The words of the trace tools where the trace store is Jaeger (features.traceStore.backend), which takes one narrow
# filter and no TraceQL metrics.
JAEGER_SEARCH = (
    "Search the cluster's trace store (Jaeger): matching traces (limit, max 20; not always the newest) with the spans that matched. Write one "
    "filter { resource.service.name = \"<service>\" } with optional && name = \"<operation>\", && status = error, "
    "&& duration > 500ms (or >=, <, <=), && span.<attribute> = <value>, && resource.<attribute> = <value>; nothing else "
    "is served (no ||, >>, !=, =~, | or metrics). Look for errors with status = error, not span.error. Find service names with traces_tags(tag=\"service.name\") instead of "
    "guessing. For \"slow\" requests do not guess a threshold: get the distribution with traces_compare first. Kubeast "
    "keeps only your cluster's and namespace's spans (effective_query shows what ran). {\"status\":\"unavailable\"} = no "
    "trace store for this cluster. Only offered where the cluster has a trace store."
)
JAEGER_QUERY_LINE = " This trace store is Jaeger: traceql takes only the filter traces_search describes."
JAEGER_TAGS_LINE = (
    " This trace store is Jaeger: only tag=\"service.name\" has values; other names list what a filter may use."
    " A store at a URL does not serve even that list: \"unavailable\" here is not \"no trace store\", search with a service name you know."
)


def offer_jaeger_store(tools: List[Dict], features: Optional[Dict[str, Any]]) -> List[Dict]:
    """tools as they are unless the trace store is Jaeger: then without traces_metrics, and with the words above."""
    if features is None or (features.get("traceStore") or {}).get("backend") != "jaeger":
        return tools
    words = {
        "traces_search": lambda _: JAEGER_SEARCH,
        "traces_compare": lambda described: described + JAEGER_QUERY_LINE,
        "traces_tags": lambda described: described + JAEGER_TAGS_LINE,
    }
    out: List[Dict] = []
    for tool in tools:
        fn = (tool or {}).get("function") or {}
        name = fn.get("name")
        if name == "traces_metrics":
            continue
        if name in words:
            tool = {**tool, "function": {**fn, "description": words[name](fn.get("description") or "")}}
        out.append(tool)
    return out


def offer_victorialogs_store(tools: List[Dict], features: Optional[Dict[str, Any]]) -> List[Dict]:
    """tools as they are unless the log store is VictoriaLogs (features.logSearch.backend): then the four log tools with its words."""
    if features is None or (features.get("logSearch") or {}).get("backend") != "victorialogs":
        return tools
    return vl_tools(tools)


TRACE_TOOLS = ("traces_search", "traces_get", "traces_tags", "traces_metrics", "traces_compare")


def offer_trace_sources(tools: List[Dict], features: Optional[Dict[str, Any]]) -> List[Dict]:
    """tools as they are unless the cluster has two or more trace stores (features.traceStore.stores): then the trace
    tools take which one to read, as the screens' pickers do."""
    stores = ((features or {}).get("traceStore") or {}).get("stores") or []
    names = [str(s["name"]) for s in stores if s.get("name")]
    if len(names) < 2:
        return tools
    default = next((str(s["name"]) for s in stores if s.get("default") and s.get("name")), "")
    source = {"type": "string", "enum": names, "description": "Trace store to read" + (f" (default {default})" if default else "")}
    out: List[Dict] = []
    for tool in tools:
        fn = (tool or {}).get("function") or {}
        if fn.get("name") in TRACE_TOOLS:
            parameters = fn.get("parameters") or {}
            properties = {**(parameters.get("properties") or {}), "source": source}
            tool = {**tool, "function": {**fn, "parameters": {**parameters, "properties": properties}}}
        out.append(tool)
    return out


_NOT_READ = object()


async def gate_tools(tools: List[Dict], service) -> List[Dict]:
    """The chat's tool list for the service's active cluster and token, timeline's changes view and the words of
    AI_QUIET_CHANGES, AI_TOOL_RESULT_DETAILS, AI_TRACE_SPAN_TABLE, AI_YAML_SPEC_FIRST, AI_FAULT_ONSET,
    CALL_GRAPH_CLIENT_LATENCY, AI_EDGE_GAP, AI_CAUSE_DISCOVERY and AI_LOG_READ_WHOLE only with their switches, and the
    words of a Jaeger trace store only where it is one.

    A caller that has read the cluster's features itself leaves them in service.read_features (None: it did not get
    them), and they are not read a second time."""
    tools = offer_alert_routing(offer_log_read_whole(offer_cause_discovery(offer_fault_onset(offer_result_shapes(offer_result_details(offer_quiet_changes(offer_timeline_changes(tools))))))))
    tools = offer_ended_and_silence_scope(tools)
    names = _names(tools)
    if not any(gated(n) or n in PARAM_GATES for n in names):
        return tools
    cluster = getattr(service, "cluster_name", None) or ""
    token = getattr(service, "token", None)
    features = None
    known = getattr(service, "__dict__", {}).get("read_features", _NOT_READ)
    if known is not _NOT_READ:
        features = known
    elif any(n in GATES or n in PARAM_GATES for n in names if permitted(n, token, cluster)):
        k8s = getattr(service, "k8s_service", None)
        features = await fetch_features(k8s, cluster) if k8s is not None else None
    from app.services.ai import trace_insights, window_values

    offered = window_values.offer_window_values(trace_insights.offer_insights(offer_victorialogs_store(offer_jaeger_store(offer_edge_gap(offer_client_latency(filter_tools(tools, features, cluster, token))), features), features)))
    return offer_trace_sources(offered, features)
