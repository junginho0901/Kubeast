"""OPENAI_API_KEY, the chart's older single key, is OpenAI's: only a setting of provider openai is given it when its own
key variable holds nothing. A setting of any other provider gets its own key or none: one that needs a key is refused
before anything is sent, and Ollama, which can run without one, is called with no key unless it names a variable that
holds nothing."""
from datetime import datetime, timezone
from types import SimpleNamespace

import httpx
import pytest

from app import api
from app.config import settings
from app.services import model_config_policy, model_config_service, provider_adapter

OPENAI_KEY = "sk-openai-of-this-install"
OWN_KEY = "own-key-of-this-provider"
AZURE_URL = "https://res.openai.azure.com/openai/v1"
OLLAMA_URL = "http://ollama.example.test:11434"
OWN_VARIABLES = ("ANTHROPIC_API_KEY", "GEMINI_API_KEY", "KUBEAST_AI_KEY_AZURE", "KUBEAST_AI_KEY_OLLAMA", "KUBEAST_AI_KEY_OTHER")
COMPLETION = {
    "id": "c1", "object": "chat.completion", "created": 0, "model": "m",
    "choices": [{"index": 0, "message": {"role": "assistant", "content": "ok"}, "finish_reason": "stop"}],
    "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
}

# provider, the base_url its setting needs (None: its own address), the variable the screens offer for it
NEED_A_KEY = [
    ("anthropic", None, "ANTHROPIC_API_KEY"),
    ("google", None, "GEMINI_API_KEY"),
    ("gemini", None, "GEMINI_API_KEY"),
    ("azure", AZURE_URL, "KUBEAST_AI_KEY_AZURE"),
    ("azureopenai", AZURE_URL, "KUBEAST_AI_KEY_AZURE"),
]


def row(**over):
    now = datetime.now(timezone.utc)
    values = dict(id=1, name="mine", provider="openai", model="m", base_url=None, api_key_env=None,
                  api_key_secret_name=None, api_key_secret_key=None, extra_headers={}, tls_verify=True, ca_cert=None,
                  options=None, enabled=True, is_default=False, tier="default", created_at=now, updated_at=now)
    values.update(over)
    return SimpleNamespace(**values)


@pytest.fixture
def install(monkeypatch):
    """OPENAI_API_KEY set in ai-service, as the chart's ai.openaiApiKey sets it, and no other key; every model request
    kept with its headers."""
    monkeypatch.setattr(settings, "OPENAI_API_KEY", OPENAI_KEY)
    monkeypatch.setenv("OPENAI_API_KEY", OPENAI_KEY)
    for name in OWN_VARIABLES:
        monkeypatch.delenv(name, raising=False)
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


@pytest.mark.parametrize("provider,base_url,variable", NEED_A_KEY)
async def test_a_provider_that_needs_a_key_and_names_none_is_refused(install, provider, base_url, variable):
    config = row(provider=provider, base_url=base_url)
    with pytest.raises(model_config_service.ModelConfigUnusable) as exc:
        model_config_service._build_resolved(config, model_config_service.named(config))
    assert str(exc.value) == f'API key is missing for model config "mine" (provider={provider})'
    assert install == [], "nothing is sent"


@pytest.mark.parametrize("field", ["api_key_env", "api_key_secret_key"])
@pytest.mark.parametrize("provider,base_url,variable", NEED_A_KEY)
async def test_a_provider_whose_own_variable_holds_nothing_is_refused(install, provider, base_url, variable, field):
    config = row(provider=provider, base_url=base_url, **{field: variable})
    with pytest.raises(model_config_service.ModelConfigUnusable) as exc:
        model_config_service._build_resolved(config, model_config_service.named(config))
    assert "API key is missing" in str(exc.value) and OPENAI_KEY not in str(exc.value)
    assert install == [], "nothing is sent"


@pytest.mark.parametrize("provider,base_url,variable", NEED_A_KEY)
async def test_a_provider_at_an_address_it_names_gets_no_openai_key_either(install, provider, base_url, variable):
    config = row(provider=provider, base_url=base_url or "https://proxy.example.test/v1")
    with pytest.raises(model_config_service.ModelConfigUnusable, match="API key is missing"):
        model_config_service._build_resolved(config)


@pytest.mark.parametrize("provider,base_url,variable", NEED_A_KEY)
async def test_a_provider_with_its_own_key_uses_it(install, monkeypatch, provider, base_url, variable):
    monkeypatch.setenv(variable, OWN_KEY)
    assert model_config_service._build_resolved(row(provider=provider, base_url=base_url, api_key_env=variable)).api_key == OWN_KEY


async def test_ollama_naming_no_key_variable_is_called_with_no_key(install):
    config = row(provider="ollama", base_url=OLLAMA_URL)
    assert model_config_service._build_resolved(config).api_key == ""
    sent = await bearer_sent(install, config)
    assert OPENAI_KEY not in (sent or "")
    assert sent == "Bearer ollama", "a client with no key sends the placeholder it always sent for a keyless endpoint"


@pytest.mark.parametrize("field", ["api_key_env", "api_key_secret_key"])
async def test_ollama_naming_a_variable_that_holds_nothing_is_refused_naming_it(install, monkeypatch, field):
    config = row(provider="ollama", base_url=OLLAMA_URL, **{field: "KUBEAST_AI_KEY_OLLAMA"})
    with pytest.raises(model_config_service.ModelConfigUnusable) as exc:
        model_config_service._build_resolved(config, model_config_service.named(config))
    assert str(exc.value) == 'model config "mine" names the key variable KUBEAST_AI_KEY_OLLAMA, which is not set in ai-service'
    assert install == [], "nothing is sent"

    monkeypatch.setenv("KUBEAST_AI_KEY_OLLAMA", OWN_KEY)
    assert await bearer_sent(install, config) == f"Bearer {OWN_KEY}"


@pytest.mark.parametrize("provider", ["openai", None, "OpenAI"])
async def test_openai_keeps_the_older_fallback(install, provider):
    for config in (row(provider=provider), row(provider=provider, api_key_env="KUBEAST_AI_KEY_OTHER")):
        assert model_config_service._build_resolved(config).api_key == OPENAI_KEY
    assert await bearer_sent(install, row(provider=provider)) == f"Bearer {OPENAI_KEY}"


@pytest.mark.parametrize("provider,base_url,variable", NEED_A_KEY + [("ollama", OLLAMA_URL, ""), ("custom", OLLAMA_URL, "")])
async def test_every_provider_may_still_name_openai_api_key_itself(install, provider, base_url, variable):
    config = row(provider=provider, base_url=base_url, api_key_env="OPENAI_API_KEY")
    assert model_config_service._build_resolved(config).api_key == OPENAI_KEY
