"""The MCP server runs the chat's read tools as the caller, through tool-server,
with an audit row per call. Driven over the real Streamable HTTP transport
(stateless, JSON responses) with the verifier, tool-server and audit store
replaced by fakes."""
from __future__ import annotations

import json
from contextlib import asynccontextmanager

import httpx
import pytest
from fastapi import HTTPException
from starlette.applications import Starlette
from starlette.routing import Route

from app import mcp_server
from app.services.ai import charts
from app.security import OAUTH_TOKEN_MARKER, TokenPayload
from app.services.audit_writer import AuditUnavailable
from tests.module_tools_on import modules_off, modules_on  # noqa: F401

@pytest.mark.asyncio
async def test_list_clusters_says_the_trace_and_log_store_as_the_chat_does(fakes, monkeypatch):
    from app.services.ai import features as feature_gate
    from app.services.ai.tools import K8S_READONLY_TOOLS

    server = mcp_server.KubeastMCPServer(tool_server_url="http://tools")

    class Res:
        status_code = 200

        def raise_for_status(self):
            return None

        def json(self):
            return {"items": [{"id": "self", "display_name": "self", "mode": "self"}]}

    async def get(url, **kwargs):
        return Res()

    monkeypatch.setattr(server._clusters, "get", get)
    base = {"prometheus": {"enabled": True}, "logSearch": {"enabled": True, "clusters": ["self"]},
            "traceStore": {"enabled": True, "clusters": ["self"]}}
    state = {"features": base}

    async def fetch_features(k8s_client, cluster):
        return state["features"]

    monkeypatch.setattr(mcp_server.feature_gate, "fetch_features", fetch_features)

    async def listed():
        import json

        async with running_app(server) as client:
            res = await call(client, "tok-write", "tools/call", {"name": "list_clusters", "arguments": {}})
            return {c["id"]: c for c in json.loads(res.json()["result"]["content"][0]["text"])["clusters"]}["self"]

    plain = await listed()
    assert "traces_metrics" in plain["tools"] and not {"tool_descriptions", "trace_store", "log_store"} & set(plain)

    state["features"] = {**base, "traceStore": {"enabled": True, "clusters": ["self"], "backend": "jaeger"}}
    jaeger = await listed()
    assert "traces_metrics" not in jaeger["tools"] and jaeger["trace_store"] == "jaeger"
    assert jaeger["tool_descriptions"]["traces_search"] == " ".join(feature_gate.JAEGER_SEARCH.split())

    state["features"] = {**base, "logSearch": {"enabled": True, "clusters": ["self"], "backend": "victorialogs"}}
    vl = await listed()
    chat = {t["function"]["name"]: " ".join(t["function"]["description"].split())
            for t in charts.without_graphs(feature_gate.offer_victorialogs_store(
                [mcp_server.READ_ENTRIES[n] for n in ("logsearch", "loki_query", "loki_labels", "loki_patterns")],
                state["features"]))}
    assert vl["log_store"] == "victorialogs" and "traces_metrics" in vl["tools"]
    assert vl["tool_descriptions"] == chat and "LogsQL" in chat["loki_query"]
    assert K8S_READONLY_TOOLS  # the chat's own list is not touched by this
    from app.services.ai.log_store_words import VL_PARAMS
    assert vl["tool_parameters"] == {t: {k: " ".join(v.split()) for k, v in p.items()} for t, p in VL_PARAMS.items()}
    assert "tool_parameters" not in plain and "tool_parameters" not in jaeger


def test_the_store_view_leaves_the_chats_tool_definitions_as_they_were():
    import copy
    import json as _json

    from app.services.ai import features as feature_gate

    entries = [mcp_server.READ_ENTRIES[n] for n in ("logsearch", "loki_query", "loki_labels", "loki_patterns", "traces_search")]
    features = {"logSearch": {"backend": "victorialogs"}, "traceStore": {"backend": "jaeger"}}
    chat_before = _json.dumps(feature_gate.offer_victorialogs_store(feature_gate.offer_jaeger_store(copy.deepcopy(entries), features), features), sort_keys=True)
    entries_before = _json.dumps(entries, sort_keys=True)
    view = mcp_server._store_view(["loki_query", "traces_search"], features)
    assert view["parameters"]["loki_query"]["logql"].startswith("The LogsQL query")
    assert _json.dumps(entries, sort_keys=True) == entries_before
    assert _json.dumps(feature_gate.offer_victorialogs_store(feature_gate.offer_jaeger_store(copy.deepcopy(entries), features), features), sort_keys=True) == chat_before


MATRIX_WRITE = {"self": ("ai.tool.*", "ai.mcp.use", "resource.*.read", "resource.*.create", "resource.*.delete", "resource.pod.logfile",
                         "resource.deployment.edit", "resource.configmap.edit", "resource.secret.edit", "resource.cronjob.suspend", "resource.cronjob.trigger"),
                "default": ("resource.*.read",)}
TOKENS = {
    "tok-write": TokenPayload(user_id="u-write", role="member", email="w@example.com", matrix=MATRIX_WRITE),
    "tok-read": TokenPayload(user_id="u-read", role="member", email="r@example.com", matrix={"self": ("resource.*.read",)}),
    "tok-pending": TokenPayload(user_id="u-p", role="Pending", email="p@example.com", matrix={}),
    "tok-admin": TokenPayload(user_id="u-admin", role="admin", email="a@example.com", permissions=("*",), matrix={"*": ("*",)}),
    "tok-key": TokenPayload(user_id="u-write", role="member", email="w@example.com", matrix=MATRIX_WRITE, api_key_id="k-1"),
    # ai.mcp.use with read tools only (a custom role): may read, may not write.
    "tok-readtools": TokenPayload(user_id="u-rt", role="member", email="rt@example.com", matrix={"self": ("ai.mcp.use", "ai.tool.k8s_get_resources", "resource.*.read")}),
}
TOKENS["tok-scoped"] = TokenPayload(user_id="u-scoped", role="member", email="s@example.com", matrix=MATRIX_WRITE, namespaces={"self": ("api", "web")})
WRITE_TOOL_NAMES = {"k8s_apply_manifest", "k8s_create_resource", "k8s_delete_resource", "k8s_patch_resource", "k8s_annotate_resource", "k8s_remove_annotation", "k8s_label_resource", "k8s_remove_label", "k8s_scale", "k8s_rollout", "k8s_execute_command",
                    "k8s_cordon_node", "k8s_cronjob_suspend", "k8s_cronjob_trigger"}

RPC_HEADERS = {"Accept": "application/json, text/event-stream", "Content-Type": "application/json"}


class FakeToolServer:
    calls: list = []
    content = "pod-a\npod-b"
    fail: str | None = None

    def __init__(self, authorization=None, base_url=None):
        self.authorization = authorization
        self.last_redacted = None
        self.last_access = None
        self.last_requests = None

    headers: list = []

    async def call_tool(self, name, arguments=None, headers=None):
        FakeToolServer.calls.append((self.authorization, name, dict(arguments or {})))
        FakeToolServer.headers.append(headers)
        self.last_access = {"cluster": arguments["cluster"], "kind": "api_key", "user": "w@example.com", "groups": ["kubeast:authenticated", "kubeast:operator"], "impersonation": True}
        self.last_requests = {"requests": [{"source": "api", "verb": "list", "resource": "pods", "namespace": arguments.get("namespace"), "status": 200, "audit_id": "kubeast-1", "echoed": True}], "total": 1}
        if FakeToolServer.fail:
            raise Exception(FakeToolServer.fail)
        self.last_redacted = {"count": 1, "kinds": ["key_name"]}
        return FakeToolServer.content


