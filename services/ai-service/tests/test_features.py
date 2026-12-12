# Feature gate: prometheus_query and logsearch are offered only where the
# cluster serves them; the other tools pass untouched; an unreachable
# k8s-service keeps the gated tools out; features are cached per cluster.

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.security import _match_any
from app.services.ai import features
from app.services.ai.tools import K8S_READONLY_TOOLS


def _tools(*names):
    return [{"type": "function", "function": {"name": n, "parameters": {}}} for n in names]


def _names(tools):
    return [t["function"]["name"] for t in tools]


@pytest.fixture(autouse=True)
def _clear_cache():
    features.clear_cache()
    yield
    features.clear_cache()


def test_gated_names_by_feature_and_cluster():
    feats = {"prometheus": {"enabled": True}, "logSearch": {"enabled": True, "clusters": ["self"]}}
    names = ["k8s_get_resources", "issues", "prometheus_query", "logsearch"]
    assert features.gated_names(names, feats, "self") == names
    assert features.gated_names(names, feats, "other") == ["k8s_get_resources", "issues", "prometheus_query"]
    assert features.gated_names(names, {"prometheus": {"enabled": False}, "logSearch": {"enabled": False}}, "self") == ["k8s_get_resources", "issues"]
    # k8s-service did not answer: the gated tools stay out, the rest stay in.
    assert features.gated_names(names, None, "self") == ["k8s_get_resources", "issues"]
    # The gate knows every feature tool the whitelist carries.
    gated = {t["function"]["name"] for t in K8S_READONLY_TOOLS if t["function"]["name"] in features.GATES}
    assert gated == {"prometheus_query", "prometheus_metrics", "prometheus_labels", "prometheus_rules", "prometheus_targets",
                     "logsearch", "loki_query", "loki_labels", "loki_patterns", "traces_search", "traces_get", "traces_tags",
                     "traces_metrics", "traces_compare", "alerts_list", "network_flows", "network_drops", "network_top_flows", "cost", "policy_reports",
                     "alerts_inbox", "logfiles", "anomaly_rank"}
    # alerts_list comes and goes with the alert store
    assert features.gated_names(["alerts_list"], {"alertStore": {"enabled": True, "clusters": ["self"]}}, "self") == ["alerts_list"]
    assert features.gated_names(["alerts_list"], {"alertStore": {"enabled": True, "clusters": ["self"]}}, "other") == []
    assert features.gated_names(["alerts_list"], {"alertStore": {"enabled": False, "clusters": ["self"]}}, "self") == []
    # the trace tools come and go with the trace store
    tr = ["traces_search", "traces_get", "traces_tags", "traces_metrics", "traces_compare"]
    assert features.gated_names(tr, {"traceStore": {"enabled": True, "clusters": ["self"]}}, "self") == tr
    assert features.gated_names(tr, {"traceStore": {"enabled": True, "clusters": ["self"]}}, "other") == []
    assert features.gated_names(tr, {"traceStore": {"enabled": False}}, "self") == []
    # the LogQL tools come and go with log search
    loki = ["loki_query", "loki_labels", "loki_patterns"]
    assert features.gated_names(loki, {"logSearch": {"enabled": True, "clusters": ["self"]}}, "self") == loki
    assert features.gated_names(loki, {"logSearch": {"enabled": True, "clusters": ["self"]}}, "other") == []
    # network_flows comes and goes with the clusters that have flow reads (a Hubble Relay or Calico's Whisker)
    nf = {"networkFlows": {"enabled": True, "clusters": ["cilium"]}}
    assert features.gated_names(["network_flows"], nf, "cilium") == ["network_flows"]
    assert features.gated_names(["network_flows"], nf, "self") == []
    assert features.gated_names(["network_flows"], {"networkFlows": {"enabled": False}}, "cilium") == []
    # network_drops reads the cluster's Prometheus
    assert features.gated_names(["network_drops"], {"prometheus": {"enabled": True}}, "self") == ["network_drops"]
    assert features.gated_names(["network_drops"], {"prometheus": {"enabled": False}}, "self") == []
    # network_top_flows comes and goes with the clusters that have a Network Flow Monitor monitor
    nfm = {"networkFlowMonitor": {"enabled": True, "clusters": ["eks"]}}
    assert features.gated_names(["network_top_flows"], nfm, "eks") == ["network_top_flows"]
    assert features.gated_names(["network_top_flows"], nfm, "self") == []
    assert features.gated_names(["network_top_flows"], {"networkFlowMonitor": {"enabled": False, "clusters": ["eks"]}}, "eks") == []
    feats = {"cost": {"enabled": True}, "policyReports": {"enabled": False}}
    assert features.gated_names(["cost", "policy_reports", "helm_read"], feats, "self") == ["cost", "helm_read"]
    # anomaly_rank is offered only where features.anomalyRank is on (the default), on every cluster alike
    assert features.gated_names(["anomaly_rank"], {"anomalyRank": {"enabled": True}}, "self") == ["anomaly_rank"]
    assert features.gated_names(["anomaly_rank"], {"anomalyRank": {"enabled": False}}, "self") == []
    assert features.gated_names(["anomaly_rank"], {"prometheus": {"enabled": True}}, "self") == []
    assert features.gated_names(["anomaly_rank"], None, "self") == []


