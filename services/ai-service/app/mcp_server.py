"""MCP server: an external AI agent's way into the clusters, through Kubeast.

Claude Code, Cursor and the like connect to /api/v1/ai/mcp (Streamable HTTP)
with a Kubeast API key or access token instead of a kubeconfig. Every tool
call then runs as that user: the user's cluster role (tool-server impersonates
them), the read tools the chat offers, the same masking of what leaves for a
model, and an audit row (ai.mcp.call) per call — refused while the row cannot
be stored. Read tools; with MCP_WRITE_TOOLS and a Write-ceiling key, the chat's
write tools too (each call signed as its own approval). alert_investigate changes
no cluster, so it follows its button's permission and not that switch. Every call
also needs what a screen asks for it (app/services/ai/screen_permissions.py).
Console's tools, and the reads of a turned-on module (app/services/ai/module_ai_tools.py):
a module's read is the route its screen reads, called through the gateway with the
caller's token, so the module decides as it does for a screen. A module's writes
are the chat's (its approval card and checks), and a module that is off offers nothing.

Stateless with JSON responses: there is no session to hijack, any replica
answers, and the bearer token is checked on every request (MCP spec,
Security Best Practices). MCP_ENABLED (chart `mcp.enabled`) mounts it.
"""
from __future__ import annotations

import copy
import hashlib
import json
import logging
import os
import time
import uuid
from typing import Any, Dict, Iterable, List, Optional

import anyio
import jsonschema
from fastapi import HTTPException
from pydantic import AnyHttpUrl
from mcp.server.auth.middleware.auth_context import AuthContextMiddleware, get_access_token
from mcp.server.auth.middleware.bearer_auth import BearerAuthBackend, RequireAuthMiddleware
from mcp.server.auth.provider import AccessToken
from mcp.server.mcpserver import Context, MCPServer
from mcp.server.transport_security import TransportSecuritySettings
from mcp.types import CallToolResult, TextContent, Tool, ToolAnnotations
from starlette.authentication import AuthenticationError
from starlette.datastructures import MutableHeaders
from starlette.middleware.authentication import AuthenticationMiddleware
from starlette.requests import HTTPConnection
from starlette.responses import JSONResponse, Response
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.security import TokenPayload, decode_access_token, hop_headers, is_oauth_marked
from app.services.ai.permissions import app_permission_error, missing_permissions, namespace_scope_error, token_may_call
from app.services.ai import features as feature_gate
from app.services.ai import dashboard_panel_state, mcp_limits, module_ai_tools
from app.services.ai.access import with_mode
from app.services.ai.debug_dump import public_error, safe_error
from app.services.ai import charts, trace_insights, window_values
from app.services.ai.tools import CONSOLE, anomaly_rank_on, module_tools, offer_alert_routing, offer_call_graph, offer_cause_discovery, offer_client_latency, offer_edge_gap, offer_ended_and_silence_scope, offer_quiet_changes, offer_fault_onset, offer_log_read_whole, offer_result_details, offer_result_shapes, offer_node_neighbors, offer_timeline_changes
from app.services.k8s_client import K8sServiceClient
from app.services.approval_token import ApprovalTokenUnavailable, sign as sign_approval
from app.services.audit_target import EXEC_TOOL, pod_exec_row, tool_target, write_tool_input
from app.services.audit_writer import AuditUnavailable, fail_closed_enabled, require_audit_ready, write_audit
from app.services.tool_whitelists import write_approval_required
from app.services.http_shared import ScopedClient
from app.services.tool_server_client import ToolServerClient

logger = logging.getLogger(__name__)

from app.mcp_flags import MCP_PATH, mcp_enabled, mcp_oauth_issuer, mcp_write_tools_enabled, resource_metadata_url  # noqa: F401 — re-exported for callers and tests

MCP_PERMISSION = "ai.mcp.use"
AUDIT_ACTION = "ai.mcp.call"
LIST_CLUSTERS_TOOL = "list_clusters"
API_KEY_PREFIX = "kbk_"
# An exchanged API-key token is reused for this long at most (the token itself
# lives longer); revoking the key refuses the next exchange.
EXCHANGE_CACHE_SECONDS = 60  # a granted access request shows up on the next exchange

AUTH_SERVICE_URL = os.getenv("AUTH_SERVICE_URL", "http://auth-service:8004").rstrip("/")


# ---------------------------------------------------------------------------
# Tools: the chat's read tools, each with a required `cluster` argument.