@pytest.fixture
def fakes(monkeypatch):
    audit_rows: list = []
    FakeToolServer.calls = []
    FakeToolServer.headers = []
    FakeToolServer.fail = None

    def decode(token):
        if token not in TOKENS:
            raise HTTPException(status_code=401, detail="Invalid token")
        return TOKENS[token]

    async def write_audit(**kwargs):
        audit_rows.append(kwargs)
        return True

    state = {"audit_ok": True}

    async def ready():
        if not state["audit_ok"]:
            raise AuditUnavailable("db down")

    monkeypatch.delenv("MCP_WRITE_TOOLS", raising=False)
    monkeypatch.setattr(mcp_server, "decode_access_token", decode)
    monkeypatch.setattr(mcp_server, "ToolServerClient", FakeToolServer)
    monkeypatch.setattr(mcp_server, "write_audit", write_audit)
    monkeypatch.setattr(mcp_server, "require_audit_ready", ready)
    return {"audit": audit_rows, "state": state, "decode": decode}


@asynccontextmanager
async def running_app(server: mcp_server.KubeastMCPServer, verifier=None):
    asgi = mcp_server.build_mcp_app(server, verifier)
    app = Starlette(routes=[Route(mcp_server.MCP_PATH, asgi)])
    async with server.session_manager.run():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://kubeast") as client:
            yield client


def rpc(method, params=None, rid=1):
    body = {"jsonrpc": "2.0", "id": rid, "method": method}
    if params is not None:
        body["params"] = params
    return body


async def call(client, token, method, params=None):
    headers = dict(RPC_HEADERS)
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return await client.post(mcp_server.MCP_PATH, json=rpc(method, params), headers=headers)


def tool_names(res):
    return sorted(t["name"] for t in res.json()["result"]["tools"])


@pytest.mark.asyncio
async def test_list_tools_is_read_only_and_needs_the_permission(fakes):
    server = mcp_server.KubeastMCPServer(tool_server_url="http://tools")
    async with running_app(server) as client:
        res = await call(client, "tok-write", "tools/list")
        assert res.status_code == 200, res.text
        names = tool_names(res)
        assert "list_clusters" in names and "k8s_get_pod_logs" in names and "get_node_metrics" in names
        # Every read tool but the Admin-only ones (hygiene, audit_search, nodes_stats_summary, nodes_log and the seven
        # reads of what spans Kubeast with hygiene_history), plus list_clusters. The write preview goes with edit on a kind.
        assert "k8s_diff" in names
        assert not ({"hygiene", "audit_search", "nodes_stats_summary", "nodes_log", "access_review", "ai_usage", "access_requests", "audit_integrity", "hygiene_history", "investigations", "ai_models", "session_recordings"} & set(names))
        assert len(names) == len(mcp_server.READ_TOOLS) - 11
        assert not any(n.startswith(("k8s_apply", "k8s_delete", "k8s_scale", "k8s_execute")) for n in names)
        tools = res.json()["result"]["tools"]
        assert all(t["annotations"]["readOnlyHint"] is True for t in tools)
        logs = next(t for t in tools if t["name"] == "k8s_get_pod_logs")
        assert "cluster" in logs["inputSchema"]["required"] and "pod_name" in logs["inputSchema"]["required"]

        # Read on self only: ai.mcp.use is not granted anywhere → nothing to call.
        assert tool_names(await call(client, "tok-read", "tools/list")) == []
        # A global admin sees everything, the hygiene report included.
        admin_names = tool_names(await call(client, "tok-admin", "tools/list"))
        assert {"hygiene", "k8s_diff", "audit_search", "nodes_stats_summary", "nodes_log", "access_review", "ai_usage", "access_requests", "audit_integrity", "hygiene_history", "investigations", "ai_models", "session_recordings"} <= set(admin_names)
        assert len(admin_names) == len(mcp_server.READ_TOOLS) + len(mcp_server.ACTION_TOOLS) + 1


@pytest.mark.asyncio
async def test_missing_or_bad_token_is_401(fakes):
    server = mcp_server.KubeastMCPServer(tool_server_url="http://tools")
    async with running_app(server) as client:
        res = await call(client, None, "tools/list")
        assert res.status_code == 401 and res.headers.get("www-authenticate", "").startswith("Bearer")
        assert (await call(client, "tok-nope", "tools/list")).status_code == 401
        # A pending account holds a session only to see its own state.
        assert (await call(client, "tok-pending", "tools/list")).status_code == 401


@pytest.mark.asyncio
async def test_call_runs_as_the_user_and_is_audited(fakes):
    server = mcp_server.KubeastMCPServer(tool_server_url="http://tools")
    async with running_app(server) as client:
        res = await call(client, "tok-key", "tools/call", {"name": "k8s_get_resources", "arguments": {"cluster": "self", "resource_type": "pods", "namespace": "kubeast"}})
        assert res.status_code == 200, res.text
        result = res.json()["result"]
        assert result.get("isError") in (None, False)
        assert result["content"][0]["text"] == "pod-a\npod-b"
    # tool-server got the user's own token and the cluster the agent named
    assert FakeToolServer.calls == [("Bearer tok-key", "k8s_get_resources", {"cluster": "self", "resource_type": "pods", "namespace": "kubeast"})]
    rows = fakes["audit"]
    assert len(rows) == 1
    row = rows[0]
    assert row["action"] == "ai.mcp.call" and row.get("result", "success") == "success"
    assert row["actor_user_id"] == "u-write" and row["cluster"] == "self" and row["namespace"] == "kubeast"
    assert row["target_type"] == "pods" and row["target_id"] == "k8s_get_resources" and row["path"] == mcp_server.MCP_PATH
    assert row["after"]["credential"] == {"type": "api_key", "akid": "k-1"}
    assert row["after"]["redacted"] == {"count": 1, "kinds": ["key_name"]}
    # the identity tool-server reported, with whether the tool writes
    assert row["after"]["access"] == {"cluster": "self", "kind": "api_key", "user": "w@example.com",
                                      "groups": ["kubeast:authenticated", "kubeast:operator"], "impersonation": True, "mode": "read"}
    assert row["after"]["requests"]["total"] == 1 and row["after"]["requests"]["requests"][0]["audit_id"] == "kubeast-1"


