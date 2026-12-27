"""The four routes that record what a model form sent (create, update, connection test, model list) keep a key
variable's name only when ai-service takes it, and of a secret's name only that one is set: in the audit row, the log
and the answer. The values here are made up."""
import json
import logging
from types import SimpleNamespace

import pytest

from app.services import audit_writer, model_config_audit, model_config_policy

PREFIXED = "sk-madeup-value-for-this-test-0001"
BARE = "madeupValueForThisTestOnly0042"
ADMIN = SimpleNamespace(user_id="u1", email="admin@example.com", has_permission=lambda _p: True)
FIELDS = ("api_key_env", "api_key_secret_key", "api_key_secret_name")


def _config(**change):
    fields = dict(id=1, name="stored", provider="openai", model="m", base_url=None, api_key_env="OPENAI_API_KEY",
                  api_key_secret_name=None, api_key_secret_key=None, extra_headers={}, ca_cert=None, tls_verify=True,
                  enabled=True, is_default=False, tier="default", context_tokens=None)
    return SimpleNamespace(**{**fields, **change})


@pytest.fixture
def written(monkeypatch, caplog, capsys):
    rows = []

    async def write(**row):
        rows.append(row)
        audit_writer._emit_stdout(audit_writer._record(**row))
        return True

    async def ready():
        return None

    class Db:
        current = _config()

        async def get_model_config(self, _id):
            return self.current

        async def create_model_config(self, _data):
            raise ValueError("not stored here")

        async def update_model_config(self, _id, _data, _settle=None):
            raise ValueError("not stored here")

    async def db():
        return Db()

    async def no_call(*_a, **_kw):
        raise AssertionError("nothing goes to a provider")

    from app import api_public, database

    monkeypatch.setattr(audit_writer, "write_audit", write)
    monkeypatch.setattr(audit_writer, "require_audit_ready", ready)
    monkeypatch.setattr(database, "get_db_service", db)
    for name in ("_test_openai_compatible", "_list_models"):
        monkeypatch.setattr(api_public, name, no_call)
    monkeypatch.setenv("OPENAI_API_KEY", "not-a-real-key")
    caplog.set_level(logging.DEBUG)

    def text():
        return json.dumps(rows, default=str) + caplog.text + capsys.readouterr().out

    return SimpleNamespace(rows=rows, text=text, db=Db)


def _body(change):
    return {"name": "n", "provider": "openai", "model": "m", "api_key_env": "OPENAI_API_KEY", **change}


async def _create(body):
    from app import api

    return await api.create_model_config(None, ADMIN, body)


async def _update(body):
    from app import api

    return await api.update_model_config(1, None, ADMIN, body)


async def _test(body):
    from app import api_public

    return await api_public.test_model_connection(None, ADMIN, body)


async def _models(body):
    from app import api_public

    return await api_public.list_provider_models(None, ADMIN, body)


def _assert_absent(text, secret):
    low = text.lower()
    assert secret.lower() not in low
    assert secret[:10].lower() not in low and secret[-10:].lower() not in low


@pytest.mark.parametrize("route", [_create, _update, _test, _models])
@pytest.mark.parametrize("field", FIELDS)
@pytest.mark.parametrize("secret", [PREFIXED, BARE], ids=["prefixed", "bare"])
async def test_a_route_keeps_only_a_variable_name_ai_service_takes(written, route, field, secret):
    try:
        answer = repr(await route(_body({field: secret})))
    except Exception as e:  # refused or failed: the row and the answer are what matter
        answer = str(getattr(e, "detail", e))
    assert written.rows, "a row is written"
    _assert_absent(written.text() + answer, secret)


@pytest.mark.parametrize("secret", [PREFIXED, BARE], ids=["prefixed", "bare"])
async def test_a_stored_value_from_before_the_check_is_not_recorded_on_update(written, secret):
    written.db.current = _config(api_key_env=secret, api_key_secret_name=secret)
    try:
        await _update({"model": "m2"})
    except Exception:
        pass
    _assert_absent(written.text(), secret)