READ_ONLY = ToolAnnotations(read_only_hint=True, destructive_hint=False, idempotent_hint=True, open_world_hint=False)

CLUSTER_ARG = {"type": "string", "description": "Cluster id, from list_clusters."}


def _with_cluster(parameters: Dict[str, Any]) -> Dict[str, Any]:
    schema = copy.deepcopy(parameters or {"type": "object", "properties": {}})
    schema.setdefault("type", "object")
    schema.setdefault("properties", {})["cluster"] = CLUSTER_ARG
    schema["required"] = [*[r for r in schema.get("required", []) if r != "cluster"], "cluster"]
    schema["additionalProperties"] = False
    return schema


READ_ENTRIES: Dict[str, Dict[str, Any]] = {}  # the chat-shaped entry of each read tool, as the store words are applied to it


def _read_tools(entries: Optional[Dict[str, Dict[str, Any]]] = None) -> Dict[str, Tool]:
    tools: Dict[str, Tool] = {}
    for entry in window_values.offer_window_values(trace_insights.offer_insights(offer_ended_and_silence_scope(offer_alert_routing(offer_log_read_whole(offer_cause_discovery(offer_edge_gap(offer_node_neighbors(offer_client_latency(offer_call_graph(offer_fault_onset(offer_result_shapes(
            offer_result_details(offer_quiet_changes(offer_timeline_changes(module_tools("metrics", "reads", "admin_reads", "previews", modules=CONSOLE)))))))))))))))):
        fn = entry["function"]
        if fn["name"] == "anomaly_rank" and not anomaly_rank_on():
            continue  # listed only where it is turned on (ANOMALY_RANK_ENABLED)
        if entries is not None:
            entries[fn["name"]] = entry
        fn = charts.without_graphs([entry])[0]["function"]  # no MCP client is shown a graph
        tools[fn["name"]] = Tool(
            name=fn["name"],
            description=" ".join(str(fn.get("description", "")).split()),
            input_schema=_with_cluster(fn.get("parameters")),
            annotations=READ_ONLY,
        )
    return tools


READ_TOOLS: Dict[str, Tool] = _read_tools(READ_ENTRIES)


def _module_read_tools(token: str) -> Dict[str, Tool]:
    """The reads of the modules that are turned on now, besides console's (read at each call: a module off has none).
    A token made for an OAuth grant gets none: a module's tool goes through the gateway, which refuses such a token."""
    tools: Dict[str, Tool] = {}
    if is_oauth_marked(token):
        return tools
    for entry in module_tools("reads", modules=module_ai_tools.turned_on()):
        fn = entry["function"]
        tools[fn["name"]] = Tool(
            name=fn["name"],
            description=" ".join(str(fn.get("description", "")).split()),
            input_schema=_with_cluster(fn.get("parameters")),
            annotations=READ_ONLY,
        )
    return tools

# The chat's write tools (the turned-on modules' writes, app/services/ai/tools.py), offered only
# when MCP_WRITE_TOOLS is on and the token holds ai.tool.<name> somewhere, and for
# Pod exec the screen's permission too — a key with a Read ceiling carries neither
# that nor ai.mcp.use, one with a Write ceiling not the exec permission. No approval step: the
# user's own permissions (or a granted access request) and the Argo CD guard
# apply, and the annotations tell the client which calls change the cluster.
WRITE_NON_DESTRUCTIVE = frozenset({"k8s_annotate_resource", "k8s_remove_annotation", "k8s_label_resource", "k8s_remove_label",
                                   "k8s_cordon_node", "k8s_cronjob_suspend", "k8s_cronjob_trigger"})


def _write_tools() -> Dict[str, Tool]:
    tools: Dict[str, Tool] = {}
    for entry in module_tools("writes", modules=CONSOLE):
        fn = entry["function"]
        tools[fn["name"]] = Tool(
            name=fn["name"],
            description=" ".join(str(fn.get("description", "")).split()),
            input_schema=_with_cluster(fn.get("parameters")),
            annotations=ToolAnnotations(
                read_only_hint=False,
                destructive_hint=fn["name"] not in WRITE_NON_DESTRUCTIVE,
                idempotent_hint=False,
                open_world_hint=False,
            ),
        )
    return tools


WRITE_TOOLS: Dict[str, Tool] = _write_tools()


