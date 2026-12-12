"""A token made for an OAuth grant is taken from the Authorization header only together with the services' internal
token (X-Internal-Token): the receiving side asks for it, and the calls on to the other services add it for such a
token only."""
import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient

from app.security import OAUTH_TOKEN_MARKER, bearer_or_cookie, hop_headers
from app.services import http_shared
from app.services.k8s_client import K8sServiceClient
from app.services.tool_server_client import ToolServerClient

SECRET = "0123456789abcdef0123456789abcdef"
MARKED = f"Bearer {OAUTH_TOKEN_MARKER}.payload.signature"
PLAIN = "Bearer eyJhbGciOiJSUzI1NiJ9.payload.signature"


@pytest.fixture
def client():
    app = FastAPI()

    @app.get("/r")
    async def read(cred: str = Depends(bearer_or_cookie)):
        return {"cred": cred}

    return TestClient(app)


def test_a_marked_token_without_the_internal_token_is_refused(client, monkeypatch):
    monkeypatch.setenv("INTERNAL_API_TOKEN", SECRET)
    assert client.get("/r", headers={"Authorization": MARKED}).status_code == 401


def test_a_marked_token_with_a_wrong_internal_token_is_refused(client, monkeypatch):
    monkeypatch.setenv("INTERNAL_API_TOKEN", SECRET)
    for wrong in ("wrong", SECRET[:-1], SECRET + "x"):
        r = client.get("/r", headers={"Authorization": MARKED, "X-Internal-Token": wrong})
        assert r.status_code == 401, wrong


def test_a_marked_token_with_the_internal_token_passes(client, monkeypatch):
    monkeypatch.setenv("INTERNAL_API_TOKEN", SECRET)
    r = client.get("/r", headers={"Authorization": MARKED, "X-Internal-Token": SECRET})
    assert r.status_code == 200 and r.json()["cred"] == MARKED


def test_an_unset_secret_takes_no_marked_token(client, monkeypatch):
    monkeypatch.delenv("INTERNAL_API_TOKEN", raising=False)
    for headers in ({"Authorization": MARKED}, {"Authorization": MARKED, "X-Internal-Token": ""}):
        assert client.get("/r", headers=headers).status_code == 401


def test_a_token_that_is_not_marked_needs_no_internal_token(client, monkeypatch):
    monkeypatch.setenv("INTERNAL_API_TOKEN", SECRET)
    assert client.get("/r", headers={"Authorization": PLAIN}).status_code == 200


def test_the_calls_on_add_the_internal_token_for_a_marked_token_only(monkeypatch):
    monkeypatch.setenv("INTERNAL_API_TOKEN", SECRET)
    assert hop_headers(MARKED) == {"X-Internal-Token": SECRET}
    assert hop_headers(PLAIN) == {}
    assert K8sServiceClient(authorization=MARKED, cluster_name="c1").client.headers["X-Internal-Token"] == SECRET
    assert "X-Internal-Token" not in K8sServiceClient(authorization=PLAIN, cluster_name="c1").client.headers
    assert ToolServerClient(authorization=MARKED).client.headers["X-Internal-Token"] == SECRET
    assert "X-Internal-Token" not in ToolServerClient(authorization=PLAIN).client.headers


def test_an_unset_secret_adds_no_header(monkeypatch):
    monkeypatch.delenv("INTERNAL_API_TOKEN", raising=False)
    assert hop_headers(MARKED) == {}


def test_the_shared_clients_follow_no_redirect():
    assert http_shared.shared_client("http://tool-server:8086", 5.0).follow_redirects is False
