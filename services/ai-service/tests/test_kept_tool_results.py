"""The tool results a conversation keeps for five minutes (TTLCache), in memory and as its session_contexts row."""
import json
from types import SimpleNamespace

import pytest

from app.services.ai_service import ToolContext, TTLCache


@pytest.fixture
def clock(monkeypatch):
    now = SimpleNamespace(at=1_000_000.0)
    monkeypatch.setattr("app.services.ai_service.time", SimpleNamespace(time=lambda: now.at))
    return now


def test_a_result_is_given_for_five_minutes_and_not_after(clock):
    cache = TTLCache()
    cache["pods"] = "web-0"
    clock.at += TTLCache.TTL
    assert "pods" in cache and cache["pods"] == "web-0"
    clock.at += 1
    assert "pods" not in cache
    with pytest.raises(KeyError):
        cache["pods"]


def test_what_would_not_be_given_is_dropped(clock):
    cache = TTLCache()
    cache["old"] = "a"
    clock.at += TTLCache.TTL
    cache["new"] = "b"
    cache.drop_expired()
    assert sorted(cache) == ["new", "old"]  # at its last second it would still be given
    clock.at += 1
    cache.drop_expired()
    assert list(cache) == ["new"] and cache["new"] == "b"


def test_results_restored_from_the_row_are_dropped_by_their_own_time(clock):
    cache = TTLCache()
    cache["old"] = "a"
    clock.at += TTLCache.TTL + 1
    cache["new"] = "b"
    restored = TTLCache()
    restored.update(json.loads(json.dumps(cache)))  # as the JSON column gives it back: lists, with the times they were read
    restored.drop_expired()
    assert list(restored) == ["new"] and restored["new"] == "b"


def test_an_entry_of_another_shape_in_a_row_is_dropped(clock):
    restored = TTLCache()
    restored.update({"text": "pods", "two": "ab", "none": None, "three": [clock.at, "a", "b"], "new": [clock.at, "b"]})
    restored.drop_expired()
    assert list(restored) == ["new"]


def stream(chunks):
    async def gen():
        for c in chunks:
            yield c
    return gen()


def tool_call_chunk(name, arguments):
    tc = SimpleNamespace(index=0, id="call_1", function=SimpleNamespace(name=name, arguments=arguments))
    return SimpleNamespace(choices=[SimpleNamespace(delta=SimpleNamespace(content=None, tool_calls=[tc]), finish_reason="tool_calls")], usage=None)


def text_chunk(text):
    return SimpleNamespace(choices=[SimpleNamespace(delta=SimpleNamespace(content=text, tool_calls=None), finish_reason="stop")], usage=None)


class DB:
    """A conversation's row as the database would hold it."""

    def __init__(self):
        self.rows = []

    async def get_session(self, sid):
        return SimpleNamespace(id=sid, user_id="u1")

    async def add_message(self, sid, role, content, **kw):
        pass

    async def get_messages(self, sid):
        return [SimpleNamespace(role="user", content="well?")]

    async def get_context(self, sid):
        return SimpleNamespace(**self.rows[-1]) if self.rows else None

    async def update_context(self, sid, state=None, cache=None):
        self.rows.append(json.loads(json.dumps({"state": state, "cache": cache})))

    async def update_session_title(self, sid, title):
        pass


async def turn(monkeypatch, db, contexts, namespace):
    """A turn whose model reads the pods of namespace once, through a dispatch that keeps the answer as the real one."""
    from app.services.ai import streaming

    async def get_db_service():
        return db

    async def no_audit(**kw):
        return True

    async def no_budget(*a, **kw):
        return None

    async def same_tools(tools, service):
        return tools

    monkeypatch.setattr("app.database.get_db_service", get_db_service)
    monkeypatch.setattr("app.services.audit_writer.write_audit", no_audit)
    monkeypatch.setattr(streaming.budget_mod, "check", no_budget)
    monkeypatch.setattr("app.services.ai.features.gate_tools", same_tools)
    replies = [stream([tool_call_chunk("get_pod_metrics", json.dumps({"namespace": namespace}))]), stream([text_chunk("Read it.")])]

    async def create(**kwargs):
        return replies.pop(0)

    async def execute(tool, tool_args, ctx):
        assert isinstance(ctx, ToolContext)
        ctx.cache[namespace] = f"pods of {namespace}"
        return json.dumps([])

    tools = [{"type": "function", "function": {"name": "get_pod_metrics", "parameters": {"type": "object", "properties": {}}}}]
    service = SimpleNamespace(
        model="m", provider="openai", user_role="admin", tier="default", cluster_name="self",
        client=SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create))),
        tool_contexts=contexts, tool_server=SimpleNamespace(last_redacted=None),
        _sanitize_history_content=lambda role, content: content,
        _build_language_directive=lambda message: "Answer in English.",
        _get_tools_definition=lambda: tools,
        _filter_tools_for_output_preference=lambda tools, message: tools,
        _execute_function_with_context=execute,
    )
    events = [e async for e in streaming.session_chat_stream(service, "s1", "well?")]
    assert events[-1] == "data: [DONE]\n\n", events


def kept(db):
    return {key: value for key, (_, value) in db.rows[-1]["cache"].items()}


@pytest.mark.asyncio
@pytest.mark.parametrize("restarted", [False, True], ids=["same-pod", "restarted"])
async def test_the_row_holds_the_results_of_the_last_five_minutes(monkeypatch, clock, restarted):
    db, contexts = DB(), {}
    await turn(monkeypatch, db, contexts, "shop")
    assert kept(db) == {"shop": "pods of shop"}

    clock.at += TTLCache.TTL  # still given, so still kept
    contexts = {} if restarted else contexts
    await turn(monkeypatch, db, contexts, "cart")
    assert kept(db) == {"shop": "pods of shop", "cart": "pods of cart"}

    clock.at += TTLCache.TTL
    contexts = {} if restarted else contexts
    await turn(monkeypatch, db, contexts, "pay")
    assert kept(db) == {"cart": "pods of cart", "pay": "pods of pay"}
    assert sorted(contexts["s1"].cache) == ["cart", "pay"]