def _action_tools() -> Dict[str, Tool]:
    tools: Dict[str, Tool] = {}
    for entry in module_tools("actions", modules=CONSOLE):
        fn = entry["function"]
        tools[fn["name"]] = Tool(
            name=fn["name"],
            description=" ".join(str(fn.get("description", "")).split()),
            input_schema=_with_cluster(fn.get("parameters")),
            annotations=ToolAnnotations(read_only_hint=False, destructive_hint=False, idempotent_hint=True, open_world_hint=False),
        )
    return tools


# Start something in Kubeast and change no cluster, so MCP_WRITE_TOOLS does not decide them: the screen's permission does.
ACTION_TOOLS: Dict[str, Tool] = _action_tools()

REQUEST_ACCESS_TOOL = "request_access"
REQUEST_ACCESS = Tool(
    name=REQUEST_ACCESS_TOOL,
    description=(
        "Ask a Kubeast admin for a temporary role on a cluster (access request). Use it when a write tool answers "
        "forbidden; once approved, calls within that role work for the granted hours. Needs cluster, role (usually Write), "
        "duration_minutes and a reason."
    ),
    input_schema={
        "type": "object",
        "properties": {
            "cluster": CLUSTER_ARG,
            "role": {"type": "string", "description": "Role to request, e.g. Write."},
            "duration_minutes": {"type": "integer", "minimum": 1, "description": "How long the role is needed (auth-service caps it)."},
            "reason": {"type": "string", "minLength": 3, "description": "Why — shown to the approver."},
        },
        "required": ["cluster", "role", "duration_minutes", "reason"],
        "additionalProperties": False,
    },
    annotations=ToolAnnotations(read_only_hint=False, destructive_hint=False, idempotent_hint=False, open_world_hint=False),
)

LIST_CLUSTERS = Tool(
    name=LIST_CLUSTERS_TOOL,
    description="Clusters you can reach through Kubeast, with the tools you may call in each. Call this first; every other tool needs a cluster id.",
    input_schema={"type": "object", "properties": {}, "additionalProperties": False},
    annotations=READ_ONLY,
)


# ---------------------------------------------------------------------------
# Who is calling: a Kubeast access token, or an API key exchanged for one.

def _payload_to_claims(payload: TokenPayload) -> Dict[str, Any]:
    return {
        "email": payload.email,
        "role": payload.role,
        "matrix": {cid: list(perms) for cid, perms in payload.matrix.items()},
        "ns": {cid: list(ns) for cid, ns in (payload.namespaces or {}).items()},
        "akid": payload.api_key_id,
    }


def payload_of(token: AccessToken) -> TokenPayload:
    claims = token.claims or {}
    matrix = {cid: tuple(perms) for cid, perms in (claims.get("matrix") or {}).items()}
    return TokenPayload(
        user_id=token.subject or "",
        role=str(claims.get("role") or "read"),
        email=str(claims.get("email") or ""),
        permissions=matrix.get("*", ()),
        matrix=matrix,
        api_key_id=str(claims.get("akid") or ""),
        namespaces={cid: tuple(v) for cid, v in (claims.get("ns") or {}).items() if v},
    )


class TokenUnverifiable(AuthenticationError):
    """The token could not be checked right now (auth-service cannot answer): not a verdict on the token. The app answers it
    with 503 and Retry-After, where an unknown or wrong token gets the SDK's 401."""

    def __init__(self, retry_after: str):
        super().__init__("Session could not be checked; try again")
        self.retry_after = retry_after


def _unverifiable_answer(conn: HTTPConnection, exc: Exception) -> Response:
    if isinstance(exc, TokenUnverifiable):
        return JSONResponse(
            {"error": "temporarily_unavailable", "error_description": str(exc)},
            status_code=503,
            headers={"Retry-After": exc.retry_after},
        )
    return JSONResponse({"error": "invalid_token"}, status_code=400)