class _Token:
    """A token with the given cluster permissions and optional global ones."""

    def __init__(self, cluster_perms, global_perms=()):
        self.cluster_perms = set(cluster_perms)
        self.global_perms = set(global_perms)

    def has_permission(self, perm):
        return "*" in self.global_perms or perm in self.global_perms

    def has_permission_for_cluster(self, perm, cluster):
        return self.has_permission(perm) or perm in self.cluster_perms


class _Holder:
    """A token as app.security reads one: a per-cluster matrix, wildcards included."""

    def __init__(self, matrix):
        self.matrix = matrix

    def has_permission(self, perm):
        return _match_any(self.matrix.get("*", ()), perm)

    def has_permission_for_cluster(self, perm, cluster):
        return self.has_permission(perm) or _match_any(self.matrix.get(cluster, ()), perm)


def test_permission_gate_follows_what_k8s_service_asks_for():
    feats = {"prometheus": {"enabled": True}, "logSearch": {"enabled": True, "clusters": ["self"]}, "cost": {"enabled": True}, "policyReports": {"enabled": True}}
    names = ["issues", "hygiene", "policy_reports", "helm_read", "cost", "can_i"]
    # No token (legacy role mode): nothing is hidden by permission.
    assert features.gated_names(names, feats, "self") == names
    reader = _Token({"resource.objects.read", "resource.helm.read", "resource.policyreport.read", "resource.cost.read"})
    assert features.gated_names(names, feats, "self", reader) == ["issues", "policy_reports", "helm_read", "cost", "can_i"]
    bare = _Token({"ai.tool.*"})
    assert features.gated_names(names, feats, "self", bare) == ["can_i"]
    admin = _Token(set(), {"*"})
    assert features.gated_names(names, feats, "self", admin) == names
    hygiene_only = _Token(set(), {"admin.hygiene.read"})
    assert "hygiene" in features.gated_names(names, feats, "self", hygiene_only)
    assert "helm_read" not in features.gated_names(names, feats, "self", hygiene_only)
    # The hygiene report goes with the cluster's own key as well: an Admin grant on that cluster, not Read or Write.
    cluster_admin = _Token({"resource.hygiene.scan"})
    assert "hygiene" in features.gated_names(names, feats, "self", cluster_admin)
    assert features.permitted("hygiene", cluster_admin, "self") is True
    # The Write role holds ai.tool.*, which does not reach the report's key.
    assert features.permitted("hygiene", _Token({"ai.tool.*", "resource.*.read"}), "self") is False
    # The write preview needs the write's RBAC: a Read grant does not get it, a Write grant does.
    assert features.gated_names(["k8s_diff", "k8s_count"], feats, "self", reader) == ["k8s_count"]
    writer = _Holder({"self": ("resource.*.edit", "resource.*.read")})
    assert features.gated_names(["k8s_diff", "k8s_count"], feats, "self", writer) == ["k8s_diff", "k8s_count"]
    # The cluster-agnostic list hides a cluster-scoped requirement the token holds nowhere.
    assert features.permitted_anywhere("k8s_diff", reader) is False
    assert features.permitted_anywhere("k8s_diff", writer) is True
    assert features.permitted_anywhere("hygiene", reader) is False
    assert features.permitted_anywhere("hygiene", hygiene_only) is True
    assert features.permitted_anywhere("hygiene", _Holder({"self": ["*"]})) is True
    assert features.permitted_anywhere("hygiene", _Holder({"self": ["ai.tool.*", "resource.*.read"]})) is False
    assert features.permitted_anywhere("k8s_count", reader) is True
    # The Admin-only audit log and node tools need their global permission; the wildcard admin holds them.
    for name, perm in [("audit_search", "admin.audit.read"), ("nodes_stats_summary", "admin.nodes.read"), ("nodes_log", "admin.nodes.read"),
                       ("access_review", "admin.review.read"), ("ai_usage", "admin.audit.read"), ("access_requests", "admin.users.update"),
                       ("audit_integrity", "admin.audit.read"), ("hygiene_history", "admin.hygiene.read"),
                       ("investigations", "admin.investigations.read"), ("ai_models", "admin.ai_models.*"), ("session_recordings", "admin.sessions.read")]:
        assert features.gated_names([name, "k8s_count"], feats, "self", reader) == ["k8s_count"]
        assert features.gated_names([name], feats, "self", admin) == [name]
        assert features.gated_names([name], feats, "self", _Token(set(), {perm})) == [name]
        assert features.permitted_anywhere(name, reader) is False and features.permitted_anywhere(name, admin) is True
    # gitops_status reads an object as the lists do, then the cluster's own RBAC decides.
    assert features.gated_names(["gitops_status"], feats, "self", reader) == ["gitops_status"]
    assert features.gated_names(["gitops_status"], feats, "self", bare) == []
    # filter_tools applies the same rule to tool definitions, in order.
    tools = _tools("hygiene", "k8s_get_pod_logs", "cost")
    assert _names(features.filter_tools(tools, feats, "self", reader)) == ["cost"]
    assert _names(features.filter_tools(tools, feats, "self", _Token({"resource.pod.read", "resource.cost.read"}))) == ["k8s_get_pod_logs", "cost"]


