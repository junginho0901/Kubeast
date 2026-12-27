"""The next config of an administrator's list when a model's provider fails (app/services/ai/model_fallback.py), with fake
providers: no request is sent to any model."""
import dataclasses
import time
from types import SimpleNamespace

import httpx
import jwt
import openai
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa

from main import app
from app import api, security
from app.database import DatabaseService
from app.services import audit_writer, claude_code, model_config_service as mcs
from app.services.ai import model_errors, model_fallback
from app.services.ai import usage as usage_acct
from app.services.model_config_policy import AddressRefused

REQ = httpx.Request("POST", "https://api.example.com/v1/chat/completions")


def refusal(status: int, code=None):
    cls = {429: openai.RateLimitError, 503: openai.InternalServerError, 401: openai.AuthenticationError,
           402: openai.APIStatusError, 400: openai.BadRequestError}[status]
    return cls("refused", response=httpx.Response(status, request=REQ), body={"message": "refused", "code": code})


class FakeClient:
    """A client whose create answers or raises what it is given, in turn, and keeps the calls."""

    def __init__(self, *outcomes):
        self.outcomes = list(outcomes)
        self.calls = []
        self.provider = "fake"
        self.chat = SimpleNamespace(completions=SimpleNamespace(create=self._create))

    async def _create(self, **kwargs):
        self.calls.append(kwargs)
        outcome = self.outcomes.pop(0) if len(self.outcomes) > 1 else self.outcomes[0]
        if isinstance(outcome, BaseException):
            raise outcome
        return outcome


def chain(*clients, names=("a", "b", "c")):
    targets = [model_fallback.Target(names[i], c, f"{names[i]}-model", primary=i == 0) for i, c in enumerate(clients)]
    return model_fallback.FallbackClient(clients[0], targets)


@pytest.fixture(autouse=True)
def fresh(monkeypatch):
    model_fallback.reset_rests()
    now = {"t": 1000.0}
    monkeypatch.setattr(model_fallback, "_clock", lambda: now["t"])
    token = usage_acct._turn_fallbacks.set([])
    audit = []

    async def write(**kw):
        audit.append(kw)
        return True

    monkeypatch.setattr(audit_writer, "write_audit", write)
    yield SimpleNamespace(now=now, audit=audit)
    usage_acct._turn_fallbacks.reset(token)
    model_fallback.reset_rests()


async def test_a_config_with_no_list_keeps_its_own_client():
    client = FakeClient("x")
    resolved = SimpleNamespace(provider="openai", model="m", fallbacks=())
    assert model_fallback.for_resolved(client, resolved) is client
    assert model_fallback.for_resolved(client, SimpleNamespace(provider="openai", model="m")) is client


async def test_with_no_failure_the_first_config_answers_with_the_request_as_it_was(fresh):
    a, b = FakeClient("answer"), FakeClient("other")
    out = await chain(a, b).chat.completions.create(model="a-model", messages=[{"role": "user", "content": "hi"}])
    assert out == "answer" and b.calls == []
    assert a.calls == [{"model": "a-model", "messages": [{"role": "user", "content": "hi"}]}]
    assert usage_acct.turn_fallbacks() == [] and fresh.audit == []


@pytest.mark.parametrize("status, kind", [(429, "rate"), (503, "unavailable"), (401, "auth"), (402, "credit")])
async def test_a_refusal_that_passes_with_another_provider_moves_to_the_next_config(status, kind, fresh):
    a, b = FakeClient(refusal(status)), FakeClient("from b")
    out = await chain(a, b).chat.completions.create(model="a-model", messages=[])
    assert out == "from b"
    assert b.calls == [{"model": "b-model", "messages": []}]  # the next config's own model name
    assert usage_acct.turn_fallbacks() == [{"from": "a", "to": "b", "kind": kind}]
    assert [(r["action"], r["target_id"], r["after"]) for r in fresh.audit] == [
        ("ai.model.fallback", "a", {"from": "a", "to": "b", "kind": kind})]


async def test_the_row_of_a_move_keeps_no_name_holding_a_key(fresh):
    key = "sk-" + "MadeUp0000000000000000"  # made up, put together so the file holds no key
    a, b = FakeClient(refusal(429)), FakeClient("from b")
    await chain(a, b, names=(key, f"b {key}")).chat.completions.create(model="m", messages=[])
    assert [(r["target_id"], r["after"]) for r in fresh.audit] == [
        ("(not recorded)", {"from": "(not recorded)", "to": "(not recorded)", "kind": "rate"})]


