"""Stored extra headers do not follow a model to another address or provider: they are sent again or removed."""
import asyncio
import json
import pathlib
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app import api as api_module
from app.database import DatabaseService
from app.services import model_config_audit, model_config_policy

CASES = json.loads((pathlib.Path(__file__).parents[3] / "frontend/src/utils/storeAddress.cases.json").read_text())
OLD = "https://llm.example.com/v1"
NEW = "https://other.example.net/v1"


@pytest.mark.parametrize("case", [c for c in CASES if not c.get("kindPrefix")], ids=lambda c: c["name"])
def test_the_address_rule_answers_the_shared_cases(case):
    assert model_config_policy.same_origin(case["old"], case["new"]) is case["same"]


async def _update(monkeypatch, request, headers={"X-Tenant": "secret"}, base_url=OLD, provider="custom"):
    current = SimpleNamespace(
        id=1, name="m", provider=provider, model="x", base_url=base_url, extra_headers=dict(headers), api_key_env=None,
        api_key_secret_key=None, api_key_secret_name=None, ca_cert=None, enabled=True, is_default=False,
    )
    saved = []

    class Db:
        async def get_model_config(self, _id):
            return current

        async def update_model_config(self, _id, data, settle=None):
            saved.append(settle(current, data) if settle else data)
            raise ValueError("saved")  # the route stops here; what it would store is in `saved`

    async def get_db():
        return Db()

    async def nothing(*_a, **_kw):
        return None

    monkeypatch.setattr("app.database.get_db_service", get_db)
    monkeypatch.setattr(model_config_audit, "ready_or_503", nothing)
    monkeypatch.setattr(model_config_audit, "record", nothing)
    monkeypatch.setattr(model_config_audit, "view", lambda _c: {})
    monkeypatch.setattr(api_module, "_require_admin", lambda _p: None)
    monkeypatch.setattr(model_config_policy, "check_base_url", lambda _u: None)
    with pytest.raises(HTTPException) as exc:
        await api_module.update_model_config(1, None, payload=None, request=request)
    return exc.value.detail, saved


@pytest.mark.parametrize("request_body", [
    {"base_url": "https://other.example.com/v1"},
    {"base_url": "http://llm.example.com/v1"},
    {"base_url": "https://llm.example.com:8443/v1"},
    {"provider": "openai"},
    {"base_url": "https://other.example.com/v1", "extra_headers": {"X-Tenant": "***"}},
    {"base_url": "https://other.example.com/v1", "extra_headers": None},
    {"base_url": "https://other.example.com/v1", "extra_headers": {"X-New": "a", "X-Tenant": "***"}},
])
async def test_a_move_that_would_keep_stored_headers_is_refused(monkeypatch, request_body):
    detail, saved = await _update(monkeypatch, dict(request_body))
    assert detail.startswith("extra_headers: ") and "example.com" not in detail and "secret" not in detail
    assert saved == []


async def test_an_emptied_address_counts_as_a_move(monkeypatch):
    detail, saved = await _update(monkeypatch, {"base_url": None}, provider="openai")
    assert detail.startswith("extra_headers: ") and saved == []


async def test_a_first_address_counts_as_a_move(monkeypatch):
    detail, saved = await _update(monkeypatch, {"base_url": OLD}, base_url=None)
    assert detail.startswith("extra_headers: ") and saved == []


@pytest.mark.parametrize("request_body,stored", [
    ({"base_url": "https://llm.example.com/other/v1"}, None),
    ({"base_url": "https://LLM.example.com.:443/v1", "provider": "custom"}, None),
    ({"model": "y"}, None),
    ({"base_url": "https://other.example.com/v1", "extra_headers": {}}, {}),
    ({"base_url": "https://other.example.com/v1", "extra_headers": {"X-Tenant": "new"}}, {"X-Tenant": "new"}),
    ({"base_url": OLD, "extra_headers": {"X-Tenant": "***"}}, {"X-Tenant": "secret"}),
])
async def test_what_keeps_the_address_or_names_the_headers_is_saved(monkeypatch, request_body, stored):
    detail, saved = await _update(monkeypatch, dict(request_body))
    assert detail == "saved", detail
    assert saved[0].get("extra_headers") == stored


async def test_a_model_with_no_stored_header_moves(monkeypatch):
    detail, _ = await _update(monkeypatch, {"base_url": "https://other.example.com/v1"}, headers={})
    assert detail == "saved"


async def test_an_emptied_base_url_is_stored(monkeypatch):
    detail, saved = await _update(monkeypatch, {"base_url": None, "provider": "openai"}, headers={})
    assert detail == "saved" and saved[0]["base_url"] is None


@pytest.fixture
async def real_db(tmp_path, monkeypatch):
    service = DatabaseService(f"sqlite+aiosqlite:///{tmp_path}/models.db")
    await service.init_db()

    async def get_db():
        return service

    async def nothing(*_a, **_kw):
        return None

    monkeypatch.setattr("app.database.get_db_service", get_db)
    monkeypatch.setattr(model_config_audit, "ready_or_503", nothing)
    monkeypatch.setattr(model_config_audit, "record", nothing)
    monkeypatch.setattr(api_module, "_require_admin", lambda _p: None)
    monkeypatch.setattr(model_config_policy, "check_base_url", lambda _u: None)
    yield service
    await service.engine.dispose()


async def _status(config_id, request):
    try:
        await api_module.update_model_config(config_id, None, payload=None, request=request)
        return 200
    except HTTPException as e:
        return e.status_code


@pytest.mark.parametrize("stored,held,between", [
    # the echoed mask read the header before the other request moved the address and removed it
    ({"X-Tenant": "secret"}, {"extra_headers": {"X-Tenant": "***"}}, {"base_url": NEW, "extra_headers": {}}),
    # the move read a config with no header, which got one before it was stored
    ({}, {"base_url": NEW}, {"extra_headers": {"X-Tenant": "secret"}}),
], ids=["mask read before the move", "move read before the header"])
async def test_overlapping_updates_leave_no_header_at_the_new_address(real_db, monkeypatch, stored, held, between):
    config_id = (await real_db.create_model_config(
        {"name": "m", "provider": "custom", "model": "x", "base_url": OLD, "extra_headers": stored})).id
    read, go = asyncio.Event(), asyncio.Event()
    update = real_db.update_model_config

    async def wait_for_the_other(i, data, *rest):
        if data.keys() == held.keys():
            read.set()
            await go.wait()
        return await update(i, data, *rest)

    monkeypatch.setattr(real_db, "update_model_config", wait_for_the_other)
    first = asyncio.create_task(_status(config_id, dict(held)))
    await read.wait()
    assert await _status(config_id, dict(between)) == 200
    go.set()
    await first
    end = await real_db.get_model_config(config_id)
    assert not (end.base_url == NEW and "secret" in end.extra_headers.values()), end.extra_headers


async def test_a_mask_with_no_stored_value_is_refused_by_name(monkeypatch):
    detail, saved = await _update(monkeypatch, {"extra_headers": {"X-Tenant": "***", "X-Gone": "***", "X-New": "plain-value"}})
    assert detail.startswith("extra_headers: ") and "X-Gone" in detail
    assert not any(word in detail for word in ("X-Tenant", "secret", "plain-value"))
    assert saved == []