@pytest.mark.asyncio
async def test_gate_tools_skips_the_features_call_when_no_permitted_feature_tool_remains():
    k8s = SimpleNamespace(get_features=AsyncMock(return_value={}))
    service = SimpleNamespace(cluster_name="c1", k8s_service=k8s, token=_Token({"ai.tool.*"}))
    out = await features.gate_tools(_tools("can_i", "cost", "hygiene", "helm_read"), service)
    assert _names(out) == ["can_i"]
    k8s.get_features.assert_not_called()


def test_filter_tools_keeps_order_and_ungated_tools():
    tools = _tools("get_cluster_overview", "prometheus_query", "k8s_get_pod_logs", "logsearch", "issues")
    out = features.filter_tools(tools, {"prometheus": {"enabled": True}, "logSearch": {"enabled": False}}, "self")
    assert _names(out) == ["get_cluster_overview", "prometheus_query", "k8s_get_pod_logs", "issues"]
    assert _names(features.filter_tools(tools, None, "self")) == ["get_cluster_overview", "k8s_get_pod_logs", "issues"]


@pytest.mark.asyncio
async def test_gate_tools_fetches_once_per_cluster_and_caches():
    k8s = SimpleNamespace(get_features=AsyncMock(return_value={"prometheus": {"enabled": True}, "logSearch": {"enabled": True, "clusters": ["c1"]}}))
    service = SimpleNamespace(cluster_name="c1", k8s_service=k8s)
    tools = _tools("issues", "prometheus_query", "logsearch")
    assert _names(await features.gate_tools(tools, service)) == ["issues", "prometheus_query", "logsearch"]
    assert _names(await features.gate_tools(tools, service)) == ["issues", "prometheus_query", "logsearch"]
    assert k8s.get_features.await_count == 1

    other = SimpleNamespace(cluster_name="c2", k8s_service=SimpleNamespace(get_features=AsyncMock(return_value={"prometheus": {"enabled": True}, "logSearch": {"enabled": True, "clusters": ["c1"]}})))
    assert _names(await features.gate_tools(tools, other)) == ["issues", "prometheus_query"]