async def test_the_busy_claude_code_slots_move_too(fresh):
    err = RuntimeError("busy")
    err.busy = True
    a, b = FakeClient(err), FakeClient("from b")
    assert await chain(a, b).chat.completions.create(model="m") == "from b"
    assert usage_acct.turn_fallbacks()[0]["kind"] == "busy"


async def test_a_bad_request_and_a_refused_address_are_raised_as_they_are(fresh):
    for err, kind in ((refusal(400), model_errors.OTHER), (AddressRefused("x"), model_errors.ADDRESS)):
        a, b = FakeClient(err), FakeClient("from b")
        with pytest.raises(type(err)):
            await chain(a, b).chat.completions.create(model="m")
        assert b.calls == [] and model_errors.classify(err).kind == kind
    assert usage_acct.turn_fallbacks() == [] and fresh.audit == []


async def test_every_config_failing_raises_the_last_ones_error(fresh):
    last = refusal(503)
    a, b, c = FakeClient(refusal(429)), FakeClient(refusal(401)), FakeClient(last)
    with pytest.raises(openai.InternalServerError) as raised:
        await chain(a, b, c).chat.completions.create(model="m")
    assert raised.value is last
    assert [(e["from"], e["to"]) for e in usage_acct.turn_fallbacks()] == [("a", "b"), ("b", "c")]


async def test_a_failed_config_rests_30_seconds_doubling_to_5_minutes(fresh):
    a, b = FakeClient(refusal(429), "a again"), FakeClient("from b")
    client = chain(a, b)
    await client.chat.completions.create(model="m")
    assert len(a.calls) == 1
    usage_acct._turn_fallbacks.set([])
    fresh.now["t"] += 29
    assert await client.chat.completions.create(model="m") == "from b"
    assert len(a.calls) == 1  # left out while it rests, and the turn says so
    assert usage_acct.turn_fallbacks() == [{"from": "a", "to": "b", "kind": "rate"}]
    fresh.now["t"] += 2
    assert await client.chat.completions.create(model="m") == "a again"  # tried again after 30 s, and answered
    assert model_fallback._rests == {}
    # failing again and again: 30, 60, 120, 240, 300, 300
    lengths = []
    c = chain(FakeClient(refusal(429)), FakeClient("ok"))
    for _ in range(6):
        await c.chat.completions.create(model="m")
        lengths.append(model_fallback._rests["a"][1])
        fresh.now["t"] += model_fallback._rests["a"][1] + 1
    assert lengths == [30, 60, 120, 240, 300, 300]


async def test_when_every_config_rests_the_whole_list_is_tried(fresh):
    a, b = FakeClient(refusal(429), "a back"), FakeClient(refusal(503))
    client = chain(a, b)
    with pytest.raises(openai.InternalServerError):
        await client.chat.completions.create(model="m")
    assert await client.chat.completions.create(model="m") == "a back"


class Chunks:
    """A stream: the chunks it gives, and the error it raises at the end (or before the first chunk)."""

    def __init__(self, chunks, error=None):
        self.chunks, self.error = list(chunks), error
        self.closed = False

    def __aiter__(self):
        return self

    async def __anext__(self):
        if self.chunks:
            return self.chunks.pop(0)
        if self.error is not None:
            raise self.error
        raise StopAsyncIteration

    async def close(self):
        self.closed = True


async def drain(stream):
    return [c async for c in stream]


async def test_a_stream_that_fails_before_its_first_chunk_moves_to_the_next_config(fresh):
    a, b = FakeClient(Chunks([], error=refusal(503))), FakeClient(Chunks(["x", "y"]))
    stream = await chain(a, b).chat.completions.create(model="m", stream=True)
    assert await drain(stream) == ["x", "y"]
    assert b.calls[0]["stream"] is True and b.calls[0]["model"] == "b-model"
    assert usage_acct.turn_fallbacks() == [{"from": "a", "to": "b", "kind": "unavailable"}]
    assert (await stream.close()) is None  # what the stream gives besides chunks is the open one's


async def test_a_stream_that_failed_at_opening_moves_too(fresh):
    a, b = FakeClient(refusal(429)), FakeClient(Chunks(["x"]))
    stream = await chain(a, b).chat.completions.create(model="m", stream=True)
    assert await drain(stream) == ["x"]


