"""A turn cut by a cancellation (the user pressed stop, or the pod was moved and uvicorn cut the stream) keeps what it
wrote with its question, marked failed and cancelled, in a task of its own: nothing is awaited in the cancel path."""
import asyncio
import json
from types import SimpleNamespace

import pytest


def text_chunk(text, finish=None):
    delta = SimpleNamespace(content=text, tool_calls=None)
    return SimpleNamespace(choices=[SimpleNamespace(delta=delta, finish_reason=finish)], usage=None)


def tool_call_chunk(name):
    fn = SimpleNamespace(name=name, arguments="{}")
    tc = SimpleNamespace(index=0, id="call_1", function=fn)
    delta = SimpleNamespace(content=None, tool_calls=[tc])
    return SimpleNamespace(choices=[SimpleNamespace(delta=delta, finish_reason="tool_calls")], usage=None)


HANG = object()


def stream(chunks, reached):
    async def gen():
        for chunk in chunks:
            if chunk is HANG:
                reached.set()
                await asyncio.Event().wait()
            yield chunk
    return gen()


async def cancelled_turn(monkeypatch, replies, hang_in_context=False, answer_first=False):
    """Runs a turn, cancels it once it reached the hang and lets the spawned tasks finish; returns the saved rows."""
    from app.services.ai import streaming

    saved = [{"role": "user", "content": "well?"}]
    reached = asyncio.Event()

    class DB:
        async def get_session(self, sid):
            return SimpleNamespace(id=sid, user_id="u1")

        async def add_message(self, sid, role, content, **kw):
            saved.append({"role": role, "content": content, **kw})

        async def get_messages(self, sid, limit=100):
            return [SimpleNamespace(role=saved[-1]["role"], content=saved[-1]["content"])]

        async def get_context(self, sid):
            return None

        async def update_context(self, sid, **kw):
            if hang_in_context:
                reached.set()
                await asyncio.Event().wait()

        async def update_session_title(self, sid, title):
            pass

    async def get_db_service():
        return DB()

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

    replies = list(replies)

    async def create(**kwargs):
        return stream(replies.pop(0), reached)

    async def execute(tool, tool_args, ctx):
        return json.dumps({"ok": True})

    tools = [{"type": "function", "function": {"name": "get_cluster_overview", "parameters": {"type": "object", "properties": {}}}}]
    service = SimpleNamespace(
        model="claude-haiku-5-5", provider="openai", user_role="admin", tier="default", cluster_name="self",
        client=SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create))),
        tool_contexts={}, tool_server=SimpleNamespace(last_redacted=None),
        _sanitize_history_content=lambda role, content: content,
        _build_language_directive=lambda message: "Answer in English.",
        _get_tools_definition=lambda: tools,
        _filter_tools_for_output_preference=lambda tools, message: tools,
        _detect_write_intent=lambda message: False,
        _execute_function_with_context=execute,
    )

    async def run():
        async for _ in streaming.session_chat_stream(service, "s1", "well?"):
            pass

    task = asyncio.ensure_future(run())
    await asyncio.wait_for(reached.wait(), 10)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    pending = list(streaming._background_tasks)
    if pending:
        await asyncio.wait_for(asyncio.gather(*pending, return_exceptions=True), 10)
    return saved


def answers(saved):
    return [m for m in saved if m["role"] == "assistant"]


@pytest.mark.asyncio
async def test_letters_written_before_the_cancel_are_kept_and_marked(monkeypatch):
    saved = await cancelled_turn(monkeypatch, [[text_chunk("Two pods are "), HANG]])
    assert len(answers(saved)) == 1
    assert answers(saved)[0]["content"] == "Two pods are"
    assert answers(saved)[0]["usage"]["failed"] is True
    assert answers(saved)[0]["usage"]["cancelled"] is True


@pytest.mark.asyncio
async def test_a_tool_that_ran_stays_when_the_turn_is_cancelled_after_it(monkeypatch):
    saved = await cancelled_turn(monkeypatch, [[text_chunk("Looking."), tool_call_chunk("get_cluster_overview")], [HANG]])
    answer = answers(saved)[0]
    assert answer["content"].startswith("Looking.\n\n<details>")
    assert answer["tool_calls"][0]["function"] == "get_cluster_overview"
    assert answer["usage"]["failed"] is True and answer["usage"]["cancelled"] is True
    assert len(answers(saved)) == 1


@pytest.mark.asyncio
async def test_a_turn_cancelled_before_it_wrote_anything_saves_no_message(monkeypatch):
    saved = await cancelled_turn(monkeypatch, [[HANG]])
    assert answers(saved) == []


@pytest.mark.asyncio
async def test_a_cancel_after_the_answer_was_saved_adds_no_second_message(monkeypatch):
    saved = await cancelled_turn(monkeypatch, [[text_chunk("All fine.", finish="stop")]], hang_in_context=True)
    assert len(answers(saved)) == 1
    assert "cancelled" not in (answers(saved)[0].get("usage") or {})


@pytest.mark.asyncio
async def test_a_cut_part_the_screen_already_saved_is_not_saved_twice(monkeypatch):
    from app.services.ai import streaming

    saved = [{"role": "user", "content": "well?"}, {"role": "assistant", "content": "Two pods are"}]

    class DB:
        async def get_messages(self, sid, limit=100):
            return [SimpleNamespace(role=saved[-1]["role"], content=saved[-1]["content"])]

        async def add_message(self, *a, **kw):
            saved.append({"role": a[1], "content": a[2]})

    await streaming._keep_failed_answer(DB(), SimpleNamespace(model="m"), "s1", [("text", "Two pods are")], [], {}, cut=True)
    assert len(answers(saved)) == 1