@pytest.mark.asyncio
async def test_gate_tools_without_feature_tools_does_not_call_k8s():
    k8s = SimpleNamespace(get_features=AsyncMock(return_value={}))
    service = SimpleNamespace(cluster_name="c1", k8s_service=k8s)
    tools = _tools("k8s_get_resources", "issues")
    assert _names(await features.gate_tools(tools, service)) == ["k8s_get_resources", "issues"]
    k8s.get_features.assert_not_called()


@pytest.mark.asyncio
async def test_gate_tools_when_k8s_service_fails_drops_feature_tools():
    k8s = SimpleNamespace(get_features=AsyncMock(side_effect=Exception("connection refused")))
    service = SimpleNamespace(cluster_name="c1", k8s_service=k8s)
    out = await features.gate_tools(_tools("issues", "prometheus_query", "logsearch", "k8s_get_events"), service)
    assert _names(out) == ["issues", "k8s_get_events"]
    # A failure is not cached: the next build asks again.
    assert k8s.get_features.await_count == 1
    await features.gate_tools(_tools("prometheus_query"), service)
    assert k8s.get_features.await_count == 2


def _resource_graph():
    return [t for t in K8S_READONLY_TOOLS if t["function"]["name"] == "resource_graph"]


@pytest.mark.asyncio
async def test_resource_graph_offers_its_calls_only_where_the_call_graph_is_on():
    tool = _resource_graph()
    full = tool[0]["function"]
    assert {"include", "since"} <= set(full["parameters"]["properties"]) and "include [\"calls\"]" in full["description"]
    for feats in ({}, {"callGraph": {"enabled": False}}, None):
        fn = features.filter_tools(tool, feats, "self")[0]["function"]
        assert set(fn["parameters"]["properties"]) == {"namespace"}, feats
        assert "calls" not in fn["description"] and fn["description"].endswith("one object's neighbours."), feats
        assert fn["parameters"]["required"] == ["namespace"]
    on = features.filter_tools(tool, {"callGraph": {"enabled": True}}, "self")[0]["function"]
    assert on == full
    # the static definition is not changed by a cut copy
    assert {"include", "since"} <= set(_resource_graph()[0]["function"]["parameters"]["properties"])
    # the chat's list asks the features for it
    k8s = SimpleNamespace(get_features=AsyncMock(return_value={"callGraph": {"enabled": True}}))
    out = await features.gate_tools(tool, SimpleNamespace(cluster_name="c1", k8s_service=k8s))
    assert "include" in out[0]["function"]["parameters"]["properties"]
    assert k8s.get_features.await_count == 1


def test_the_mcp_read_tools_offer_resource_graphs_calls_only_with_call_graph_enabled(monkeypatch):
    from app import mcp_server

    monkeypatch.delenv("CALL_GRAPH_ENABLED", raising=False)
    off = mcp_server._read_tools()["resource_graph"]
    assert set(off.input_schema["properties"]) == {"namespace", "cluster"} and "calls" not in off.description
    monkeypatch.setenv("CALL_GRAPH_ENABLED", "true")
    on = mcp_server._read_tools()["resource_graph"]
    assert {"include", "since"} <= set(on.input_schema["properties"]) and "include [\"calls\"]" in on.description