async def test_a_stream_is_never_moved_after_its_first_chunk(fresh):
    a, b = FakeClient(Chunks(["x"], error=refusal(503))), FakeClient(Chunks(["y"]))
    stream = await chain(a, b).chat.completions.create(model="m", stream=True)
    seen = []
    with pytest.raises(openai.InternalServerError):
        async for chunk in stream:
            seen.append(chunk)
    assert seen == ["x"] and b.calls == [] and usage_acct.turn_fallbacks() == []


# ---- what the turn keeps ----


def test_the_answers_usage_has_a_fallback_key_only_when_the_model_moved():
    seen = {**usage_acct.new_turn_usage(), "seen": True, "prompt_tokens": 3, "completion_tokens": 2, "total_tokens": 5}
    assert "fallback" not in usage_acct.message_usage(seen, model="a-model")
    usage_acct.note_fallback("a", "b", "rate")
    assert usage_acct.message_usage(seen, model="a-model")["fallback"] == [{"from": "a", "to": "b", "kind": "rate"}]


def test_a_note_outside_a_turn_is_dropped():
    token = usage_acct._turn_fallbacks.set(None)
    try:
        usage_acct.note_fallback("a", "b", "rate")
        assert usage_acct.turn_fallbacks() == []
    finally:
        usage_acct._turn_fallbacks.reset(token)


# ---- the stored list ----


