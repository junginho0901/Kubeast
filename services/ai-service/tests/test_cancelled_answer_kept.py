"""A turn cut by a cancellation (the user pressed stop, or the pod was moved and uvicorn cut the stream) keeps what the
screen got of it with its question, marked failed, in a task of its own: nothing is awaited in the cancel path. The page's
own save of a stopped answer goes first."""
import asyncio
import json
from types import SimpleNamespace

import pytest

from tests.test_claude_code import slots_db  # noqa: F401  (fixture)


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


class Rows:
    """The conversation's messages, with add_answer's rule (database.py)."""

    def __init__(self, *rows):
        self.saved = list(rows)

    async def add_message(self, sid, role, content, **kw):
        self.saved.append({"role": role, "content": content, **kw})
        return SimpleNamespace(id=len(self.saved))

    async def get_messages(self, sid, limit=100):
        return [SimpleNamespace(role=m["role"], content=m["content"]) for m in self.saved[-limit:]]

    async def add_answer(self, sid, asked, content, **kw):
        question_id, _ = asked
        if self.saved[-1]["role"] == "user" and len(self.saved) == question_id:
            return await self.add_message(sid, "assistant", content, **kw)


async def cancelled_turn(monkeypatch, replies, hang_in_context=False, after_hang=None, after_cancel=None, question="well?",
                         make_service=None, hang_in_tool=False):
    """Runs a turn, cancels it once it reached the hang and lets the spawned tasks finish; returns the saved rows."""
    from app.services.ai import streaming

    rows = Rows()
    saved = rows.saved
    reached = asyncio.Event()
    monkeypatch.setattr(streaming, "SCREEN_SAVE_SECONDS", 0.3, raising=False)

    class DB(Rows):
        async def get_session(self, sid):
            return SimpleNamespace(id=sid, user_id="u1")

        async def get_context(self, sid):
            return None

        async def update_context(self, sid, **kw):
            if hang_in_context:
                reached.set()
                await asyncio.Event().wait()

        async def update_session_title(self, sid, title):
            pass

    db = DB()
    db.saved = saved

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

    replies = list(replies)

    async def create(**kwargs):
        return stream(replies.pop(0), reached)

    async def execute(tool, tool_args, ctx):
        if hang_in_tool:
            reached.set()
            await asyncio.Event().wait()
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

    if make_service is not None:
        service = make_service(service, reached)
    seen = []

    async def run():
        async for event in streaming.session_chat_stream(service, "s1", question):
            seen.append(event)

    task = asyncio.ensure_future(run())
    if make_service is None:
        await asyncio.wait_for(reached.wait(), 10)
    else:  # the subscription's stand-in has no hang to report: cancel once the text it hangs after is on screen
        async with asyncio.timeout(10):
            while not any("failing because" in e for e in seen):
                await asyncio.sleep(0.01)
    if after_hang is not None:
        after_hang(saved)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    if after_cancel is not None:
        await asyncio.sleep(0.05)  # the page's request arrives a moment after the stream closed
        after_cancel(saved)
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


@pytest.mark.asyncio
async def test_a_tool_that_ran_stays_when_the_turn_is_cancelled_after_it(monkeypatch):
    saved = await cancelled_turn(monkeypatch, [[text_chunk("Looking."), tool_call_chunk("get_cluster_overview")], [HANG]])
    answer = answers(saved)[0]
    assert answer["content"].startswith("Looking.\n\n<details>")
    assert answer["tool_calls"][0]["function"] == "get_cluster_overview"
    assert answer["usage"]["failed"] is True
    assert len(answers(saved)) == 1


@pytest.mark.asyncio
async def test_a_turn_cancelled_before_it_wrote_anything_saves_no_message(monkeypatch):
    saved = await cancelled_turn(monkeypatch, [[HANG]])
    assert answers(saved) == []


@pytest.mark.asyncio
async def test_a_turn_cancelled_inside_its_first_tool_saves_no_empty_answer(monkeypatch):
    # An answer with no text and no finished call would be drawn as one still on its way.
    saved = await cancelled_turn(monkeypatch, [[tool_call_chunk("get_cluster_overview")]], hang_in_tool=True)
    assert [m["role"] for m in saved] == ["user"]


