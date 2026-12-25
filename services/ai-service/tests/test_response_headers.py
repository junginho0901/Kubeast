"""What ai-service sends itself of the headers the gateway adds (helm/kubeast/files/nginx.conf): Cache-Control: no-store under
/api/ and nosniff go only to an answer that has none, the page headers to every answer, and a body names its type. One rule
in Python and Go (fixtures/answer_header_cases.json; Go: services/pkg/answerheaders)."""
import asyncio
import contextlib
import json
import re
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import mcp_server
from main import app
from tests.test_mcp_server import call, fakes, running_app  # noqa: F401 — fakes is a fixture

ROOT = Path(__file__).resolve().parents[1]
CASES = json.loads((Path(__file__).parent / "fixtures" / "answer_header_cases.json").read_text(encoding="utf-8"))["cases"]
PAGE_HEADERS = ("strict-transport-security", "x-frame-options", "referrer-policy", "permissions-policy", "content-security-policy")
# reached inside the cluster only: the gateway sends no request outside /api/ to ai-service
NOT_THROUGH_THE_GATEWAY = {"/", "/health", "/metrics", "/openapi.json", "/docs", "/docs/oauth2-redirect", "/redoc",
                           "/internal/alerts/engine"}


def _starts_with_no_store(value: str) -> bool:
    return value.split(",")[0].strip() == "no-store"


def faults(headers: list, body: str) -> list:
    """What of an answer is not as the gateway counts on it; headers are (name, value) lines."""
    def lines(name):
        return [value for key, value in headers if key.lower() == name]

    found = []
    cache, sniff = lines("cache-control"), lines("x-content-type-options")
    if len(cache) > 1 or (cache and not _starts_with_no_store(cache[0])):
        found.append(f"Cache-Control {cache}")
    if len(sniff) > 1 or (sniff and sniff[0] != "nosniff"):
        found.append(f"X-Content-Type-Options {sniff}")
    found += [f"{name} is the gateway's to send" for name in PAGE_HEADERS if lines(name)]
    body = body.strip()
    if not body:
        return found
    named = (lines("content-type") or [""])[0]
    media_type, _, parameters = (part.strip().lower() for part in named.partition(";"))
    if not media_type:
        found.append("no Content-Type")
    elif body[0] in "{[" and _is_json(body) and media_type != "application/json":
        found.append(f"a JSON body is sent as {named}")
    elif media_type.startswith("text/") and "charset=utf-8" not in parameters:
        found.append(f"{named} names no charset")
    return found


def _is_json(body: str) -> bool:
    try:
        json.loads(body)
    except ValueError:
        return False
    return True


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_the_rule_is_the_go_services(case):
    assert len(faults(case["headers"], case["body"])) == case["faults"], faults(case["headers"], case["body"])


def _routes() -> list:
    """Every (method, path) of the app: the schema has the included routers, the app itself what the schema leaves out."""
    found = {(method.upper(), path) for path, operations in app.openapi()["paths"].items() for method in operations}
    for route in app.routes:
        path, methods = getattr(route, "path", None), getattr(route, "methods", None)
        if path and methods:
            found |= {(method, path) for method in methods if method not in ("HEAD", "OPTIONS")}
    return sorted(found)


def test_every_route_answers_with_the_headers_the_gateway_counts_on():
    """A new route is on the app, so it is asked: with no sign-in, with a token nobody signed, and with a body that is none."""
    routes = _routes()
    assert len(routes) >= 28, f"only {len(routes)} routes were found: the walk lost some"
    client = TestClient(app, raise_server_exceptions=False)
    asked, refused, wrong = 0, 0, []
    for method, path in routes:
        if path in NOT_THROUGH_THE_GATEWAY:
            continue
        assert path.startswith("/api/v1/"), f"{path} is not under /api/, where the gateway's answers are no-store"
        for headers in ({}, {"Authorization": "Bearer not.a.token"}, {"Content-Length": "999999999"}):
            answer = client.request(method, re.sub(r"\{[^}]*\}", "x", path), headers=headers)
            asked += 1
            refused += answer.status_code in (401, 403, 413)
            wrong += [f"{method} {path} ({answer.status_code}): {f}" for f in faults(answer.headers.multi_items(), answer.text)]
    assert wrong == []
    assert asked >= 70 and refused >= 40, f"{refused} of {asked} answers were refusals: the routes were not read"


def test_every_cache_control_in_the_sources_is_no_store():
    """The answers a sign-in reaches: whatever sets a Cache-Control, on any route, starts it with no-store."""
    found = []
    for path in [ROOT / "main.py", *sorted((ROOT / "app").rglob("*.py"))]:
        text = path.read_text(encoding="utf-8")
        for m in re.finditer(r"""["']cache-control["']\s*\]?\s*[:,=]\s*["']([^"']*)["']""", text, re.IGNORECASE):
            found.append((path.name, text[:m.start()].count("\n") + 1, m.group(1)))
    assert len(found) >= 4, found
    assert [f for f in found if not _starts_with_no_store(f[2])] == []


async def _answer_start(asgi, method: str, token: str) -> dict:
    """The start of an answer that may stay open: its status and headers, without waiting for its end."""
    started = asyncio.get_running_loop().create_future()
    body = [{"type": "http.request", "body": b"", "more_body": False}]

    async def receive():
        if body:
            return body.pop()
        await asyncio.Event().wait()  # the client stays

    async def send(message):
        if message["type"] == "http.response.start" and not started.done():
            started.set_result(message)

    headers = [(b"host", b"kubeast"), (b"accept", b"text/event-stream"), (b"authorization", f"Bearer {token}".encode())]
    scope = {
        "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": method, "scheme": "http", "root_path": "",
        "path": mcp_server.MCP_PATH, "raw_path": mcp_server.MCP_PATH.encode(), "query_string": b"", "headers": headers,
        "client": ("127.0.0.1", 1), "server": ("kubeast", 80),
    }
    task = asyncio.create_task(asgi(scope, receive, send))
    try:
        return await asyncio.wait_for(started, 10)
    finally:
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task


@pytest.mark.asyncio
async def test_the_mcp_event_stream_goes_out_as_the_others_do(fakes):  # noqa: F811
    """GET on the MCP path with a text/event-stream Accept opens the SDK's own stream, which it sends as no-cache with no
    charset: it goes out with one no-store line and the charset, as the chat's do."""
    server = mcp_server.KubeastMCPServer(tool_server_url="http://tools")
    asgi = mcp_server.build_mcp_app(server)
    async with server.session_manager.run():
        start = await _answer_start(asgi, "GET", "tok-write")
    headers = [(k.decode(), v.decode()) for k, v in start["headers"]]
    assert start["status"] == 200, start
    assert [v for k, v in headers if k.lower() == "content-type"] == ["text/event-stream; charset=utf-8"]
    assert [v for k, v in headers if k.lower() == "cache-control"] == ["no-store, no-transform"]
    assert faults(headers, "data: {}") == []


@pytest.mark.asyncio
async def test_the_mcp_answers_in_json_leave_no_store_to_the_gateway(fakes):  # noqa: F811
    server = mcp_server.KubeastMCPServer(tool_server_url="http://tools")
    async with running_app(server) as client:
        for token, status in (("tok-write", 200), (None, 401), ("nobody", 401)):
            answer = await call(client, token, "tools/list")
            assert answer.status_code == status
            assert answer.headers["content-type"] == "application/json"
            assert "cache-control" not in answer.headers
            assert faults(answer.headers.multi_items(), answer.text) == []
