"""/suggest-optimization/stream builds the service for the cluster named in
X-Cluster-Name (the same header the chat streams send), so the observations come
from the selected cluster instead of the default one."""
import json
import logging
import re
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from main import app
from app import api as api_module
from app.security import require_auth


stream_calls: list[dict] = []


class _StubService:
    async def suggest_optimization_stream(self, namespace, audit_actor=None, audit_http=None, lang="en"):
        stream_calls.append({"namespace": namespace, "audit_actor": audit_actor, "audit_http": audit_http, "lang": lang})
        yield "event: done\ndata: {}\n\n"


@pytest.fixture
def builder_calls(monkeypatch):
    calls = []

    async def fake_build(authorization, cluster_name=None, use=None):
        calls.append({"authorization": authorization, "cluster_name": cluster_name, "use": use})
        return _StubService()

    monkeypatch.setattr(api_module, "_build_ai_service", fake_build)
    app.dependency_overrides[require_auth] = lambda: None
    yield calls
    app.dependency_overrides.pop(require_auth, None)


def test_stream_builds_service_for_header_cluster(builder_calls):
    r = TestClient(app).get(
        "/api/v1/ai/suggest-optimization/stream?namespace=web",
        headers={"Authorization": "Bearer tok", "X-Cluster-Name": "test2"},
    )
    assert r.status_code == 200
    assert builder_calls[-1] == {"authorization": "Bearer tok", "cluster_name": "test2", "use": "optimization"}
    # The audit meta of the request reaches the stream (ai.chat.complete, phase optimization).
    assert stream_calls[-1]["namespace"] == "web"
    assert stream_calls[-1]["audit_http"]["path"] == "/api/v1/ai/suggest-optimization/stream"
    assert stream_calls[-1]["audit_actor"] == {}  # "tok" is not a valid token: no actor, no audit row


def test_the_stream_names_its_charset(builder_calls):
    # ASVS 5.0 V4.1.1: a text type names its charset. Starlette adds it to a text media_type; a Content-Type
    # header given in `headers` would replace it, so the streams in app/api.py name their type through media_type only.
    r = TestClient(app).get("/api/v1/ai/suggest-optimization/stream?namespace=web", headers={"Authorization": "Bearer tok"})
    assert r.headers["content-type"] == "text/event-stream; charset=utf-8"
    source = (Path(__file__).resolve().parents[1] / "app" / "api.py").read_text(encoding="utf-8")
    assert source.count('media_type="text/event-stream"') == 3
    assert "content-type" not in source.lower()


def test_each_stream_sends_one_cache_control_of_no_store(builder_calls):
    # ASVS 5.0 V14.3.2: no-cache would let a cache store the answer. The gateway adds its own no-store only to an
    # answer that has no Cache-Control, so a stream goes out with this one line.
    r = TestClient(app).get("/api/v1/ai/suggest-optimization/stream?namespace=web", headers={"Authorization": "Bearer tok"})
    assert r.headers.get_list("cache-control") == ["no-store"]
    source = (Path(__file__).resolve().parents[1] / "app" / "api.py").read_text(encoding="utf-8")
    values = re.findall(r'"Cache-Control":\s*"([^"]*)"', source)
    assert len(values) == 3
    assert all(v.split(",")[0].strip() == "no-store" for v in values), values


def test_stream_without_header_builds_service_for_the_default_cluster(builder_calls):
    r = TestClient(app).get(
        "/api/v1/ai/suggest-optimization/stream?namespace=web",
        headers={"Authorization": "Bearer tok"},
    )
    assert r.status_code == 200
    assert builder_calls[-1]["cluster_name"] is None
    assert stream_calls[-1]["lang"] == "en"  # no lang: English


def test_stream_passes_the_ui_language(builder_calls):
    r = TestClient(app).get(
        "/api/v1/ai/suggest-optimization/stream?namespace=web&lang=ko",
        headers={"Authorization": "Bearer tok"},
    )
    assert r.status_code == 200
    assert stream_calls[-1]["lang"] == "ko"


class _StreamThatCannotStart:
    def suggest_optimization_stream(self, namespace, audit_actor=None, audit_http=None, lang="en"):
        raise RuntimeError("dial tcp 10.0.0.9:8002: connection refused")


def test_a_stream_that_cannot_start_answers_a_fixed_message_and_logs_the_error(monkeypatch, caplog):
    async def fake_build(authorization, cluster_name=None, use=None):
        return _StreamThatCannotStart()

    monkeypatch.setattr(api_module, "_build_ai_service", fake_build)
    app.dependency_overrides[require_auth] = lambda: None
    try:
        with caplog.at_level(logging.ERROR, logger="app.api"):
            r = TestClient(app).get("/api/v1/ai/suggest-optimization/stream?namespace=web", headers={"Authorization": "Bearer tok"})
    finally:
        app.dependency_overrides.pop(require_auth, None)
    assert r.status_code == 500
    assert r.json() == {"detail": "the answer stream could not start", "error_key": "streamStartFailed"}
    assert "10.0.0.9" not in r.text
    assert "optimization stream could not start: dial tcp 10.0.0.9:8002: connection refused" in caplog.text


@pytest.mark.parametrize("language", ["en", "ko"])
def test_the_words_for_a_stream_that_cannot_start_are_in_each_catalog(language):
    catalogs = Path(__file__).resolve().parents[3] / "frontend" / "src" / "i18n" / "locales"
    catalog = json.loads((catalogs / f"{language}.json").read_text(encoding="utf-8"))
    assert catalog["aiChat"]["error"]["streamStartFailed"]