async def test_the_text_before_a_tool_the_cancel_cut_is_kept(monkeypatch):
    saved = await cancelled_turn(monkeypatch, [[text_chunk("Looking."), tool_call_chunk("get_cluster_overview")]],
                                 hang_in_tool=True)
    assert [(m["role"], m["content"]) for m in saved][1:] == [("assistant", "Looking.")]


async def test_a_cancel_after_the_answer_was_saved_adds_no_second_message(monkeypatch):
    saved = await cancelled_turn(monkeypatch, [[text_chunk("All fine.", finish="stop")]], hang_in_context=True)
    assert len(answers(saved)) == 1
    assert "failed" not in (answers(saved)[0].get("usage") or {})


def pages_save(saved):
    if saved[-1]["role"] == "user":  # session-service's rule
        saved.append({"role": "assistant", "content": "Two pods are", "usage": {"stopped": True}})


@pytest.mark.asyncio
async def test_the_pages_save_of_a_stopped_answer_goes_first_and_is_the_only_one(monkeypatch):
    saved = await cancelled_turn(monkeypatch, [[text_chunk("Two pods are "), HANG]], after_cancel=pages_save)
    assert [m["usage"] for m in answers(saved)] == [{"stopped": True}]


@pytest.mark.asyncio
async def test_a_stopping_process_waits_for_no_save_of_the_pages(monkeypatch):
    from app.services.ai import streaming

    stop = asyncio.Event()
    stop.set()
    monkeypatch.setattr(streaming, "stopping", stop)
    monkeypatch.setattr(streaming, "SCREEN_SAVE_SECONDS", 60)
    db = Rows({"role": "user", "content": "well?"})
    await asyncio.wait_for(streaming._keep_failed_answer(
        db, SimpleNamespace(model="m"), "s1", [("text", "Two pods are")], [], {}, asked=(1, "well?")), 2)
    assert len(answers(db.saved)) == 1


@pytest.mark.asyncio
async def test_an_answer_cut_after_the_next_question_came_is_not_put_behind_it(monkeypatch):
    saved = await cancelled_turn(monkeypatch, [[text_chunk("Two pods are "), HANG]],
                                 after_hang=lambda rows: rows.append({"role": "user", "content": "and now?"}))
    assert answers(saved) == []


@pytest.mark.asyncio
async def test_a_hypotheses_block_the_screen_never_got_is_not_saved(monkeypatch):
    monkeypatch.setenv("AI_CAUSE_MODE", "true")
    block = 'Checking the pods.\n\n```hypotheses\n{"main": "h1", "hypotheses": ['
    saved = await cancelled_turn(monkeypatch, [[text_chunk(block), HANG]], question="why is the pod crashing?")
    assert not any("hypotheses" in m["content"] for m in answers(saved))


@pytest.mark.asyncio
async def test_a_claude_subscriptions_letters_are_kept_around_its_tool_calls(monkeypatch, slots_db):
    from app.services import claude_code
    from tests.claude_code_fake import Response, install

    install(monkeypatch, [Response(text="Looking at the pods.", calls=[("get_cluster_overview", {})], stop="tool_use"),
                          Response(text="Two pods are failing because", id="msg_2"), ("sleep", 60)])

    monkeypatch.setattr(claude_code.settings, "AI_CLAUDE_CODE_MAX_TURNS", 5, raising=False)

    def subscription(service, reached):
        chat = claude_code.ClaudeCodeChat(model="claude-haiku-5-5", token="t")
        service.provider, service.client = "claude-code", SimpleNamespace(claude_code=chat, chat=chat.chat)
        return service

    saved = await cancelled_turn(monkeypatch, [], make_service=subscription)
    (answer,) = answers(saved)
    content = answer["content"]
    assert content.startswith("Looking at the pods.\n\n<details>") and content.rstrip().endswith("Two pods are failing because")
    assert answer["tool_calls"][0]["function"] == "get_cluster_overview"