@pytest.mark.asyncio
async def test_a_log_the_node_has_no_more_is_an_answer_and_its_row_is_of_a_call_that_was_made(fakes, monkeypatch):
    no_log = json.dumps({"container": "web", "hint": "The previous container's log is gone.", "namespace": "apps", "pod": "web-1",
                         "reason": "unable to retrieve container logs for containerd://" + "0" * 64, "status": "no_log"})
    monkeypatch.setattr(FakeToolServer, "content", no_log)
    server = mcp_server.KubeastMCPServer(tool_server_url="http://tools")
    asked = {"cluster": "self", "pod_name": "web-1", "namespace": "apps", "container": "web", "previous": True}
    async with running_app(server) as client:
        result = (await call(client, "tok-write", "tools/call", {"name": "k8s_get_pod_logs", "arguments": asked})).json()["result"]
    assert result.get("isError") in (None, False) and result["content"][0]["text"] == no_log  # as tool-server wrote it
    (row,) = fakes["audit"]
    assert (row["action"], row.get("result", "success"), row.get("error")) == ("ai.mcp.call", "success", None)
    assert "status" not in row["after"] and "0" * 64 not in json.dumps(row["after"])


@pytest.mark.asyncio
async def test_call_outside_the_grant_is_refused_and_audited(fakes):
    server = mcp_server.KubeastMCPServer(tool_server_url="http://tools")
    async with running_app(server) as client:
        # Read on default, no ai.mcp.use / ai.tool.* there.
        res = await call(client, "tok-write", "tools/call", {"name": "k8s_get_resources", "arguments": {"cluster": "default", "resource_type": "pods"}})
        result = res.json()["result"]
        assert result["isError"] is True and "forbidden" in result["content"][0]["text"]
        # No cluster: told to call list_clusters, nothing audited.
        res = await call(client, "tok-write", "tools/call", {"name": "k8s_get_resources", "arguments": {"resource_type": "pods"}})
        assert res.json()["result"]["isError"] is True and "list_clusters" in res.json()["result"]["content"][0]["text"]
        # Unknown argument: refused before anything runs.
        res = await call(client, "tok-write", "tools/call", {"name": "k8s_get_events", "arguments": {"cluster": "self", "bogus": 1}})
        assert res.json()["result"]["isError"] is True and "invalid arguments" in res.json()["result"]["content"][0]["text"]
    assert FakeToolServer.calls == []
    assert [(r["result"], r["error"], r["cluster"]) for r in fakes["audit"]] == [("failure", "forbidden", "default")]


@pytest.mark.asyncio
async def test_no_audit_store_no_call(fakes):
    fakes["state"]["audit_ok"] = False
    server = mcp_server.KubeastMCPServer(tool_server_url="http://tools")
    async with running_app(server) as client:
        res = await call(client, "tok-write", "tools/call", {"name": "k8s_get_pod_logs", "arguments": {"cluster": "self", "pod_name": "p"}})
        result = res.json()["result"]
        assert result["isError"] is True and "audit unavailable" in result["content"][0]["text"]
    assert FakeToolServer.calls == [] and fakes["audit"] == []


@pytest.mark.asyncio
async def test_tool_failure_is_an_error_result_with_a_failure_row(fakes):
    FakeToolServer.fail = "cluster kubeconfig: not found"
    server = mcp_server.KubeastMCPServer(tool_server_url="http://tools")
    async with running_app(server) as client:
        res = await call(client, "tok-write", "tools/call", {"name": "get_node_metrics", "arguments": {"cluster": "self"}})
        assert res.json()["result"]["isError"] is True
    assert fakes["audit"][0]["result"] == "failure" and "kubeconfig" in fakes["audit"][0]["error"]


@pytest.mark.asyncio
async def test_a_failed_tool_is_masked_for_the_agent_and_the_audit_row(fakes):
    FakeToolServer.fail = "kubectl failed: boom\npassword: fake-failed-password\nstill here"
    server = mcp_server.KubeastMCPServer(tool_server_url="http://tools")
    async with running_app(server) as client:
        res = await call(client, "tok-write", "tools/call", {"name": "get_node_metrics", "arguments": {"cluster": "self"}})
        body = res.json()["result"]
        assert body["isError"] is True
        text = body["content"][0]["text"]
        assert "fake-failed-password" not in text and "still here" in text, text
    assert "fake-failed-password" not in fakes["audit"][0]["error"], fakes["audit"]


@pytest.mark.asyncio
@pytest.mark.parametrize("order", [["default", "self"], ["self", "default"]])
async def test_list_clusters_features_are_per_cluster_in_either_order(fakes, monkeypatch, order):
    import json

    server = mcp_server.KubeastMCPServer(tool_server_url="http://tools")
    rows = {"self": {"id": "self", "display_name": "self", "mode": "self"}, "default": {"id": "default", "display_name": "kind-b", "mode": "external"}}

    class Res:
        status_code = 200

        def raise_for_status(self):
            return None

        def json(self):
            return {"items": [rows[c] for c in order]}

    async def get(url, **kwargs):
        return Res()

    monkeypatch.setattr(server._clusters, "get", get)
    jaeger = {"prometheus": {"enabled": True}, "traceStore": {"enabled": True, "clusters": ["self"], "backend": "jaeger"},
              "logSearch": {"enabled": True, "clusters": ["self"], "backend": "victorialogs"}}

    async def fetch_features(k8s_client, cluster):
        return jaeger

    monkeypatch.setattr(mcp_server.feature_gate, "fetch_features", fetch_features)
    async with running_app(server) as client:
        res = await call(client, "tok-write", "tools/call", {"name": "list_clusters", "arguments": {}})
        data = json.loads(res.json()["result"]["content"][0]["text"])
    assert [c["id"] for c in data["clusters"]] == order
    by_id = {c["id"]: c for c in data["clusters"]}
    assert by_id["default"]["tools"] == [] and not {"trace_store", "log_store", "tool_descriptions"} & set(by_id["default"])
    assert by_id["self"]["trace_store"] == "jaeger" and by_id["self"]["log_store"] == "victorialogs"


@pytest.mark.asyncio
@pytest.mark.parametrize("nulled", [{"traceStore": None}, {"logSearch": None}, {"traceStore": None, "logSearch": None}])
async def test_list_clusters_survives_a_null_store_block(fakes, monkeypatch, nulled):
    import json

    server = mcp_server.KubeastMCPServer(tool_server_url="http://tools")

    class Res:
        status_code = 200

        def raise_for_status(self):
            return None

        def json(self):
            return {"items": [{"id": "self", "display_name": "self", "mode": "self"}]}

    async def get(url, **kwargs):
        return Res()

    monkeypatch.setattr(server._clusters, "get", get)

    async def fetch_features(k8s_client, cluster):
        return {"prometheus": {"enabled": True}, **nulled}

    monkeypatch.setattr(mcp_server.feature_gate, "fetch_features", fetch_features)
    async with running_app(server) as client:
        res = await call(client, "tok-write", "tools/call", {"name": "list_clusters", "arguments": {}})
        data = json.loads(res.json()["result"]["content"][0]["text"])
    assert [c["id"] for c in data["clusters"]] == ["self"]
    assert not {"trace_store", "log_store"} & set(data["clusters"][0])


