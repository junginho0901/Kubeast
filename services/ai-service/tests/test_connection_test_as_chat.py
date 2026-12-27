"""The AI Models connection test asks a model the way the chat does: the same address and API, the config's options and a
tool. Every provider is a fake: no request leaves the process."""
import json
from types import SimpleNamespace

import httpx
import pytest
from fastapi import HTTPException

from app import api_public, database

KEY = "fake-provider-key-1"
OPTIONS = {"temperature": 0.25, "tool_result_chars": 9000}
CASES = {
    "openai": ({"model": "gpt-4o-mini", "api_key": KEY}, "https://api.openai.com/v1/chat/completions"),
    "custom": ({"model": "m", "api_key": KEY, "base_url": "https://8.8.8.8/v1"}, "https://8.8.8.8/v1/chat/completions"),
    "azure": ({"model": "m", "api_key": KEY, "base_url": "https://8.8.8.8/openai/v1/"}, "https://8.8.8.8/openai/v1/chat/completions"),
    "anthropic": ({"model": "claude-haiku-4-5", "api_key": KEY}, "https://api.anthropic.com/v1/messages"),
    "google": ({"model": "gemini-3.5-flash", "api_key": KEY},
               "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"),
    "gemini": ({"model": "gemini-3.5-flash", "api_key": KEY},
               "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"),
    "ollama": ({"model": "llama3.2"}, "http://localhost:11434/v1/chat/completions"),
}


def answered(request: httpx.Request) -> httpx.Response:
    if request.url.path.endswith("/v1/messages"):
        return httpx.Response(200, json={"id": "m1", "model": "m", "content": [{"type": "text", "text": "pong"}]})
    return httpx.Response(200, json={
        "id": "c1", "object": "chat.completion", "created": 0, "model": "m",
        "choices": [{"index": 0, "message": {"role": "assistant", "content": "pong"}, "finish_reason": "stop"}]})


def serve(monkeypatch, handler=answered) -> list:
    requests: list = []
    real = httpx.AsyncClient

    def record(request):
        requests.append(request)
        return handler(request)

    class Client(real):
        def __init__(self, **kw):
            kw.pop("verify", None)
            kw.pop("transport", None)
            super().__init__(transport=httpx.MockTransport(record), **kw)

    monkeypatch.setattr(httpx, "AsyncClient", Client)
    return requests


async def run(provider: str, **more) -> dict:
    return await api_public._test_model_connection({"provider": provider, **CASES[provider][0], **more})


@pytest.mark.parametrize("provider", CASES)
async def test_a_model_is_asked_where_the_chat_asks_it_with_the_options_and_a_tool(monkeypatch, provider):
    seen = serve(monkeypatch)
    out = await run(provider, options=OPTIONS)
    assert out["success"] is True, out
    assert [str(r.url) for r in seen] == [CASES[provider][1]]
    body = json.loads(seen[0].content)
    assert len(body["tools"]) == 1 and body["temperature"] == 0.25
    assert "system" in body or body["messages"][0]["role"] == "system"  # as the chat's; some models refuse one
    assert "tool_result_chars" not in seen[0].content.decode()


@pytest.mark.parametrize("provider", ["anthropic", "google", "ollama"])
async def test_a_model_with_no_options_still_passes(monkeypatch, provider):
    serve(monkeypatch)
    assert (await run(provider))["success"] is True


@pytest.mark.parametrize("provider", ["anthropic", "google", "ollama"])
async def test_a_model_that_takes_no_tools_fails_with_the_providers_reason(monkeypatch, provider):
    def refuse(request):
        if json.loads(request.content).get("tools"):
            return httpx.Response(400, json={"error": {"message": "this model does not support tools", "type": "x"}})
        return answered(request)

    serve(monkeypatch, refuse)
    out = await run(provider)
    assert out["success"] is False and "does not support tools" in out["message"], out


def _length(request) -> int:
    body = json.loads(request.content)
    return body.get("max_tokens") or body["max_completion_tokens"]


@pytest.mark.parametrize("provider", CASES)
async def test_the_answer_length_is_the_chats(monkeypatch, provider):
    """The config's own, else the chat's 4096. Ollama is asked for a short answer: it may think on a slow machine."""
    seen = serve(monkeypatch)
    await run(provider)
    await run(provider, options={"max_tokens": 9000})
    assert [_length(r) for r in seen] == ([5, 5] if provider == "ollama" else [4096, 9000])


async def test_a_length_the_model_refuses_fails_as_the_chat_would(monkeypatch):
    def limits(request):
        n = _length(request)
        if 16 <= n <= 8192:
            return answered(request)
        return httpx.Response(400, json={"error": {"message": f"max_tokens {n} is out of range"}})

    serve(monkeypatch, limits)
    assert (await run("custom"))["success"] is True  # 5 was refused here, and the chat's length is not
    assert await run("custom", options={"max_tokens": 64000}) == {"success": False, "message": "HTTP 400: max_tokens 64000 is out of range"}