async def test_allowed_variable_names_are_recorded_as_sent(written):
    body = {"api_key_env": "KUBEAST_AI_KEY_GROQ_2", "api_key_secret_key": "ANTHROPIC_API_KEY"}
    await model_config_audit.record("ai.model_config.create", ADMIN, None, "n", after={**body, "api_key_secret_name": "keys"})
    assert written.rows[-1]["after"]["after"] == {**body, "api_key_secret_name": model_config_audit.SECRET_NAME_SET}


def test_a_value_that_is_no_text_and_a_view_passed_again():
    out = model_config_audit.view({"api_key_env": 5, "api_key_secret_key": ["x"], "api_key_secret_name": {"a": 1}})
    assert out == {"api_key_env": model_config_audit.NOT_A_VARIABLE, "api_key_secret_key": model_config_audit.NOT_A_VARIABLE,
                   "api_key_secret_name": model_config_audit.SECRET_NAME_SET}
    assert model_config_audit.view(out) == out


@pytest.mark.parametrize("secret", [PREFIXED, BARE], ids=["prefixed", "bare"])
def test_the_subscription_rule_does_not_repeat_a_stored_value(secret):
    with pytest.raises(model_config_policy.PolicyError) as e:
        model_config_policy.check_provider_fields("claude-code", (secret,), None)
    _assert_absent(str(e.value), secret)


def test_a_stored_disallowed_name_is_not_logged(caplog):
    from app.services import model_config_service

    assert model_config_service._key_variables(_config(api_key_env=BARE)) == []
    assert caplog.records
    _assert_absent(caplog.text, BARE)


@pytest.mark.parametrize("secret", [PREFIXED, BARE], ids=["prefixed", "bare"])
async def test_an_update_that_is_stored_records_neither_value(written, monkeypatch, secret):
    from datetime import datetime

    from app import api

    async def stored(_self, _id, data, _settle=None):
        return _config(**{**data, "created_at": datetime(2026, 1, 1), "updated_at": datetime(2026, 1, 1)})

    monkeypatch.setattr(written.db, "update_model_config", stored)
    monkeypatch.setattr(api, "_invalidate_caches", lambda: None)
    await _update({"api_key_secret_name": secret})
    assert written.rows[-1]["result"] == "success"
    assert written.rows[-1]["after"]["after"]["api_key_secret_name"] == model_config_audit.SECRET_NAME_SET
    _assert_absent(written.text(), secret)


@pytest.mark.parametrize("path", ["/model-configs", "/model-configs/test", "/model-configs/models"])
@pytest.mark.parametrize("send", [{"content": '{"api_key_env": "%s"}' % BARE}, {"json": [{"api_key_env": BARE}]}], ids=["no-type", "list"])
async def test_a_body_that_is_not_an_object_is_refused_without_repeating_it(path, send):
    import httpx

    import main
    from app.security import require_admin, require_auth

    monkeyed = {require_auth: lambda: ADMIN, require_admin: lambda: ADMIN}
    main.app.dependency_overrides.update(monkeyed)
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app), base_url="http://t") as c:
            r = await c.post("/api/v1/ai" + path, **send)
    finally:
        for d in monkeyed:
            main.app.dependency_overrides.pop(d, None)
    assert r.status_code == 422 and r.json()["detail"][0]["msg"]
    _assert_absent(r.text, BARE)


async def test_a_failed_statement_names_no_value_it_held(tmp_path):
    from sqlalchemy import text
    from sqlalchemy.exc import DBAPIError

    from app.database import DatabaseService

    db = DatabaseService(f"sqlite+aiosqlite:///{tmp_path}/t.db")
    try:
        async with db.engine.connect() as conn:
            with pytest.raises(DBAPIError) as e:
                await conn.execute(text("INSERT INTO nowhere (a) VALUES (:a)"), {"a": BARE})
    finally:
        await db.engine.dispose()
    _assert_absent(str(e.value), BARE)