@pytest.mark.asyncio
async def test_list_clusters_names_the_tools_allowed_in_each(fakes, monkeypatch):
    server = mcp_server.KubeastMCPServer(tool_server_url="http://tools")

    class Res:
        status_code = 200

        def raise_for_status(self):
            return None

        def json(self):
            return {"items": [{"id": "self", "display_name": "self", "mode": "self"}, {"id": "default", "display_name": "kind-b", "mode": "external"}]}

    async def get(url, **kwargs):
        assert url == "/api/v1/clusters" and kwargs["headers"]["Authorization"] == "Bearer tok-write"
        assert kwargs["params"] == {"accessibleOnly": "true"}
        return Res()

    monkeypatch.setattr(server._clusters, "get", get)

    # Feature tools follow k8s-service /features, asked as the caller for that cluster.
    feature_calls = []
    features = {"prometheus": {"enabled": True}, "logSearch": {"enabled": True, "clusters": ["self"]}, "cost": {"enabled": True}, "policyReports": {"enabled": True},
                "traceStore": {"enabled": True, "clusters": ["self"]}, "alertStore": {"enabled": True, "clusters": ["self"]},
                "networkFlows": {"enabled": True, "clusters": ["self"]}, "networkFlowMonitor": {"enabled": True, "clusters": ["self"]},
                "logFiles": {"enabled": True}, "alertInvestigation": {"enabled": True}, "anomalyRank": {"enabled": True}}

    async def fetch_features(k8s_client, cluster):
        feature_calls.append((k8s_client.client.headers.get("Authorization"), k8s_client.client.params.get("cluster"), cluster))
        return features

    monkeypatch.setattr(mcp_server.feature_gate, "fetch_features", fetch_features)
    async with running_app(server) as client:
        res = await call(client, "tok-write", "tools/call", {"name": "list_clusters", "arguments": {}})
        import json

        data = json.loads(res.json()["result"]["content"][0]["text"])
    by_id = {c["id"]: c for c in data["clusters"]}
    # A grant with ai.tool.* and resource.*.read (edit of some kinds) gets every read tool but the Admin-only
    # hygiene report; the write preview goes with edit on a kind, as its call does.
    admin_only = {"hygiene", "audit_search", "nodes_stats_summary", "nodes_log", "access_review", "ai_usage", "access_requests", "audit_integrity", "hygiene_history", "investigations", "ai_models", "session_recordings"}
    assert by_id["self"]["mcp"] is True and set(by_id["self"]["tools"]) == set(mcp_server.READ_TOOLS) - admin_only
    assert by_id["default"]["mcp"] is False and by_id["default"]["tools"] == []
    assert by_id["self"]["namespaces"] is None  # an unscoped grant
    assert feature_calls == [("Bearer tok-write", "self", "self")]
    assert fakes["audit"] == []

    # Without Prometheus, a log store, cost or policy reports on self, those tools are not offered there.
    features = {"prometheus": {"enabled": False}, "logSearch": {"enabled": True, "clusters": ["elsewhere"]}}
    async with running_app(server) as client:
        res = await call(client, "tok-write", "tools/call", {"name": "list_clusters", "arguments": {}})
        data = json.loads(res.json()["result"]["content"][0]["text"])
    tools = {c["id"]: c["tools"] for c in data["clusters"]}["self"]
    assert "issues" in tools and "prometheus_query" not in tools and "logsearch" not in tools
    prometheus = {"prometheus_query", "prometheus_metrics", "prometheus_labels", "prometheus_rules", "prometheus_targets", "network_drops"}
    assert set(tools) == set(mcp_server.READ_TOOLS) - prometheus - {"logsearch", "loki_query", "loki_labels", "loki_patterns", "cost", "policy_reports",
                                                         "traces_search", "traces_get", "traces_tags", "traces_metrics", "traces_compare",
                                                         "alerts_list", "network_flows", "network_top_flows", "logfiles", "alerts_inbox", "anomaly_rank"} - admin_only

    # The admin (global *) is offered the hygiene report too.
    features = {"prometheus": {"enabled": True}, "logSearch": {"enabled": True, "clusters": ["self"]}, "cost": {"enabled": True}, "policyReports": {"enabled": True},
                "traceStore": {"enabled": True, "clusters": ["self"]}, "alertStore": {"enabled": True, "clusters": ["self"]},
                "networkFlows": {"enabled": True, "clusters": ["self"]}, "networkFlowMonitor": {"enabled": True, "clusters": ["self"]},
                "logFiles": {"enabled": True}, "alertInvestigation": {"enabled": True}, "anomalyRank": {"enabled": True}}

    async def get_admin(url, **kwargs):
        assert kwargs["headers"]["Authorization"] == "Bearer tok-admin"
        return Res()

    monkeypatch.setattr(server._clusters, "get", get_admin)
    async with running_app(server) as client:
        res = await call(client, "tok-admin", "tools/call", {"name": "list_clusters", "arguments": {}})
        data = json.loads(res.json()["result"]["content"][0]["text"])
    tools = {c["id"]: c["tools"] for c in data["clusters"]}["self"]
    assert "hygiene" in tools and "k8s_diff" in tools and set(tools) == set(mcp_server.READ_TOOLS) | set(mcp_server.ACTION_TOOLS)


@pytest.mark.asyncio
async def test_api_key_is_exchanged_once_and_cached(fakes, monkeypatch):
    verifier = mcp_server.KubeastTokenVerifier(auth_service_url="http://auth")
    exchanges = []

    class Res:
        def __init__(self, status, body):
            self.status_code = status
            self._body = body
            self.content = b"x"

        def json(self):
            return self._body

    async def post(url, **kwargs):
        exchanges.append(kwargs["headers"]["Authorization"])
        key = kwargs["headers"]["Authorization"].split(" ", 1)[1]
        if key == "kbk_good":
            return Res(200, {"access_token": "tok-key", "expires_in": 3600, "token_type": "Bearer"})
        return Res(401, {"detail": "unknown or revoked key"})

    monkeypatch.setattr(verifier._exchange, "post", post)
    server = mcp_server.KubeastMCPServer(tool_server_url="http://tools")
    async with running_app(server, verifier) as client:
        assert (await call(client, "kbk_good", "tools/list")).status_code == 200
        assert (await call(client, "kbk_good", "tools/list")).status_code == 200
        assert (await call(client, "kbk_revoked", "tools/list")).status_code == 401
    assert exchanges == ["Bearer kbk_good", "Bearer kbk_revoked"]


@pytest.mark.asyncio
async def test_revoked_exchange_is_exchanged_again_once(fakes, monkeypatch):
    """auth-service revokes a user's tokens when a role changes (an approved access
    request): the cached exchange stops decoding, so the key is exchanged again
    at once and the new permissions apply — within the cache TTL, not after it."""
    verifier = mcp_server.KubeastTokenVerifier(auth_service_url="http://auth")
    exchanges = []
    revoked = {"tok-read"}  # the first exchange's token, revoked after the approval

    class Res:
        status_code = 200
        content = b"x"

        def __init__(self, body):
            self._body = body

        def json(self):
            return self._body

    async def post(url, **kwargs):
        exchanges.append(1)
        return Res({"access_token": "tok-read" if len(exchanges) == 1 else "tok-write", "expires_in": 3600})

    real_decode = fakes["decode"]

    def decode(token):
        if token in revoked:
            raise HTTPException(status_code=401, detail="Token revoked")
        return real_decode(token)

    monkeypatch.setattr(verifier._exchange, "post", post)
    monkeypatch.setattr(mcp_server, "decode_access_token", decode)
    server = mcp_server.KubeastMCPServer(tool_server_url="http://tools")
    async with running_app(server, verifier) as client:
        res = await call(client, "kbk_key", "tools/list")
        assert res.status_code == 200 and "k8s_get_pod_logs" in tool_names(res)
        assert exchanges == [1, 1]  # cached token refused → one fresh exchange, same request
        assert (await call(client, "kbk_key", "tools/list")).status_code == 200
        assert exchanges == [1, 1]  # the fresh token is cached
        revoked.add("tok-write")
        assert (await call(client, "kbk_key", "tools/list")).status_code == 401
        assert exchanges == [1, 1, 1]  # a second refusal is not retried again


