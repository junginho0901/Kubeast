"""bearer_or_cookie: the browser session cookie is accepted as a credential,
and a cookie-authenticated request that can change state must carry
X-Requested-With (CSRF). Bearer calls are exempt."""

from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient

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