class KubeastTokenVerifier:
    """TokenVerifier for the SDK's bearer middleware.

    A `kbk_` API key is exchanged at auth-service for the short access token
    every service validates (the exchange is audited there); the token is then
    verified like any other — signature, audience, expiry, token version.
    """

    def __init__(self, auth_service_url: str = AUTH_SERVICE_URL):
        self._exchange = ScopedClient(auth_service_url, timeout=10.0)
        self._cache: Dict[str, tuple[str, float]] = {}

    async def verify_token(self, token: str) -> AccessToken | None:
        token = token.strip()
        if not token:
            return None
        is_key = token.startswith(API_KEY_PREFIX)
        jwt_token = token
        payload: Optional[TokenPayload] = None
        for attempt in (0, 1):
            if is_key:
                jwt_token = await self._exchange_api_key(token, fresh=attempt == 1)
                if not jwt_token:
                    return None
            try:
                payload = await anyio.to_thread.run_sync(decode_access_token, jwt_token)
                break
            except HTTPException as e:
                if e.status_code == 503:
                    raise TokenUnverifiable((e.headers or {}).get("Retry-After", "5")) from e
                # A cached exchange goes stale when auth-service revokes the user's
                # tokens (a role change, an approved access request): exchange once
                # more so the new permissions apply now, not after the cache TTL.
                if not is_key or attempt == 1:
                    return None
        if payload is None:
            return None
        if payload.role == "Pending":
            return None
        return AccessToken(
            token=jwt_token,
            client_id=f"api_key:{payload.api_key_id}" if payload.api_key_id else "session",
            scopes=[],
            subject=payload.user_id,
            claims=_payload_to_claims(payload),
        )

    async def _exchange_api_key(self, key: str, fresh: bool = False) -> Optional[str]:
        cache_key = hashlib.sha256(key.encode()).hexdigest()
        cached = self._cache.get(cache_key)
        now = time.monotonic()
        if cached and cached[1] > now and not fresh:
            return cached[0]
        try:
            res = await self._exchange.post("/api/v1/auth/token", headers={"Authorization": f"Bearer {key}"})
        except Exception as e:  # network: the key cannot be checked, which is no verdict on it
            logger.warning("mcp: api key exchange failed: %s", e)
            raise TokenUnverifiable("5") from e
        if 400 <= res.status_code < 500 and res.status_code not in (408, 429):
            self._cache.pop(cache_key, None)
            return None
        try:
            data = res.json() if res.status_code == 200 else {}
            jwt_token, expires_in = str(data.get("access_token") or ""), int(data.get("expires_in") or EXCHANGE_CACHE_SECONDS)
        except (ValueError, TypeError, AttributeError, OverflowError):  # a 200 that is no exchange answer (a proxy's page)
            jwt_token = ""
        if not jwt_token:  # 5xx, a limit or an unreadable answer: no verdict on the key either
            logger.warning("mcp: api key exchange failed: auth-service answered %s without a token", res.status_code)
            raise TokenUnverifiable(res.headers.get("Retry-After", "5"))
        ttl = min(EXCHANGE_CACHE_SECONDS, expires_in)
        self._cache[cache_key] = (jwt_token, now + max(ttl - 5, 1))
        return jwt_token


# ---------------------------------------------------------------------------
# The server.

def _text(text: str, *, error: bool = False) -> CallToolResult:
    return CallToolResult(content=[TextContent(type="text", text=text)], is_error=error)


def _may_use_mcp(payload: TokenPayload, cluster: Optional[str] = None) -> bool:
    if cluster is not None:
        return payload.has_permission_for_cluster(MCP_PERMISSION, cluster)
    if payload.has_permission(MCP_PERMISSION):
        return True
    return any(payload.has_permission_for_cluster(MCP_PERMISSION, cid) for cid in payload.matrix if cid != "*")


def _tools_allowed_in(payload: TokenPayload, cluster: str, token: str) -> List[str]:
    if not _may_use_mcp(payload, cluster):
        return []
    names = [name for name in (*READ_TOOLS, *_module_read_tools(token), *ACTION_TOOLS) if token_may_call(payload, cluster, name)]
    if mcp_write_tools_enabled():
        names += [name for name in WRITE_TOOLS if token_may_call(payload, cluster, name)]
    return names