TRACE_TOOLS = ("traces_search", "traces_get", "traces_tags", "traces_metrics", "traces_compare")


def _trace_tools():
    return [t for t in K8S_READONLY_TOOLS if t["function"]["name"] in TRACE_TOOLS]


async def _gated(feats):
    features.clear_cache()
    k8s = SimpleNamespace(get_features=AsyncMock(return_value=feats))
    return await features.gate_tools(_trace_tools(), SimpleNamespace(cluster_name="c1", k8s_service=k8s))


@pytest.mark.asyncio
async def test_a_jaeger_trace_store_changes_the_trace_tools_words_and_has_no_metrics():
    store = {"enabled": True, "clusters": ["c1"]}
    plain = await _gated({"traceStore": store})
    assert sorted(_names(plain)) == sorted(TRACE_TOOLS)
    was = json.dumps(plain)
    assert json.dumps(await _gated({"traceStore": {**store, "backend": "tempo"}})) == was
    for feats in (None, {}, {"traceStore": store}):
        assert features.offer_jaeger_store(plain, feats) is plain

    jaeger = {t["function"]["name"]: t["function"] for t in await _gated({"traceStore": {**store, "backend": "jaeger"}})}
    before = {t["function"]["name"]: t["function"] for t in plain}
    assert set(jaeger) == set(TRACE_TOOLS) - {"traces_metrics"}
    assert jaeger["traces_search"]["description"] == features.JAEGER_SEARCH
    assert jaeger["traces_compare"]["description"] == before["traces_compare"]["description"] + features.JAEGER_QUERY_LINE
    assert jaeger["traces_tags"]["description"] == before["traces_tags"]["description"] + features.JAEGER_TAGS_LINE
    assert "not \"no trace store\"" in features.JAEGER_TAGS_LINE
    assert jaeger["traces_get"] == before["traces_get"]
    assert {n: f["parameters"] for n, f in jaeger.items()} == {n: before[n]["parameters"] for n in jaeger}
    # the static definitions are left as they were
    assert json.dumps(await _gated({"traceStore": store})) == was
    assert features.JAEGER_SEARCH.startswith("Search the cluster's trace store (Jaeger): ")
    assert "{ resource.service.name = \"<service>\" }" in features.JAEGER_SEARCH
    assert "Look for errors with status = error, not span.error." in features.JAEGER_SEARCH


async def _fetch_twice(monkeypatch, feats, cluster, gap):
    clock = {"t": 1000.0}
    monkeypatch.setattr(features.time, "monotonic", lambda: clock["t"])
    k8s = SimpleNamespace(get_features=AsyncMock(return_value=feats))
    await features.fetch_features(k8s, cluster)
    clock["t"] += gap
    await features.fetch_features(k8s, cluster)
    return k8s.get_features.await_count


@pytest.mark.asyncio
async def test_a_trace_store_not_yet_registered_is_asked_again_after_five_seconds(monkeypatch):
    feats = {"traceStore": {"enabled": True, "clusters": ["self"]}}
    assert await _fetch_twice(monkeypatch, feats, "default", 6) == 2


@pytest.mark.asyncio
async def test_a_registered_trace_store_keeps_the_minute(monkeypatch):
    feats = {"traceStore": {"enabled": True, "clusters": ["default"]}}
    assert await _fetch_twice(monkeypatch, feats, "default", 6) == 1
    features.clear_cache()
    assert await _fetch_twice(monkeypatch, feats, "default", 61) == 2


@pytest.mark.asyncio
async def test_a_feature_switched_off_keeps_the_minute(monkeypatch):
    feats = {"traceStore": {"enabled": False, "clusters": []}}
    assert await _fetch_twice(monkeypatch, feats, "default", 6) == 1
