"""M3: provider API keys are never stored — configs only name an env var."""
import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from app.models.model_config import ModelConfigCreate, ModelConfigUpdate, ModelConfigResponse, API_KEY_NOT_STORED


def test_create_rejects_plaintext_api_key():
    with pytest.raises(ValidationError) as exc:
        ModelConfigCreate(name="x", model="gpt", api_key="sk-secret")
    assert API_KEY_NOT_STORED in str(exc.value)


def test_update_rejects_plaintext_api_key():
    with pytest.raises(ValidationError):
        ModelConfigUpdate(api_key="sk-secret")


def test_create_accepts_env_name_only():
    cfg = ModelConfigCreate(name="x", model="gpt", api_key_env="OPENAI_API_KEY")
    dumped = cfg.model_dump(exclude_unset=True)
    assert dumped["api_key_env"] == "OPENAI_API_KEY"
    assert "api_key" not in dumped


def test_response_has_no_stored_key_flag():
    assert "api_key_set" not in ModelConfigResponse.model_fields
    assert "api_key" not in ModelConfigResponse.model_fields


def test_resolve_api_key_reads_env_only(monkeypatch):
    from types import SimpleNamespace
    from app.services.model_config_service import _resolve_api_key

    monkeypatch.setenv("KUBEAST_AI_KEY_MY_LLM", "from-env")
    cfg = SimpleNamespace(api_key="leaked", api_key_env="KUBEAST_AI_KEY_MY_LLM", api_key_secret_key=None)
    assert _resolve_api_key(cfg) == "from-env"

    cfg = SimpleNamespace(api_key="leaked", api_key_env=None, api_key_secret_key=None)
    assert _resolve_api_key(cfg) is None

    # A variable outside the key allow-list is never read, even when set
    # (model_config_policy): a row written before the rule gets no key.
    monkeypatch.setenv("DATABASE_URL", "postgresql://user:pw@db/x")
    cfg = SimpleNamespace(api_key=None, api_key_env="DATABASE_URL", api_key_secret_key=None)
    assert _resolve_api_key(cfg) is None


async def test_connection_test_resolves_api_key_env(monkeypatch):
    from app import api_public

    seen = {}

    async def fake_openai(api_key, model, base, tls_verify, provider="", judged=True, options=None, compatible=False, headers=None):
        seen["key"] = api_key
        return {"success": True, "message": "ok"}

    monkeypatch.setattr(api_public, "_test_openai_compatible", fake_openai)
    monkeypatch.setenv("OPENAI_API_KEY", "env-key")
    res = await api_public._test_model_connection({"provider": "openai", "model": "gpt-4o-mini", "api_key_env": "OPENAI_API_KEY"})
    assert res["success"] and seen["key"] == "env-key"


async def test_connection_test_unset_env_is_400(monkeypatch):
    from app import api_public

    monkeypatch.delenv("KUBEAST_AI_KEY_NOPE", raising=False)
    with pytest.raises(HTTPException) as exc:
        await api_public._test_model_connection({"provider": "openai", "model": "gpt-4o-mini", "api_key_env": "KUBEAST_AI_KEY_NOPE"})
    assert exc.value.status_code == 400
    assert "KUBEAST_AI_KEY_NOPE" in exc.value.detail

    # A name outside the allow-list is refused before the environment is read.
    monkeypatch.setenv("DATABASE_URL", "postgresql://user:pw@db/x")
    with pytest.raises(HTTPException) as exc:
        await api_public._test_model_connection({"provider": "openai", "model": "gpt-4o-mini", "api_key_env": "DATABASE_URL"})
    assert exc.value.status_code == 400 and "api_key_env" in exc.value.detail


async def test_create_route_returns_400_for_plaintext_key():
    """The admin route maps the validation error to 400 instead of 500."""
    from app import api as api_module

    class Admin:
        role = "admin"
        permissions = ("*",)

        def has_permission(self, perm):
            return True

    with pytest.raises(HTTPException) as exc:
        await api_module.create_model_config(None, payload=Admin(), request={"name": "x", "model": "m", "api_key": "sk-1"})
    assert exc.value.status_code == 400
    assert "api_key is not stored" in exc.value.detail


def test_resolved_key_is_masked_in_errors(monkeypatch):
    from types import SimpleNamespace
    from app.services.ai.debug_dump import safe_error
    from app.services.model_config_service import _build_resolved

    key = "9c" * 16  # an Azure-style key: no prefix the patterns know
    monkeypatch.setenv("KUBEAST_AI_KEY_AZURE", key)
    cfg = SimpleNamespace(provider="openai", model="m", base_url=None, api_key_env="KUBEAST_AI_KEY_AZURE", api_key_secret_key=None,
                          extra_headers=None, tls_verify=None, ca_cert=None, options=None)
    assert _build_resolved(cfg).api_key == key
    assert key not in safe_error(RuntimeError(f"401 invalid subscription key {key}"))
