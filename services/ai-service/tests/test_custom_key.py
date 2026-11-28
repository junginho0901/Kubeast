"""A provider with no address of its own (custom, or a name outside the screen's providers, with a base_url) never gets
OPENAI_API_KEY: a key variable it names must hold its key, and with none named it is called with no key. Only openai
keeps the older fallback, at OpenAI's API only (test_openai_key_fallback.py, test_openai_key_base_url.py)."""
from datetime import datetime, timezone
from types import SimpleNamespace

import httpx
import pytest

from app import api
from app.config import settings
from app.services import model_config_policy, model_config_service, provider_adapter
from app.services.ai import streaming

OPENAI_KEY = "sk-openai-of-this-install"
OWN_KEY = "gsk-the-endpoints-own-key"
BASE = "https://llm.example.test/v1"
COMPLETION = {
    "id": "c1", "object": "chat.completion", "created": 0, "model": "m",
    "choices": [{"index": 0, "message": {"role": "assistant", "content": "ok"}, "finish_reason": "stop"}],
    "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
}


def row(**over):
    now = datetime.now(timezone.utc)
    values = dict(id=1, name="gateway", provider="custom", model="m", base_url=BASE, api_key_env=None,
                  api_key_secret_name=None, api_key_secret_key=None, extra_headers={}, tls_verify=True, ca_cert=None,
                  options=None, enabled=True, is_default=False, tier="default", created_at=now, updated_at=now)
    values.update(over)
    return SimpleNamespace(**values)


@pytest.fixture
def install(monkeypatch):
    """OPENAI_API_KEY set in ai-service, as the chart's ai.openaiApiKey sets it; every model request kept with its headers."""
    monkeypatch.setattr(settings, "OPENAI_API_KEY", OPENAI_KEY)
    monkeypatch.setenv("OPENAI_API_KEY", OPENAI_KEY)
    monkeypatch.delenv("KUBEAST_AI_KEY_GROQ", raising=False)
    seen = []

    def handler(request):
        seen.append(request)
        return httpx.Response(200, json=COMPLETION)

    class Fake(httpx.AsyncClient):
        def __init__(self, **_kw):
            super().__init__(transport=httpx.MockTransport(handler))

    monkeypatch.setattr(httpx, "AsyncClient", Fake)
    monkeypatch.setattr(model_config_policy, "check_base_url", lambda url, resolve=None: None)
    provider_adapter._refused.clear()
    provider_adapter._without_reasoning.clear()
    return seen


async def bearer_sent(seen, config):
    service = api._new_ai_service(model_config_service._build_resolved(config))
    await service.client.chat.completions.create(model="m", messages=[{"role": "user", "content": "ping"}], max_tokens=5)
    return seen[-1].headers.get("authorization")


@pytest.mark.parametrize("provider", ["custom", "groq", "vllm"])
async def test_an_endpoint_naming_no_key_variable_gets_no_key(install, provider):
    resolved = model_config_service._build_resolved(row(provider=provider))
    assert resolved.api_key == ""
    sent = await bearer_sent(install, row(provider=provider))
    assert OPENAI_KEY not in (sent or "")
    assert sent == "Bearer ollama", "a client with no key sends the placeholder it always sent for a keyless endpoint"


@pytest.mark.parametrize("field", ["api_key_env", "api_key_secret_key"])
async def test_a_key_variable_it_names_must_hold_its_key(install, monkeypatch, field):
    config = row(**{field: "KUBEAST_AI_KEY_GROQ"})
    with pytest.raises(model_config_service.ModelConfigUnusable) as exc:
        model_config_service._build_resolved(config, model_config_service.named(config))
    assert "KUBEAST_AI_KEY_GROQ" in str(exc.value) and "not set in ai-service" in str(exc.value)
    assert 'model config "gateway"' in str(exc.value)
    assert install == [], "nothing is sent"

    monkeypatch.setenv("KUBEAST_AI_KEY_GROQ", OWN_KEY)
    assert await bearer_sent(install, config) == f"Bearer {OWN_KEY}"


async def test_openai_api_key_named_explicitly_still_goes(install):
    assert await bearer_sent(install, row(api_key_env="OPENAI_API_KEY")) == f"Bearer {OPENAI_KEY}"


async def test_openai_keeps_the_older_fallback_at_openais_api_only(install):
    assert model_config_service._build_resolved(row(provider="openai", base_url=None)).api_key == OPENAI_KEY
    with pytest.raises(model_config_service.ModelConfigUnusable, match="not OpenAI's API"):
        model_config_service._build_resolved(row(provider="openai"))  # the gateway's address
    assert install == [], "nothing is sent"


async def test_a_custom_endpoint_with_no_base_url_is_refused_for_that_first(install):
    with pytest.raises(model_config_service.ModelConfigUnusable) as exc:
        model_config_service._build_resolved(row(base_url=None, api_key_env="KUBEAST_AI_KEY_GROQ"))
    assert "is not allowed" in str(exc.value)


class Refused(Exception):
    status_code = 401
    code = "invalid_api_key"


def service_with_key(key):
    return SimpleNamespace(provider="custom", client=SimpleNamespace(api_key=key))


def test_a_refused_key_on_an_endpoint_sent_none_says_the_setting_names_no_key_variable():
    event = streaming.model_error(service_with_key(""), Refused("401 Unauthorized"))
    assert event["error_key"] == "modelAuthNoKey"
    assert "names no key variable" in event["error"] and "KUBEAST_AI_KEY_<NAME>" in event["error"]
    assert event["error_args"]["provider"]

    sent = streaming.model_error(service_with_key(OWN_KEY), Refused("401 Unauthorized"))
    assert sent["error_key"] == "modelAuth"
    assert streaming.model_error(SimpleNamespace(provider="custom"), Refused("401 Unauthorized"))["error_key"] == "modelAuth"


def test_the_screen_has_the_words_for_it():
    import json
    from pathlib import Path

    locales = Path(__file__).resolve().parents[3] / "frontend" / "src" / "i18n" / "locales"
    for lang in ("en", "ko"):
        catalog = json.loads((locales / f"{lang}.json").read_text(encoding="utf-8"))
        text = catalog["aiChat"]["error"]["modelAuthNoKey"]
        assert "{{provider}}" in text and "{{detail}}" in text
