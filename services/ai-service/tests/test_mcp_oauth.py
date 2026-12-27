"""MCP OAuth sign-in (chart mcp.oauth.enabled): the 401 names the resource metadata and that document says where the
authorization server is. With it off the 401 is the plain one and no metadata route exists."""
from __future__ import annotations

import httpx
import pytest
from fastapi import HTTPException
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


async def post_with(monkeypatch, verifier, token="Bearer oauth-token"):
    for k in ("MCP_ENABLED", "MCP_OAUTH_ENABLED", "MCP_OAUTH_ISSUER"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("MCP_ENABLED", "true")
    server = mcp_server.KubeastMCPServer(tool_server_url="http://tools")
    app = Starlette(routes=[Route(mcp_server.MCP_PATH, mcp_server.build_mcp_app(server, verifier))])
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://kubeast") as client:
        return await client.post(mcp_server.MCP_PATH, json=BODY, headers={**HEADERS, "Authorization": token})


def _lookup_fails(monkeypatch, status):
    def decode(_token):
        raise HTTPException(status_code=status, detail="x", headers={"Retry-After": "5"} if status == 503 else None)

    monkeypatch.setattr(mcp_server, "decode_access_token", decode)


@pytest.mark.asyncio
async def test_a_token_that_cannot_be_checked_now_gets_503_with_retry_after(monkeypatch):
    _lookup_fails(monkeypatch, 503)
    res = await post_with(monkeypatch, mcp_server.KubeastTokenVerifier("http://auth.test"))
    assert res.status_code == 503
    assert res.headers["retry-after"] == "5"
    assert "www-authenticate" not in res.headers


@pytest.mark.asyncio
async def test_a_wrong_token_still_gets_401_invalid_token(monkeypatch):
    _lookup_fails(monkeypatch, 401)
    res = await post_with(monkeypatch, mcp_server.KubeastTokenVerifier("http://auth.test"))
    assert res.status_code == 401
    assert 'error="invalid_token"' in res.headers["www-authenticate"]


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


def _exchange(monkeypatch, outcome):
    """A verifier whose key exchange at auth-service answers `outcome`: a status, a 200 with that body, or an error raised."""
    verifier = mcp_server.KubeastTokenVerifier("http://auth.test")

    async def post(url, **kwargs):
        if isinstance(outcome, Exception):
            raise outcome
        if isinstance(outcome, str):
            return httpx.Response(200, text=outcome)
        return httpx.Response(outcome, json={"detail": "x"}, headers={"Retry-After": "7"} if outcome == 503 else {})

    monkeypatch.setattr(verifier._exchange, "post", post)
    return verifier


@pytest.mark.asyncio
@pytest.mark.parametrize("outcome, retry_after", [
    (httpx.ConnectError("refused"), "5"), (httpx.ReadTimeout("slow"), "5"), (500, "5"), (502, "5"), (503, "7"),
    (429, "5"), ("", "5"), ("<html>a proxy's page</html>", "5"), ("[]", "5"), ("{}", "5"),
    ('{"access_token": "t", "expires_in": "soon"}', "5"), ('{"access_token": "t", "expires_in": Infinity}', "5")],
    ids=["unreachable", "timeout", "500", "502", "503", "429", "200 empty", "200 page", "200 list", "200 no token", "200 no time", "200 endless"])
async def test_an_api_key_that_cannot_be_checked_now_gets_503_not_invalid_token(monkeypatch, outcome, retry_after):
    res = await post_with(monkeypatch, _exchange(monkeypatch, outcome), token="Bearer kbk_key")
    assert res.status_code == 503
    assert res.headers["retry-after"] == retry_after
    assert res.json()["error"] == "temporarily_unavailable"
    assert "www-authenticate" not in res.headers


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [400, 401, 403, 404])
async def test_an_api_key_that_auth_service_refuses_still_gets_401(monkeypatch, status):
    res = await post_with(monkeypatch, _exchange(monkeypatch, status), token="Bearer kbk_key")
    assert res.status_code == 401
    assert 'error="invalid_token"' in res.headers["www-authenticate"]
