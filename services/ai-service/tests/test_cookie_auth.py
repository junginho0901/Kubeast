"""bearer_or_cookie: the browser session cookie is accepted as a credential,
and a cookie-authenticated request that can change state must carry
X-Requested-With (CSRF). Bearer calls are exempt."""

import base64
import json
from pathlib import Path

import pytest
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.testclient import TestClient

from app import security
from app.security import AUTH_COOKIE_NAME, bearer_or_cookie


def _client(cookie: str = "") -> TestClient:
    app = FastAPI()

    @app.get("/r")
    async def read(cred: str = Depends(bearer_or_cookie)):
        return {"cred": cred}

    @app.post("/w")
    async def write(cred: str = Depends(bearer_or_cookie)):
        return {"cred": cred}

    c = TestClient(app)
    if cookie:
        c.cookies.set(AUTH_COOKIE_NAME, cookie)
    return c


CSRF = {"X-Requested-With": "XMLHttpRequest"}


def test_no_credential_is_401():
    c = _client()
    assert c.get("/r").status_code == 401
    assert c.post("/w", headers=CSRF).status_code == 401


def test_cookie_read_needs_no_header():
    r = _client("tok").get("/r")
    assert r.status_code == 200
    assert r.json()["cred"] == "Bearer tok"


def test_cookie_write_without_header_is_403():
    assert _client("tok").post("/w").status_code == 403


def test_cookie_write_with_header_passes():
    r = _client("tok").post("/w", headers=CSRF)
    assert r.status_code == 200
    assert r.json()["cred"] == "Bearer tok"


def test_an_oauth_token_in_a_cookie_is_refused_in_every_spelling_starlette_reads(monkeypatch):
    from app.security import OAUTH_TOKEN_MARKER

    monkeypatch.setenv("INTERNAL_API_TOKEN", "0123456789abcdef0123456789abcdef")

    token = OAUTH_TOKEN_MARKER + ".payload.signature"
    octal = "\\145" + token[1:]  # a quoted value's octal escape reads back as the first letter
    spellings = {
        "plain": f"{AUTH_COOKIE_NAME}={token}",
        "in quotes": f'{AUTH_COOKIE_NAME}="{token}"',
        "space after the name": f"{AUTH_COOKIE_NAME} ={token}",
        "octal escape": f'{AUTH_COOKIE_NAME}="{octal}"',
    }
    c = _client()
    for name, header in spellings.items():
        assert c.get("/r", headers={"Cookie": header}).status_code == 401, name
        assert c.post("/w", headers={"Cookie": header, **CSRF}).status_code == 401, name
    # the same token in the Authorization header is the MCP hops' way and is still handed on
    r = c.post("/w", headers={"Authorization": f"Bearer {token}", "X-Internal-Token": "0123456789abcdef0123456789abcdef"})
    assert r.status_code == 200


def test_bearer_write_is_exempt_and_wins_over_cookie():
    r = _client("cookie-tok").post("/w", headers={"Authorization": "Bearer api-tok"})
    assert r.status_code == 200
    assert r.json()["cred"] == "Bearer api-tok"


def _token(use: str, label: str) -> str:
    """A token by its header alone, which is all the cookie rules read."""
    header = {"Kubeast-Token-Use": use, "alg": "RS256"} if use else {"alg": "RS256"}
    encoded = base64.urlsafe_b64encode(json.dumps(header, separators=(",", ":")).encode()).rstrip(b"=").decode()
    return f"{encoded}.{label}.sig"


TOKENS = {
    "session": _token("", "session"),
    "host": _token("host-cookie", "host"),
    "headeronly": _token("header-only", "headeronly"),
    "oauth": _token("oauth", "oauth"),
}
# the cases the Go services read the cookie by (services/pkg/auth TestSessionCookieCases)
CASES = json.loads((Path(__file__).parents[2] / "pkg/auth/testdata/session_cookie_cases.json").read_text())


def _request(headers: list) -> Request:
    raw = [(b"cookie", h.encode("latin-1")) for h in headers]
    return Request({"type": "http", "method": "GET", "headers": raw})


@pytest.mark.parametrize("case", CASES, ids=[c["about"] for c in CASES])
def test_session_cookie_cases(case, monkeypatch):
    monkeypatch.setattr(security, "AUTH_COOKIE_NAME", case["name"] or "kubeast.token")
    headers = []
    for header in case["headers"]:
        for label, token in TOKENS.items():
            header = header.replace("{" + label + "}", token)
        headers.append(header)
    try:
        got = security.session_cookie_token(_request(headers))
    except HTTPException as refused:
        assert refused.status_code == 401
        got = "refused"
    # by label, so that no token's text is printed
    for label, token in TOKENS.items():
        got = got.replace(token, label)
    assert got == case["want"]
