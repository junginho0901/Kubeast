"""Every call ai-service makes to Gemini carries the key in a header and never in the URL (a URL is written into proxy
and server access logs): the connection test (generateContent, x-goog-api-key), the provider model list and the chat,
streamed or not (the OpenAI-compatible endpoint, Authorization: Bearer)."""
import json

import httpx
import pytest

from app import api_public
from app.services.provider_adapter import ProviderAdapter

KEY = "fake-gemini-key-7f3a"
MESSAGES = [{"role": "user", "content": "ping"}]
COMPLETION = {
    "id": "c1", "object": "chat.completion", "created": 0, "model": "gemini-3.5-flash",
    "choices": [{"index": 0, "message": {"role": "assistant", "content": "pong"}, "finish_reason": "stop"}],
}
CHUNK = {
    "id": "c1", "object": "chat.completion.chunk", "created": 0, "model": "gemini-3.5-flash",
    "choices": [{"index": 0, "delta": {"role": "assistant", "content": "pong"}, "finish_reason": "stop"}],
}


def answer(request: httpx.Request) -> httpx.Response:
    path = request.url.path
    if path.endswith(":generateContent"):
        return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": "pong"}]}}]})
    if path.endswith("/models"):
        return httpx.Response(200, json={"data": [{"id": "models/gemini-3.5-flash"}]})
    if json.loads(request.content).get("stream"):
        body = f"data: {json.dumps(CHUNK)}\n\ndata: [DONE]\n\n"
        return httpx.Response(200, text=body, headers={"content-type": "text/event-stream"})
    return httpx.Response(200, json=COMPLETION)


@pytest.fixture
def seen(monkeypatch):
    """Every httpx client made during the test answers from `answer` and records the requests it was given."""
    requests = []
    real = httpx.AsyncClient

    def record(request):
        requests.append(request)
        return answer(request)

    class Client(real):
        def __init__(self, **kw):
            kw.pop("verify", None)
            kw.pop("transport", None)
            super().__init__(transport=httpx.MockTransport(record), **kw)

    monkeypatch.setattr(httpx, "AsyncClient", Client)
    monkeypatch.setenv("GEMINI_API_KEY", KEY)
    return requests


def assert_key_only_in_header(request: httpx.Request, header: str, value: str) -> None:
    assert request.url.host == "generativelanguage.googleapis.com"
    assert KEY not in str(request.url)
    assert KEY not in request.url.raw_path.decode()
    assert "key" not in request.url.params
    assert request.headers[header] == value
    others = [name for name, v in request.headers.items() if KEY in v and name.lower() != header]
    assert others == []


@pytest.mark.parametrize("provider", ["gemini", "google"])
async def test_the_connection_test_sends_the_key_in_x_goog_api_key(seen, provider):
    out = await api_public._test_model_connection({"provider": provider, "model": "gemini-3.5-flash", "api_key": KEY})
    assert out == {"success": True, "model": "gemini-3.5-flash", "message": "Connection successful"}
    assert len(seen) == 1
    req = seen[0]
    assert req.method == "POST"
    assert str(req.url) == "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash:generateContent"
    assert_key_only_in_header(req, "x-goog-api-key", KEY)


@pytest.mark.parametrize("provider", ["gemini", "google"])
async def test_the_connection_test_from_a_key_variable_sends_it_in_x_goog_api_key(seen, provider):
    out = await api_public._test_model_connection(
        {"provider": provider, "model": "gemini-3.5-flash", "api_key_env": "GEMINI_API_KEY"})
    assert out["success"] is True
    assert len(seen) == 1
    assert_key_only_in_header(seen[0], "x-goog-api-key", KEY)


@pytest.mark.parametrize("provider", ["gemini", "google"])
async def test_the_model_list_sends_the_key_as_a_bearer_token(seen, provider):
    out = await api_public._list_provider_models({"provider": provider, "api_key_env": "GEMINI_API_KEY"})
    assert out == {"models": [{"name": "gemini-3.5-flash"}]}
    assert len(seen) == 1
    assert str(seen[0].url) == "https://generativelanguage.googleapis.com/v1beta/openai/models"
    assert_key_only_in_header(seen[0], "authorization", f"Bearer {KEY}")


@pytest.mark.parametrize("provider", ["gemini", "google"])
@pytest.mark.parametrize("stream", [False, True], ids=["answer", "stream"])
async def test_the_chat_sends_the_key_as_a_bearer_token(seen, provider, stream):
    client = ProviderAdapter(provider=provider, model="gemini-3.5-flash", api_key=KEY)
    resp = await client.chat.completions.create(model="gemini-3.5-flash", messages=MESSAGES, max_tokens=5, stream=stream)
    if stream:
        chunks = [c async for c in resp]
        assert chunks[0].choices[0].delta.content == "pong"
    else:
        assert resp.choices[0].message.content == "pong"
    assert len(seen) == 1
    assert str(seen[0].url) == "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
    assert_key_only_in_header(seen[0], "authorization", f"Bearer {KEY}")