@pytest.mark.asyncio
async def test_write_tools_are_off_by_default_even_for_a_write_role(fakes):
    assert set(mcp_server.WRITE_TOOLS) == WRITE_TOOL_NAMES
    server = mcp_server.KubeastMCPServer(tool_server_url="http://tools")
    async with running_app(server) as client:
        names = tool_names(await call(client, "tok-write", "tools/list"))
        assert not (set(names) & WRITE_TOOL_NAMES) and "request_access" not in names
        # Off means the tool does not exist, not "forbidden".
        res = await call(client, "tok-write", "tools/call", {"name": "k8s_delete_resource", "arguments": {"cluster": "self", "resource_type": "pod", "resource_name": "p"}})
        assert res.json()["result"]["isError"] is True and "unknown tool" in res.json()["result"]["content"][0]["text"]
        res = await call(client, "tok-write", "tools/call", {"name": "request_access", "arguments": {"cluster": "self", "role": "Write", "duration_minutes": 30, "reason": "x"}})
        assert "unknown tool" in res.json()["result"]["content"][0]["text"]
    assert FakeToolServer.calls == [] and fakes["audit"] == []


@pytest.mark.asyncio
async def test_write_tools_follow_the_switch_and_the_users_permissions(fakes, monkeypatch):
    monkeypatch.setenv("MCP_WRITE_TOOLS", "true")
    server = mcp_server.KubeastMCPServer(tool_server_url="http://tools")
    async with running_app(server) as client:
        res = await call(client, "tok-write", "tools/list")
        tools = {t["name"]: t for t in res.json()["result"]["tools"]}
        # A Write role holds every write tool but Pod exec and cordon, which ask for the screen's permission too.
        assert WRITE_TOOL_NAMES - {"k8s_execute_command", "k8s_cordon_node"} <= set(tools) and not {"k8s_execute_command", "k8s_cordon_node"} & set(tools) and "request_access" in tools
        # read tools (not the Admin-only hygiene) + write tools + list_clusters + request_access
        assert not ({"hygiene", "audit_search", "nodes_stats_summary", "nodes_log", "access_review", "ai_usage", "access_requests", "audit_integrity", "hygiene_history", "investigations", "ai_models", "session_recordings"} & set(tools))
        assert len(tools) == len(mcp_server.READ_TOOLS) - 12 + len(WRITE_TOOL_NAMES) - 2 + 2
        # Honest annotations: writes are not read-only, destructive unless they only touch labels/annotations.
        assert tools["k8s_delete_resource"]["annotations"] == {"readOnlyHint": False, "destructiveHint": True, "idempotentHint": False, "openWorldHint": False}
        assert tools["k8s_label_resource"]["annotations"]["destructiveHint"] is False and tools["k8s_label_resource"]["annotations"]["readOnlyHint"] is False
        assert tools["k8s_delete_resource"]["inputSchema"]["required"] == ["resource_type", "cluster"]
        assert all(tools[n]["annotations"]["readOnlyHint"] is True for n in mcp_server.READ_TOOLS if n in tools)

        # One read tool (no ai.tool.k8s_delete_resource): the one it holds is listed, no write tool is, and a write call is refused + audited.
        names = tool_names(await call(client, "tok-readtools", "tools/list"))
        assert names == ["k8s_get_resources", "list_clusters", "request_access"]
        res = await call(client, "tok-readtools", "tools/call", {"name": "k8s_delete_resource", "arguments": {"cluster": "self", "resource_type": "pod", "resource_name": "p", "namespace": "ns"}})
        assert res.json()["result"]["isError"] is True and "forbidden" in res.json()["result"]["content"][0]["text"]
        # No MCP anywhere: only the way to ask for a role.
        assert tool_names(await call(client, "tok-read", "tools/list")) == ["request_access"]

        # A permitted write runs as the user through tool-server and is audited with write: true.
        monkeypatch.setenv("AI_WRITE_APPROVAL", "false")
        res = await call(client, "tok-key", "tools/call", {"name": "k8s_scale", "arguments": {"cluster": "self", "resource_type": "deployment", "resource_name": "web", "namespace": "ns", "replicas": 2}})
        assert res.json()["result"].get("isError") in (None, False)
    assert FakeToolServer.calls == [("Bearer tok-key", "k8s_scale", {"cluster": "self", "resource_type": "deployment", "resource_name": "web", "namespace": "ns", "replicas": 2})]
    assert FakeToolServer.headers == [None]  # approval gate off: no approval headers
    rows = fakes["audit"]
    assert [(r["result"], r["error"], r["actor_user_id"], r["after"]["write"]) for r in rows if r.get("result") == "failure"] == [("failure", "forbidden", "u-rt", True)]
    ok = [r for r in rows if r.get("result", "success") == "success"]
    assert len(ok) == 1 and ok[0]["after"]["tool"] == "k8s_scale" and ok[0]["after"]["write"] is True and ok[0]["target_type"] == "deployment"


@pytest.mark.asyncio
async def test_write_call_signs_the_approval_tool_server_expects(fakes, monkeypatch):
    """tool-server's AI_WRITE_APPROVAL gate (built for the chat's approval card) is
    passed with a per-call token the MCP server signs itself; without the shared
    secret the write is refused, not waved through."""
    from app.services import approval_token

    monkeypatch.setenv("MCP_WRITE_TOOLS", "true")
    monkeypatch.setenv("AI_WRITE_APPROVAL", "true")
    monkeypatch.setenv("AI_APPROVAL_SECRET", "test-secret")
    server = mcp_server.KubeastMCPServer(tool_server_url="http://tools")
    args = {"cluster": "self", "resource_type": "configmap", "resource_name": "cm", "namespace": "ns"}
    async with running_app(server) as client:
        res = await call(client, "tok-key", "tools/call", {"name": "k8s_delete_resource", "arguments": args})
        assert res.json()["result"].get("isError") in (None, False), res.text
        # A read never carries one.
        await call(client, "tok-key", "tools/call", {"name": "k8s_get_resources", "arguments": {"cluster": "self", "resource_type": "pods"}})
        monkeypatch.setenv("AI_APPROVAL_SECRET", "")
        res = await call(client, "tok-key", "tools/call", {"name": "k8s_delete_resource", "arguments": args})
        assert res.json()["result"]["isError"] is True and "not available" in res.json()["result"]["content"][0]["text"]
    hdr, read_hdr = FakeToolServer.headers
    assert read_hdr is None and len(FakeToolServer.calls) == 2
    approval_id = hdr["X-Kubeast-Approval-Id"]
    assert approval_id.startswith("mcp-")
    monkeypatch.setenv("AI_APPROVAL_SECRET", "test-secret")
    assert approval_token.verify(hdr["X-Kubeast-Approval-Token"], approval_id, "u-write", "self", "k8s_delete_resource", args)
    assert not approval_token.verify(hdr["X-Kubeast-Approval-Token"], approval_id, "u-write", "self", "k8s_scale", args)
    rows = fakes["audit"]
    assert rows[0]["after"]["approval_id"] == approval_id and rows[0]["after"]["write"] is True
    assert rows[-1]["result"] == "failure" and "AI_APPROVAL_SECRET" in rows[-1]["error"] and FakeToolServer.calls[-1][1] == "k8s_get_resources"


