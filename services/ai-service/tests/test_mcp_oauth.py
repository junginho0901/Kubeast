"""MCP OAuth sign-in (chart mcp.oauth.enabled): the 401 names the resource metadata and that document says where the
authorization server is. With it off the 401 is the plain one and no metadata route exists."""
from __future__ import annotations

import httpx
import pytest
from starlette.applications import Starlette
from starlette.routing import Route

from app import mcp_flags, mcp_server

ISSUER = "https://kubeast.example.com"
BODY = {"jsonrpc": "2.0", "id": 1, "method": "tools/list"}
HEADERS = {"Accept": "application/json, text/event-stream", "Content-Type": "application/json"}


class NoToken:
    async def verify_token(self, token):
        return None


async def unauthenticated(monkeypatch, **env):
    for k in ("MCP_ENABLED", "MCP_OAUTH_ENABLED", "MCP_OAUTH_ISSUER"):
        monkeypatch.delenv(k, raising=False)
    for k, v in env.items():
        monkeypatch.setenv(k, v)
    server = mcp_server.KubeastMCPServer(tool_server_url="http://tools")
    asgi = mcp_server.build_mcp_app(server, NoToken())
    app = Starlette(routes=[Route(mcp_server.MCP_PATH, asgi)])
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://kubeast") as client:
        return await client.post(mcp_server.MCP_PATH, json=BODY, headers=HEADERS)


@pytest.mark.asyncio
async def test_401_names_the_resource_metadata_when_oauth_is_on(monkeypatch):
    res = await unauthenticated(monkeypatch, MCP_ENABLED="true", MCP_OAUTH_ENABLED="true", MCP_OAUTH_ISSUER=ISSUER + "/")
    assert res.status_code == 401
    header = res.headers["www-authenticate"]
    assert header.startswith("Bearer")
    assert f'resource_metadata="{ISSUER}/.well-known/oauth-protected-resource/api/v1/ai/mcp"' in header


@pytest.mark.asyncio
async def test_401_is_the_plain_one_when_oauth_is_off(monkeypatch):
    res = await unauthenticated(monkeypatch, MCP_ENABLED="true")
    assert res.status_code == 401
    assert "resource_metadata" not in res.headers["www-authenticate"]
    # on without an issuer is off as well
    res = await unauthenticated(monkeypatch, MCP_ENABLED="true", MCP_OAUTH_ENABLED="true")
    assert "resource_metadata" not in res.headers["www-authenticate"]


def test_issuer_is_empty_unless_mcp_and_oauth_are_both_on(monkeypatch):
    for k in ("MCP_ENABLED", "MCP_OAUTH_ENABLED", "MCP_OAUTH_ISSUER"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("MCP_OAUTH_ISSUER", ISSUER)
    monkeypatch.setenv("MCP_OAUTH_ENABLED", "true")
    assert mcp_flags.mcp_oauth_issuer() == ""
    monkeypatch.setenv("MCP_ENABLED", "true")
    assert mcp_flags.mcp_oauth_issuer() == ISSUER


def test_protected_resource_metadata_names_the_mcp_address_and_one_server():
    doc = mcp_flags.protected_resource_metadata(ISSUER)
    assert doc["resource"] == ISSUER + "/api/v1/ai/mcp"
    assert doc["authorization_servers"] == [ISSUER]
    assert doc["bearer_methods_supported"] == ["header"]
    assert doc["scopes_supported"] == ["mcp:read"]


def test_protected_resource_metadata_offers_write_only_with_the_write_tools(monkeypatch):
    monkeypatch.setenv("MCP_WRITE_TOOLS", "true")
    assert mcp_flags.protected_resource_metadata(ISSUER)["scopes_supported"] == ["mcp:read", "mcp:write"]