@pytest.fixture
async def db(tmp_path, monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test")
    service = DatabaseService(f"sqlite+aiosqlite:///{tmp_path}/fallbacks.db")
    await service.init_db()

    async def get():
        return service

    for module in ("app.services.model_config_service", "app.database"):
        monkeypatch.setattr(f"{module}.get_db_service", get)
    api._invalidate_caches()
    yield service
    api._invalidate_caches()
    await service.engine.dispose()


async def add(db, name, **kw):
    return await db.create_model_config({"name": name, "provider": "openai", "model": f"{name}-model", "api_key_env": "OPENAI_API_KEY", **kw})


async def test_the_list_is_kept_in_order_and_goes_with_a_deleted_config(db):
    a, b, c = await add(db, "a"), await add(db, "b"), await add(db, "c")
    assert await db.set_model_fallbacks(a.id, [c.id, b.id])
    assert [x.name for x in await db.get_model_fallbacks(a.id)] == ["c", "b"]
    assert await db.list_model_fallback_ids() == {a.id: [c.id, b.id]}
    assert await db.set_model_fallbacks(a.id, [b.id])  # replaced, not added to
    assert await db.list_model_fallback_ids() == {a.id: [b.id]}
    assert await db.set_model_fallbacks(a.id, [b.id + 100]) is False and await db.set_model_fallbacks(a.id + 100, []) is False
    assert await db.delete_model_config(b.id)
    assert await db.list_model_fallback_ids() == {}


async def test_a_resolved_config_carries_the_enabled_usable_members_of_its_list(db, monkeypatch):
    a, b, c, d = await add(db, "a", is_default=True), await add(db, "b"), await add(db, "c", enabled=False), \
        await add(db, "d", provider="anthropic", api_key_env="KUBEAST_AI_KEY_NONE")
    monkeypatch.delenv("KUBEAST_AI_KEY_NONE", raising=False)
    await db.set_model_fallbacks(a.id, [c.id, d.id, b.id])
    resolved = await mcs.resolve_model_config()
    assert resolved.name == "a" and [f.name for f in resolved.fallbacks] == ["b"]
    assert all(f.fallbacks == () for f in resolved.fallbacks)  # one level
    # a list nothing of which can run is no list: the config is the one it was
    await db.set_model_fallbacks(a.id, [c.id])
    mcs.invalidate_model_config_cache()
    plain = await mcs.resolve_model_config()
    assert plain.fallbacks == () and plain == dataclasses.replace(resolved, fallbacks=())


async def test_the_config_hash_changes_with_the_list_only(db):
    a, b = await add(db, "a", is_default=True), await add(db, "b")
    plain = await mcs.resolve_model_config()
    before = api._config_hash(plain)
    await db.set_model_fallbacks(a.id, [b.id])
    mcs.invalidate_model_config_cache()
    with_list = await mcs.resolve_model_config()
    assert api._config_hash(with_list) != before and api._config_hash(with_list).startswith(before)
    assert api._config_hash(dataclasses.replace(with_list, fallbacks=())) == before


async def test_a_service_of_a_config_with_a_list_runs_it_and_one_without_is_unchanged(db, monkeypatch):
    a, b = await add(db, "a", is_default=True), await add(db, "b")
    plain = api._new_ai_service(await mcs.resolve_model_config())
    assert not isinstance(plain.client, model_fallback.FallbackClient)
    await db.set_model_fallbacks(a.id, [b.id])
    mcs.invalidate_model_config_cache()
    listed = api._new_ai_service(await mcs.resolve_model_config())
    assert isinstance(listed.client, model_fallback.FallbackClient)
    assert listed.client.provider == plain.client.provider and listed.model == plain.model  # everything but chat is the first's


# ---- the routes ----

_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
ADMIN = {"*": ["admin.ai_models.*"]}


def token(permissions):
    now = int(time.time())
    return jwt.encode({"sub": "u1", "email": "ann@example.com", "role": "Member", "permissions": permissions, "tv": 0,
                       "iss": security.JWT_ISSUER, "aud": security.JWT_AUDIENCE, "iat": now, "exp": now + 300}, _KEY, algorithm="RS256")


@pytest.fixture
def rows(monkeypatch):
    out = []

    async def write(**kw):
        out.append(kw)
        return True

    async def ready():
        return None

    monkeypatch.setattr(audit_writer, "write_audit", write)
    monkeypatch.setattr(audit_writer, "require_audit_ready", ready)
    return out


@pytest.fixture
def call(db, monkeypatch):
    key = SimpleNamespace(key=_KEY.public_key())
    monkeypatch.setattr(security, "_jwk_client", SimpleNamespace(get_signing_key_from_jwt=lambda _t: key))
    monkeypatch.setattr(security, "AUTH_TOKEN_VERSION_URL", "")

    async def get():
        return db

    monkeypatch.setattr("app.api_model_fallbacks.get_db_service", get)

    async def send(method, path, permissions=ADMIN, body=None):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://kubeast") as client:
            return await client.request(method, path, headers={"Authorization": f"Bearer {token(permissions)}"}, json=body)

    return send


async def test_the_list_is_set_with_its_audit_row_and_shows_in_the_models_list(call, db, rows):
    a, b, c = await add(db, "a", is_default=True), await add(db, "b"), await add(db, "c")
    res = await call("PUT", f"/api/v1/ai/model-configs/{a.id}/fallbacks", body={"fallback_ids": [c.id, b.id]})
    assert res.status_code == 200 and res.json()["fallback_ids"] == [c.id, b.id]
    assert [x.name for x in await db.get_model_fallbacks(a.id)] == ["c", "b"]
    row = rows[-1]
    assert (row["action"], row["result"], row["target_id"]) == ("ai.model_config.fallbacks", "success", "a")
    assert row["after"]["from"] == [] and row["after"]["to"] == ["c", "b"] and row["after"]["fallback_ids"] == [c.id, b.id]
    listed = {x["name"]: x for x in (await call("GET", "/api/v1/ai/model-configs")).json()}
    assert listed["a"]["fallbacks"] == [c.id, b.id] and listed["b"]["fallbacks"] == [] and listed["a"]["context_tokens"] is None
    res = await call("PUT", f"/api/v1/ai/model-configs/{a.id}/fallbacks", body={"fallback_ids": []})
    assert res.status_code == 200 and await db.list_model_fallback_ids() == {}
    assert rows[-1]["after"]["from"] == ["c", "b"] and rows[-1]["after"]["to"] == []


async def test_a_list_that_cannot_run_is_refused_and_recorded(call, db, rows):
    a, b = await add(db, "a", is_default=True), await add(db, "b")
    off = await add(db, "off", enabled=False)
    url = f"/api/v1/ai/model-configs/{a.id}/fallbacks"
    for ids, status in (([a.id], 400), ([b.id, b.id], 400), ([off.id], 400), ([b.id + 100], 404)):
        res = await call("PUT", url, body={"fallback_ids": ids})
        assert res.status_code == status, (ids, res.text)
        assert rows[-1]["action"] == "ai.model_config.fallbacks" and rows[-1]["result"] == "failure"
    assert (await call("PUT", f"/api/v1/ai/model-configs/{b.id + 100}/fallbacks", body={"fallback_ids": []})).status_code == 404
    assert (await call("PUT", url, body={"fallback_ids": list(range(1, 7))})).status_code == 422  # a list holds 5
    assert await db.list_model_fallback_ids() == {}


@pytest.mark.parametrize("permissions", [{}, {"c": ["*"]}, {"*": ["admin.audit.read"]}], ids=["none", "Admin on one cluster", "another global permission"])
async def test_only_who_manages_the_models_sets_a_list(call, db, rows, permissions):
    a, b = await add(db, "a"), await add(db, "b")
    res = await call("PUT", f"/api/v1/ai/model-configs/{a.id}/fallbacks", permissions, {"fallback_ids": [b.id]})
    assert res.status_code == 403 and rows == [] and await db.list_model_fallback_ids() == {}


async def test_the_context_window_is_set_and_taken_away_on_the_config(call, db, rows):
    a = await add(db, "a", is_default=True)
    patch = lambda body: call("PATCH", f"/api/v1/ai/model-configs/{a.id}", body=body)  # noqa: E731
    assert (await patch({"context_tokens": 128000})).json()["context_tokens"] == 128000
    assert rows[-1]["action"] == "ai.model_config.update" and rows[-1]["after"]["after"]["context_tokens"] == 128000
    assert (await mcs.resolve_model_config()).context_tokens == 128000
    for bad in (0, -1, 100_000_001):
        assert (await patch({"context_tokens": bad})).status_code == 400
    assert (await patch({"context_tokens": None})).json()["context_tokens"] is None
    assert (await db.get_model_config(a.id)).context_tokens is None


def _subscription():
    """A Claude subscription's client as ProviderAdapter gives it: its create refuses a call with tools, nothing sent."""
    return SimpleNamespace(chat=SimpleNamespace(completions=claude_code._Completions("s-model", "setup-token")))


def _listed(monkeypatch, primary, *fallbacks):
    """for_resolved's client over (name, provider, client) fallbacks."""
    clients = {name: client for name, _provider, client in fallbacks}
    monkeypatch.setattr(model_fallback, "_adapter", lambda r: clients[r.name])
    resolved = SimpleNamespace(name="a", provider="openai", model="a-model", fallbacks=tuple(
        SimpleNamespace(name=name, provider=provider, model=f"{name}-model") for name, provider, _client in fallbacks))
    return model_fallback.for_resolved(primary, resolved)


TOOLS = [{"type": "function", "function": {"name": "t", "parameters": {"type": "object", "properties": {}}}}]


async def test_a_call_with_tools_passes_over_a_subscription_to_the_next_config(fresh, monkeypatch):
    a, c = FakeClient(refusal(429)), FakeClient("from c")
    client = _listed(monkeypatch, a, ("b", "claude-code", _subscription()), ("c", "openai", c))
    assert await client.chat.completions.create(model="a-model", messages=[], tools=TOOLS) == "from c"
    assert c.calls == [{"model": "c-model", "messages": [], "tools": TOOLS}]
    assert usage_acct.turn_fallbacks() == [{"from": "a", "to": "c", "kind": "rate"}]
    # a config that rests is passed on to the next config this call can use
    usage_acct._turn_fallbacks.set([])
    assert await client.chat.completions.create(model="a-model", messages=[], tools=TOOLS) == "from c"
    assert usage_acct.turn_fallbacks() == [{"from": "a", "to": "c", "kind": "rate"}]


async def test_with_only_a_subscription_listed_a_call_with_tools_raises_the_first_configs_refusal(monkeypatch):
    err = refusal(429)
    client = _listed(monkeypatch, FakeClient(err), ("b", "claude-code", _subscription()))
    for _ in range(2):  # the second time the first config rests: still it that is asked
        with pytest.raises(openai.RateLimitError):
            await client.chat.completions.create(model="a-model", messages=[], tools=TOOLS)
    assert usage_acct.turn_fallbacks() == []


async def test_a_call_without_tools_still_goes_to_a_listed_subscription(monkeypatch):
    sub = FakeClient("from the subscription")
    client = _listed(monkeypatch, FakeClient(refusal(429)), ("b", "claude-code", sub))
    assert await client.chat.completions.create(model="a-model", messages=[]) == "from the subscription"
    assert sub.calls == [{"model": "b-model", "messages": []}]