@pytest.mark.asyncio
async def test_a_manifest_write_is_audited_as_the_objects_it_names(fakes, monkeypatch):
    """create and apply take a manifest, not resource_type/resource_name: the row names what the YAML makes."""
    monkeypatch.setenv("MCP_WRITE_TOOLS", "true")
    monkeypatch.setenv("AI_WRITE_APPROVAL", "false")
    server = mcp_server.KubeastMCPServer(tool_server_url="http://tools")
    one = "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: made\n  namespace: team-a\ndata:\n  k: v\n"
    two = one + "---\napiVersion: v1\nkind: Secret\nmetadata:\n  name: token\n"
    async with running_app(server) as client:
        for tool, manifest in (("k8s_create_resource", one), ("k8s_apply_manifest", two)):
            res = await call(client, "tok-key", "tools/call", {"name": tool, "arguments": {"cluster": "self", "yaml_content": manifest}})
            assert res.json()["result"].get("isError") in (None, False), res.text
    created, applied = fakes["audit"]
    assert (created["target_type"], created["target_id"], created["namespace"]) == ("ConfigMap", "made", "team-a")
    assert created["after"]["objects"] == ["ConfigMap team-a/made"] and created["after"]["write"] is True
    assert (applied["target_type"], applied["target_id"], applied["namespace"]) == ("manifest", "2 objects", None)
    assert applied["after"]["objects"] == ["ConfigMap team-a/made", "Secret token"]


@pytest.mark.asyncio
async def test_request_access_files_the_request_as_the_user(fakes, monkeypatch):
    monkeypatch.setenv("MCP_WRITE_TOOLS", "true")
    server = mcp_server.KubeastMCPServer(tool_server_url="http://tools")
    posts = []

    class Res:
        def __init__(self, status, body):
            self.status_code = status
            self._body = body
            self.content = b"x"
            self.text = str(body)

        def json(self):
            return self._body

    async def post(url, **kwargs):
        posts.append((url, kwargs["json"], kwargs["headers"]["Authorization"]))
        if kwargs["json"]["duration_minutes"] > 240:
            return Res(400, {"detail": "duration exceeds 4h"})
        return Res(201, {"id": "ar-1", "status": "pending", "cluster_id": kwargs["json"]["cluster_id"], "role": "Write"})

    monkeypatch.setattr(server._clusters, "post", post)
    async with running_app(server) as client:
        # A Read user with no MCP permission may still ask — auth-service decides.
        res = await call(client, "tok-read", "tools/call", {"name": "request_access", "arguments": {"cluster": "self", "role": "Write", "duration_minutes": 60, "reason": "restart the web pods"}})
        result = res.json()["result"]
        assert result.get("isError") in (None, False), result
        import json

        body = json.loads(result["content"][0]["text"])
        assert body["status"] == "pending" and body["request"]["id"] == "ar-1"
        # auth-service's refusal comes back as the tool's error.
        res = await call(client, "tok-read", "tools/call", {"name": "request_access", "arguments": {"cluster": "self", "role": "Write", "duration_minutes": 600, "reason": "too long"}})
        assert res.json()["result"]["isError"] is True and "duration exceeds 4h" in res.json()["result"]["content"][0]["text"]
        # Bad arguments never reach auth-service.
        res = await call(client, "tok-read", "tools/call", {"name": "request_access", "arguments": {"cluster": "self", "role": "Write"}})
        assert "invalid arguments" in res.json()["result"]["content"][0]["text"]
    assert [(u, j["cluster_id"], j["role"], j["duration_minutes"], a) for u, j, a in posts] == [
        ("/api/v1/auth/access-requests", "self", "Write", 60, "Bearer tok-read"),
        ("/api/v1/auth/access-requests", "self", "Write", 600, "Bearer tok-read"),
    ]
    rows = fakes["audit"]
    assert [(r["result"] if "result" in r else "success", r["target_type"], r["after"]["tool"], r["after"]["write"]) for r in rows] == [
        ("success", "access_request", "request_access", False),
        ("failure", "access_request", "request_access", False),
    ]
    assert rows[0]["after"]["request_id"] == "ar-1" and rows[0]["after"]["role"] == "Write" and rows[0]["after"]["duration_minutes"] == 60
    assert FakeToolServer.calls == []


def test_disabled_by_default_and_config_route():
    import os

    from fastapi.testclient import TestClient

    from main import app
    from app.security import require_auth

    assert os.getenv("MCP_ENABLED", "false") != "true"
    with TestClient(app) as client:
        # Not mounted: the path answers like any unknown one.
        assert client.post(mcp_server.MCP_PATH, json=rpc("tools/list"), headers=RPC_HEADERS).status_code == 404
        app.dependency_overrides[require_auth] = lambda: TOKENS["tok-write"]
        try:
            res = client.get("/api/v1/ai/mcp/config")
        finally:
            app.dependency_overrides.pop(require_auth, None)
    assert res.status_code == 200 and res.json() == {"enabled": False, "path": mcp_server.MCP_PATH, "write_tools": False}


@pytest.mark.asyncio
async def test_namespace_scoped_grant_limits_tool_calls(fakes, monkeypatch):
    server = mcp_server.KubeastMCPServer(tool_server_url="http://tools")
    async with running_app(server) as client:
        ok = await call(client, "tok-scoped", "tools/call", {"name": "k8s_get_resources", "arguments": {"cluster": "self", "resource_type": "pods", "namespace": "web"}})
        assert ok.json()["result"].get("isError") in (None, False)
        other = await call(client, "tok-scoped", "tools/call", {"name": "k8s_get_resources", "arguments": {"cluster": "self", "resource_type": "pods", "namespace": "db"}})
        assert other.json()["result"]["isError"] is True and "outside your grant" in other.json()["result"]["content"][0]["text"]
        none = await call(client, "tok-scoped", "tools/call", {"name": "k8s_get_resources", "arguments": {"cluster": "self", "resource_type": "pods"}})
        assert "namespace is required" in none.json()["result"]["content"][0]["text"]
        wide = await call(client, "tok-scoped", "tools/call", {"name": "get_node_metrics", "arguments": {"cluster": "self"}})
        assert "spans the cluster" in wide.json()["result"]["content"][0]["text"]
    assert [c[1] for c in FakeToolServer.calls] == ["k8s_get_resources"]
    assert [r["error"] for r in fakes["audit"] if r.get("result") == "failure"] == ["forbidden: namespace scope"] * 3


