"""An openai setting falls back to OPENAI_API_KEY only where it sends to OpenAI's API: no base_url, or https at
api.openai.com or a host under it. With another base_url, which the API or a ModelConfig can give it, the setting gets
the key its own variable holds, OPENAI_API_KEY only when it names that variable, and is refused before anything is sent
when it names none or one that holds nothing. The chart's single key with ai.baseUrl and no stored setting is as
before."""
from datetime import datetime, timezone
from types import SimpleNamespace

import httpx
import pytest

from app import api
from app.config import settings
from app.services import model_config_policy, model_config_service, provider_adapter

OPENAI_KEY = "sk-openai-of-this-install"
OWN_KEY = "own-key-of-the-gateway"
COMPLETION = {
    "id": "c1", "object": "chat.completion", "created": 0, "model": "m",
    "choices": [{"index": 0, "message": {"role": "assistant", "content": "ok"}, "finish_reason": "stop"}],
    "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
}

OPENAI_API = [
    "https://api.openai.com/v1",
    "https://api.openai.com",
    "https://API.OpenAI.com/v1/",
    "https://api.openai.com:443/v1",
    "https://eu.api.openai.com/v1",
]
ELSEWHERE = [
    "https://gateway.example.test/v1",
    "http://api.openai.com/v1",
    "https://api.openai.com:8443/v1",
    "https://api.openai.com.example.test/v1",
    "https://notapi.openai.com/v1",
    "https://api.openai.com@gateway.example.test/v1",
    "https://gateway.example.test/api.openai.com/v1",
    "http://10.0.0.5:4000",
]
# httpx sends a URL's user part as Basic credentials in place of the key, so the requests are read without it
SENT_ELSEWHERE = [u for u in ELSEWHERE if "@" not in u]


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
    monkeypatch.setattr(settings, "OPENAI_BASE_URL", "")
    monkeypatch.setenv("OPENAI_API_KEY", OPENAI_KEY)
    monkeypatch.delenv("KUBEAST_AI_KEY_GATEWAY", raising=False)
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


async def sent(seen, resolved):
    service = api._new_ai_service(resolved)
    await service.client.chat.completions.create(model="m", messages=[{"role": "user", "content": "ping"}], max_tokens=5)
    return seen[-1]


@pytest.mark.parametrize("base_url", OPENAI_API)
@pytest.mark.parametrize("provider", ["openai", None, "OpenAI"])
async def test_openais_api_keeps_the_fallback(install, provider, base_url):
    config = row(provider=provider, base_url=base_url)
    resolved = model_config_service._build_resolved(config)
    assert resolved.api_key == OPENAI_KEY
    request = await sent(install, resolved)
    assert request.headers["authorization"] == f"Bearer {OPENAI_KEY}"
    assert request.url.host.endswith("api.openai.com")


@pytest.mark.parametrize("base_url", ELSEWHERE)
@pytest.mark.parametrize("provider", ["openai", None, "OpenAI"])
async def test_another_address_naming_no_key_variable_is_refused_before_anything_is_sent(install, provider, base_url):
    config = row(provider=provider, base_url=base_url)
    with pytest.raises(model_config_service.ModelConfigUnusable) as exc:
        model_config_service._build_resolved(config, model_config_service.named(config))
    assert str(exc.value) == ('model config "mine" has a base_url that is not OpenAI\'s API, so it does not get '
                              "OPENAI_API_KEY in place of its own key: name the key variable that holds that endpoint's key")
    assert OPENAI_KEY not in str(exc.value)
    assert install == [], "nothing is sent"


@pytest.mark.parametrize("field", ["api_key_env", "api_key_secret_key"])
@pytest.mark.parametrize("base_url", ELSEWHERE)
async def test_another_address_naming_a_variable_that_holds_nothing_is_refused_naming_it(install, base_url, field):
    config = row(base_url=base_url, **{field: "KUBEAST_AI_KEY_GATEWAY"})
    with pytest.raises(model_config_service.ModelConfigUnusable) as exc:
        model_config_service._build_resolved(config, model_config_service.named(config))
    assert str(exc.value) == 'model config "mine" names the key variable KUBEAST_AI_KEY_GATEWAY, which is not set in ai-service'
    assert install == [], "nothing is sent"


@pytest.mark.parametrize("base_url", SENT_ELSEWHERE)
async def test_another_address_gets_the_key_its_own_variable_holds(install, monkeypatch, base_url):
    monkeypatch.setenv("KUBEAST_AI_KEY_GATEWAY", OWN_KEY)
    resolved = model_config_service._build_resolved(row(base_url=base_url, api_key_env="KUBEAST_AI_KEY_GATEWAY"))
    assert resolved.api_key == OWN_KEY
    assert (await sent(install, resolved)).headers["authorization"] == f"Bearer {OWN_KEY}"


@pytest.mark.parametrize("base_url", ELSEWHERE)
async def test_another_address_may_name_openai_api_key_itself(install, base_url):
    resolved = model_config_service._build_resolved(row(base_url=base_url, api_key_env="OPENAI_API_KEY"))
    assert resolved.api_key == OPENAI_KEY


async def test_the_charts_single_key_with_its_base_url_is_as_before(install, monkeypatch):
    monkeypatch.setattr(settings, "OPENAI_BASE_URL", "https://gateway.example.test/v1")
    resolved = model_config_service._build_resolved(None)
    assert (resolved.api_key, resolved.base_url, resolved.installer_base_url) == (OPENAI_KEY, "https://gateway.example.test/v1", True)


@pytest.mark.parametrize("base_url,expected", [(u, True) for u in OPENAI_API] + [(u, False) for u in ELSEWHERE] + [
    (None, True), ("", True), ("  ", True), ("https://[::1", False), ("https://api.openai.com:notaport/v1", False),
])
def test_what_is_openais_api(base_url, expected):
    assert model_config_service._openai_api(base_url) is expected