@pytest.mark.parametrize("provider", CASES)
async def test_the_provider_is_asked_once_however_long_it_wants_to_be_waited_for(monkeypatch, provider):
    seen = serve(monkeypatch, lambda r: httpx.Response(429, json={"error": {"message": "slow down"}}, headers={"retry-after": "1"}))
    out = await run(provider)
    assert len(seen) == 1 and ("slow down" in out["message"] or out["success"] is (provider in ("google", "gemini")))


@pytest.mark.parametrize("provider", ["google", "gemini"])
async def test_geminis_error_in_a_list_is_read(monkeypatch, provider):
    """Its OpenAI-compatible API answers [{"error": {…}}] (discuss.ai.google.dev/t/82899)."""
    serve(monkeypatch, lambda r: httpx.Response(400, json=[{"error": {
        "code": 400, "message": "API key not valid. Please pass a valid API key.", "status": "INVALID_ARGUMENT"}}]))
    assert await run(provider) == {"success": False, "message": "HTTP 400: API key not valid. Please pass a valid API key."}


@pytest.mark.parametrize("provider", CASES)
async def test_a_connection_that_failed_says_what_failed(monkeypatch, provider):
    def fail(request):
        raise httpx.ConnectError("certificate verify failed: self-signed certificate")

    serve(monkeypatch, fail)
    out = await run(provider)
    assert out["success"] is False and "self-signed certificate" in out["message"], out
    assert ("Cannot reach Ollama at http://localhost:11434/v1. Is Ollama running?" in out["message"]) is (provider == "ollama")


@pytest.mark.parametrize("provider", CASES)
@pytest.mark.parametrize("answer", [
    {"json": {"error": {"message": "the model behind is down", "code": 502}}}, {"text": "<html>fake-page</html>"}], ids=["an error", "a page"])
async def test_a_200_that_holds_no_answer_does_not_pass(monkeypatch, provider, answer):
    serve(monkeypatch, lambda r: httpx.Response(200, **answer))
    out = await run(provider)
    assert out["success"] is False and "fake-page" not in out["message"]
    assert "the model behind is down" in out["message"] or "check base_url" in out["message"], out


@pytest.mark.parametrize("provider", CASES)
async def test_the_extra_headers_go_as_the_chat_sends_them(monkeypatch, provider):
    def echo(request):
        return httpx.Response(403, json={"error": {"message": f"no tenant {request.headers['x-tenant']}"}})

    seen = serve(monkeypatch, echo)
    out = await run(provider, extra_headers={"X-Tenant": "fake-tenant-secret"})
    assert seen[0].headers["x-tenant"] == "fake-tenant-secret"
    assert out["success"] is False and "fake-tenant-secret" not in out["message"]


async def test_hidden_header_values_go_only_to_the_address_the_model_is_saved_with(monkeypatch):
    saved = SimpleNamespace(provider="custom", base_url="https://8.8.8.8/v1", extra_headers={"X-Tenant": "fake-tenant-secret"})

    async def db():
        async def get_model_config(config_id):
            return saved if config_id == 7 else None
        return SimpleNamespace(get_model_config=get_model_config)

    monkeypatch.setattr(database, "get_db_service", db)
    seen = serve(monkeypatch)
    hidden = {"extra_headers": {"X-Tenant": "***", "X-New": "typed"}}
    assert (await run("custom", config_id=7, **hidden))["success"] is True
    assert (seen[0].headers["x-tenant"], seen[0].headers["x-new"]) == ("fake-tenant-secret", "typed")
    for more in ({"config_id": 7, "base_url": "https://8.8.4.4/v1"}, {"config_id": 8}, {"config_id": "7"}, {}):
        with pytest.raises(HTTPException) as e:
            await run("custom", **hidden, **more)
        assert e.value.status_code == 400 and "fake-tenant-secret" not in e.value.detail
    assert len(seen) == 1


async def test_an_anthropic_address_that_ends_in_v1_is_read_as_the_chat_reads_it(monkeypatch):
    seen = serve(monkeypatch)
    out = await api_public._test_model_connection(
        {"provider": "anthropic", "model": "claude-haiku-4-5", "api_key": KEY, "base_url": "https://8.8.8.8/v1"})
    assert out["success"] is True and [str(r.url) for r in seen] == ["https://8.8.8.8/v1/messages"]


@pytest.mark.parametrize("provider", ["google", "gemini"])
async def test_a_gemini_quota_limit_still_says_the_key_works(monkeypatch, provider):
    serve(monkeypatch, lambda r: httpx.Response(429, json={"error": {"message": "quota"}}, headers={"retry-after": "0"}))
    out = await run(provider)
    assert out == {"success": True, "model": "gemini-3.5-flash",
                   "message": "Connection successful (quota warning: free tier limit reached)"}