@pytest.mark.asyncio
async def test_namespace_scoped_grant_reaches_the_tools_k8s_service_narrows(fakes, monkeypatch):
    server = mcp_server.KubeastMCPServer(tool_server_url="http://tools")
    async with running_app(server) as client:
        for name, arguments in (("timeline", {"cluster": "self"}), ("gpu", {"cluster": "self"}), ("get_cluster_overview", {"cluster": "self"})):
            res = await call(client, "tok-scoped", "tools/call", {"name": name, "arguments": arguments})
            assert res.json()["result"].get("isError") in (None, False), res.json()
        other = await call(client, "tok-scoped", "tools/call", {"name": "timeline", "arguments": {"cluster": "self", "namespace": "db"}})
        assert other.json()["result"]["isError"] is True and "outside your grant" in other.json()["result"]["content"][0]["text"]
    assert [c[1] for c in FakeToolServer.calls] == ["timeline", "gpu", "get_cluster_overview"]


MODULE_READS = ["dashboards_analysis", "dashboards_get", "dashboards_panel_query", "dashboards_panel_state", "dashboards_profiles",
                "dashboards_search", "dashboards_signal_links", "dashboards_version_get", "dashboards_versions"]
TOKENS["tok-dash"] = TokenPayload(user_id="u-dash", role="member", email="d@example.com",
                                  matrix={"self": ("ai.tool.*", "ai.mcp.use", "resource.*.read", "resource.dashboard.read", "resource.dashboard.write")})
TOKENS["tok-nodash"] = TokenPayload(user_id="u-nd", role="member", email="n@example.com", matrix={"self": ("ai.tool.*", "ai.mcp.use", "resource.pod.read")})


@pytest.mark.asyncio
async def test_a_turned_on_modules_reads_are_listed_called_as_the_caller_and_audited(fakes, modules_on, monkeypatch):
    from app.services.ai import module_ai_tools

    sent = []

    async def fake_call(tool, args, *, authorization, cluster, numbers=None, approved=False, statuses=None, readable=None):
        sent.append((tool.name, dict(args), authorization, cluster, approved))
        # a key of one cluster reads that cluster's dashboards and no other's
        assert readable is not None and readable("self") and not readable("other")
        if statuses is not None:
            statuses.append(200)
        return '{"items":[]}', {"count": 0}

    monkeypatch.setattr(module_ai_tools, "call", fake_call)
    server = mcp_server.KubeastMCPServer(tool_server_url="http://tools")
    async with running_app(server) as client:
        names = tool_names(await call(client, "tok-dash", "tools/list"))
        assert set(MODULE_READS) <= set(names)
        # a module's writes stay with the chat
        assert not {"dashboards_create", "dashboards_patch", "dashboards_import_grafana"} & set(names)
        # a token that holds the key but not what the dashboards route asks is not offered them
        assert not set(MODULE_READS[:2]) & set(tool_names(await call(client, "tok-nodash", "tools/list")))
        res = await call(client, "tok-dash", "tools/call", {"name": "dashboards_search", "arguments": {"cluster": "self", "q": "web"}})
        assert res.status_code == 200 and res.json()["result"]["content"][0]["text"] == '{"items":[]}'
        refused = await call(client, "tok-nodash", "tools/call", {"name": "dashboards_search", "arguments": {"cluster": "self"}})
        assert refused.json()["result"]["isError"] is True
        # a write of the module is not a tool here
        assert (await call(client, "tok-dash", "tools/call", {"name": "dashboards_create", "arguments": {"cluster": "self"}})).json()["result"]["isError"] is True
    assert sent == [("dashboards_search", {"cluster": "self", "q": "web"}, "Bearer tok-dash", "self", False)]
    assert FakeToolServer.calls == []
    rows = fakes["audit"]
    assert rows[0]["after"]["tool"] == "dashboards_search" and rows[0]["after"]["write"] is False and rows[0].get("result") in (None, "success")


OAUTH_DASH_TOKEN = f"{OAUTH_TOKEN_MARKER}.tok-dash"
TOKENS[OAUTH_DASH_TOKEN] = TOKENS["tok-dash"]
_ALL = ("ai.tool.*", "ai.mcp.use", "resource.*.read", "resource.dashboard.read")
TOKENS["tok-dash-all"] = TokenPayload(user_id="u-all", role="member", email="a@example.com", permissions=_ALL, matrix={"*": _ALL})


@pytest.mark.asyncio
@pytest.mark.parametrize("why", ["scope", "module", "global"])
async def test_a_global_key_is_held_to_no_cluster_and_a_scope_refusal_is_told_from_the_modules(fakes, modules_on, monkeypatch, why):
    from app.services.ai import module_ai_tools

    async def fake_call(tool, args, *, authorization, cluster, numbers=None, approved=False, statuses=None, readable=None):
        # ai.mcp.use everywhere: nothing to check, so no read of a dashboard's scope is made for it
        assert (readable is None) == (why == "global")
        statuses.append(404)
        if why == "scope":
            assert module_ai_tools.refused({"cluster": "other"}, readable)
        # the module's 404 for a dashboard that is not there reads word for word as the refusal made here
        return json.dumps({"status": "not_found", "message": module_ai_tools.NOT_FOUND}), None

    monkeypatch.setattr(module_ai_tools, "call", fake_call)
    server = mcp_server.KubeastMCPServer(tool_server_url="http://tools")
    async with running_app(server) as client:
        token = "tok-dash-all" if why == "global" else "tok-dash"
        res = await call(client, token, "tools/call", {"name": "dashboards_get", "arguments": {"cluster": "self", "id": "d1"}})
        assert res.json()["result"]["isError"] is True
    (row,) = [r for r in fakes["audit"] if r.get("result") == "failure"]
    assert row["error"] == ("answered as not found: no ai.mcp.use on the dashboard's cluster" if why == "scope" else "module answered 404")


@pytest.mark.asyncio
async def test_a_token_made_for_an_oauth_grant_is_offered_no_module_tool_and_cannot_call_one(fakes, modules_on, monkeypatch):
    from app.services.ai import module_ai_tools

    sent = []

    async def fake_call(tool, args, *, authorization, cluster, numbers=None, approved=False, statuses=None):
        sent.append(tool.name)
        return "{}", None

    monkeypatch.setattr(module_ai_tools, "call", fake_call)
    server = mcp_server.KubeastMCPServer(tool_server_url="http://tools")
    async with running_app(server) as client:
        # the same permissions as a key's token: the module's tools are listed for it and not for the grant's token
        assert set(MODULE_READS) <= set(tool_names(await call(client, "tok-dash", "tools/list")))
        names = tool_names(await call(client, OAUTH_DASH_TOKEN, "tools/list"))
        assert not set(MODULE_READS) & set(names)
        assert "k8s_get_pod_logs" in names
        refused = await call(client, OAUTH_DASH_TOKEN, "tools/call", {"name": "dashboards_search", "arguments": {"cluster": "self"}})
        assert refused.json()["result"]["isError"] is True
        assert "unknown tool" in refused.json()["result"]["content"][0]["text"]
    assert sent == []