def _store_view(names: List[str], features: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """What the chat does for a cluster's trace and log store (features.offer_jaeger_store / offer_victorialogs_store), as list_clusters says it:
    the names left, the tools whose words differ, and the store kinds. Nothing differs on a cluster with Tempo and Loki."""
    entries = [READ_ENTRIES[n] for n in names if n in READ_ENTRIES]
    offered = charts.without_graphs(feature_gate.offer_victorialogs_store(feature_gate.offer_jaeger_store(entries, features), features))
    left = {e["function"]["name"]: e["function"] for e in offered}
    words = {n: " ".join(str(fn.get("description", "")).split()) for n, fn in left.items()}
    out: Dict[str, Any] = {"names": [n for n in names if n not in READ_ENTRIES or n in left]}
    changed = {n: d for n, d in words.items() if d != READ_TOOLS[n].description}
    if changed:
        out["descriptions"] = changed
    # the words of an argument that differ from the tool's own (VictoriaLogs' logql and selector), per tool and argument
    args: Dict[str, Dict[str, str]] = {}
    for n, fn in left.items():
        own = (READ_ENTRIES[n]["function"].get("parameters") or {}).get("properties") or {}
        for arg, spec in ((fn.get("parameters") or {}).get("properties") or {}).items():
            was = (own.get(arg) or {}).get("description")
            if isinstance(spec, dict) and spec.get("description") != was:
                args.setdefault(n, {})[arg] = " ".join(str(spec.get("description", "")).split())
    if args:
        out["parameters"] = args
    if ((features or {}).get("traceStore") or {}).get("backend") == "jaeger":
        out["trace_store"] = "jaeger"
    if ((features or {}).get("logSearch") or {}).get("backend") == "victorialogs":
        out["log_store"] = "victorialogs"
    return out


def _callable_anywhere(payload: TokenPayload, names: Iterable[str]) -> List[str]:
    """The tools a call could pass in at least one cluster of the token's matrix: the list says what a call answers."""
    clusters = [c for c in payload.matrix if c != "*"] or ["*"]
    return [name for name in names if feature_gate.permitted_anywhere(name, payload)
            and any(_may_use_mcp(payload, c) and token_may_call(payload, c, name) for c in clusters)]


def _write_tools_anywhere(payload: TokenPayload) -> List[str]:
    """Write tools the token may call in at least one cluster of its matrix."""
    if not mcp_write_tools_enabled():
        return []
    return _callable_anywhere(payload, WRITE_TOOLS)


def _http_meta(context: Optional[Context]) -> Dict[str, str]:
    headers = (context.headers if context is not None else None) or {}
    request = getattr(getattr(context, "request_context", None), "request", None)
    client = getattr(request, "client", None)
    ip = str(headers.get("x-real-ip", "")).strip() or (getattr(client, "host", "") or "")
    return {
        "ip": ip,
        "user_agent": str(headers.get("user-agent", "")),
        "request_id": str(headers.get("x-request-id", "")),
    }


class KubeastMCPServer(MCPServer):
    """Lists and runs the chat's read tools for the authenticated user.

    The tool catalogue is the chat's (app/services/ai/tools.py), so the two
    never drift; a tool runs through tool-server with the user's own token,
    which impersonates the user in the cluster and masks the result.
    """

    def __init__(self, tool_server_url: Optional[str] = None, auth_service_url: str = AUTH_SERVICE_URL):
        super().__init__(
            name="Kubeast",
            instructions=(
                "Kubernetes clusters through Kubeast, as the signed-in user. Call list_clusters first and pass "
                "its cluster id to every other tool. Secret values are masked; a tool that changes the cluster is "
                "offered only when this server and your key allow writes."
            ),
        )
        self._tool_server_url = tool_server_url
        self._clusters = ScopedClient(auth_service_url, timeout=10.0)

    async def list_tools(self) -> list[Tool]:
        token = get_access_token()
        if token is None:
            return []
        payload = payload_of(token)
        if not _may_use_mcp(payload):
            # Nothing to call yet; with write tools on the agent may still ask for a role.
            return [REQUEST_ACCESS] if mcp_write_tools_enabled() else []
        reads = {**READ_TOOLS, **_module_read_tools(token.token), **ACTION_TOOLS}
        tools = [LIST_CLUSTERS, *(reads[n] for n in _callable_anywhere(payload, reads)), *(WRITE_TOOLS[n] for n in _write_tools_anywhere(payload))]
        if mcp_write_tools_enabled():
            tools.append(REQUEST_ACCESS)
        return tools

    async def call_tool(self, name: str, arguments: dict[str, Any], context: Context | None = None) -> CallToolResult:  # type: ignore[override]
        token = get_access_token()
        if token is None:
            return _text("authentication required", error=True)
        payload = payload_of(token)
        if name == LIST_CLUSTERS_TOOL:
            return await self._list_clusters(token, payload)
        if name == REQUEST_ACCESS_TOOL and mcp_write_tools_enabled():
            return await self._request_access(token, payload, dict(arguments or {}), context)
        tool = READ_TOOLS.get(name) or _module_read_tools(token.token).get(name) or ACTION_TOOLS.get(name) or (WRITE_TOOLS.get(name) if mcp_write_tools_enabled() else None)
        if tool is None:
            return _text(f"unknown tool: {name}", error=True)
        is_write = name in WRITE_TOOLS

        args = dict(arguments or {})
        cluster = args.get("cluster")
        if not isinstance(cluster, str) or not cluster.strip():
            return _text("cluster is required: call list_clusters and pass a cluster id", error=True)
        cluster = cluster.strip()
        args["cluster"] = cluster
        try:
            jsonschema.validate(instance=args, schema=tool.input_schema)
        except jsonschema.ValidationError as e:
            return _text(f"invalid arguments: {e.message}", error=True)

        meta = _http_meta(context)
        target = tool_target(name, args)
        audit: Dict[str, Any] = {
            "action": AUDIT_ACTION,
            "actor_user_id": payload.user_id,
            "actor_email": payload.email,
            "target_type": target.type,
            "target_id": target.id,
            "namespace": target.namespace,
            "cluster": cluster,
            "request_ip": meta["ip"],
            "user_agent": meta["user_agent"],
            "request_id": meta["request_id"],
            "path": MCP_PATH,
        }
        after: Dict[str, Any] = {
            "tool": name,
            "write": is_write,
            "resource_type": args.get("resource_type"),
            "credential": {"type": "api_key" if payload.api_key_id else "session", "akid": payload.api_key_id or None},
            "client": meta["user_agent"],
        }
        if target.objects:
            after["objects"] = target.objects
        tool_input = write_tool_input(name, args)
        after.update(tool_input)

        if not (_may_use_mcp(payload, cluster) and payload.has_permission_for_cluster(f"ai.tool.{name}", cluster)):
            reason = f"forbidden: {name} is not granted to you in cluster {cluster}"
            await write_audit(**audit, after=after, result="failure", error="forbidden")
            return _text(reason, error=True)
        if reason := app_permission_error(payload, cluster, name, args):
            await write_audit(**audit, after=after, result="failure", error=f"forbidden: {', '.join(missing_permissions(payload, cluster, name, args)) or 'not on record'}")
            return _text(reason, error=True)
        if reason := namespace_scope_error(payload, cluster, name, args):
            await write_audit(**audit, after=after, result="failure", error="forbidden: namespace scope")
            return _text(reason, error=True)

        # The row is a precondition for a sensitive read (pod logs, describe):
        # no store, no call.
        try:
            await require_audit_ready()
        except AuditUnavailable as e:
            return _text(f"audit unavailable: {public_error(e)}", error=True)

        # tool-server's approval gate (AI_WRITE_APPROVAL) exists for the chat, where
        # the model picks the call and the user approves it in a card. Here the
        # agent calls under the user's own key and the MCP client confirms
        # destructive calls, so the server signs the approval per call.
        headers: Optional[Dict[str, str]] = None
        if is_write and write_approval_required():
            approval_id = f"mcp-{uuid.uuid4().hex}"
            try:
                headers = {"X-Kubeast-Approval-Id": approval_id, "X-Kubeast-Approval-Token": sign_approval(approval_id, payload.user_id, cluster, name, args)}
            except ApprovalTokenUnavailable as e:
                await write_audit(**audit, after=after, result="failure", error=str(e))
                return _text(f"write tools are not available: {e}", error=True)
            after["approval_id"] = approval_id
        # The row the terminal writes, so a search or a sink filter on exec finds this one too.
        exec_row = {**audit, **pod_exec_row(args, tool_input, approval_id=after.get("approval_id"))} if name == EXEC_TOOL else None

        module_tool = module_ai_tools.get(name)
        if module_tool is not None:
            if name in dashboard_panel_state.FAN_OUT_TOOLS and (wait := mcp_limits.LIMIT.take(payload.user_id)) is not None:
                # reads through the query pool for a person: this many calls a minute (S12 load 3); the call reads nothing
                after["status"] = 429
                await write_audit(**audit, after=after, result="failure", error="rate_limited")
                return _text(f"rate limited: at most {mcp_limits.CALLS_PER_MINUTE} {name} calls a minute for one person; try again in {wait} s", error=True)
            # A turned-on module's read: its route through the gateway as the caller; the module checks it as a screen's
            statuses: List[int] = []
            # The call was asked for one cluster; a dashboard it reads may be scoped to another.
            readable = None if payload.has_permission(MCP_PERMISSION) else (lambda other: _may_use_mcp(payload, other))
            if readable is not None:
                readable.refused = []  # the clusters a read of a dashboard was refused for (module_ai_tools.refused)
            try:
                content, masked = await module_ai_tools.call(module_tool, args, authorization=f"Bearer {token.token}", cluster=cluster, statuses=statuses,
                                                            readable=readable)
            except Exception as e:
                error = safe_error(e) or e.__class__.__name__
                await write_audit(**audit, after=after, result="failure", error=error[:500])
                return _text(public_error(e) or e.__class__.__name__, error=True)
            after["redacted"] = masked
            if statuses and not 200 <= statuses[-1] < 300:
                # the module's own refusal (403, 404, ...) is a failed call, as tool-server's is for a console tool
                after["status"] = statuses[-1]
                # the refusal made here for the dashboard's cluster reads as the module's 404 to the caller, not in the row
                why = "answered as not found: no ai.mcp.use on the dashboard's cluster" \
                    if getattr(readable, "refused", None) else f"module answered {statuses[-1]}"
                await write_audit(**audit, after=after, result="failure", error=why)
                return _text(content, error=True)
            stored = await write_audit(**audit, after=after)
            if stored is False and fail_closed_enabled():
                return _text("audit unavailable: the call could not be recorded, so its answer is withheld", error=True)
            return _text(content)

        client = ToolServerClient(authorization=f"Bearer {token.token}", base_url=self._tool_server_url)
        try:
            content = await client.call_tool(name, args, headers=headers)
        except Exception as e:
            error = safe_error(e) or e.__class__.__name__
            after["redacted"] = client.last_redacted
            after["access"] = with_mode(client.last_access, name)
            after["requests"] = client.last_requests
            await write_audit(**audit, after=after, result="failure", error=error[:500])
            if exec_row:
                await write_audit(**exec_row, result="failure", error=error[:500])
            return _text(public_error(e) or e.__class__.__name__, error=True)
        after["redacted"] = client.last_redacted
        after["access"] = with_mode(client.last_access, name)
        after["requests"] = client.last_requests
        stored = await write_audit(**audit, after=after)
        if exec_row:
            await write_audit(**exec_row)
        if stored is False and not is_write and fail_closed_enabled():
            # As on the screens, a read nobody could find later gives no answer. A write has happened, so it keeps its own.
            return _text("audit unavailable: the call could not be recorded, so its answer is withheld", error=True)
        return _text(content)

    async def _request_access(self, token: AccessToken, payload: TokenPayload, args: Dict[str, Any], context: Optional[Context]) -> CallToolResult:
        """File an access request as the user. auth-service decides (feature on,
        escalation only, ceiling role, duration cap, one pending per cluster); no
        ai.mcp.use check here, since the requester usually lacks it in that very
        cluster. The agent retries after an admin approves — the granted role
        reaches the key on its next exchange (EXCHANGE_CACHE_SECONDS). Audited
        here and, by auth-service, as access.request.create."""
        try:
            jsonschema.validate(instance=args, schema=REQUEST_ACCESS.input_schema)
        except jsonschema.ValidationError as e:
            return _text(f"invalid arguments: {e.message}", error=True)
        cluster = str(args["cluster"]).strip()
        meta = _http_meta(context)
        audit: Dict[str, Any] = {
            "action": AUDIT_ACTION,
            "actor_user_id": payload.user_id,
            "actor_email": payload.email,
            "target_type": "access_request",
            "target_id": cluster,
            "cluster": cluster,
            "request_ip": meta["ip"],
            "user_agent": meta["user_agent"],
            "request_id": meta["request_id"],
            "path": MCP_PATH,
        }
        after: Dict[str, Any] = {
            "tool": REQUEST_ACCESS_TOOL,
            "write": False,
            "role": args["role"],
            "duration_minutes": args["duration_minutes"],
            "credential": {"type": "api_key" if payload.api_key_id else "session", "akid": payload.api_key_id or None},
            "client": meta["user_agent"],
        }
        try:
            await require_audit_ready()
        except AuditUnavailable as e:
            return _text(f"audit unavailable: {public_error(e)}", error=True)
        try:
            res = await self._clusters.post(
                "/api/v1/auth/access-requests",
                json={"cluster_id": cluster, "role": args["role"], "duration_minutes": int(args["duration_minutes"]), "reason": str(args["reason"])},
                headers={"Authorization": f"Bearer {token.token}", "X-Requested-With": "XMLHttpRequest", **hop_headers(token.token)},
            )
            body = res.json() if res.content else {}
            if res.status_code >= 400:
                detail = str((body or {}).get("detail") or (body or {}).get("error") or res.text)[:300]
                await write_audit(**audit, after=after, result="failure", error=f"{res.status_code}: {detail}")
                return _text(f"access request refused ({res.status_code}): {detail}", error=True)
        except Exception as e:
            await write_audit(**audit, after=after, result="failure", error=str(e)[:500])
            return _text(f"access request failed: {public_error(e)}", error=True)
        after["request_id"] = (body or {}).get("id")
        await write_audit(**audit, after=after)
        return _text(json.dumps({"status": "pending", "request": body, "note": "an admin approves it in Kubeast → Access Requests; retry the call afterwards (takes effect within a minute)"}, ensure_ascii=False))

    async def _list_clusters(self, token: AccessToken, payload: TokenPayload) -> CallToolResult:
        try:
            # accessibleOnly: the clusters the caller holds a grant on (the admin-only
            # listing without it answers 403 for everyone else).
            res = await self._clusters.get(
                "/api/v1/clusters", params={"accessibleOnly": "true"}, headers={"Authorization": f"Bearer {token.token}", **hop_headers(token.token)}
            )
            res.raise_for_status()
            items = (res.json() or {}).get("items") or []
        except Exception as e:
            return _text(f"could not list clusters: {public_error(e)}", error=True)
        out = []
        for item in items:
            cid = str(item.get("id") or "")
            if not cid:
                continue
            tools = _tools_allowed_in(payload, cid, token.token)
            features = None
            if any(feature_gate.gated(name) for name in tools):
                # Feature tools only where that cluster serves them (k8s-service /features, as the caller)
                # and where the caller holds what k8s-service will ask for.
                if any(name in feature_gate.GATES and feature_gate.permitted(name, payload, cid) for name in tools):
                    features = await feature_gate.fetch_features(K8sServiceClient(authorization=f"Bearer {token.token}", cluster_name=cid), cid)
                tools = feature_gate.gated_names(tools, features, cid, payload)
            stores = _store_view(tools, features) if features is not None else {"names": tools}
            entry = {
                "id": cid,
                "display_name": item.get("display_name") or cid,
                "mode": item.get("mode"),
                "mcp": bool(stores["names"]),
                "tools": stores["names"],
                "namespaces": list(payload.namespaces.get(cid, ())) or None,
            }
            for key in ("trace_store", "log_store"):
                if key in stores:
                    entry[key] = stores[key]
            if "descriptions" in stores:
                entry["tool_descriptions"] = stores["descriptions"]
            if "parameters" in stores:
                entry["tool_parameters"] = stores["parameters"]
            out.append(entry)
        return _text(json.dumps({"clusters": out}, ensure_ascii=False))


def build_mcp_app(server: KubeastMCPServer, verifier: Optional[KubeastTokenVerifier] = None) -> ASGIApp:
    """The ASGI app for MCP_PATH: bearer auth around the SDK's Streamable HTTP app.

    The SDK's own auth setup also advertises an OAuth authorization server
    (RFC 9728 metadata); the same middleware is stacked here without it. A
    missing or invalid token gets a plain 401, unless the chart's
    mcp.oauth.enabled is on: then the 401 carries resource_metadata, and
    main.py serves that document (auth-service is the authorization server).
    """
    inner = server.streamable_http_app(
        streamable_http_path=MCP_PATH,
        json_response=True,
        stateless_http=True,
        # Host/Origin checks guard local servers that trust the caller; this one
        # sits behind the gateway and trusts nothing but the bearer token.
        transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=False),
    )
    verifier = verifier or KubeastTokenVerifier()
    # With OAuth sign-in on, the 401 names the resource metadata (RFC 9728 §5.1) so a client can find the
    # authorization server; with it off the 401 is the plain one as before.
    issuer = mcp_oauth_issuer()
    metadata_url = AnyHttpUrl(resource_metadata_url(issuer)) if issuer else None
    return AuthenticationMiddleware(
        AuthContextMiddleware(RequireAuthMiddleware(_as_the_chat_streams(inner), required_scopes=[], resource_metadata_url=metadata_url)),
        backend=BearerAuthBackend(verifier),
        on_error=_unverifiable_answer,
    )


def _as_the_chat_streams(inner: ASGIApp) -> ASGIApp:
    """The SDK's event stream (a GET that accepts one) goes out with the chat's headers (app/api.py): no-store, so nothing
    in front keeps it, and its charset. A JSON answer sends no Cache-Control and takes the gateway's no-store."""

    async def answer(scope: Scope, receive: Receive, send: Send) -> None:
        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                if headers.get("content-type", "").startswith("text/event-stream"):
                    headers["Content-Type"] = "text/event-stream; charset=utf-8"
                    headers["Cache-Control"] = "no-store, no-transform"
            await send(message)

        await inner(scope, receive, send_with_headers)

    return answer