@pytest.mark.asyncio
async def test_the_per_cluster_list_offers_a_token_made_for_an_oauth_grant_no_module_tool(fakes, modules_on, monkeypatch):
    server = mcp_server.KubeastMCPServer(tool_server_url="http://tools")

    class Res:
        status_code = 200

        def raise_for_status(self):
            return None

        def json(self):
            return {"items": [{"id": "self", "display_name": "self", "mode": "self"}]}

    async def get(url, **kwargs):
        return Res()

    async def fetch_features(k8s_client, cluster):
        return {"prometheus": {"enabled": True}, "profileStore": {"enabled": True, "clusters": ["self"]}}

    monkeypatch.setattr(server._clusters, "get", get)
    monkeypatch.setattr(mcp_server.feature_gate, "fetch_features", fetch_features)
    async with running_app(server) as client:
        listed = {}
        for token in ("tok-dash", OAUTH_DASH_TOKEN):
            res = await call(client, token, "tools/call", {"name": "list_clusters", "arguments": {}})
            listed[token] = json.loads(res.json()["result"]["content"][0]["text"])["clusters"][0]["tools"]
    assert set(MODULE_READS) <= set(listed["tok-dash"])
    assert not set(MODULE_READS) & set(listed[OAUTH_DASH_TOKEN])
    assert "k8s_get_pod_logs" in listed[OAUTH_DASH_TOKEN]


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [403, 404, 500])
async def test_a_modules_refusal_is_an_error_answer_and_a_failed_audit_row(fakes, modules_on, monkeypatch, status):
    from app.services.ai import module_ai_tools

    async def fake_call(tool, args, *, authorization, cluster, numbers=None, approved=False, statuses=None, readable=None):
        if statuses is not None:
            statuses.append(status)
        return '{"status":"refused","message":"no"}', None

    monkeypatch.setattr(module_ai_tools, "call", fake_call)
    server = mcp_server.KubeastMCPServer(tool_server_url="http://tools")
    async with running_app(server) as client:
        res = await call(client, "tok-dash", "tools/call", {"name": "dashboards_get", "arguments": {"cluster": "self", "id": "x"}})
    assert res.json()["result"]["isError"] is True
    row = fakes["audit"][-1]
    assert row["after"]["tool"] == "dashboards_get" and row.get("result") == "failure" and str(status) in row.get("error", "")


@pytest.mark.asyncio
async def test_with_the_module_off_the_mcp_server_has_none_of_its_tools(fakes, modules_off):
    server = mcp_server.KubeastMCPServer(tool_server_url="http://tools")
    async with running_app(server) as client:
        assert not set(MODULE_READS) & set(tool_names(await call(client, "tok-dash", "tools/list")))
        res = await call(client, "tok-dash", "tools/call", {"name": "dashboards_search", "arguments": {"cluster": "self"}})
        assert res.json()["result"]["isError"] is True and "unknown tool" in res.json()["result"]["content"][0]["text"]


@pytest.mark.asyncio
async def test_module_on_adds_nine_reads_to_the_list_and_nothing_else_and_off_is_the_list_without_them(fakes, monkeypatch):
    """AG-4 count: the dashboards module's MCP reads are nine (the six of int4 and dashboards_panel_state,
    dashboards_analysis and dashboards_profiles), the rest of the list is the console's; off, the list is what it was before the module."""
    from tests.module_tools_on import forget, turn_on

    server = mcp_server.KubeastMCPServer(tool_server_url="http://tools")
    async with running_app(server) as client:
        monkeypatch.delenv("MODULE_AI_TOOLS", raising=False)
        monkeypatch.delenv("MODULES_ON", raising=False)
        forget()
        off = tool_names(await call(client, "tok-dash", "tools/list"))
        turn_on(monkeypatch)
        on = tool_names(await call(client, "tok-dash", "tools/list"))
        monkeypatch.delenv("MODULE_AI_TOOLS", raising=False)
        monkeypatch.delenv("MODULES_ON", raising=False)
        forget()
    assert sorted(set(on) - set(off)) == MODULE_READS and len(MODULE_READS) == 9
    assert set(off) <= set(on) and not any(n.startswith("dashboards_") for n in off)


@pytest.mark.asyncio
async def test_a_person_may_start_ten_pool_reading_calls_a_minute_over_mcp_and_the_eleventh_reads_nothing(fakes, modules_on, monkeypatch):
    from app.services.ai import module_ai_tools

    sent = []

    async def fake_call(tool, args, *, authorization, cluster, numbers=None, approved=False, statuses=None, readable=None):
        sent.append(tool.name)
        if statuses is not None:
            statuses.append(200)
        return "{}", None

    clock = [1000.0]
    monkeypatch.setattr(module_ai_tools, "call", fake_call)
    monkeypatch.setattr(mcp_server.mcp_limits, "LIMIT", mcp_server.mcp_limits.FanOutLimit(10, now=lambda: clock[0]))
    args = {"cluster": "self", "id": "00000000-0000-4000-8000-000000000001"}
    server = mcp_server.KubeastMCPServer(tool_server_url="http://tools")
    async with running_app(server) as client:
        for _ in range(10):
            res = await call(client, "tok-dash", "tools/call", {"name": "dashboards_panel_state", "arguments": args})
            assert res.json()["result"].get("isError") in (None, False)
        # another tool of the same person is not held by it, the same tool of another person neither
        assert (await call(client, "tok-dash", "tools/call", {"name": "dashboards_get", "arguments": args})).json()["result"].get("isError") in (None, False)
        refused = await call(client, "tok-dash", "tools/call", {"name": "dashboards_analysis", "arguments": {**args, "panel": "p"}})
        assert refused.json()["result"]["isError"] is True and "rate limited" in refused.json()["result"]["content"][0]["text"]
        clock[0] += 61
        again = await call(client, "tok-dash", "tools/call", {"name": "dashboards_analysis", "arguments": {**args, "panel": "p"}})
        assert again.json()["result"].get("isError") in (None, False)
    assert sent.count("dashboards_panel_state") == 10 and sent.count("dashboards_analysis") == 1
    row = [r for r in fakes["audit"] if r.get("error") == "rate_limited"]
    assert len(row) == 1 and row[0]["result"] == "failure" and row[0]["after"]["tool"] == "dashboards_analysis"


def test_the_words_chat_adds_to_a_reads_description_are_on_mcp_too(monkeypatch):
    from app.services.ai import tools as catalog, window_values

    for env in ("AI_ISSUES_ENDED_BY_OBJECT", "AI_CAUSE_DISCOVERY", "AI_SILENCE_SCOPE_ALL", "AI_WINDOW_VALUES"):
        monkeypatch.setenv(env, "true")
    listed = mcp_server._read_tools()
    said = {name: tool.description for name, tool in listed.items()}
    for words, name in [(catalog.ISSUES_ENDED_WORDS, "issues"), (catalog.ALERTS_SILENCE_SCOPE_WORDS, "alerts_list"),
                        (window_values.PROMETHEUS_METRICS_WORDS, "prometheus_metrics"), (window_values.TRACES_METRICS_WORDS, "traces_metrics")]:
        assert " ".join(words.split()) in said[name], name
